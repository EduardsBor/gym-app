'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { findChrome } = require('./fixtures/chrome-path.js');
const { previousCacheName, expectedCacheName, expectedVersionLabel } = require('./fixtures/current-release-cache.js');

const root = path.join(__dirname, '..');
const blockId = 'mass_nov_4_g_b36_r2';
const file = 'data/blocks/r2/' + blockId + '.json';
const chrome = findChrome();

async function until(fn, what) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(80);
  }
  throw new Error('Timed out: ' + what);
}

test('current app keeps a non-featured plan available through a worker cache update and advances the next workout offline', { skip: !chrome, timeout: 65000 }, async t => {
  const before = previousCacheName;
  const unrelated = 'other-app-fixture';
  let marker = before;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let rel = url.pathname.slice(1);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "connect-src 'self'");
    if (rel === 'qa.html') {
      res.setHeader('Content-Type', 'text/html'); return res.end('<!doctype html><title>Worker test</title>');
    }
    if (rel === 'cache-ver.js') {
      res.setHeader('Content-Type', 'text/javascript'); return res.end("var SW_CACHE='" + marker + "';\n");
    }
    if (!rel) rel = 'index.html';
    const filePath = path.resolve(root, rel);
    if (!filePath.startsWith(root + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404); return res.end();
    }
    const types = { '.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.css':'text/css' };
    res.setHeader('Content-Type', types[path.extname(rel)] || 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => {server.closeAllConnections(); server.close();});
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-cache-upgrade-'));
  const child = spawn(chrome, [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) await new Promise(r => { child.once('exit', r); child.kill(); });
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const target = await until(async () => {
    try {
      const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      return (await (await fetch('http://127.0.0.1:' + port + '/json/list', {signal:AbortSignal.timeout(1000)})).json()).find(x => x.type === 'page');
    } catch { return null; }
  }, 'Chrome debugging port');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  t.after(() => socket.close());
  await new Promise((r, j) => {socket.addEventListener('open', r, {once:true}); socket.addEventListener('error', j, {once:true});});
  let id = 0;
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const expected = ++id;
      const timeout = setTimeout(() => {socket.removeEventListener('message', listener); reject(new Error('Chrome timeout: ' + method));}, 15000);
      function listener(event) {
        const reply = JSON.parse(event.data);
        if (reply.id !== expected) return;
        clearTimeout(timeout); socket.removeEventListener('message', listener);
        if (reply.error) reject(new Error(reply.error.message)); else resolve(reply.result);
      }
      socket.addEventListener('message', listener); socket.send(JSON.stringify({id:expected,method,params}));
    });
  }
  async function evaluate(expression) {
    const r = await call('Runtime.evaluate', { awaitPromise:true, returnByValue:true, expression });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function navigate(url, ready) {
    await call('Page.enable');
    const loaded = new Promise(r => {
      function listener(e) {
        if (JSON.parse(e.data).method !== 'Page.loadEventFired') return;
        socket.removeEventListener('message', listener); r();
      }
      socket.addEventListener('message', listener);
    });
    const r = await call('Page.navigate', {url});
    assert.equal(r.errorText, undefined);
    await loaded;
    await until(() => evaluate(ready), url);
  }
  await navigate(base, 'typeof startW==="function" && !!S && !!document.getElementById("app").firstElementChild && !document.querySelector(".gcboot")');
  await until(() => evaluate('!!navigator.serviceWorker.controller'), 'initial worker control');
  const seeded = await evaluate(`(() => {
    const b=getBlock('${blockId}'); if(!b)return false;
    S.obDone=1; S.goal='mass'; S.lang='ru'; S.workouts=[]; S.active=null;
    // Synthetic offline-session marker only; no credentials or external authentication.
    localStorage.setItem('gc_auth','cache-upgrade-qa');
    const plan=planFromBlock(b,{});
    S.program=plan.days; blockOnApplied(plan); S.block.next=3; save(); return true;
  })()`);
  assert.equal(seeded, true);
  await until(() => evaluate(`caches.open('${before}').then(c=>c.match('${file}')).then(Boolean)`), 'dynamic programme cached');
  await navigate(base + 'qa.html', 'document.title==="Worker test"');
  const others = await evaluate(`(async()=>{
    await (await caches.open('${unrelated}')).put('fixture',new Response('unrelated'));
    await (await caches.open('moyzal-movekit-v1')).put('fixture-video',new Response('video'));
    await (await caches.open('${before}')).put('data/private.json',new Response('not static programme'));
    await (await caches.open('${before}')).put('${file}?other=1',new Response('not canonical',{headers:{'Content-Type':'application/json'}}));
    await (await caches.open('${before}')).put('data/blocks/invalid.json',new Response('<html>not JSON</html>',{headers:{'Content-Type':'text/html'}}));
    return await caches.keys();
  })()`);
  assert.ok(others.includes(unrelated));
  marker = expectedCacheName;
  await evaluate(`(async()=>{
    const r=await navigator.serviceWorker.ready;
    const switched=new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
    await r.update(); await switched; return true;
  })()`);
  await until(() => evaluate(`caches.keys().then(keys=>!keys.includes('${before}'))`), 'worker activation completed');
  assert.equal(await evaluate(`caches.open('${expectedCacheName}').then(c=>c.match('${file}')).then(Boolean)`), true, 'saved block moved into the new release cache');
  const cachedHashes = await evaluate(`(async()=>{
    const c=await caches.open('${expectedCacheName}');
    const sha=async name=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await (await c.match(name)).arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
    return Promise.all(['cache-ver.js','app.js'].map(sha));
  })()`);
  assert.deepEqual(cachedHashes,['cache-ver.js','app.js'].map(name => createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')), 'v174 code and marker are precached byte-for-byte');
  await call('Network.enable');
  await call('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await navigate(base, 'typeof startW==="function" && !!S && !!document.getElementById("app").firstElementChild && !document.querySelector(".gcboot")');
  assert.equal(await evaluate('typeof SW_CACHE==="string" && SW_CACHE'), expectedCacheName);
  assert.equal(await evaluate(`(() => {
    document.querySelector('nav [data-v="more"]').click();
    const version=[...document.querySelectorAll('#app p.mut')].find(el=>el.textContent.includes('1.0 ('));
    return version?.textContent.includes(${JSON.stringify(expectedVersionLabel)}) ?? false;
  })()`), true, 'Profile displays the v174 web version offline');
  assert.equal(await evaluate(`BLOCKS['${blockId}']?.id`), blockId, 'the app hydrated its saved block before rendering');
  const outcome = await evaluate(`(() => {
    const id=S.block.id; const due=S.block.next;
    startW(due); const idleReady=Number.isFinite(JSON.parse(localStorage.getItem('gym')).active?.idle?.at);
    S.active.items[0].sets[0].done=true; S.active.items[0].sets[0].r=8;
    document.querySelector('#fin2').onclick();
    return {id,due,idleReady,next:S.block.next, count:S.workouts.length, savedDay:S.workouts.at(-1).dayIdx,reps:S.workouts.at(-1).items[0].sets[0].r};
  })()`);
  assert.deepEqual(outcome, {id:blockId,due:3,idleReady:true,next:4,count:1,savedDay:3,reps:8});
  await navigate(base, 'typeof startW==="function" && !!S && !!document.getElementById("app").firstElementChild && !document.querySelector(".gcboot")');
  assert.deepEqual(await evaluate('[S.block.next,S.workouts.length,S.workouts[0].dayIdx]'), [4,1,3]);
  const contents = await evaluate(`(async()=>{
    const c=await caches.open('${expectedCacheName}'); const keys=await caches.keys();
    return {keys,program:!!await c.match('${file}'),privateCopied:!!await c.match('data/private.json'),queryCopied:!!await c.match('${file}?other=1'),invalidCopied:!!await c.match('data/blocks/invalid.json')};
  })()`);
  assert.ok(!contents.keys.includes(before));
  assert.ok(contents.keys.includes(unrelated));
  assert.ok(contents.keys.includes('moyzal-movekit-v1'));
  assert.equal(contents.program,true);
  assert.equal(contents.privateCopied,false);
  assert.equal(contents.queryCopied,false);
  assert.equal(contents.invalidCopied,false);
});
