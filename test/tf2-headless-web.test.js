'use strict';
// tech-fix-2: headless Chrome (390×844, real DOM, the app scripts of index.html) — plan check card, start modal, open
// workout card, swap list, LV translation, variant chooser. External network is blocked; no clip / poster file is served.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { boot } = require('./fixtures/tf1-boot.js');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const chrome = require('./fixtures/chrome-path.js').findChrome();  // GC-163-04: Linux / Windows / macOS

function scripts(withProfile) {
  const skip = new Set(['vendor/supabase.js', 'supabase-config.js', 'sync.js', 'notify.js', 'profile.js', 'sentry.js']);
  if (withProfile) skip.delete('profile.js');
  return [...read('index.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]).filter(s => !skip.has(s));
}
function page(state, lang, ls, body, withProfile) {
  const { beforeScripts='', ...prefs }=ls||{};
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css">
<script>navigator.serviceWorker&&(navigator.serviceWorker.register=()=>Promise.reject(new Error('no-sw')));if(!sessionStorage.getItem('__tf2_seeded')){sessionStorage.setItem('__tf2_seeded','1');localStorage.setItem('gym',${JSON.stringify(JSON.stringify(state))});${Object.entries(prefs).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)},${JSON.stringify(v)});`).join('')}}window.confirm=()=>true;</script>${beforeScripts?'<script>'+beforeScripts+'</script>':''}</head>
<body><header id="top"><h1 id="title">GymCaptain</h1><span id="wclock" hidden></span></header><main id="app"></main><div id="timer" class="hidden"><b id="tval">0:00</b></div><nav id="nav">${withProfile?'<button data-v="today">Тренировки</button><button data-v="more">Профиль</button>':''}</nav><div id="modal" class="hidden"></div>
${scripts(withProfile).map(s => `<script src="${s}"></script>`).join('\n')}
<script>(function(){const wait=ms=>new Promise(r=>setTimeout(r,ms));
// GC-165-03: wait for a state, not for a fixed time (async block-file loads were slower than 60 ms under a full parallel run)
const until=async(f,ms)=>{const t=Date.now();while(Date.now()-t<(ms||5000)){try{if(f())return true}catch(e){}await wait(20)}return false};const R={errors:[]};window.onerror=(m)=>{R.errors.push(String(m))};
async function run(){try{${body}}catch(e){R.errors.push(String(e&&e.stack||e))}await fetch('/__result',{method:'POST',body:JSON.stringify(R)})}
if(document.readyState==='complete')setTimeout(run,80);else addEventListener('load',()=>setTimeout(run,80))})();</script></body></html>`;
}
function serve(html) {
  return new Promise(resolve => {
    let done; const result = new Promise((r, j) => { done = r; setTimeout(() => j(new Error('timeout')), 30000); });
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/__result') { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { res.end('{}'); done(JSON.parse(Buffer.concat(c).toString() || '{}')); }); return; }
      if (u.pathname === '/' || u.pathname === '/__tf2.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
      // never serve clips or posters (MoveKit media is not opened by tests)
      if (/\.(mp4|webm|mov|m4v|jpg|jpeg|png|webp|gif)$/i.test(u.pathname) || /movekit\//i.test(u.pathname)) { res.writeHead(404); res.end(); return; }
      const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^\/+/, ''); const fp = path.join(root, rel);
      if (rel.startsWith('..') || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) { res.writeHead(404); res.end(); return; }
      const ext = path.extname(fp); res.writeHead(200, { 'Content-Type': ext === '.js' ? 'text/javascript; charset=utf-8' : ext === '.css' ? 'text/css' : ext === '.json' ? 'application/json' : 'text/plain' });
      fs.createReadStream(fp).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, result, close: () => new Promise(r => server.close(r)) }));
  });
}
// New headless Chrome may clamp the outer window to 500 px; set a real layout viewport.
async function emulatedViewport(profile, width, url) {
  const timeout = Date.now() + 5000;
  let target;
  while (!target && Date.now() < timeout) {
    try {
      const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      target = (await response.json()).find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch {}
    if (!target) await delay(25);
  }
  if (!target) throw new Error('Chrome did not expose its DevTools page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const request = (id, method, params) => new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(5000);
    socket.addEventListener('message', function onMessage({ data }) {
      const reply = JSON.parse(data);
      if (reply.id !== id) return;
      socket.removeEventListener('message', onMessage);
      reply.error ? reject(new Error(reply.error.message)) : resolve(reply.result);
    }, { signal });
    signal.addEventListener('abort', () => reject(new Error(`Chrome timed out on ${method}`)), { once: true });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    await new Promise((resolve, reject) => {
      const signal = AbortSignal.timeout(5000);
      socket.addEventListener('open', resolve, { once: true, signal });
      socket.addEventListener('error', () => reject(new Error('Could not open the DevTools socket')), { once: true, signal });
      signal.addEventListener('abort', () => reject(new Error('DevTools socket did not open')), { once: true });
    });
    const dims=typeof width==='number'?{width,height:844}:width;
    await request(1, 'Emulation.setDeviceMetricsOverride', { width:dims.width,height:dims.height,deviceScaleFactor:1,mobile:false });
    if(dims.insets)await request(3,'Emulation.setSafeAreaInsetsOverride',{insets:dims.insets});
    const navigation = await request(2, 'Page.navigate', { url });
    if (navigation.errorText) throw new Error(navigation.errorText);
    return { socket, request };
  } catch (e) {
    socket.close();
    throw e;
  }
}
// A script's .focus() does not switch the browser from pointer to keyboard modality.
async function tabToFirstStarter(send) {
  let id=100;
  const request=(method,params)=>send(id++,method,params);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await request('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(result.description || 'Could not inspect keyboard focus');
    return result.value;
  };
  const deadline = Date.now() + 5000;
  let anchor;
  do {
    anchor = await evaluate(`(() => {
      if (typeof window.__tf2ResumeAfterTab !== 'function') return null;
      const reset = document.querySelector('#cf-reset');
      reset.scrollIntoView({ block: 'center' });
      const r = reset.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!anchor) await delay(25);
  } while (!anchor && Date.now() < deadline);
  if (!anchor) throw new Error('Ready programs: did not reach the keyboard checkpoint');
  // Click the reset control while filters are already clear; then Tab to the first program.
  for (const type of ['mousePressed', 'mouseReleased'])
    await request('Input.dispatchMouseEvent', { type, ...anchor, button: 'left', clickCount: 1 });
  if (!await evaluate("document.activeElement === document.querySelector('#cf-reset')"))
    throw new Error('Ready programs: pointer click did not focus the reset control');
  for (let i = 0; i < 24; i++) {
    for (const type of ['rawKeyDown', 'keyUp'])
      await request('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    if (await evaluate("document.activeElement === document.querySelector('[data-starter-goal]')")) {
      await evaluate('window.__tf2ResumeAfterTab()');
      return;
    }
  }
  throw new Error('Ready programs: trusted Tab did not reach the first program');
}
async function inChrome(state, lang, ls, body, search, withProfile, width, drive) {
  const { port, result, close } = await serve(page(state, lang, ls, body, withProfile));
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tf2-chrome-'));
  const url = `http://127.0.0.1:${port}/__tf2.html${search || ''}`;
  const child = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--disable-extensions', '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...(width?['--hide-scrollbars','--remote-debugging-port=0']:[]), '--window-size='+(width?500:390)+',844', '--user-data-dir=' + prof, width?'about:blank':url], { stdio: 'ignore' });
  let viewport;
  try {
    if (width) viewport = await emulatedViewport(prof, width, url);
    if (drive) await Promise.race([drive(viewport.request), result]);
    return await result;
  } finally {
    if (viewport) viewport.socket.close();
    child.kill('SIGKILL');
    await close();
  }
}
// saved plan: made without limitations, knees set later (old data)
function oldState(lang, lim) {
  const b = boot();
  const program = b.J(`planFromBlock(getBlock('str_adv_5_g_b35'),{goal:'str',level:'adv',days:5,place:'g',lim:[]}).days`);
  return { lang, goal: 'str', days: 5, next: 0, weightAsked: 1, obDone: 1, consentLegal: 1, legalOk: 1, progName: 'T', prof: { goal: 'str', sex: 'm', level: 'adv', days: 5, len: 90, place: 'g', prio: [], lim },
    block: { id: 'str_adv_5_g_b35', next: 0 }, program, workouts: [{ id: 'h1', start: Date.now() - 3 * 864e5, end: Date.now() - 3 * 864e5 + 3600e3, dayIdx: 0, dayName: 'x', notes: '', items: [{ exId: 'smith-bench', ns: 1, min: 3, max: 6, rest: 120, sets: [{ w: 80, r: 5, done: true }] }] }],
    custom: [], templates: [], body: [], pg: { 'smith-bench': { st: { success: 1, miss: 0 }, next: { weight: 82.5, sets: 3, target: 3 }, first: Date.now() - 50 * 864e5, last: Date.now() - 3 * 864e5 } } };
}
const skip = !chrome && 'no Chrome on this machine';
function audioProbe(kind) {
  return `
    window.audioTrace=[];
    Object.defineProperty(navigator,'standalone',{configurable:true,value:${kind!=='desktop'}});
    let type='auto';
    Object.defineProperty(navigator,'audioSession',{configurable:true,value:${kind!=='unsupported'?'{get type(){return type},set type(v){if('+JSON.stringify(kind)+'==="reject"&&v==="ambient")throw Error("not supported");type=v;audioTrace.push(["type",v])}}':'undefined'}});
    window.Audio=class{
      constructor(){audioTrace.push(['create']);this.paused=true}
      setAttribute(){}
      set src(value){audioTrace.push(['src',value.startsWith('blob:')]);}
      play(){this.paused=false;audioTrace.push(['play',type]);return Promise.resolve()}
      pause(){this.paused=true;audioTrace.push(['pause'])}
    };
    window.AudioContext=window.webkitAudioContext=class{constructor(){audioTrace.push(['context'])}};
  `;
}

test('iOS home-screen launch and existing rest-timer restore never start or prime audio', {skip}, async()=>{
  for(const resumed of [false,true]){
    const st=oldState('ru',[]);
    if(resumed){
      const now=Date.now();
      st.active={id:'resume-audio',dayIdx:0,dayName:'A',start:now-1000,items:[
        {exId:'bp',ns:1,min:8,max:12,rest:30,sets:[{w:20,r:8,done:true}]}]};
      st.tEnd=now+120000;
    }
    const r=await inChrome(st,'ru',{beforeScripts:audioProbe('ambient')},`
      const q=s=>document.querySelector(s);
      R.launch=audioTrace.slice();
      q('nav [data-v="today"]').click();
      if(!S.active){await until(()=>q('#start'));q('#start').click()}
      R.afterOpening=audioTrace.slice();
      R.active=!!S.active;
      R.timer=[!!S.tEnd,!q('#timer').classList.contains('hidden')];
    `,'',true,390);
    assert.deepEqual(r.errors,[]);
    assert.deepEqual(r.launch,[['type','ambient']]);
    assert.deepEqual(r.afterOpening,r.launch);
    assert.equal(r.active,true);
    assert.deepEqual(r.timer,[resumed,resumed]);
  }
});

test('iOS rest cue mixes, but never takes exclusive playback when hidden, muted or not supported', {skip}, async()=>{
  for(const kind of ['ambient','unsupported','reject','desktop','hidden','sound-off']){
    const st=oldState('ru',[]);
    if(kind==='sound-off')st.sound=false;
    const hidden=kind==='hidden';
    const r=await inChrome(st,'ru',{beforeScripts:audioProbe(kind)},`
      const q=s=>document.querySelector(s);
      q('nav [data-v="today"]').click();
      await until(()=>q('#start'));q('#start').click();
      if(${hidden})Object.defineProperty(document,'hidden',{configurable:true,value:true});
      q('[data-done="0,0"]').click();
      R.trace=audioTrace.slice();
      R.timer=[S.active.items[0].sets[0].done,!!S.tEnd,!q('#timer').classList.contains('hidden')];
      if(${JSON.stringify(kind)}==='ambient'){
        stopTimer();Object.defineProperty(document,'hidden',{configurable:true,value:true});
        audioTrace.length=0;armAudio(0,true,true);R.hidden=audioTrace.slice();
      }
    `,'',true,390);
    assert.deepEqual(r.errors,[],kind);
    assert.deepEqual(r.timer,[true,true,true],kind);
    assert.ok(!r.trace.some(e=>e.includes('playback')||e[0]==='context'),kind);
    const audio=r.trace.filter(e=>e[0]!=='type');
    if(kind==='ambient'||kind==='desktop'){
      assert.deepEqual(audio,[['create'],['src',true],['play',kind==='ambient'?'ambient':'auto']],kind);
    }else assert.deepEqual(audio,[],kind);
    if(kind==='ambient')assert.ok(r.hidden.every(e=>e[0]==='pause'),kind);
  }
});

test('iOS home-screen launch quietly settles a persisted expired hold', {skip}, async()=>{
  const st=oldState('ru',[]),now=Date.now(),ex='mk-front-plank';
  st.active={id:'restore-expired-hold',dayIdx:0,dayName:'A',start:now-40000,items:[
    {exId:ex,ns:2,min:20,max:20,sec:1,rest:30,sets:[{w:0,r:20,done:false},{w:0,r:20,done:false}]}]};
  st.exHold={key:'m:0:'+ex,src:'m',i:0,dur:20,endAt:now-1000,paused:false,left:20,done:false};
  const r=await inChrome(st,'ru',{beforeScripts:audioProbe('ambient')},`
    await until(()=>!S.exHold);
    R.state=[S.active.id,S.active.items[0].sets[0].done,S.exHold===null,document.body.textContent.includes('Время вышло')];
    R.trace=audioTrace.slice();
  `,'',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.state,['restore-expired-hold',false,true,true]);
  assert.deepEqual(r.trace,[['type','ambient']]);
});

test('iOS exercise timer: overdue resume is quiet even when logging starts rest, but foreground completion still cues', {skip}, async()=>{
  for(const mode of ['visibility','pageshow','foreground']){
    const st=oldState('ru',[]),now=Date.now(),ex='mk-front-plank';
    st.active={id:'open-hold',dayIdx:0,dayName:'A',start:now-1000,items:[
      {exId:ex,ns:2,min:20,max:20,sec:1,rest:30,sets:[{w:0,r:20,done:false},{w:0,r:20,done:false}]}]};
    const r=await inChrome(st,'ru',{beforeScripts:audioProbe('ambient')},`
      const q=s=>document.querySelector(s);
      q('[data-exo="m,0"] h3').click();q('#exhold').click();
      R.begin=[S.exHold.dur,audioTrace.some(e=>e[0]==='play'&&e[1]==='ambient')];
      audioTrace.length=0;
      const mode=${JSON.stringify(mode)};
      if(mode==='visibility'){
        Object.defineProperty(document,'hidden',{value:true,configurable:true});
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document,'hidden',{value:false,configurable:true});
      }
      S.exHold.endAt=Date.now()-1000;taEndAt=0;
      if(mode==='visibility')document.dispatchEvent(new Event('visibilitychange'));
      else if(mode==='pageshow')window.dispatchEvent(new Event('pageshow'));
      else exHoldTick();
      const w=S.active,local=JSON.parse(localStorage.getItem('gym'));
      R.after=[w.id,w.items[0].sets[0].done,w.items[0].sets[0].r,w.items[0].sets[1].done,
        local.exHold===null,!!local.tEnd,document.body.textContent.includes('Время вышло')];
      R.trace=audioTrace.slice();
    `,'',true,390);
    assert.deepEqual(r.errors,[],mode);
    assert.deepEqual(r.begin,[20,true],mode);
    assert.deepEqual(r.after,['open-hold',true,20,false,true,true,true],mode);
    if(mode==='foreground')assert.ok(r.trace.some(e=>e[0]==='play'&&e[1]==='ambient'),mode);
    else assert.ok(!r.trace.some(e=>['create','src','play','context'].includes(e[0])),mode);
  }
});


test('tf2 headless web: Today shows the plan check; Start opens the modal; «Заменить и начать» starts a safe workout; history kept', { skip }, async () => {
  const st = oldState('ru', ['k']);
  const r = await inChrome(st, 'ru', {}, `
    if(typeof go==='function')go('today');await wait(80);
    R.card=!!document.getElementById('lgplan');R.cardText=(document.getElementById('lgplan')||{}).textContent||'';
    const di=S.program.findIndex(d=>lgAuditDay(d));R.di=di;today(di);await wait(60);
    const st=document.getElementById('start');R.startBtn=!!st;st&&st.click();await wait(60);
    R.modal=!!document.querySelector('#modal:not(.hidden) #lgstart');R.activeBefore=!!S.active;
    document.getElementById('lgsfix').click();await wait(80);
    R.active=!!S.active;R.safe=S.active.items.every(i=>blockLimOk(i.exId,{lim:['k']}));
    const saved=JSON.parse(localStorage.getItem('gym'));R.hist=JSON.stringify(saved.workouts);R.pg=JSON.stringify(saved.pg);R.warn=(saved.program[di].limWarn||[]).length;`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.card, true); assert.match(r.cardText, /Проверка ограничений/);
  assert.equal(r.startBtn, true); assert.equal(r.modal, true); assert.equal(r.activeBefore, false);
  assert.equal(r.active, true); assert.equal(r.safe, true); assert.ok(r.warn > 0);
  assert.equal(r.hist, JSON.stringify(st.workouts)); assert.equal(r.pg, JSON.stringify(st.pg));
});

test('tf2 headless web: open workout with a risky exercise → card with consent buttons; swap list greys out risky alternatives', { skip }, async () => {
  const st = oldState('ru', ['p']);
  st.active = { id: 'a1', start: Date.now() - 60e3, dayIdx: 0, dayName: 'x', notes: '', items: [{ exId: 'ohp', ns: 3, min: 6, max: 8, rest: 120, sets: [{ w: '', r: 8, done: false }, { w: '', r: 8, done: false }] }, { exId: 'lat', ns: 3, min: 8, max: 12, rest: 90, sets: [{ w: '', r: 12, done: false }] }] };
  const r = await inChrome(st, 'ru', {}, `
    if(typeof go==='function')go('today');await wait(100);
    R.card=!!document.getElementById('lgaw');const b=document.querySelector('[data-lgaw="0"],[data-lgar="0"]');R.btn=!!b;b&&b.click();await wait(80);
    R.first=S.active.items[0].exId;R.safe=blockLimOk(R.first,{lim:['p']});R.cardAfter=!!document.getElementById('lgaw');
    swapModal('bp',S.prof,()=>{});await wait(30);const m=document.getElementById('modal');
    R.disabled=m.querySelectorAll('.lgrisky button[disabled]').length;R.tapRisky=[...m.querySelectorAll('[data-p]')].map(x=>x.dataset.p).filter(x=>!blockLimOk(x,{lim:['p']}));`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.card, true); assert.equal(r.btn, true);
  assert.notEqual(r.first, 'ohp'); assert.equal(r.safe, true); assert.equal(r.cardAfter, false);
  assert.ok(r.disabled > 0); assert.deepEqual(r.tapRisky, []);
});

test('tf2 headless web: LV — the plan check card is translated (no Cyrillic)', { skip }, async () => {
  const r = await inChrome(oldState('lv', ['k']), 'lv', {}, `
    if(typeof go==='function')go('today');await wait(300);const c=document.getElementById('lgplan');R.card=!!c;R.text=c?c.textContent:'';`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.card, true);
  assert.match(r.text, /Ierobežojumu pārbaude/);
  assert.doesNotMatch(r.text.replace(/\s+/g, ' '), /[А-Яа-яЁё]/, r.text);
});

test('tf2 headless web: pilot variant chooser — asked 6 days → B with 4×/нед; tap A → 6×/нед; tap B → 4×/нед', { skip }, async () => {
  const st = { lang: 'ru', weightAsked: 1, obDone: 1, workouts: [], custom: [], templates: [], body: [], pg: {} };
  const r = await inChrome(st, 'ru', { gc_pilot: '1' }, `
    preview({name:'P',desc:'',a:{goal:'loss',level:'nov',days:6,place:'g',sex:'m',lim:[],prio:[],len:75}},'catalog');
    const tags=()=>[...document.querySelectorAll('#app .badge')].map(x=>x.textContent).join('|');
    await until(()=>document.querySelectorAll('[data-bv]').length===2&&/×\\/нед/.test(tags()));
    R.t1=tags();R.bv=[...document.querySelectorAll('[data-bv]')].map(x=>x.dataset.bv);
    document.querySelector('[data-bv="loss_nov_6_g_b36_va"]').click();await until(()=>PV.gen.blockId==='loss_nov_6_g_b36_va'&&/6×\\/нед/.test(tags()));R.t2=tags();R.id2=PV.gen.blockId;
    document.querySelector('[data-bv="loss_nov_4_g_b36_vb"]').click();await until(()=>PV.gen.blockId==='loss_nov_4_g_b36_vb'&&/4×\\/нед/.test(tags()));R.t3=tags();R.id3=PV.gen.blockId;
    document.getElementById('pstart').click();await until(()=>S.block&&S.block.id==='loss_nov_4_g_b36_vb');R.days=[S.days,S.prof.days,S.prof.daysAsked,S.block&&S.block.id];`);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.bv, ['loss_nov_4_g_b36_vb', 'loss_nov_6_g_b36_va']);
  assert.match(r.t1, /4×\/нед/); assert.match(r.t2, /6×\/нед/); assert.match(r.t3, /4×\/нед/);
  assert.equal(r.id2, 'loss_nov_6_g_b36_va'); assert.equal(r.id3, 'loss_nov_4_g_b36_vb');
  assert.deepEqual(r.days, [4, 4, 6, 'loss_nov_4_g_b36_vb']);
});

test('Questionnaire: actual Profile menu, catalog and legacy route share one form; preview/apply and Data remain separate', {skip}, async () => {
  const r=await inChrome(oldState('ru',['k']),'ru',{},`
    const click=s=>{const e=document.querySelector(s);if(!e)throw Error('Missing '+s);e.click();};
    const history=JSON.stringify(S.workouts), before=JSON.stringify(S.program);
    click('nav [data-v="more"]'); click('[data-pf="quiz"]');
    R.profile=view;R.heading=document.querySelector('#title').textContent;
    R.fields=['goal','sex','level','days','place','lim'].filter(k=>document.querySelector('#qf-'+k));
    const pick=(key,value)=>{const e=document.querySelector('#qf-'+key);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}));};
    R.optional=!!document.querySelector('#bwkg')&&!!document.querySelector('#agey');
    R.height=!!document.querySelector('#hgt');
    pick('place','b');pick('bar','1');
    pick('goal','fit');pick('sex','f');
    const edit=(id,v)=>{const e=document.querySelector(id);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));return e.value;};
    R.valid=[edit('#bwkg','77.3'),edit('#agey','42')];
    R.invalid=edit('#bwkg','900');
    R.saved=JSON.parse(localStorage.getItem('gym'));
    click('#qgo');R.preview=view;R.previewProfile=PV.pr.a;
    R.beforeApply=JSON.stringify(S.program)===before&&S.next===0&&!S.active;
    click('#pback'); R.previewBack=[view,Q.place,Q.bar,Q.sex,document.querySelector('#bwkg').value];
    click('#qback');R.profileBack=view;
    click('[data-pf="data"]');R.data=[!!document.querySelector('#privdata'),!!document.querySelector('#wipe'),!!document.querySelector('#bwkg')];
    click('#pfback');click('[data-pf="train"]');R.train=[!!document.querySelector('#snd'),!!document.querySelector('#ro'),!!document.querySelector('#agey')];
    click('#pfback');click('[data-pf="prog"]');R.old=!!document.querySelector('#obre');
    click('#pchg');click('#toq');R.catalog=[view,QBack];click('#qcat');R.catalogBack=view;
    obStart('today');R.legacy=[view,QBack];click('#qback');R.legacyBack=view;
    click('nav [data-v="more"]');click('[data-pf="quiz"]');pick('goal','fit');click('#qgo');
    window.confirm=()=>false; click('#pstart'); R.cancelApply=JSON.stringify(S.program)===before;
    window.confirm=()=>true; click('#pstart'); R.applied=[view,S.goal,S.obDone,S.limSeen];
    R.history=JSON.stringify(S.workouts)===history; R.consent=S.consentHealth||null;
    R.appliedProfile=S.prof;
  `, '', true);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.profile,'quiz');
  assert.equal(r.heading,'Анкета');
  assert.deepEqual(r.fields,['goal','sex','level','days','place','lim']);
  assert.equal(r.optional,true);
  assert.equal(r.height,false);
  assert.deepEqual(r.valid,['77.3','42']);
  assert.equal(r.invalid,'77.3');
  assert.equal(r.saved.weightKg,77.3);
  assert.equal(r.saved.age,42);
  assert.equal(r.saved.prof.weightKg,undefined);
  assert.equal(r.saved.prof.age,undefined);
  assert.equal(r.preview,'preview');
  assert.equal(r.previewProfile.weightKg,undefined);
  assert.equal(r.previewProfile.age,undefined);
  assert.equal(r.beforeApply,true);
  assert.deepEqual(r.previewBack,['quiz','b','1','f','77.3']);
  assert.equal(r.profileBack,'more');
  assert.deepEqual(r.data,[true,true,false]);
  assert.deepEqual(r.train,[true,true,false]);
  assert.equal(r.old,false);
  assert.deepEqual(r.catalog,['quiz','catalog']);
  assert.equal(r.catalogBack,'catalog');
  assert.deepEqual(r.legacy,['quiz','today']);
  assert.equal(r.legacyBack,'today');
  assert.equal(r.cancelApply,true);
  assert.deepEqual(r.applied,['today','fit',1,1]);
  assert.equal(r.history,true);
  assert.equal(r.consent,null);
  assert.equal(r.appliedProfile.weightKg,undefined);
  assert.equal(r.appliedProfile.age,undefined);
});

test('Questionnaire: active workout blocks both apply routes; its history is kept when a program is applied after finishing', {skip}, async()=>{
  const st=oldState('ru',[]);
  st.weightAsked=0;
  st.next=2;
  st.active={id:'active-q',start:Date.now()-1000,dayIdx:0,dayName:'Тест',notes:'',items:[
    {exId:'bp',ns:1,min:6,max:8,rest:60,sets:[{w:12,r:8,done:true}]}]};
  const r=await inChrome(st,'ru',{},`
    const click=s=>{const e=document.querySelector(s);if(!e)throw Error('Missing '+s);e.click()};
    await until(()=>document.querySelector('#hquestionnaire'));
    R.localEditors=!!document.querySelector('#hkg,#hage');
    const old=JSON.stringify(S.active.items);
    const plan=()=>JSON.stringify([S.program,S.prof,S.goal,S.progName,S.next,S.block]);
    const before=plan();
    let prompts=0; window.confirm=()=>{prompts++;return true};
    click('#hquestionnaire');R.question=[view,QBack,document.activeElement.id];
    click('#qgo');click('#pstart');R.blocked=[view,S.active.id,plan()===before,prompts];
    click('#pback');click('#qback');R.return=[view,S.active.id,JSON.stringify(S.active.items)===old,!!document.querySelector('#fin')];

    click('nav [data-v="more"]');click('[data-pf="quiz"]');click('#qcat');click('[data-c="starter-fit_nov_3_g_b36"]');
    R.catalogPreview=[view,PV.back];click('#pstart');
    R.catalogBlocked=[view,S.active.id,plan()===before,prompts,JSON.stringify(S.active.items)===old];
    if(view==='preview'){click('#pback');click('nav [data-v="today"]')}
    click('#fin');
    if(document.querySelector('#modal:not(.hidden) #sumok'))click('#sumok');
    R.finished=[!S.active,S.workouts.some(w=>w.id==='active-q')];

    click('nav [data-v="more"]');click('[data-pf="quiz"]');click('#qcat');click('[data-c="starter-fit_nov_3_g_b36"]');click('#pstart');
    R.applied=[view,S.progName===CATALOG[0].name,S.next,plan()!==before,prompts,S.workouts.some(w=>w.id==='active-q')];
  `, '', true);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.localEditors,false);
  assert.deepEqual(r.question,['quiz','today','bwkg']);
  assert.deepEqual(r.blocked,['preview','active-q',true,0]);
  assert.deepEqual(r.return,['today','active-q',true,true]);
  assert.deepEqual(r.catalogPreview,['preview','catalog']);
  assert.deepEqual(r.catalogBlocked,['preview','active-q',true,0,true]);
  assert.deepEqual(r.finished,[true,true]);
  assert.deepEqual(r.applied,['today',true,0,true,1,true]);
});

test('Questionnaire: ready program does not confirm new limitations during a workout', {skip}, async()=>{
  const st=oldState('ru',['k']);
  st.active={id:'active-q',start:Date.now()-1000,dayIdx:0,dayName:'Тест',notes:'',items:[
    {exId:'bp',ns:1,min:6,max:8,rest:60,sets:[{w:12,r:8,done:false}]}]};
  const r=await inChrome(st,'ru',{},`
    window.mzSignedIn=()=>true; delete S.limSeen;
    const click=s=>{const e=document.querySelector(s);if(!e)throw Error('Missing '+s);e.click()};
    click('nav [data-v="more"]');click('[data-pf="quiz"]');click('#qcat');click('[data-c="starter-fit_nov_3_g_b36"]');
    R.attempt=[view,S.active.id,S.prof.lim,!!S.limSeen,!!document.querySelector('#modal:not(.hidden) #limok')];
  `, '', true);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.attempt,['catalog','active-q',['k'],false,false]);
});

test('Questionnaire: all filters fit at 320–390 px in RU/LV/EN and retain answers on preview/back', {skip}, async()=>{
  const locales=[
    ['ru','Анкета','Фильтры программы','Вес и возраст (необязательно)','Готовые программы','Сила и контроль тела','Тренажёрный зал','Ягодицы и ноги','Спина · Колени','Не выбрано'],
    ['lv','Anketa','Programmas filtri','Svars un vecums (nav obligāti)','Gatavās programmas','Spēks un ķermeņa kontrole','Trenažieru zāle','Sēžas muskuļi un kājas','Mugura · Ceļi','Nav izvēlēts'],
    ['en','Questionnaire','Program filters','Weight and age (optional)','Ready-made programs','Strength & Body Control','Gym','Glutes and legs','Back · Knees','None selected'],
  ];
  for(const [lang,heading,title,optional,back,homeStrength,gym,glutes,limits,empty] of locales)for(const width of [320,390]){
    const st={lang,workouts:[],custom:[],templates:[],body:[],pg:{}};
    const r=await inChrome(st,lang,{},`
      const qs=s=>document.querySelector(s), fields=['goal','place','level','days','sex','acc'];
      const click=s=>{const e=qs(s);if(!e)throw Error('Missing '+s);e.click()};
      const values=()=>fields.map(k=>qs('#qf-'+k).value);
      const change=(key,value)=>{const e=qs('#qf-'+key);e.focus();e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
      const selected=k=>qs('#qf-'+k).selectedOptions[0].textContent;
      const layout=()=>{
        const root=document.documentElement, card=qs('.qfilters'), box=card.getBoundingClientRect();
        const controls=[...card.querySelectorAll('select,input[type=number]')], c=document.createElement('canvas').getContext('2d');
        const clipped=controls.filter(e=>e.tagName==='SELECT').flatMap(e=>{
          const css=getComputedStyle(e);c.font=css.font;
          const available=e.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
          return [...e.options].filter(o=>c.measureText(o.textContent).width+2>available).map(o=>[e.id,o.textContent,available]);
        });
        return {width:root.clientWidth,scroll:root.scrollWidth,height:Math.round(box.height),clipped,
          labels:controls.every(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>=44&&r.left>=0&&r.right<=root.clientWidth&&e.labels.length===1&&!!e.labels[0].querySelector('span').textContent.trim()}),
          contained:[...document.querySelectorAll('#app select,#app input,#app details,#qlen')].every(e=>card.contains(e))};
      };
      await until(()=>qs('#toq'));click('#toq');
      await until(()=>qs('#title').textContent===${JSON.stringify(heading)});
      R.heading=qs('#title').textContent;R.filters=qs('#qfilters-title').textContent;R.optional=qs('#qf-optional').textContent;
      R.gym=selected('place');R.before=values();R.gymLayout=layout();R.gymBar=!!qs('#qf-bar');R.empty=qs('#qfs-lim').textContent;
      R.duration=[Q.lenLabel,qs('#qlen span').textContent];
      change('goal','str');change('place','b');change('level','adv');change('days','2');change('sex','f');change('bar','1');change('acc','glutes');
      await until(()=>selected('goal')===${JSON.stringify(homeStrength)}&&selected('acc')===${JSON.stringify(glutes)});
      R.homeStrength=selected('goal');R.glutes=selected('acc');R.focus=document.activeElement.id;
      R.homeLayout=layout();R.growth=!!qs('#qgrowth');R.homeHint=!!qs('#qhome');
      click('#qf-lim summary');
      R.open=qs('#qf-lim').open;
      const checks=[...qs('#qf-lim').querySelectorAll('input')];
      R.multiAccessible=checks.every(e=>e.type==='checkbox'&&e.labels.length===1&&e.labels[0].getBoundingClientRect().height>=44);
      click('#qf-lim label[for="qf-lim-0"]');click('#qf-lim label[for="qf-lim-1"]');click('#qf-lim label[for="qf-lim-2"]');click('#qf-lim label[for="qf-lim-2"]');
      change('place','g');R.toggle=[!!qs('#qf-bar'),qs('#qf-lim').open];change('place','b');R.restoredBar=qs('#qf-bar').value;
      await until(()=>qs('#qfs-lim').textContent===${JSON.stringify(limits)});
      R.limits=qs('#qfs-lim').textContent;R.openLayout=layout();R.homeDuration=[Q.lenLabel,qs('#qlen span').textContent];
      const edit=(id,value)=>{const e=qs(id);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
      edit('#bwkg','71.3');edit('#agey','35');click('#qgo');
      R.preview=[view,PV.pr.a.goal,PV.pr.a.place,PV.pr.a.level,PV.pr.a.days,PV.pr.a.bar,PV.pr.a.sex,PV.pr.a.acc,PV.pr.a.lim,PV.pr.a.weightKg,PV.pr.a.age];
      click('#pback');R.afterBack=[view,...values(),qs('#qf-bar').value,...[...qs('#qf-lim').querySelectorAll('input')].map(el=>el.checked),qs('#bwkg').value,qs('#agey').value];
      await until(()=>qs('#qfs-lim').textContent===${JSON.stringify(limits)});
      R.backLimits=qs('#qfs-lim').textContent;
      await until(()=>qs('#qcat').textContent.trim()===${JSON.stringify(back)});
      R.back=qs('#qcat').textContent.trim();click('#qcat');R.view=view;R.program=!!S.program;
      S.prof={...S.prof,lim:['s','k']};click('#toq');R.fromSaved=qs('#qfs-lim').textContent;
    `,'',true,width);
    const context=lang+' '+width+'px';
    assert.deepEqual(r.errors,[],context);
    assert.equal(r.heading,heading,context);assert.equal(r.filters,title,context);assert.equal(r.optional,optional,context);
    assert.equal(r.gym,gym,context);assert.equal(r.empty,empty,context);
    assert.deepEqual(r.before,['mass','g','mid','3','m','none'],context);assert.equal(r.gymBar,false,context);
    for(const actual of [r.gymLayout,r.homeLayout,r.openLayout]){
      assert.equal(actual.width,width,context);assert.equal(actual.scroll,width,context);
      assert.deepEqual(actual.clipped,[],context);assert.equal(actual.labels,true,context);assert.equal(actual.contained,true,context);
    }
    assert.ok(r.gymLayout.height<740,context+' collapsed card '+r.gymLayout.height);
    assert.equal(r.homeStrength,homeStrength,context);assert.equal(r.glutes,glutes,context);
    assert.equal(r.focus,'qf-acc',context);assert.equal(r.growth,true,context);assert.equal(r.homeHint,true,context);
    assert.equal(r.open,true,context);assert.equal(r.multiAccessible,true,context);
    assert.deepEqual(r.toggle,[false,true],context);assert.equal(r.restoredBar,'1',context);
    assert.equal(r.limits,limits,context);assert.equal(r.backLimits,limits,context);assert.equal(r.fromSaved,limits,context);
    assert.notEqual(r.duration[0],r.homeDuration[0],context);
    for(const [,shown] of [r.duration,r.homeDuration]){
      assert.match(shown,/\d+.*\(/,context);
      if(lang!=='ru')assert.doesNotMatch(shown,/[А-Яа-яЁё]/,context);
    }
    assert.deepEqual(r.preview,['preview','str','b','adv',2,'1','f','glutes',['s','k'],null,null],context);
    assert.deepEqual(r.afterBack,['quiz','str','b','adv','2','f','glutes','1',true,true,false,'71.3','35'],context);
    assert.equal(r.back,back,context);assert.equal(r.view,'catalog',context);assert.equal(r.program,false,context);
  }
});

test('Questionnaire: legacy duration and multiple priority muscles remain in the same filter block', {skip}, async()=>{
  for(const [lang,summary] of [['ru','Грудь · Спина'],['lv','Krūtis · Mugura'],['en','Chest · Back']]){
    const st={lang,workouts:[],custom:[],templates:[],body:[],pg:{}};
    const r=await inChrome(st,lang,{},`
      const qs=s=>document.querySelector(s);
      await until(()=>qs('#toq'));qs('#toq').click();
      const change=(k,v)=>{const e=qs('#qf-'+k);e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}))};
      change('goal','str');
      R.duration=[...qs('#qf-len').options].map(e=>+e.value);
      change('len','45');
      qs('#qf-prio summary').click();
      qs('#qf-prio label[for="qf-prio-0"]').click();
      qs('#qf-prio label[for="qf-prio-1"]').click();
      R.filters=['#qf-len','#qf-prio','#qf-lim','#qlenoff'].map(s=>qs('.qfilters').contains(qs(s)));
      R.summary=qs('#qfs-prio').textContent;R.open=qs('#qf-prio').open;
      qs('#qgo').click();R.preview=[view,PV.pr.a.len,PV.pr.a.prio];
      qs('#pback').click();R.after=[view,qs('#qf-len').value,qs('#qfs-prio').textContent];
      qs('#qcat').click();S.prof={...S.prof,prio:['Грудь','Спина']};qs('#toq').click();R.fromSaved=qs('#qfs-prio').textContent;
    `,'?blocks=0',true,320);
    assert.deepEqual(r.errors,[]);
    assert.deepEqual(r.duration,[45,60,75,90]);
    assert.deepEqual(r.filters,[true,true,true,true]);
    assert.equal(r.summary,summary,lang);assert.equal(r.open,true,lang);
    assert.deepEqual(r.preview,['preview',45,['Грудь','Спина']]);
    assert.deepEqual(r.after,['quiz','45',summary],lang);
    assert.equal(r.fromSaved,summary,lang);
  }
});

test('Ready programs: questionnaire action, labeled filters and all named rows at equal mobile size in RU/LV/EN', {skip}, async()=>{
  const locales=[
    ['ru','Готовые программы','Подобрать программу','Фильтры программы','Сбросить фильтры','По этим фильтрам программы не найдены.'],
    ['lv','Gatavās programmas','Izvēlēties programmu','Programmas filtri','Atiestatīt filtrus','Atlasītajiem filtriem neatbilst neviena programma.'],
    ['en','Ready-made programs','Build program','Program filters','Reset filters','No programs match these filters.'],
  ];
  for(const [lang,ready,build,title,reset,empty] of locales)for(const width of [320,390]){
    const st={lang,workouts:[],custom:[],templates:[],body:[],pg:{}};
    const r=await inChrome(st,lang,{},`
      const qs=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
      const click=s=>{const e=qs(s);if(!e)throw Error('Missing '+s);e.click()};
      const box=e=>{const b=e.getBoundingClientRect();return [b.width,b.height]};
      const size=()=>[innerWidth,document.documentElement.clientWidth,document.documentElement.scrollWidth];
      const ids=()=>all('[data-c]').map(e=>e.dataset.c);
      const plan=()=>JSON.stringify([S.program,S.prof,S.goal,S.workouts,S.active]);
      const initial=plan();
      await until(()=>qs('#toq'));click('#toq');
      await until(()=>qs('#qcat').textContent===${JSON.stringify(ready)});
      R.q=[size(),box(qs('#qgo')),box(qs('#qcat')),qs('#qgo').textContent,qs('#qcat').textContent];
      const readyButton=qs('#qcat'), filters=qs('.qfilters'), buildButton=qs('#qgo');
      const follows=(a,b)=>!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
      const [readyRect,filterRect,buildRect]=[readyButton,filters,buildButton].map(el=>el.getBoundingClientRect());
      R.unique=!qs('#tocat,#qback')&&all('#qcat').length===1;
      R.qOrder=[
        document.getElementById('app').firstElementChild===readyButton,
        follows(readyButton,filters)&&follows(filters,buildButton),
        readyRect.bottom<=filterRect.top&&filterRect.bottom<=buildRect.top,
        readyRect.top>=0&&readyRect.bottom<=innerHeight,
      ];
      click('#qcat');await until(()=>qs('#title').textContent===${JSON.stringify(ready)});
      const names=all('[data-c]');
      R.cat=[view,size(),qs('#title').textContent,qs('#catalog-filters-title').textContent,qs('#cf-reset').textContent];
      R.starters=ids();
      R.sections=all('#cf-results section').map(e=>[e.querySelector('h2').textContent,e.querySelectorAll('[data-c]').length]);
      R.meta=all('.catalog-starter-meta').map(e=>e.textContent);
      R.objectives=all('.catalog-starter-goal').map(e=>e.textContent);
      R.desc=all('.catalog-starter-desc').map(e=>e.textContent);
      R.kit=all('.catalog-starter-kit').map(e=>e.textContent);
      R.options=all('[data-cfilter]').map(e=>[e.dataset.cfilter,e.labels.length,e.labels[0].textContent.trim(),e.getBoundingClientRect().height]);
      R.filterOrder=qs('.catalog-filters').compareDocumentPosition(names[0])&Node.DOCUMENT_POSITION_FOLLOWING;
      R.sizes=[...new Set(names.map(b=>JSON.stringify(box(b))))].map(x=>JSON.parse(x));
      R.clipped=names.map(b=>[b,b.getBoundingClientRect(),b.firstChild.getBoundingClientRect()]).filter(([b,z,t])=>t.top<z.top||t.bottom>z.bottom||t.left<z.left||t.right>z.right).map(([b])=>b.dataset.c);
      R.accessible=names.every(e=>e.tagName==='BUTTON'&&e.textContent.trim()&&document.getElementById(e.getAttribute('aria-describedby')).textContent.trim());
      R.locales=[qs('#cf-count').textContent,...all('[data-cfilter] option,[data-cfilter] + label,[data-c]').map(e=>e.textContent)].join(' ');
      for(const [key,value] of [['goal','str'],['place','b'],['level','adv'],['days','2']]){
        const e=qs('#cf-'+key);e.focus();e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}));
      }
      R.focus=document.activeElement.id;
      await until(()=>qs('#cf-results').textContent.trim()===${JSON.stringify(empty)});
      R.empty=[qs('#cf-results').textContent.trim(),ids().length,!!qs('#cf-reset')];
      R.allLink=qs('#cf-all').textContent;click('#cf-all');
      const narrowed=ids();R.filtered=narrowed.map(id=>{const a=catalogFind(id).a;return [a.goal,catalogCardPlace({a}),a.level,a.days]});
      R.count=+qs('#cf-count').textContent.match(/\\d+$/)[0];const pick=qs('[data-c]'), picked=pick.dataset.c, label=pick.textContent;
      pick.click();R.preview=[view,PV.pr.id,picked,qs('#app h2').textContent,label,!!qs('#pstart'),!!qs('#catalog-preview-summary'),plan()===initial];
      click('#pback');R.back=[view,...all('[data-cfilter]').map(e=>e.value),JSON.stringify(ids())===JSON.stringify(narrowed)];
      click('#cf-reset');R.all=ids();
      R.fullSizes=[...new Set(all('[data-c]').map(b=>JSON.stringify(box(b))))].map(x=>JSON.parse(x));
      click('#cf-all');
      R.reset=[all('[data-cfilter]').every(e=>e.value===''),JSON.stringify(ids())===JSON.stringify(R.starters),plan()===initial];
    `,'',true,width);
    const where=lang+' '+width+'px';
    assert.deepEqual(r.errors,[],where);
    assert.deepEqual(r.q,[[width,width,width],[width-28,48],[width-28,48],build,ready],where);
    assert.equal(r.unique,true,where);
    assert.deepEqual(r.qOrder,[true,true,true,true],where);
    assert.deepEqual(r.cat,['catalog',[width,width,width],ready,title,reset],where);
    assert.deepEqual(r.sizes,[[width-28,48]],where);
    assert.deepEqual(r.clipped,[],where);
    assert.equal(r.accessible,true,where);
    assert.equal(r.starters.length,12,where);
    assert.ok(r.starters.every(x=>x.startsWith('starter-')),where);
    assert.deepEqual(r.sections.map(x=>x[1]),[6,6],where);
    assert.equal(r.desc.length,12,where);
    assert.equal(new Set(r.desc).size,12,where); // approved upper/lower description is shared
    assert.equal(r.meta.length,12,where);
    const [fit,mass,str,loss]={
      ru:['Общая форма','Масса','Сила','Похудение / рельеф'],
      lv:['Vispārējā forma','Masa','Spēks','Svara samazināšana / reljefs'],
      en:['General fitness','Muscle','Strength','Fat loss / definition'],
    }[lang];
    assert.deepEqual(r.objectives,[fit,mass,str,loss,fit,mass,fit,mass,str,loss,fit,mass],where);
    assert.equal(r.kit.length,12,where);
    assert.deepEqual(r.fullSizes,[[width-28,48]],where);
    assert.equal(r.all.length,124,where);
    assert.equal(new Set(r.all).size,124,where);
    assert.equal(r.filterOrder,4,where);
    assert.deepEqual(r.options.map(x=>x[0]),['goal','place','level','days'],where);
    assert.ok(r.options.every(([,n,label,h])=>n===1&&label&&h>=44),where);
    if(lang!=='ru')assert.doesNotMatch([r.locales,r.sections,r.desc,r.kit,r.meta,r.allLink].join(' '),/[А-Яа-яЁё]/,where);
    assert.equal(r.focus,'cf-days',where);
    assert.ok(r.filtered.length&&r.filtered.length<r.all.length,where);
    assert.equal(r.count,r.filtered.length,where);
    assert.ok(r.filtered.every(x=>JSON.stringify(x)===JSON.stringify(['str','b','adv',2])),where);
    assert.deepEqual(r.preview,['preview',r.preview[2],r.preview[2],r.preview[4],r.preview[4],true,true,true],where);
    assert.deepEqual(r.back,['catalog','str','b','adv','2',true],where);
    assert.deepEqual(r.reset,[true,true,true],where);
    assert.deepEqual(r.empty,[empty,0,true],where);
  }
});

test('Ready programs: objective palette is shared by gym and home, independent of all five theme accents', {skip}, async()=>{
  const palette={fit:'rgb(40, 106, 202)',mass:'rgb(130, 77, 202)',str:'rgb(173, 71, 62)',loss:'rgb(159, 95, 20)'};
  for(const theme of ['captain','studio','cobalt','copper','mono'])for(const width of [320,390]){
    const st={lang:'ru',workouts:[],custom:[],templates:[],body:[],pg:{}};
    const settings=theme==='captain'?{}:{gc_theme:theme};
    const r=await inChrome(st,'ru',settings,`
      const qs=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
      const box=e=>{const b=e.getBoundingClientRect();return [b.width,b.height]};
      const rgb=el=>{const css=getComputedStyle(el);return [css.backgroundColor,css.color]};
      const canvas=document.createElement('canvas').getContext('2d');
      const norm=s=>{
        canvas.fillStyle=s;
        const hex=canvas.fillStyle;
        return 'rgb('+[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).join(', ')+')';
      };
      const lum=s=>{
        const values=s.match(/\\d+/g).slice(0,3).map(n=>{
          const v=Number(n)/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
        });
        return values[0]*0.2126+values[1]*0.7152+values[2]*0.0722;
      };
      const contrast=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05)};
      const before=JSON.stringify([S.program,S.prof,S.block,S.workouts]);
      await until(()=>qs('#toq'));qs('#toq').click();
      const ready=qs('#qcat'),build=qs('#qgo'),root=document.documentElement,css=getComputedStyle(root);
      const token=s=>norm(css.getPropertyValue(s).trim());
      const panel=token('--card2'),back=rgb(document.body)[0];
      R.theme=root.dataset.theme;R.top=qs('#app').firstElementChild===ready;
      R.sizes=[innerWidth,box(ready),box(build)];R.ready=rgb(ready);R.build=rgb(build);
      R.accent=[token('--acc'),token('--on-acc')];R.panel=panel;
      R.textContrast=contrast(...R.ready);R.panelContrast=contrast(R.ready[0],back);
      ready.click();
      const rows=all('[data-c]');
      R.catalog=[view,qs('#title').textContent,!!qs('.catalog-filters'),rows.length];
      R.rows=rows.map(b=>{
        const [bg,fg]=rgb(b),info=qs('#'+b.getAttribute('aria-describedby')),label=info.querySelector('.catalog-starter-goal');
        return [b.dataset.starterGoal,b.closest('section').getAttribute('aria-labelledby'),
          bg,box(b),contrast(bg,fg),contrast(bg,back),label.textContent,
          contrast(rgb(label)[1],back)];
      });
      await new Promise(resume=>{window.__tf2ResumeAfterTab=resume;});
      delete window.__tf2ResumeAfterTab;
      const first=qs('[data-starter-goal]'),f=getComputedStyle(first);
      R.focus=[document.activeElement===first,first.matches(':focus-visible'),f.outlineStyle,f.outlineWidth,contrast(f.outlineColor,rgb(first)[0])];
      const filter=qs('#cf-goal');filter.value='str';filter.dispatchEvent(new Event('change'));
      const filtered=all('[data-c]');R.filtered=filtered.map(b=>[b.dataset.starterGoal,rgb(b)[0]]);
      filtered[0].click();R.preview=[view,PV.pr.a.goal,JSON.stringify([S.program,S.prof,S.block,S.workouts])===before];
      qs('#pback').click();qs('#cf-reset').click();qs('#cf-all').click();
      const full=all('[data-c]');
      R.ordinary=[full.length,full.every(b=>!b.hasAttribute('data-starter-goal')&&rgb(b)[0]===panel),
        rgb(qs('#cf-all'))[0]===panel,rgb(qs('#toq'))[0]===panel,!qs('.catalog-starter-goal')];
    `,'',true,width,tabToFirstStarter);
    const where=theme+' '+width+'px';
    assert.deepEqual(r.errors,[],where);
    assert.equal(r.theme,theme,where);
    assert.equal(r.top,true,where);
    assert.deepEqual(r.sizes,[width,[width-28,48],[width-28,48]],where);
    assert.deepEqual(r.ready,r.accent,where);
    assert.deepEqual(r.build,r.accent,where);
    assert.ok(r.textContrast>=4.5,where+' action label '+r.textContrast);
    assert.ok(r.panelContrast>=3,where+' action/background '+r.panelContrast);
    assert.deepEqual(r.catalog,['catalog','Готовые программы',true,12],where);
    for(const [goal,section,bg,size,text,surface,label,labelContrast] of r.rows){
      assert.equal(bg,palette[goal],where+' '+goal);
      assert.notEqual(bg,r.panel,where);
      assert.deepEqual(size,[width-28,48],where);
      assert.ok(text>=4.5&&surface>=3&&labelContrast>=4.5,where+' '+goal+' '+[text,surface,labelContrast]);
      assert.ok(label,where);
      assert.match(section,/^cf-group-[gb]$/,where);
    }
    for(const group of ['cf-group-g','cf-group-b'])
      assert.deepEqual([...new Set(r.rows.filter(x=>x[1]===group).map(x=>x[0]))],['fit','mass','str','loss'],where);
    const focusContext=where+' keyboard focus '+JSON.stringify(r.focus);
    assert.deepEqual(r.focus.slice(0,4),[true,true,'solid','2px'],focusContext);
    assert.ok(r.focus[4]>=3,focusContext);
    assert.deepEqual(r.filtered,[['str',palette.str],['str',palette.str]],where);
    assert.deepEqual(r.preview,['preview','str',true],where);
    assert.deepEqual(r.ordinary,[124,true,true,true,true],where);
    console.log(where+' min text/background',Math.min(...r.rows.map(x=>x[4])).toFixed(2),Math.min(...r.rows.map(x=>x[5])).toFixed(2));
  }
});

test('Featured shelf: all 12 real button previews use exact blocks even with the questionnaire pilot enabled', {skip}, async()=>{
  const st={lang:'ru',workouts:[],custom:[],templates:[],body:[],pg:{}};
  const r=await inChrome(st,'ru',{gc_pilot:'1'},`
    const qs=s=>document.querySelector(s);
    const click=s=>{const e=qs(s);if(!e)throw Error('Missing '+s);e.click()};
    const snapshot=()=>JSON.stringify([S.program,S.prof,S.block,S.workouts]);
    const before=snapshot();
    R.initial=[view,document.querySelectorAll('[data-c]').length,Boolean(qs('#catfirst'))];
    click('#toq');click('#qcat');
    const buttons=[...document.querySelectorAll('[data-c]')].map(b=>b.dataset.c);
    R.preview=[];
    for(const id of buttons){
      click('[data-c="'+id+'"]');
      R.preview.push([id,PV.gen.blockId,PV.gen.days.length,PV.pr.a.bar||null,
        document.querySelectorAll('.dayc').length,!!qs('#pstart'),snapshot()===before,
        qs('#app>.card').textContent.includes('Дома без турника'),qs('#app>.card').textContent.includes('Дом (без инвентаря)')]);
      click('#pback');
    }
    const id='starter-mass_nov_3_g_b36';
    click('[data-c="'+id+'"]');
    R.pilot=[blockIdForProfile(PV.pr.a),PV.gen.blockId];
    click('#pstart');
    const saved=JSON.parse(localStorage.getItem('gym'));
    R.apply=[view,saved.block.id,saved.program.length,saved.workouts.length,saved.progName];
  `,'',true,320);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.initial,['catalog',12,true]);
  assert.equal(r.preview.length,12);
  r.preview.forEach(([id,block,n,bar,days,start,unchanged,noBar,noEquipment],i)=>{
    assert.deepEqual([block,n,bar,days,start,unchanged,noBar,noEquipment],
      [id.slice('starter-'.length)+([1,5,6,7,8,9,10,11].includes(i)?'_s2':''),i===4||i===10?32:36,i>=6?'0':null,i===4||i===10?32:36,true,true,i>=6,false],id);
  });
  assert.deepEqual(r.pilot,['mass_nov_3_g_b36_v3','mass_nov_3_g_b36_s2']);
  assert.deepEqual(r.apply,['today','mass_nov_3_g_b36_s2',36,0,'Набор мышц для новичков']);
});
test('The 12 proposed ready picks open the same catalog preview and actual workout; no-bar plans never show a hanging exercise', {skip}, async()=>{
  // These are existing catalog selections for the proposed shelf profiles, not a newly published shelf.
  const picks=[
    'fit_nov_3_g_b36','mass_nov_3_g_b36','str_nov_3_g_b36','loss_nov_3_g_b36','fit_nov_2_g_b32','mass_mid_4_g_b36',
    'fit_nov_3_b_nobar_b36','mass_nov_3_b_nobar_b36','str_nov_3_b_nobar_b36','loss_nov_3_b_nobar_b36','fit_nov_2_b_nobar_b32','mass_mid_4_b_nobar_b36',
  ];
  for(const wanted of picks){
    const st=oldState('ru',[]);
    const r=await inChrome(st,'ru',{},`
      const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
      const bar=new Set(['w_scpull','dead-hang','scap-pullup','chin','pull','inv','hanging-knee-raise','mk-hanging-knee-raises','mk-parralel-bar-dips']);
      const ids=(m,w,c)=>m.map(x=>x.exId).concat(wuRows(w).map(x=>x.id),cdRows(c).map(x=>x.id));
      const old=JSON.stringify(S.workouts);
      go('catalog'); click('#cf-all');
      const card=catalogCards().find(c=>blockIdForProfile(c.a)===${JSON.stringify(wanted)});
      if(!card)throw Error('The proposed profile is absent from the existing catalog');
      const sel='[data-c="'+card.id+'"]';
      await until(()=>q(sel));click(sel);
      const plans=PV.gen.days;R.preview=[view,PV.gen.blockId,plans.length,plans[0].est,plans.some(d=>d.wu&&d.cd)];
      R.previewHanging=plans.flatMap(d=>ids(d.items,d.wu,d.cd)).filter(id=>bar.has(id));
      const shown=q('details[data-di="0"]');shown.open=true;
      const md=shown.querySelector('details.wud');if(md)md.open=true;
      R.previewNames=shown.innerText;
      click('#pstart');
      await until(()=>q('#start'));click('#start');
      const A=S.active;
      R.started=[S.block.id,A.blk,A.dayIdx,A.items.length,!!A.warm,!!A.cool];
      R.actualHanging=ids(A.items,A.warm.wu,A.cool.cd).filter(id=>bar.has(id));
      R.history=JSON.stringify(S.workouts)===old;
      R.workoutNames=q('#app').textContent;
    `,'',true);
    assert.deepEqual(r.errors,[],wanted);
    assert.equal(r.preview[0],'preview',wanted);
    assert.equal(r.preview[1],wanted,wanted);
    assert.ok(r.preview[2]>=32&&r.preview[3]>0&&r.preview[4],wanted);
    assert.deepEqual(r.started.slice(0,3),[wanted,wanted,0],wanted);
    assert.ok(r.started[3]>0&&r.started[4]&&r.started[5],wanted);
    assert.equal(r.history,true,wanted);
    if(wanted.includes('_b_nobar_')){
      assert.deepEqual(r.previewHanging,[],wanted);
      assert.deepEqual(r.actualHanging,[],wanted);
      for(const t of [r.previewNames,r.workoutNames])assert.doesNotMatch(t,/Вис на перекладине|Подтягивания лопатками/,wanted);
    }else{
      assert.ok(r.previewHanging.includes('dead-hang'),wanted+' gym retained');
    }
  }
});

test('Home questionnaire: new no-bar guidance and actual cooldown dose are localized; bar-enabled choice remains available', {skip}, async()=>{
  const locales=[
    ['ru','Для домашних тренировок могут понадобиться полотенце, рюкзак и устойчивая опора.','8–10 повторов на каждую сторону','Повороты грудного отдела на четвереньках','8–12 повторов без веса'],
    ['lv','Mājas treniņiem var noderēt dvielis, mugursoma un stabils balsts.','8–10 atkārtojumi katrai pusei','Krūšu daļas rotācija četrrāpus','8–12 atkārtojumi bez svara'],
    ['en','Home workouts may need a towel, a backpack and a stable support.','8–10 reps per side','Quadruped thoracic rotation','8–12 reps without weights']
  ];
  for(const [lang,note,dose,name,warmDose] of locales){
    const st={lang,workouts:[],custom:[],templates:[],body:[],pg:{}};
    const r=await inChrome(st,lang,{},`
      const q=s=>document.querySelector(s),click=s=>q(s).click();
      const choose=(id,val)=>{const e=q(id);e.value=val;e.dispatchEvent(new Event('change',{bubbles:true}))};
      await until(()=>q('#toq'));click('#toq');
      choose('#qf-place','b');choose('#qf-goal','mass');choose('#qf-days','4');
      await until(()=>q('#qhome').textContent===${JSON.stringify(note)});
      R.help=q('#qhome').textContent;
      click('#qgo');
      await until(()=>q('#app').textContent.includes(${JSON.stringify(dose)})&&q('#app').textContent.includes(${JSON.stringify(warmDose)}));
      R.card=[PV.gen.blockId,q('#app').textContent.includes(${JSON.stringify(dose)}),q('#app').textContent.includes(${JSON.stringify(name)}),q('#app').textContent.includes(${JSON.stringify(warmDose)})];
      click('#pback');choose('#qf-bar','1');click('#qgo');
      R.bar=[PV.gen.blockId,PV.gen.days.some(d=>d.cd.stretch.some(x=>x.id==='dead-hang')),PV.gen.days.some(d=>d.wu.mob.some(x=>x.id==='w_scpull'))];
    `,'',true,390);
    assert.deepEqual(r.errors,[],lang);
    assert.equal(r.help,note,lang);
    assert.deepEqual(r.card,['mass_mid_4_b_nobar_b36',true,true,true],lang);
    assert.deepEqual(r.bar,['mass_mid_4_b_bar_b36',true,true],lang);
  }
});

test('Featured shelf: no-jump option is reversible and applies only when explicitly chosen', {skip}, async()=>{
  const cases=[
    ['ru',320,'Без прыжков','fit_nov_3_b_nobar_b36',24,36],
    ['en',390,'No jumps','loss_nov_3_b_nobar_b36',36,36],
    ['lv',320,'Bez lēcieniem','fit_nov_2_b_nobar_b32',16,32],
  ];
  for(const [lang,width,label,blockId,main,warm] of cases){
    const st={lang,legalOk:1,obDone:1,weightAsked:1,workouts:[],custom:[],templates:[],body:[],pg:{}};
    const r=await inChrome(st,lang,{},`
      const qs=s=>document.querySelector(s);
      const click=s=>{const e=qs(s);if(!e)throw Error('Missing '+s);e.click()};
      const card=id=>'[data-c="starter-'+id+'"]', opt='#starter-no-jump';
      // Run the legacy shelf for the existing manual opt-in contract; the new default is tested separately.
      delete STARTER_SHELF_REVISIONS[${JSON.stringify(blockId)}];
      const count=(days)=>[days.flatMap(d=>d.items).filter(i=>starterLowImpactIsJump(i.exId)).length,
        days.filter(d=>d.wu&&d.wu.cardio&&starterLowImpactIsJump(d.wu.cardio.id)).length];
      const snapshot=()=>JSON.stringify([S.program,S.prof,S.block,S.workouts,S.consentHealth]);
      const before=snapshot();
      click('#toq');click('#qcat');
      click(card('mass_nov_3_b_nobar_b36'));R.absent=!qs(opt);click('#pback');
      click(card(${JSON.stringify(blockId)}));
      const start=JSON.stringify(PV.gen);
      const mins=PV.gen.days.map(d=>dayMin(d,PV.pr.a));
      R.default=[qs(opt).checked,count(PV.gen.days),snapshot()===before];
      await until(()=>qs(opt).labels[0].textContent.trim()===${JSON.stringify(label)});
      R.label=qs(opt).labels[0].textContent.trim();
      R.help=qs('#starter-no-jump-tip').textContent;
      click(opt);R.checked=[qs(opt).checked,document.activeElement.id,count(PV.gen.days),snapshot()===before,
        JSON.stringify(mins)===JSON.stringify(PV.gen.days.map(d=>dayMin(d,PV.pr.a)))];
      click(opt);R.off=[!qs(opt).checked,JSON.stringify(PV.gen)===start];
      click(opt);
      const ii=PV.gen.days[0].items.findIndex(i=>i.exId==='walk-brisk');
      if(ii>=0){click('.dayc>summary');click('[data-sw="0,'+ii+'"]');
        R.swap=!qs('[data-p="jump"],[data-p="jump-rope"]');click('#mc')}
      click('#pback');click(card(${JSON.stringify(blockId)}));
      R.back=[!qs(opt).checked,count(PV.gen.days),snapshot()===before];
      click(opt);const chosen=JSON.stringify(PV.gen.days);
      click('#pstart');const saved=JSON.parse(localStorage.getItem('gym'));
      R.applied=[view,saved.block.id,count(saved.program),JSON.stringify(saved.program)===chosen,
        !('noJump' in saved.prof),!('consentHealth' in saved),saved.workouts.length];
      click('#start');
      R.workout=[!!S.active,S.active&&count([{items:S.active.items,wu:S.active.warm.wu}])];
    `,'',true,width);
    assert.deepEqual(r.errors,[],lang);
    assert.equal(r.absent,true,lang);
    assert.deepEqual(r.default,[false,[main,warm],true],lang);
    assert.equal(r.label,label,lang);
    if(lang!=='ru')assert.doesNotMatch(r.help,/[А-Яа-яЁё]/,lang);
    assert.deepEqual(r.checked,[true,'starter-no-jump',[0,0],true,true],lang);
    assert.deepEqual(r.off,[true,true],lang);
    if(r.swap!=null)assert.equal(r.swap,true,lang);
    assert.deepEqual(r.back,[true,[main,warm],true],lang);
    assert.deepEqual(r.applied,['today',blockId,[0,0],true,true,true,0],lang);
    assert.deepEqual(r.workout,[true,[0,0]],lang);
  }
});

test('Featured Home equipment persists through reload and scopes preview and live replacement without changing gym options', {skip}, async()=>{
  const st=oldState('ru',[]);
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s);
    const click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    const openEx=(di,ii)=>{const e=q('[data-di="'+di+'"]');e.open=true;click('[data-sw="'+di+','+ii+'"]')};
    const opt=id=>q('#modal:not(.hidden) [data-p="'+id+'"]');
    const shut=()=>click('#mc');
    const pick=id=>click('#modal [data-p="'+id+'"]');
    const ids=()=>[...document.querySelectorAll('#modal:not(.hidden) [data-p]')].map(b=>b.dataset.p);
    const bad=()=>ids().filter(id=>['mk-parralel-bar-dips','pull','dead-hang','w_scpull','jump','jump-rope','bp','dbp','mk-treadmill-run'].includes(id));
    delete STARTER_SHELF_REVISIONS['loss_nov_3_b_nobar_b36'];
    const planId='loss_nov_3_b_nobar_b36',card='[data-c="starter-'+planId+'"]';
    const prePos=(id)=>{const di=PV.gen.days.findIndex(d=>d.items.some(i=>i.exId===id));return [di,PV.gen.days[di].items.findIndex(i=>i.exId===id)]};
    const route=()=>{click('nav [data-v="more"]');click('[data-pf="quiz"]');click('#qcat')};
    const saved=sessionStorage.getItem('shelfReload');
    if(!saved){
      eqSetActive('gym',{silent:true});R.history=JSON.stringify(S.workouts);
      const before=JSON.stringify([S.program,S.prof,S.block,S.eqActive]);
      route();click(card);
      R.kit=[];
      for(const ex of ['pu','mk-diamond-push-ups','bd']){
        openEx(...prePos(ex));
        R.kit.push([ex,bad(),!!opt(ex==='bd'?'mk-diamond-push-ups':'bd')]);
        if(ex==='pu')R.empty=q('#modal').textContent.includes('Нет подходящей замены');
        shut();
      }
      click('#starter-no-jump');openEx(...prePos('walk-brisk'));
      R.previewWalk=[bad(),ids().length];shut();
      R.preUnchanged=JSON.stringify([S.program,S.prof,S.block,S.eqActive])===before;
      click('#pstart');R.beforeReload=[S.block.starterMode,eqActiveId(),S.prof.place,S.prof.bar];
      sessionStorage.setItem('shelfReload',JSON.stringify(R));location.reload();await new Promise(()=>{});
    }else{
      Object.assign(R,JSON.parse(saved));
      R.onReload=[S.block.starterMode,eqActiveId(),S.prof.place,S.prof.bar];
      const row=(ls,id)=>ls.findIndex(it=>it.exId===id);
      const preWalk=row(S.program[0].items,'walk-brisk');
      click('#app button[data-i="0"]');
      click('[data-exo="m,'+preWalk+'"] h3,[data-exo="m,'+preWalk+'"] .grow');
      click('#exsw');R.upcoming=bad();shut();click('#exback');
      await until(()=>q('#start'));
      click('#start');R.onStart=[S.active.starterMode,S.active.eqProfile,...S.active.items.filter(i=>!blockLimAvail(starterSessionContext(S.active))(i.exId)).map(i=>i.exId)];
      const di=row(S.active.items,'mk-diamond-push-ups');click('[data-ws="'+di+'"]');R.liveSafe=[bad(),!!opt('bd')];pick('bd');
      const wi=row(S.active.items,'walk-brisk');click('[data-ws="'+wi+'"]');R.liveWalk=bad();shut();
      const pi=row(S.active.items,'pu');click('[data-exo="m,'+pi+'"] h3');click('#exsw');R.liveDetail=bad();shut();
      click('#exback'); await until(()=>q('#fin'));click('#fin');if(q('#modal:not(.hidden) #sumok'))click('#sumok');
      R.saved=[!S.active,!('starterMode' in S.workouts.at(-1)),JSON.stringify(S.workouts.slice(0,-1))===R.history,eqActiveId()];
      route();click(card);openEx(...prePos('jump'));R.defaultWalk=!!opt('walk-brisk');pick('walk-brisk');
      openEx(...prePos('walk-brisk'));R.defaultJump=!!opt('jump');shut();click('#pstart');R.defaultMode=S.block.starterMode;
      route();click('#cf-all');click('[data-c="c0"]');openEx(...prePos('mk-diamond-push-ups'));R.gymBar=!!opt('mk-parralel-bar-dips');shut();
      click('#pstart');R.other=[S.block.id,'starterMode' in S.block,eqActiveId()];
    }
  `,'',true,320);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.kit,[['pu',[],false],['mk-diamond-push-ups',[],true],['bd',[],true]]);
  assert.equal(r.empty,true);
  assert.deepEqual(r.previewWalk,[[],0]);
  assert.equal(r.preUnchanged,true);
  assert.deepEqual(r.beforeReload,[2,'gym','b','0']);
  assert.deepEqual(r.onReload,r.beforeReload);
  assert.deepEqual(r.upcoming,[]);
  assert.deepEqual(r.onStart,[2,'body']);
  assert.deepEqual(r.liveSafe,[[],true]);
  assert.deepEqual(r.liveWalk,[]);
  assert.deepEqual(r.liveDetail,[]);
  assert.deepEqual(r.saved,[true,true,true,'gym']);
  assert.equal(r.defaultWalk,true);
  assert.equal(r.defaultJump,true);
  assert.equal(r.defaultMode,1);
  assert.equal(r.gymBar,true);
  assert.deepEqual(r.other,['fit_nov_3_g_b36',false,'gym']);
});

test('Featured Home replacement still blocks clinician-flagged choices and a previous active session is not retagged', {skip},async()=>{
  const st=oldState('ru',['p']);
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    click('nav [data-v="more"]');click('[data-pf="quiz"]');click('#qcat');
    delete STARTER_SHELF_REVISIONS['loss_nov_3_b_nobar_b36'];
    click('[data-c="starter-loss_nov_3_b_nobar_b36"]');
    const i=PV.gen.days[0].items.findIndex(it=>it.exId==='mk-diamond-push-ups');
    q('[data-di="0"]').open=true;click('[data-sw="0,'+i+'"]');
    const modal=()=>q('#modal:not(.hidden)');
    const choices=()=>[!!modal().querySelector('[data-p="bd"]'),modal().querySelector('.lgrisky')?.textContent.includes('Обратные отжимания'),!!modal().querySelector('[data-p="mk-parralel-bar-dips"]')];
    R.preview=choices();click('#mc');click('#pstart');click('#start');
    const ai=S.active.items.findIndex(it=>it.exId==='mk-diamond-push-ups');
    click('[data-ws="'+ai+'"]');R.active=choices();click('#mc');
    const A=S.active;delete A.starterMode;const json=JSON.stringify(A);render();
    R.oldActive=[A===S.active,!S.active.starterMode,JSON.stringify(A)===json];
  `,'',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.preview,[false,true,false]);
  assert.deepEqual(r.active,r.preview);
  assert.deepEqual(r.oldActive,[true,true,true]);
});

test('active workout: warm-up, preparatory set and cooldown completion toggles stay on the right', { skip }, async () => {
  for(const [lang,width,modern] of [['ru',320,true],['lv',375,true],['en',390,true],['ru',320,false]]){
    const st=oldState(lang,[]);
    delete st.block;
    st.goal=st.prof.goal='mass';
    st.program=[{name:'Demo',items:[{exId:'rdl-db',sets:3,min:8,max:12,rest:90}],...(modern?{wu:{
      cardio:{id:'mk-rowing-machine-steady-state',min:3,note:''},
      mob:[{id:'mk-arm-circles-front-back',dose:'20 с'}],
      ramp:[{exId:'rdl-db',pct:50,reps:8},{exId:'rdl-db',pct:70,reps:4}],min:7,
    }}:{}),cd:{pl:'b',note:'Длинная подсказка без картинки',stretch:[{id:'mk-childs-pose',dose:'30 с'}]}}];
    const r=await inChrome(st,lang,{},`
      const q=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
      const json=x=>JSON.stringify(x), saved=()=>JSON.parse(localStorage.getItem('gym')).active;
      const unchanged=()=>json([S.program,S.workouts,S.pg]);
      const before=unchanged();
      q('[data-v="today"]').click();
      await until(()=>q('#app button[data-i="0"]'));q('#app button[data-i="0"]').click();
      R.preview=all('[data-wu],[data-cd],.wu-checkrow').length===0;
      await until(()=>q('#start'));q('#start').click();
      await until(()=>q('[data-wu]')&&q('[data-cd]')&&q('[data-done]'));
      const buttons=all('[data-wu],[data-cd]'), main=q('[data-done="0,0"]').getBoundingClientRect();
      R.width=innerWidth;R.legacy=!S.active.warm.t;R.count=buttons.length;
      R.togglesRight=buttons.every(b=>{
        const row=b.closest('.li'), text=row.querySelector('.grow').getBoundingClientRect();
        const rect=b.getBoundingClientRect(), tech=row.querySelector('[data-ti]');
        const photo=row.querySelector('.athumb'), dose=row.querySelector('.wu-dose');
        return row.lastElementChild===b&&Math.abs(rect.right-row.getBoundingClientRect().right)<1
          &&text.right<=rect.left&&(tech===null||tech.getBoundingClientRect().right<=rect.left)
          &&(dose===null||dose.getBoundingClientRect().right<=rect.left)
          &&(photo===null||photo.getBoundingClientRect().right<=text.left)
          &&rect.width===main.width&&rect.height===main.height&&rect.width>=44&&rect.height>=44
          &&b.getAttribute('aria-pressed')==='false'&&Boolean(b.getAttribute('aria-label'));
      });
      R.noHScroll=document.documentElement.scrollWidth===innerWidth;
      const warm=all('[data-wu]'), ramp=warm.at(-1), k=+ramp.dataset.wu;
      const cooldown=q('[data-cd="0"]'), cdLast=all('[data-cd]').at(-1);
      const rampRow=ramp.closest('.li'), poster=rampRow.querySelector('.athumb');
      R.ramp=!!poster&&rampRow.textContent.includes('70%');
      if(LANG==='ru'&&!R.legacy)R.sameAsScreenshot=rampRow.textContent.includes('Румынская тяга с гантелями');
      const setsBefore=json(S.active.items);
      ramp.click();cooldown.click();
      R.checked=[saved().warm.c[k],saved().cool.c[0],ramp.getAttribute('aria-pressed'),cooldown.getAttribute('aria-pressed'),ramp.classList.contains('ok'),rampRow.classList.contains('done'),ramp.isConnected,poster.isConnected,view];
      R.counter=[ramp.closest('details').querySelector('summary .mut').textContent,cooldown.closest('details').querySelector('summary .mut').textContent];
      ramp.click();cooldown.click();
      R.unchecked=[saved().warm.c[k],saved().cool.c[0],ramp.getAttribute('aria-pressed'),cooldown.getAttribute('aria-pressed'),ramp.classList.contains('ok'),rampRow.classList.contains('done')];
      warm.forEach(b=>b.click());all('[data-cd]').forEach(b=>b.click());
      R.completed=[!ramp.closest('details').open,!cdLast.closest('details').open,saved().warm.c.every(Boolean),saved().cool.c.every(Boolean)];
      R.unchanged=before===unchanged()&&setsBefore===json(S.active.items)&&view==='today';
      q('[data-done="0,0"]').click();R.mainStillMarks=saved().items[0].sets[0].done;
    `,'',true,width);
    const where=lang+' '+width+'px '+(modern?'template':'legacy');
    assert.deepEqual(r.errors,[],where);
    assert.equal(r.width,width,where);assert.equal(r.legacy,!modern,where);assert.ok(r.count>=6,where);
    assert.ok(r.preview&&r.togglesRight&&r.noHScroll&&r.ramp,where);
    if(lang==='ru'&&modern)assert.equal(r.sameAsScreenshot,true,where);
    assert.deepEqual(r.checked,[true,true,'true','true',true,true,true,true,'today'],where);
    assert.match(r.counter[0],/^1\//,where);assert.equal(r.counter[1],'1/2',where);
    assert.deepEqual(r.unchecked,[false,false,'false','false',false,false],where);
    assert.deepEqual(r.completed,[true,true,true,true],where);
    assert.ok(r.unchanged&&r.mainStillMarks,where);
  }
});

test('active workout: the existing completed warm-up mark uses the theme success green, including after reload', { skip }, async () => {
  for(const [lang,width,modern,label] of [['ru',320,true,'Готово'],['lv',390,true,'Gatavs'],['en',375,false,'Done']]){
    const st=oldState(lang,[]);
    delete st.block;
    st.goal=st.prof.goal='mass';
    st.program=[{name:'Demo',items:[{exId:'rdl-db',sets:3,min:8,max:12,rest:90}],...(modern?{wu:{
      cardio:{id:'mk-rowing-machine-steady-state',min:3,note:''},
      mob:['mk-arm-circles-front-back','mk-cat-camel','mk-hip-hinge-drill','mk-broomstick-pass-throughs','mk-band-row','bwsq'].map(id=>({id,dose:'20 с'})),
      ramp:[{exId:'rdl-db',pct:50,reps:8},{exId:'rdl-db',pct:70,reps:4}],min:7,
    }}:{}),cd:{pl:'b',note:'Ходьба',stretch:[]}}];
    const r=await inChrome(st,lang,{},`
      const q=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
      const warm=()=>q('[data-wu]').closest('details'), counter=()=>warm().querySelector('summary .mut');
      const mark=()=>warm().querySelector('summary .wu-complete-mark');
      const nums=s=>s.match(/\\d+/g).slice(0,3).map(Number);
      const lum=rgb=>nums(rgb).map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4)
        .reduce((s,x,i)=>s+x*[0.2126,0.7152,0.0722][i],0);
      const previous=sessionStorage.getItem('warmGreenReload');
      if(!previous){
        q('[data-v="today"]').click();
        await until(()=>q('#start'));q('#start').click();
        await until(()=>q('[data-wu]')&&q('[data-cd]'));
        const toggles=all('[data-wu]'), last=toggles.at(-1), n=toggles.length;
        R.initial=[warm().open,counter().textContent.trim(),mark()===null];
        toggles.slice(0,-1).forEach(b=>b.click());
        R.partial=[warm().open,counter().textContent.trim(),mark()===null];
        last.click();
        await wait(80);
        const nodes=warm().querySelectorAll('summary .wu-complete-mark');
        R.finished=[warm().open,counter().textContent.trim(),nodes.length,mark().getAttribute('aria-label'),mark().getAttribute('role'),n];
        R.themes=[];
        for(const theme of ['captain','studio','cobalt','copper','mono']){
          document.documentElement.dataset.theme=theme;
          const p=document.createElement('span');p.style.color='var(--ok)';counter().append(p);
          const fg=getComputedStyle(mark()).color, bg=getComputedStyle(warm().closest('.card')).backgroundColor;
          const [a,b]=[lum(fg),lum(bg)].sort((a,b)=>b-a);
          R.themes.push(fg===getComputedStyle(p).color&&fg!==getComputedStyle(counter()).color&&(a+.05)/(b+.05)>=3);
          p.remove();
        }
        const cd=q('[data-cd]');cd.click();
        R.cooldown=[cd.closest('details').querySelector('summary .mut').textContent.trim(),!cd.closest('details').querySelector('.wu-complete-mark')];
        const empty=document.createElement('div');empty.innerHTML=wuHTML({mob:[],ramp:[]},[]);
        R.empty=empty.querySelector('summary .mut').textContent.trim()==='0/0'&&!empty.querySelector('.wu-complete-mark');
        sessionStorage.setItem('warmGreenReload',JSON.stringify(R)); location.reload();await new Promise(()=>{});
      }else{
        Object.assign(R,JSON.parse(previous));
        await until(()=>q('[data-wu]')&&mark());
        await wait(80);
        R.reload=[warm().open,mark().getAttribute('aria-label'),counter().textContent.trim(),JSON.parse(localStorage.getItem('gym')).active.warm.c.every(Boolean)];
        warm().querySelector('summary').click();
        R.manualOpen=warm().open&&!!mark();
        all('[data-wu]').at(-1).click();
        R.undo=[warm().open,counter().textContent.trim(),mark()===null,JSON.parse(localStorage.getItem('gym')).active.warm.c.at(-1)];
      }
    `,'',true,width);
    const where=lang+' '+width+'px';
    assert.deepEqual(r.errors,[],where);
    const n=r.finished[5];
    assert.ok(modern?n===9:n>0,where);
    assert.deepEqual(r.initial,[true,'0/'+n,true],where);
    assert.deepEqual(r.partial,[true,(n-1)+'/'+n,true],where);
    assert.deepEqual(r.finished,[false,n+'/'+n+' ✓',1,label,'img',n],where);
    assert.deepEqual(r.themes,[true,true,true,true,true],where);
    assert.deepEqual(r.cooldown,['1/1 ✓',true],where);
    assert.equal(r.empty,true,where);
    assert.deepEqual(r.reload,[false,label,n+'/'+n+' ✓',true],where);
    assert.equal(r.manualOpen,true,where);
    assert.deepEqual(r.undo,[true,(n-1)+'/'+n,true,false],where);
  }
});

test('Program workout: the training screen has no add-exercise action and can still save a set', {skip}, async()=>{
  const st=oldState('ru',[]);
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    click('nav [data-v="today"]');await until(()=>q('#start'));click('#start');
    const id=S.active.id, ex=S.active.items[0].exId;
    R.active=[!!S.active,!!q('#addex'),!!q('#notes'),!!q('#fin2'),!!q('#cancel')];
    click('[data-done="0,0"]');click('#fin2');
    const w=S.workouts.at(-1);
    R.saved=[!S.active,w.id===id,w.items[0].exId===ex,w.items[0].sets[0].done];
  `,'',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.active,[true,false,true,true,true]);
  assert.deepEqual(r.saved,[true,true,true,true]);
});

test('Own workout: start empty and add two exercises from the top, not above Finish', {skip}, async()=>{
  const st=oldState('ru',[]);
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    const precedes=(s,t)=>Boolean(q(s).compareDocumentPosition(q(t))&Node.DOCUMENT_POSITION_FOLLOWING);
    click('nav [data-v="today"]');await until(()=>q('#fstart'));click('#fstart');
    const id=S.active.id;
    await until(()=>q('#addex'));
    R.empty=[isDiaryWorkout(S.active),S.active.items.length,precedes('#addex','.wucard'),!!q('#fin2')];
    click('#addex');click('#el [data-p="bp"]');
    R.first=[S.active.id===id,S.active.items.map(it=>it.exId),precedes('#addex','[data-exo="m,0"]')];
    click('#addex');click('#el [data-p="sq"]');
    R.second=[S.active.id===id,S.active.items.map(it=>it.exId),precedes('#addex','.wucard'),document.querySelectorAll('#addex').length];
    click('[data-done="0,0"]');click('[data-done="1,0"]');click('#fin2');
    const w=S.workouts.at(-1);
    R.saved=[!S.active,w.id===id,w.items.map(it=>it.exId),w.items.every(it=>it.sets[0].done)];
  `,'?demo=free',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.empty,[true,0,true,true]);
  assert.deepEqual(r.first,[true,['bp'],true]);
  assert.deepEqual(r.second,[true,['bp','sq'],true,1]);
  assert.deepEqual(r.saved,[true,true,['bp','sq'],true]);
});

test('exercise detail: native touch paging, draft inputs, auto next after a saved prescription, and manual final finish', { skip }, async () => {
  const st=oldState('ru',[]);
  delete st.block;
  st.goal=st.prof.goal='mass';st.autoW=false;
  st.program=[{name:'Все тело',items:[
    {exId:'mch-incline',sets:2,min:8,max:12,rest:90},
    {exId:'mk-front-plank',sets:1,min:30,max:45,rest:60,sec:1},
    {exId:'bss',sets:1,min:8,max:12,rest:90},
  ],wu:{cardio:{id:'mk-rowing-machine-steady-state',min:3,note:''},mob:[],ramp:[],min:3},
  cd:{pl:'b',note:'Лёгкая ходьба',stretch:[]}}];
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s), before=JSON.stringify(S.workouts);
    const click=s=>q(s).click(), saved=()=>JSON.parse(localStorage.getItem('gym'));
    const position=()=>view==='ex'&&EXS?[EXS.src,EXS.i]:[view];
    const resumed=sessionStorage.getItem('gcExTouchReload');
    if(resumed){
      Object.assign(R,JSON.parse(resumed));
      await until(()=>q('[data-exo="m,1"] h3'));click('[data-exo="m,1"] h3');
      await wait(120);
      R.reload=[position(),q('#exsets b').textContent,saved().active.items[1].sets[0].r,
        saved().active.items[0].sets[1].done,JSON.stringify(saved().workouts)===before];
    }else{
    const vals=(sid,value)=>{const el=q(sid);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
    click('[data-v="today"]');await until(()=>q('#start'));click('#start');
    click('[data-exo="w,0"] .grow');click('#exadd');R.warm=[position(),saved().active.warm.c[0]];
    click('#exnext');R.manualNext=position();
    const initial=position();
    click('#exrest');R.restAlone=position();const t0=tEnd;
    vals('#exw','32');vals('#exr','9');click('#exadd');
    R.partial=[position(),saved().active.items[0].sets.filter(s=>s.done).length];
    vals('#exw','35');vals('#exr','10');window.prompt=()=> 'test comments';click('#excm');
    window.gcExTouch={position:()=>position().join(','),ready:true};
    if(!await until(()=>window.gcExTouch.done,12000))throw Error('touch driver did not finish');
    R.draft=[q('#exw').value,q('#exr').value,q('#excm').textContent.includes('test comments')];
    R.swipesNoLog=saved().active.items[0].sets.filter(s=>s.done).length===1&&tEnd>=t0;
    click('#exadd');
    if(!await until(()=>position().join(',')==='m,1'))throw Error('next exercise did not open after notice');
    R.first=[position(),saved().active.items[0].sets.map(s=>[s.w,s.r,s.done,s.cm||'']),tEnd>Date.now(),q('#exrest').classList.contains('run')];
    R.timedUnits=q('#exr')!==null&&!q('#exw')&&q('#exhc').textContent.includes('Секунд');
    click('#exhold');R.holdStart=[position(),saved().active.items[1].sets[0].done];
    S.exHold.endAt=Date.now()-10;exHoldTick();
    if(!await until(()=>position().join(',')==='m,2'))throw Error('next exercise did not open after timed hold notice');
    R.holdEnd=[position(),saved().active.items[1].sets[0].r,saved().active.items[1].sets[0].done,tEnd>Date.now()];
    R.side=q('#exhc').textContent.includes('на каждую ногу');
    vals('#exw','18');vals('#exr','8');click('#exadd');
    if(!await until(()=>position().join(',')==='c,0'))throw Error('cooldown did not open after notice');
    R.cool=[position(),saved().active.items[2].sets[0].r];
    click('#exadd');R.final=[position(),!!saved().active,saved().active.cool.c[0],q('#exnext').disabled];
    window.gcExTouch.final=true;
    if(!await until(()=>window.gcExTouch.finalDone,6000))throw Error('final touch check did not finish');
    click('#exback');await until(()=>view==='today'&&q('#fin2'));
    R.back=[view,!!S.active,!!q('#fin2')];
    R.historyUntouched=before===JSON.stringify(S.workouts);
    const mark=q('[data-done="0,1"]');mark.click();
    R.undo=[view,JSON.parse(localStorage.getItem('gym')).active.items[0].sets[1].done];
    R.tokens=initial;
    sessionStorage.setItem('gcExTouchReload',JSON.stringify(R));location.reload();await new Promise(()=>{});
    }
  `,'',true,390,async request=>{
    let seq=10;
    const evaluate=async expression=>{
      const result=await request(seq++,'Runtime.evaluate',{expression,returnByValue:true});
      if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const pos=()=>evaluate('window.gcExTouch?.position()');
    let ready=false;
    for(let i=0;i<160&&!ready;i++){ready=await evaluate('!!window.gcExTouch?.ready');if(!ready)await delay(30)}
    assert.equal(ready,true);
    await request(seq++,'Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    const gesture=async (selector,deltaX,deltaY,overrideX)=>{
      const b=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});
        e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2,scroll:scrollY}})()`);
      const x=overrideX??b.x,y=b.y;
      const send=(type,points)=>request(seq++,'Input.dispatchTouchEvent',{type,touchPoints:points});
      await send('touchStart',[{x,y,id:1}]);
      for(const f of [.16,.45,.7,1]) await send('touchMove',[{x:x+deltaX*f,y:y+deltaY*f,id:1}]);
      await send('touchEnd',[]);
      await delay(65);
      return (await evaluate('scrollY'))-b.scroll;
    };
    await gesture('#exv',-116,0);assert.equal(await pos(),'m,1','left swipes to next');
    await gesture('#exv',119,0);assert.equal(await pos(),'m,0','right swipes to previous');
    await gesture('#exw',112,0);assert.equal(await pos(),'m,0','input ignores a swipe');
    await gesture('#exrest',-112,0);assert.equal(await pos(),'m,0','rest control ignores a swipe');
    await gesture('#exv',122,0,20);assert.equal(await pos(),'m,0','edge gesture is ignored');
    assert.ok(await gesture('#exv',24,-138)>10,'vertical drag scrolls the page');
    assert.equal(await pos(),'m,0','vertical scroll is not paging');
    await gesture('#exv',-24,0);assert.equal(await pos(),'m,0','short drag is not paging');
    await evaluate('document.querySelector("#exsw").click()');
    await gesture('#exv',-110,0);assert.equal(await pos(),'m,0','open modal blocks paging');
    await evaluate('document.querySelector("#mc").click()');
    await gesture('#exv',113,0);assert.equal(await pos(),'w,0');
    await gesture('#exv',112,0);assert.equal(await pos(),'w,0','first page never wraps');
    await gesture('#exv',-117,0);assert.equal(await pos(),'m,0');
    await evaluate('window.gcExTouch.done=true');
    let atFinal=false;
    for(let i=0;i<430&&!atFinal;i++){atFinal=await evaluate('window.gcExTouch.final===true');if(!atFinal)await delay(30)}
    assert.equal(atFinal,true);
    await gesture('#exv',-110,0);assert.equal(await pos(),'c,0','final page never wraps');
    await evaluate('window.gcExTouch.finalDone=true');
  });
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.warm,[['w',0],true]);
  assert.deepEqual(r.manualNext,['m',0]);assert.deepEqual(r.restAlone,['m',0]);assert.deepEqual(r.tokens,['m',0]);
  assert.deepEqual(r.partial,[['m',0],1]);
  assert.deepEqual(r.draft,['35','10',true]);assert.equal(r.swipesNoLog,true);
  assert.deepEqual(r.first,[['m',1],[[32,9,true,''],[35,10,true,'test comments']],true,true]);
  assert.ok(r.timedUnits&&r.side);
  assert.deepEqual(r.holdStart,[['m',1],false]);assert.deepEqual(r.holdEnd,[['m',2],45,true,true]);
  assert.deepEqual(r.cool,[['c',0],8]);
  assert.deepEqual(r.final,[['c',0],true,true,true]);
  assert.deepEqual(r.back,['today',true,true]);
  assert.equal(r.historyUntouched,true);assert.deepEqual(r.undo,['today',false]);
  assert.deepEqual(r.reload,[['m',1],'1/1',45,false,true]);
});

test('exercise detail: counting holds prevent paging, pause unlocks it, and the final shortcut only reveals manual Finish', { skip }, async () => {
  for(const [lang,width,cool,caption] of [['ru',390,true,'К завершению тренировки'],['lv',320,false,'Uz treniņa pabeigšanu'],['en',390,false,'Go to workout finish']]){
    const st=oldState(lang,[]);
    delete st.block;
    st.goal=st.prof.goal='mass';st.autoW=false;
    st.program=[{name:'Demo',items:[
      {exId:'mch-incline',sets:1,min:8,max:12,rest:90},
      {exId:'mk-front-plank',sets:1,min:30,max:45,rest:60,sec:1},
    ],wu:{cardio:{id:'mk-rowing-machine-steady-state',min:3,note:''},mob:[],ramp:[],min:3},
    ...(cool?{cd:{pl:'b',note:'Лёгкая ходьба',stretch:[]}}:{})}];
    const r=await inChrome(st,lang,{},`
      const q=s=>document.querySelector(s), click=s=>q(s).click();
      const place=()=>view==='ex'?EXS.src+','+EXS.i:view, saved=()=>JSON.parse(localStorage.getItem('gym'));
      const oldCount=S.workouts.length;
      click('[data-v="today"]');await until(()=>q('#start'));click('#start');
      click('[data-exo="m,0"] h3');R.noEarlyCTA=!q('#exfinish');
      click('#exadd');
      if(!await until(()=>place()==='m,1'))throw Error('plank did not open after notice');
      R.restPages=place()==='m,1'&&q('#exprev').disabled===false&&q('#exrest').classList.contains('run');
      R.canFinishWithoutCool=Boolean(q('#exfinish'));
      click('#exhold');window.exHoldGate={place,ready:true};
      if(!await until(()=>window.exHoldGate.done,12000))throw Error('hold gesture handshake');
      R.beforeExpiry=[place(),!saved().active.items[1].sets[0].done,q('#exprev').disabled,Boolean(q('#exfinish')&&q('#exfinish').disabled),!q('#exback').disabled];
      S.exHold.endAt=Date.now()-1;exHoldTick();
      if(!await until(()=>q('#exfinish')&&place()===${JSON.stringify(cool?'c,0':'m,1')}))throw Error('final detail unavailable');
      await wait(60);
      R.recorded=[place(),saved().active.items[1].sets[0].r,saved().active.items[1].sets[0].done,tEnd>Date.now(),q('#exprev').disabled];
      const cta=q('#exfinish');
      R.cta=[cta.textContent.trim(),cta.disabled,cta.previousElementSibling.id,view==='ex',S.workouts.length===oldCount];
      click('#exfinish');
      await until(()=>view==='today'&&document.activeElement.id==='fin2');await wait(60);
      const fin=q('#fin2').getBoundingClientRect(), nav=q('#nav').getBoundingClientRect();
      R.reveal=[view,!!S.active,S.workouts.length===oldCount,document.activeElement.id,fin.top>0&&fin.bottom<=nav.top,scrollY>0];
      click('#fin2');R.manual=[!S.active,S.workouts.length===oldCount+1];
    `,'',true,width,async request=>{
      let id=10;
      const get=async expression=>{
        const res=await request(id++,'Runtime.evaluate',{expression,returnByValue:true});
        if(res.exceptionDetails)throw Error(JSON.stringify(res.exceptionDetails));
        return res.result.value;
      };
      let ready=false;
      for(let i=0;i<150&&!ready;i++){ready=await get('!!window.exHoldGate?.ready');if(!ready)await delay(25)}
      assert.ok(ready);
      await request(id++,'Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      const gesture= async dx=>{
        const p=await get('(()=>{const v=document.querySelector("#exv");v.scrollIntoView({block:"center"});const b=v.getBoundingClientRect();return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}})()');
        const send=(type,touchPoints)=>request(id++,'Input.dispatchTouchEvent',{type,touchPoints});
        await send('touchStart',[{...p,id:1}]);
        for(const f of [.25,.5,1])await send('touchMove',[{x:p.x+dx*f,y:p.y,id:1}]);
        await send('touchEnd',[]);await delay(45);
      };
      assert.equal(await get('document.querySelector("#exprev").disabled&&document.querySelector("#exnext").disabled'),true);
      await get('document.querySelector("#exprev").click()');
      await gesture(110);await gesture(-110);
      assert.equal(await get('window.exHoldGate.place()'),'m,1','active hold locks either swipe direction and arrow');
      await get('document.querySelector("#exhold").click()');
      assert.equal(await get('S.exHold.paused&&!document.querySelector("#exprev").disabled'),true);
      await gesture(110);assert.equal(await get('window.exHoldGate.place()'),'m,0','paused hold allows paging');
      await gesture(-110);assert.equal(await get('window.exHoldGate.place()'),'m,1');
      await get('document.querySelector("#exhold").click()');
      assert.equal(await get('!S.exHold.paused&&document.querySelector("#exprev").disabled'),true);
      await gesture(110);assert.equal(await get('window.exHoldGate.place()'),'m,1');
      await get('window.exHoldGate.done=true');
    });
    const where=lang+' '+width+'px';
    assert.deepEqual(r.errors,[],where);
    assert.ok(r.noEarlyCTA&&r.restPages,where);
    assert.equal(r.canFinishWithoutCool,!cool,where);
    assert.deepEqual(r.beforeExpiry,['m,1',true,true,!cool,true],where);
    assert.deepEqual(r.recorded,[cool?'c,0':'m,1',45,true,true,false],where);
    assert.deepEqual(r.cta,[caption,false,'exadd',true,true],where);
    assert.deepEqual(r.reveal,['today',true,true,'fin2',true,true],where);
    assert.deepEqual(r.manual,[true,true],where);
  }
});

test('exercise detail: floating next-exercise toast counts 3–2–1, and manual or lifecycle actions cancel the jump', {skip}, async()=>{
  const cases=[
    ['auto','ru',320],['arrow','en',390],['swipe','lv',375],
    ['back','ru',390],['hidden','en',320],['reload','lv',390],['modal','ru',375],
  ];
  for(const [mode,lang,width] of cases){
    const st=oldState(lang,[]);
    delete st.block;
    st.autoW=false;st.goal=st.prof.goal='mass';
    st.program=[{name:'Demo',items:[
      {exId:'mch-incline',sets:2,min:8,max:12,rest:90},
      {exId:'mk-dumbbell-seated-overhead-tricep-extension',sets:1,min:8,max:12,rest:60},
      {exId:'dbp',sets:1,min:8,max:12,rest:60},
    ],wu:{cardio:{id:'mk-rowing-machine-steady-state',min:3,note:''},mob:[],ramp:[],min:3}}];
    const r=await inChrome(st,lang,{},`
      const q=s=>document.querySelector(s),click=s=>q(s).click(),saved=()=>JSON.parse(localStorage.getItem('gym'));
      const mode=${JSON.stringify(mode)},place=()=>view==='ex'?EXS.src+','+EXS.i:view;
      const notice=()=>q('#exadvance'),shown=()=>notice()&&!notice().hidden;
      const reopened=sessionStorage.getItem('nextExerciseReload');
      if(reopened){
        Object.assign(R,JSON.parse(reopened));
        await until(()=>q('[data-exo="m,0"] h3'));click('[data-exo="m,0"] h3');
        await wait(3250);
        R.outcome=[place(),!!shown(),saved().active.items[0].sets.filter(x=>x.done).length,!!saved().tEnd];
      }else{
        click('[data-v="today"]');await until(()=>q('#start'));click('#start');click('[data-exo="m,0"] h3');
        click('#exadd');R.partial=[place(),!!shown(),q('#exsets b').textContent];
        q('#exadd').scrollIntoView({block:'center'});
        const now=performance.now();
        click('#exadd');
        const rest=tEnd, status=q('#exadvance-label'), count=q('#exadvance-count');
        R.initial=[place(),shown(),count.textContent,q('#exsets b').textContent,saved().active.items[0].sets.every(x=>x.done)];
        if(!await until(()=>status.textContent.includes(':')))throw Error('Missing next-exercise notice');
        const b=notice().getBoundingClientRect(),label=tr('Сейчас откроется')+': '+tr(exBy('mk-dumbbell-seated-overhead-tricep-extension').name);
        R.notice=[status.textContent===label,status.getAttribute('role'),count.getAttribute('aria-hidden'),getComputedStyle(notice()).animationName,b.left>=0&&b.right<=innerWidth&&b.top>=q('#top').getBoundingClientRect().bottom&&b.bottom<=q('#nav').getBoundingClientRect().top];
        const style=getComputedStyle(notice());
        const measure=()=>[q('#exadd').getBoundingClientRect().top,document.documentElement.scrollHeight,scrollY].join(',');
        const layout=measure();
        notice().hidden=true;
        R.noReflow=measure()===layout;
        notice().hidden=false;
        const oldY=scrollY;
        scrollTo(0,oldY>30?0:oldY+120);
        const yMoved=Math.abs(scrollY-oldY)>25;
        await wait(45);
        const toast=notice().getBoundingClientRect(),timerRect=q('#exrest').getBoundingClientRect();
        R.fixed=[style.position,style.pointerEvents,yMoved,toast.bottom<=timerRect.top||toast.top>=timerRect.bottom];
        scrollTo(0,oldY);
        if(mode==='auto'){
          const ticks=[];for(const digit of ['3','2','1']){
            if(!await until(()=>shown()&&count.textContent===digit,3500))throw Error('Missing tick '+digit);
            ticks.push([digit,place()]);
          }
          if(!await until(()=>place()==='m,1'))throw Error('No automatic transition');
          R.auto=[ticks,performance.now()-now,tEnd===rest,q('#exrest').classList.contains('run')];
          await wait(340);R.once=place();
        }else if(mode==='arrow'||mode==='swipe'){
          window.nextExerciseGesture={place,ready:true};
          if(!await until(()=>window.nextExerciseGesture.done))throw Error('No gesture');
          R.immediate=[place(),performance.now()-now<1400,tEnd===rest];
          await wait(3200);
        }else if(mode==='back'){
          click('#exback');
          if(!await until(()=>view==='today'&&q('[data-exo="m,0"] h3')))throw Error('Back did not restore workout');
          // Let the browser settle the history traversal before a separate user tap to reopen.
          await wait(100);
          click('[data-exo="m,0"] h3');
          if(!await until(()=>place()==='m,0',1000))throw Error('Could not reopen exercise');
          await wait(3200);
        }else if(mode==='hidden'){
          Object.defineProperty(document,'hidden',{value:true,configurable:true});
          document.dispatchEvent(new Event('visibilitychange'));
          R.hidden=!shown();
          Object.defineProperty(document,'hidden',{value:false,configurable:true});
          document.dispatchEvent(new Event('visibilitychange'));
          await wait(3200);
        }else if(mode==='reload'){
          sessionStorage.setItem('nextExerciseReload',JSON.stringify(R));location.reload();await new Promise(()=>{});
        }else if(mode==='modal'){
          click('#exsw');await wait(3200);
          R.modal=!!q('#modal:not(.hidden) #mc');click('#mc');
        }
        R.outcome=[place(),!!shown(),saved().active.items[0].sets.filter(x=>x.done).length,!!saved().tEnd];
      }
    `,'',true,width,['arrow','swipe'].includes(mode)?async request=>{
      let id=10;
      const get=async expression=>{
        const r=await request(id++,'Runtime.evaluate',{expression,returnByValue:true});
        if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));
        return r.result.value;
      };
      let ready=false;
      for(let i=0;i<160&&!ready;i++){ready=await get('!!window.nextExerciseGesture?.ready');if(!ready)await delay(25)}
      assert.ok(ready);
      if(mode==='arrow'){
        await request(id++,'Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        assert.ok(await get('matchMedia("(prefers-reduced-motion: reduce)").matches'));
        assert.equal(await get('getComputedStyle(document.querySelector("#exadvance")).animationName'),'none');
        const p=await get(`(()=>{
          const target=document.querySelector('#exnext'), toast=document.querySelector('#exadvance');
          const first=target.getBoundingClientRect(), b=toast.getBoundingClientRect();
          scrollBy(0,(first.top+first.bottom-b.top-b.bottom)/2);
          const a=target.getBoundingClientRect(),x=(a.left+a.right)/2,y=(a.top+a.bottom)/2;
          return {x,y,overlap:x>b.left&&x<b.right&&y>b.top&&y<b.bottom,
            through:document.elementFromPoint(x,y)?.closest('button')===target};
        })()`);
        assert.ok(p.overlap&&p.through,'tap directly over toast reaches the underlying Next button');
        for(const type of ['mousePressed','mouseReleased'])
          await request(id++,'Input.dispatchMouseEvent',{type,x:p.x,y:p.y,button:'left',clickCount:1});
        assert.equal(await get('window.nextExerciseGesture.place()'),'m,1');
        await get('window.nextExerciseGesture.done=true');return;
      }
      await request(id++,'Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      const p=await get('(()=>{const v=document.querySelector("#exv");v.scrollIntoView({block:"center"});const r=v.getBoundingClientRect();return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2}})()');
      const send=(type,touchPoints)=>request(id++,'Input.dispatchTouchEvent',{type,touchPoints});
      await send('touchStart',[{...p,id:1}]);
      for(const dx of [-25,-63,-115])await send('touchMove',[{x:p.x+dx,y:p.y,id:1}]);
      await send('touchEnd',[]);await delay(40);
      assert.equal(await get('window.nextExerciseGesture.place()'),'m,1');
      await get('window.nextExerciseGesture.done=true');
    }:undefined);
    const where=mode+' '+lang+' '+width+'px';
    assert.deepEqual(r.errors,[],where);
    assert.deepEqual(r.partial,['m,0',false,'1/2'],where);
    assert.deepEqual(r.initial,['m,0',true,'3','2/2',true],where);
    assert.deepEqual(r.notice,[true,'status','true','none',true],where);
    assert.deepEqual(r.fixed,['fixed','none',true,true],where);
    assert.equal(r.noReflow,true,where);
    const moved=['auto','arrow','swipe'].includes(mode);
    assert.deepEqual(r.outcome,[moved?'m,1':'m,0',false,2,true],where);
    if(mode==='auto'){
      assert.deepEqual(r.auto[0],[['3','m,0'],['2','m,0'],['1','m,0']],where);
      assert.ok(r.auto[1]>=2980&&r.auto[1]<3700,where);
      assert.deepEqual(r.auto.slice(2),[true,true],where);
      assert.equal(r.once,'m,1',where);
    }
    if(mode==='arrow'||mode==='swipe')assert.deepEqual(r.immediate,['m,1',true,true],where);
    if(mode==='hidden')assert.equal(r.hidden,true,where);
    if(mode==='modal')assert.equal(r.modal,true,where);
  }
});

test('exercise detail: a restored last hold records without starting an unexpected countdown after backgrounding', {skip}, async()=>{
  const st=oldState('ru',[]);
  delete st.block;
  st.goal=st.prof.goal='mass';st.autoW=false;
  st.program=[{name:'Demo',items:[
    {exId:'mk-front-plank',sets:1,min:45,max:45,rest:90,sec:1},
    {exId:'bss',sets:1,min:8,max:12,rest:60},
  ]}];
  const r=await inChrome(st,'ru',{},`
    const q=s=>document.querySelector(s);
    q('[data-v="today"]').click();await until(()=>q('#start'));q('#start').click();
    q('[data-exo="m,0"] h3').click();q('#exhold').click();
    Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));
    S.exHold.endAt=Date.now()-1;
    Object.defineProperty(document,'hidden',{value:false,configurable:true});document.dispatchEvent(new Event('visibilitychange'));
    await wait(3200);
    const active=JSON.parse(localStorage.getItem('gym')).active;
    R.stayed=[EXS.src,EXS.i,q('#exadvance').hidden,active.items[0].sets[0].done,active.items[0].sets[0].r,!!S.exHold];
  `,'',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.stayed,['m',0,true,true,45,false]);
});

test('floating exercise notice keeps the visible rest clock clear when scrolling through the lower slot', {skip}, async()=>{
  const cases=[
    {width:320,height:568,media:180},
    {width:375,height:667,media:340},
    {width:390,height:844,media:438,insets:{top:47,bottom:34}},
    {width:320,height:568,media:285,insets:{top:44,bottom:34}},
  ];
  for(const dims of cases){
    const st=oldState('ru',[]);delete st.block;
    st.autoW=false;st.goal=st.prof.goal='mass';
    st.program=[{name:'Demo',items:[
      {exId:'mch-incline',sets:1,min:8,max:12,rest:90},
      {exId:'mk-dumbbell-seated-overhead-tricep-extension',sets:1,min:8,max:12,rest:60},
    ]}];
    const r=await inChrome(st,'ru',{},`
      const q=s=>document.querySelector(s),click=s=>q(s).click(),visible=e=>e&&e.getBoundingClientRect().height>0;
      const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
      const box=e=>e.getBoundingClientRect(),toast=()=>q('#exadvance');
      const rest=()=>q('#exrest'), digits=()=>q('#exrt'), viewport=()=>[box(q('#top')).bottom,box(q('#nav')).top];
      const inset=${dims.insets?.bottom||0},media=${dims.media};
      const style=document.createElement('style');style.textContent='#exv{height:'+media+'px}';document.head.append(style);
      click('[data-v="today"]');await until(()=>q('#start'));click('#start');click('[data-exo="m,0"] h3');
      click('#exadd');await until(()=>q('#exadvance-label').textContent.includes(':'));
      const started=tEnd,h=box(toast()).height,lower=innerHeight-76-inset;
      const clip=()=>{const [t,b]=viewport(),d=box(digits());return d.top>=t&&d.bottom<=b};
      R.metrics=[innerWidth,innerHeight,parseFloat(getComputedStyle(q('#nav')).paddingBottom),box(q('#exv')).height];
      const scrollHit=Math.round(scrollY+(box(digits()).top+box(digits()).bottom)/2-(lower-h/2));
      const maxScroll=document.documentElement.scrollHeight-innerHeight;
      R.samples=[];
      for(const y of [...new Set([0,89,scrollHit-44,scrollHit,scrollHit+34,scrollHit+100,maxScroll])]){
        scrollTo(0,y);await wait(50);
        if(!visible(toast()))throw Error('Toast disappeared during scrolling');
        const d=box(digits()),b=box(toast()),r=box(rest()),[upper,nav]=viewport(),visibleClock=clip();
        const lowerSlot={left:b.left,right:b.right,top:lower-b.height,bottom:lower};
        const collision=visibleClock&&overlap(lowerSlot,d);
        R.samples.push({y:scrollY,visibleClock,collision,overlap:visibleClock&&overlap(b,d),clearsButton:!visibleClock||!overlap(b,r),
          toastVisible:b.top>=upper&&b.bottom<=nav&&b.left>=0&&b.right<=innerWidth,
          lower:Math.abs(b.bottom-lower)<1,
          neutral:getComputedStyle(toast()).position==='fixed'&&getComputedStyle(toast()).pointerEvents==='none'&&tEnd===started&&q('#exrest').classList.contains('run')});
      }
      const oldHeight=box(q('#exv')).height;
      // A late local media load/resize can push the clock into the lower slot without a user scroll.
      scrollTo(0,Math.max(0,scrollHit));await wait(55);
      style.textContent='#exv{height:'+(media<=200?media+55:media-55)+'px}';await wait(55);
      R.mediaShift=[Math.abs(box(q('#exv')).height-oldHeight)>40,visible(toast()),!clip()||!overlap(box(toast()),box(digits()))];
      R.final=[tEnd===started,!!S.active,EXS.i,q('#exadvance-count').textContent];
    `,'',true,dims);
    const where=[dims.width,dims.height,dims.insets?.bottom||0].join('/');
    assert.deepEqual(r.errors,[],where);
    assert.deepEqual(r.metrics,[dims.width,dims.height,dims.insets?.bottom||0,dims.media],where);
    assert.ok(r.samples.some(s=>s.collision&&s.y>=0),JSON.stringify({where,samples:r.samples}));
    if(where==='320/568/0')assert.ok(r.samples.some(s=>s.y===89&&s.visibleClock&&s.collision&&!s.overlap),where);
    assert.ok(r.samples.some(s=>!s.collision&&s.lower),where);
    assert.ok(r.samples.every(s=>s.toastVisible&&s.neutral&&!s.overlap&&s.clearsButton),JSON.stringify({where,samples:r.samples}));
    assert.deepEqual(r.mediaShift,[true,true,true],where);
    assert.deepEqual(r.final.slice(0,3),[true,true,0],where);
    assert.match(r.final[3],/^[123]$/,where);
  }
});

test('Current shelf: revised home starter preserves prior history and advances after a workout', {skip}, async()=>{
 const r=await inChrome(oldState('ru',[]),'ru',{},`
  const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  go('catalog');
  const id='fit_nov_2_b_nobar_b32', btn=q('[data-c="starter-'+id+'"]');
  const old=JSON.stringify(S.workouts);
  R.title=btn.textContent.trim();
  R.revised=catalogStarters().filter(c=>c.blockId.endsWith('_s2')).length;
  btn.click();R.preview=[PV.gen.blockId,PV.gen.days.length,!!q('#starter-no-jump')?.checked];
  click('#pstart');click('#start');click('[data-done]');click('#fin2');
  R.finish=[S.block.id,S.block.next,JSON.stringify(S.workouts.slice(0,-1))===old,S.workouts.at(-1).items[0].sets.length];
 `,'',true,320);
 assert.deepEqual(r.errors,[]);
 assert.equal(r.title,'Домашний старт на 2 раза в неделю');
 assert.equal(r.revised,8);
 assert.deepEqual(r.preview,['fit_nov_2_b_nobar_b32_s2',32,true]);
 assert.deepEqual(r.finish,['fit_nov_2_b_nobar_b32_s2',1,true,1]);
});
test('Home foundations local browser: accessible strength choices, no-jump default, assignment and actual workout', {skip}, async()=>{
 for(const [lang,width,tip] of [['ru',320,'Недели 1–2'],['en',390,'Weeks 1–2'],['lv',320,'1.–2. nedēļa']]){
  const st=oldState(lang,[]);
  const r=await inChrome(st,lang,{},`
    const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    const ids=d=>d.items.map(x=>x.exId).concat(wuRows(d.wu).map(x=>x.id),cdRows(d.cd).map(x=>x.id));
    const numberOfJumpDays=()=>PV.gen.days.filter(d=>ids(d).some(starterLowImpactIsJump)).length;
    const current=JSON.stringify([S.block,S.program,S.workouts]);
    go('catalog');
    for(const id of ['fit_nov_3_b_nobar_b36','loss_nov_3_b_nobar_b36','fit_nov_2_b_nobar_b32']){
      click('[data-c="starter-'+id+'"]');
      const o='#starter-no-jump', def=[q(o).checked,numberOfJumpDays()];click(o);
      const optional=[q(o).checked,numberOfJumpDays()];click(o);
      (R.starters||=[]).push([id,def,optional,q(o).checked,numberOfJumpDays(),JSON.stringify([S.block,S.program,S.workouts])===current]);
      click('#pback');
    }
    click('[data-c="starter-str_nov_3_b_nobar_b36"]');
    const s='#starter-strength-press-path';await until(()=>q(s).textContent.startsWith(${JSON.stringify(tip)}));
    R.tip=q(s).textContent;R.noJumpChoice=!q('#starter-no-jump');
    const di=17;
    const day=q('[data-di="'+di+'"]');day.open=true;
    const ii=PV.gen.days[di].items.findIndex(i=>i.exId==='pu-incline-home');
    click('[data-sw="'+di+','+ii+'"]'); const o=()=>q('#modal [data-p="pu"]');R.laterCanChooseFloor=!!o();
    click('#modal [data-p="pu"]');R.laterFloor=PV.gen.days[di].items[ii].exId;
    click('[data-sw="'+di+','+ii+'"]');click('#modal [data-p="pu-incline-home"]');R.laterReturn=PV.gen.days[di].items[ii].exId;
    click('#pstart');R.selected=[S.block.id,S.block.starterMode];
    click('#start');const a=S.active, ai=a.items.findIndex(i=>i.exId==='pu-incline-home');
    R.active=[ai>=0,a.items.some(i=>i.exId==='backpack-row'),!a.items.some(i=>i.exId==='towel-row'),JSON.stringify(S.workouts)===JSON.parse(current).map(JSON.stringify)[2]];
    click('[data-ws="'+ai+'"]'); R.activeFloor=!!o(); click('#mc');
  `,'',true,width);
  assert.deepEqual(r.errors,[],lang);
  for(const [id,d,off,again,after,unchanged] of r.starters){
   assert.deepEqual(d,[true,0],id);
   assert.equal(off[0],false,id); assert.ok(off[1]>0,id);
   assert.deepEqual([again,after,unchanged],[true,0,true],id);
  }
  assert.equal(r.starters.length,3);
  assert.ok(r.tip.startsWith(tip),lang);
  assert.equal(r.noJumpChoice,true,lang);
  assert.equal(r.laterCanChooseFloor,true,lang);
  assert.deepEqual([r.laterFloor,r.laterReturn],['pu','pu-incline-home'],lang);
  assert.deepEqual(r.selected,['str_nov_3_b_nobar_b36_s2',1],lang);
  assert.deepEqual(r.active,[true,true,true,true],lang);
  assert.equal(r.activeFloor,true,lang);
 }
});

test('Individual-match opt-in: actual questionnaire has an explainable Home preview and Back preserves the saved plan', {skip}, async()=>{
  const r=await inChrome(oldState('lv',[]),'lv',{},`
  const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
  go('catalog');let snapshot=JSON.stringify([S.program,S.block,S.next,S.prof,S.workouts,S.eqProfiles]);
  click('#toq');select('goal','fit');select('level','nov');select('days','3');select('place','b');select('bar','0');select('fitNoJump','1');
  click('#qgo');await wait(20);R.missing=[view,q('#qfit-status').textContent,!!q('#pstart')];
  select('fitKit','home-basic');click('#qgo');await wait(20);R.noWarm=[view,q('#qfit-status').textContent];
  select('fitWarmKit','1');click('#qgo');await wait(30);
  const main=PV.gen.days.flatMap(d=>d.items.map(i=>i.exId)),phases=PV.gen.days.flatMap(d=>[...wuRows(d.wu),...cdRows(d.cd)].map(i=>i.id));
  const why=q('#qfit-why'),rect=why.getBoundingClientRect();
  R.preview=[view,PV.gen.blockId,PV.gen.timeLabel,!!q('#pstart'),!!q('[data-sw]'),main.concat(phases).some(starterLowImpactIsJump),why.textContent,rect.right<=innerWidth];
  click('#pback');R.back=[view,q('#qf-fitKit').value,q('#qf-fitNoJump').value,q('#qf-fitWarmKit').value,JSON.stringify([S.program,S.block,S.next,S.prof,S.workouts,S.eqProfiles])===snapshot];
  click('#qcat');R.catalog=[view,catalogStarters().length,!!q('[data-c="starter-fit_nov_3_b_nobar_b36"]')];
  `,'?fit-prototype=1',true,{width:320,height:568});
  assert.deepEqual(r.errors,[]);
  assert.equal(r.missing[0],'quiz');assert.match(r.missing[1],/aprīkojums/i);assert.equal(r.missing[2],false);
  assert.deepEqual(r.preview.slice(0,6),['preview','fit_nov_3_b_nobar_b36_s2','50–70 мин',true,false,false]);
  assert.match(r.preview[6],/Kāpēc šī programma atbilst/i);assert.match(r.preview[6],/Bez lēcieniem/i);assert.equal(r.preview[7],true);
  assert.equal(r.noWarm[0],'quiz');assert.match(r.noWarm[1],/garš, nostiepts dvielis/i);
  assert.deepEqual(r.back,['quiz','home-basic','1','1',true]);
  assert.deepEqual(r.catalog,['catalog',12,true]);
});

test('Individual-match opt-in: no hidden fallback, explicit reasons, legacy 5 and 6 untouched', {skip}, async()=>{
  const r=await inChrome(oldState('en',[]),'en',{},`
  const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
  go('catalog');click('#toq');
  select('goal','fit');select('level','nov');select('days','2');select('place','b');select('fitKit','home-basic');click('#qgo');await wait(20);
  R.slides=[view,q('#qfit-status').textContent];
  select('goal','mass');select('days','3');select('fitKit','home-slides');select('fitAnchor','1');select('fitNoJump','1');click('#qgo');await wait(20);
  R.jump=[view,q('#qfit-status').textContent];
  select('goal','str');click('[data-qmulti="lim"][value="s"]');click('#qgo');await wait(20);
  R.lim=[view,q('#qfit-status').textContent,Q.lim];
  click('[data-qmulti="lim"][value="s"]');select('place','g');select('fitNoJump','0');select('level','mid');select('days','2');click('#qgo');await wait(20);
  R.exact=[view,q('#qfit-status').textContent];
  for(const days of ['5','6']){
   select('days',days);if(q('#qfit-reset-gear'))click('#qfit-reset-gear');const expected=generate(Q).blockId;click('#qgo');
   (R.legacy||=[]).push([expected===PV.gen.blockId,!!q('#pstart'),!q('#qfit-why'),!('fitKit' in PV.pr.a)]);
   click('#pback');
  }
  `,'?fit-prototype=1',true,390);
  assert.deepEqual(r.errors,[]);
  assert.equal(r.slides[0],'quiz');assert.match(r.slides[1],/equipment/i);assert.match(r.slides[1],/sliders/i);
  assert.equal(r.jump[0],'quiz');assert.match(r.jump[1],/no-jump/i);
  assert.equal(r.lim[0],'quiz');assert.match(r.lim[1],/limitations/i);assert.deepEqual(r.lim[2],['s']);
  assert.equal(r.exact[0],'quiz');assert.match(r.exact[1],/no exact match/i);
  assert.deepEqual(r.legacy,[[true,true,true,true],[true,true,true,true]]);
});

test('Individual-match opt-in: missing exact block stays in questionnaire without trying legacy generation', {skip}, async()=>{
  const r=await inChrome(oldState('ru',[]),'ru',{},`
  const q=s=>document.querySelector(s), click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
  go('catalog');click('#toq');select('goal','fit');select('level','nov');select('days','2');select('fitKit','gym-full');select('fitWarmKit','1');if(q('#qf-fitCross'))select('fitCross','1');
  const read=getBlock;getBlock=id=>id==='fit_nov_2_g_b32'?null:read(id);
  let fallback=0;const priorGenerate=generate;generate=(...args)=>{fallback++;return priorGenerate(...args)};
  click('#qgo');R.result=[view,q('#qfit-status').textContent,fallback,!!q('#pstart')];
  `,'?fit-prototype=1',true,390);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.result,['quiz','Не удалось загрузить проверенный блок. Попробуй позже.',0,false]);
});

test('Individual-match apply: active guard, cancel and exact Home apply are independent of the shelf and equipment profile', {skip}, async()=>{
 const r=await inChrome(oldState('ru',[]),'ru',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 const signature=()=>JSON.stringify([S.program,S.block,S.next,S.prof,S.workouts,S.pg,S.eqProfiles,S.eqActive]);
 const stored=()=>JSON.parse(localStorage.getItem('gym'));
 const clickFit=()=>{go('catalog');click('#toq');select('goal','loss');select('level','nov');select('days','3');select('place','b');select('bar','0');select('fitKit','home-basic');select('fitNoJump','1');click('#qgo')};
 go('today');click('#start');const active=signature(),aid=S.active.id;
 clickFit();click('#pstart');
 R.guard=[view,S.active.id===aid,signature()===active,!!q('.toast')];
 go('today');click('#cancel');
 const before=signature(),hist=JSON.stringify([S.workouts,S.pg,S.eqActive,S.eqProfiles]);
 clickFit();const btn=q('#pstart'),first=q('[data-di]');R.cta=Boolean(btn.compareDocumentPosition(first)&Node.DOCUMENT_POSITION_FOLLOWING);
 let asked=0;window.confirm=()=>{asked++;return false};
 click('#pstart');R.cancel=[view,signature()===before,asked];
 const selected=PV.gen.days, exact=PV.gen.blockId;
 window.confirm=()=>{asked++;return true};click('#pstart');
 R.applied=[view,S.block.id,S.block.fitKit,S.block.starterMode,S.next,S.block.next,!S.active,JSON.stringify([S.workouts,S.pg,S.eqActive,S.eqProfiles])===hist,
 JSON.stringify(stored().program)===JSON.stringify(selected),stored().block.starterMode,asked,!('fitKit' in stored().prof),exact===S.block.id];
 const exIds=d=>d.items.map(it=>it.exId).concat(wuRows(d.wu).map(v=>v.id),cdRows(d.cd).map(v=>v.id));
 R.pin=exIds(S.program[0]);R.homeConflict=[q('#start').disabled,!!q('#qfit-equipment-mismatch'),S.eqActive,S.block.fitNoJump];
 click('#qfit-switch-kit');click('#start');R.started=[S.active.blk,S.active.starterMode,S.active.eqProfile,S.active.items.every((it,i)=>it.exId===selected[0].items[i].exId),S.active.items.some(it=>starterLowImpactIsJump(it.exId)),starterReplacementOk(S.active,'jump'),starterReplacementOk(S.active,'mk-parralel-bar-dips')];
 const done=q('[data-done]');done.click();click('#fin2');R.finish=[S.block.next,S.workouts.length];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.deepEqual(r.guard,['preview',true,true,true]);
 assert.equal(r.cta,true);
 assert.deepEqual(r.cancel,['preview',true,1]);
 assert.deepEqual(r.applied,['today','loss_nov_3_b_nobar_b36_s2','home',2,0,0,true,true,true,2,2,true,true]);
 assert.deepEqual(r.homeConflict,[true,true,'gym',1]);
 assert.equal(r.pin.some(x=>['jump','jump-rope'].includes(x)),false);
 assert.deepEqual(r.started,['loss_nov_3_b_nobar_b36_s2',2,'body',true,false,false,false]);
 assert.deepEqual(r.finish,[1,2]);
});

test('Individual-match exact matrix: complete gym inventory, both four-day editions, and Home equipment refusal', {skip}, async()=>{
 const r=await inChrome(oldState('en',[]),'en',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 go('catalog');click('#toq');select('goal','mass');select('level','nov');select('days','4');select('fitKit','gym-limited');click('#qgo');await wait(20);
 R.gymMissing=[view,q('#qfit-status').textContent];await wait(20);R.gymInventory=q('#qfit-inventory').textContent;
 select('fitKit','gym-full');click('#qgo');await wait(30);R.gymWarm=[view,q('#qfit-status').textContent];
 select('fitWarmKit','1');select('fitCross','1');click('#qgo');
 R.r2=[view,PV.gen.blockId,blockFileUrl(PV.gen.blockId),PV.gen.days.length,quizFitMatch({...Q,fitKit:'gym-full',fitCross:'1'}).status];
 click('#pback');select('level','mid');R.reset=q('#qf-fitKit').value;select('fitKit','gym-full');select('fitWarmKit','1');if(q('#qf-fitCross'))select('fitCross','1');click('#qgo');
 R.s2=[view,PV.gen.blockId,PV.gen.days.length];
 click('#pback');select('place','b');select('bar','0');select('fitKit','home-slides');
 click('#qgo');await wait(20);R.anchor=[view,q('#qfit-status').textContent];
 select('fitAnchor','1');select('fitWarmKit','1');click('#qgo');R.home=[view,PV.gen.blockId,PV.gen.days.length];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.equal(r.gymMissing[0],'quiz');assert.match(r.gymMissing[1],/equipment/i);
 assert.equal(r.gymWarm[0],'quiz');assert.match(r.gymWarm[1],/exercise stick or a long towel/i);
 assert.match(r.gymInventory,/two adjustable pulleys/i);assert.match(r.gymInventory,/pull-up bar/i);assert.match(r.gymInventory,/row(ing)? machine/i);assert.match(r.gymInventory,/band/i);
 assert.deepEqual(r.r2,['preview','mass_nov_4_g_b36_r2','data/blocks/r2/mass_nov_4_g_b36_r2.json',36,'match']);
 assert.equal(r.reset,'');assert.deepEqual(r.s2,['preview','mass_mid_4_g_b36_s2',36]);
 assert.equal(r.anchor[0],'quiz');assert.match(r.anchor[1],/equipment/i);assert.match(r.anchor[1],/fixed support/i);assert.deepEqual(r.home,['preview','mass_mid_4_b_nobar_b36_s2',36]);
});

test('Individual-match saved gym selection survives reload and starts without using the ambient home equipment profile', {skip}, async()=>{
 const r=await inChrome(oldState('ru',[]),'ru',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 if(!sessionStorage.getItem('fit-saved-test')){
  eqSetActive('body');go('catalog');click('#toq');select('goal','mass');select('level','mid');select('days','4');select('fitKit','gym-full');select('fitWarmKit','1');if(q('#qf-fitCross'))select('fitCross','1');click('#qgo');
  const base=JSON.stringify([S.program,S.block,S.next,S.pg,S.eqActive]);
  let fail=true;
  const set=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){if(fail&&key==='gym')throw Error('synthetic storage failure');return set.call(this,key,value)};
  click('#pstart');
  sessionStorage.setItem('fit-save-failed-safe',String(view==='preview'&&JSON.stringify([S.program,S.block,S.next,S.pg,S.eqActive])===base));
  fail=false;Storage.prototype.setItem=set;
  click('#pstart');sessionStorage.setItem('fit-saved-test','1');
  await wait(40);location.reload();await new Promise(()=>{});
 }
 await until(()=>q('#start'));
 const b=S.block, src=S.program[0].items.map(x=>x.exId);
 R.persisted=[sessionStorage.getItem('fit-save-failed-safe'),b.id,b.fitKit,b.next,S.eqActive];
 const signature=JSON.stringify([S.program,S.block,S.next,S.workouts,S.pg]);
 R.mismatch=[q('#start').disabled,q('#qfit-equipment-mismatch').textContent.includes('Без инвентаря'),!!q('#qfit-rematch')];
 click('#start');R.blocked=[!S.active,JSON.stringify([S.program,S.block,S.next,S.workouts,S.pg])===signature];
 click('[data-i="0"]');click('[data-exo="m,0"]');click('#exgo');
 R.detailBlocked=[!S.active,!!q('#qfit-equipment-mismatch'),JSON.stringify([S.program,S.block,S.next,S.workouts,S.pg])===signature];
 click('#qfit-rematch');R.rematch=[view,S.eqActive,JSON.stringify([S.program,S.block,S.next,S.workouts,S.pg])===signature];
 click('#qback');click('#qfit-switch-kit');click('#start');
 R.start=[S.active.blk,S.active.eqProfile,S.active.items.map(it=>it.exId).join()===src.join(),starterReplacementOk(S.active,'jump')];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.deepEqual(r.persisted,['true','mass_mid_4_g_b36_s2','gymBand',0,'body']);
 assert.deepEqual(r.mismatch,[true,true,true]);assert.deepEqual(r.blocked,[true,true]);assert.deepEqual(r.detailBlocked,[true,true,true]);assert.deepEqual(r.rematch,['quiz','body',true]);
 assert.deepEqual(r.start,['mass_mid_4_g_b36_s2','gym',true,false]);
});

test('Individual-match scope changes retain hard choices across place, 5/6 days, return, and explicit reset', {skip}, async()=>{
 const r=await inChrome(oldState('en',[]),'en',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 const picked=()=>[view,q('#qf-fitNoJump')?.value,!!q('#pstart'),q('#qfit-status')?.textContent];
 go('catalog');click('#toq');select('goal','fit');select('level','nov');select('days','3');select('place','b');select('fitNoJump','1');select('fitKit','home-basic');select('fitWarmKit','1');
 click('#qgo');R.initial=PV.gen.blockId;click('#pback');
 for(const d of ['5','6']){select('days',d);click('#qgo');(R.long||=[]).push(picked())}
 select('days','3');R.returned=[q('#qf-fitNoJump').value,q('#qf-fitKit').value,q('#qf-fitWarmKit').value];
 select('place','g');click('#qgo');R.gym=picked();R.noGear=q('#qf-fitKit').value;
 select('place','b');select('days','6');select('fitNoJump','0');click('#qgo');R.gear=picked();click('#qfit-reset-gear');
 click('[data-qmulti="lim"][value="k"]');click('#qgo');R.restriction=[...picked(),Q.lim];
 click('[data-qmulti="lim"][value="k"]');click('#qgo');R.loose=[view,!!q('#pstart'),!q('#qfit-why')];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.equal(r.initial,'fit_nov_3_b_nobar_b36_s2');
 for(const p of [...r.long,r.gym]){assert.deepEqual(p.slice(0,3),['quiz','1',false]);assert.match(p[3],/no-jump.*kept/i);}
 assert.deepEqual(r.returned,['1','','0']);assert.equal(r.noGear,'');
 assert.deepEqual(r.gear.slice(0,3),['quiz',null,false]);assert.match(r.gear[3],/conditions have not changed/i);
 assert.deepEqual(r.restriction.slice(0,3),['quiz',null,false]);assert.deepEqual(r.restriction[4],['k']);
 assert.deepEqual(r.loose,['preview',true,true]);
});

test('Individual-match completion: explicit no-jump choice retained for the next match and repeat on all three plans', {skip}, async()=>{
 const r=await inChrome(oldState('ru',[]),'ru',{beforeScripts:'window.__realHistory=window.history;'},`
  const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
  const snapshot=()=>JSON.stringify([S.program,S.block.id,S.workouts,S.pg]);
  const phases=()=>S.program.flatMap(d=>d.items.map(i=>i.exId).concat(wuRows(d.wu).map(i=>i.id),cdRows(d.cd).map(i=>i.id)));
  for(const [goal,days,kit] of [['fit','2','home-slides'],['fit','3','home-basic'],['loss','3','home-basic']]){
   // This test starts the last prescribed session using the real UI; earlier sessions are not fabricated.
   go('catalog');click('#toq');select('goal',goal);select('level','nov');select('days',days);select('place','b');select('bar','0');
   select('fitNoJump','1');select('fitKit',kit);if(q('#qf-fitWarmKit'))select('fitWarmKit','1');
   click('#qgo');click('#pstart');if(q('#qfit-switch-kit'))click('#qfit-switch-kit');
   const plan=S.block.id;
   S.block.next=S.program.length-1;S.next=S.block.next;save();go('today');
   click('#start');click('[data-done]');click('#fin2');go('today');
   const after=snapshot(),done=S.block.next===S.program.length;
   // A stored fit plan continues to use the strict flow after a regular URL/relaunch.
   window.__realHistory.replaceState({},'','/__tf2.html');
   click('#blk-next');
   const next=[view,q('#qf-fitNoJump').value,q('#qf-fitKit').value,snapshot()===after,S.block.next===S.program.length];
   click('#qback');click('#blk-repeat');
   (R.cases||=[]).push([plan,done,next,S.block.next,S.block.fitNoJump,S.block.starterMode,!phases().some(starterLowImpactIsJump),snapshot()===after]);
  }
  // The walking default is not an explicit preference for the next questionnaire.
  go('catalog');click('#toq');select('goal','loss');select('level','nov');select('days','3');select('place','b');select('bar','0');
  select('fitNoJump','0');select('fitKit','home-basic');click('#qgo');click('#pstart');
  const marker=[S.block.starterMode,S.block.fitNoJump??0,S.prof.fitPolicy.noJump];click('#qfit-rematch');
  R.default=[...marker,q('#qf-fitNoJump').value];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.deepEqual(r.cases,[
  ['fit_nov_2_b_nobar_b32_s2',true,['quiz','1','',true,true],0,1,2,true,true],
  ['fit_nov_3_b_nobar_b36_s2',true,['quiz','1','',true,true],0,1,2,true,true],
  ['loss_nov_3_b_nobar_b36_s2',true,['quiz','1','',true,true],0,1,2,true,true]
 ]);
 assert.deepEqual(r.default,[2,0,false,'0']);
});

test('Individual-match gym mass novice three needs two adjustable cross pulleys, not one', {skip}, async()=>{
 const r=await inChrome(oldState('en',[]),'en',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 go('catalog');click('#toq');select('goal','mass');select('level','nov');select('days','3');select('fitKit','gym-full');
 R.list=q('#qfit-inventory').textContent;
 click('#qgo');R.one=[view,q('#qfit-status').textContent,!!q('#pstart')];
 select('fitCross','1');click('#qgo');R.two=[view,PV.gen.blockId,!!q('#pstart'),PV.gen.days.filter(d=>d.items.some(x=>x.exId==='mk-cable-pec-fly')).map(d=>d.n)];
 `,'?fit-prototype=1',true,390);
 assert.deepEqual(r.errors,[]);
 assert.match(r.list,/two adjustable pulleys/i);
 assert.equal(r.one[0],'quiz');assert.match(r.one[1],/two adjustable pulleys/i);assert.equal(r.one[2],false);
 assert.deepEqual(r.two,['preview','mass_nov_3_g_b36_s2',true,[20,23,32,35]]);
});

test('Individual-match received unverified program is not startable until the user explicitly confirms policy', {skip}, async()=>{
 const st=oldState('en',[]), b=boot();
 Object.assign(st,{goal:'loss',days:3,eqActive:'body',next:0,
  block:{id:'loss_nov_3_b_nobar_b36_s2',next:0,fitKit:'home',starterMode:2},
  prof:{goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],prio:[],acc:'none',fitPolicy:{v:2,blockId:'loss_nov_3_b_nobar_b36_s2',kit:'home'}},
  program:b.J("quizFitMatch({goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],fitKit:'home-basic'}).gen.days")});
 const r=await inChrome(st,'en',{},`
 const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
 const select=(name,value)=>{const e=q('#qf-'+name);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))};
 const old=JSON.stringify([S.program,S.workouts,S.pg]);
 R.blocked=[!!q('#qfit-workout-kit'),!q('#start'),!S.active];
 startW(0);R.direct=!S.active;
 click('#qfit-rematch');R.unknown=q('#qf-fitNoJump').value;
 select('fitKit','home-basic');click('#qgo');R.unconfirmed=[view,q('#qfit-status').textContent,JSON.stringify([S.program,S.workouts,S.pg])===old];
 select('fitNoJump','1');click('#qgo');click('#pstart');R.confirmed=[view,!!q('#start'),S.prof.fitPolicy.noJump,JSON.stringify(S.workouts)===JSON.parse(old).map(JSON.stringify)[1]];
 `,'',true,390);
 assert.deepEqual(r.errors,[]);
 assert.deepEqual(r.blocked,[true,true,true]);assert.equal(r.direct,true);assert.equal(r.unknown,'unknown');
 assert.equal(r.unconfirmed[0],'quiz');assert.match(r.unconfirmed[1],/confirm.*required/i);assert.equal(r.unconfirmed[2],true);
 assert.deepEqual(r.confirmed,['today',true,true,true]);
});

test('Individual-match cold reopen keeps partial fit evidence and never retags a marker-free shelf plan', {skip}, async()=>{
 const id='loss_nov_3_b_nobar_b36_s2', b=boot();
 for(const [mark,expected] of [[{fitNoJump:1},'1'],[{fitKit:'unrecognized-kit'},'unknown'],[{fitNoJump:'invalid'},'unknown'],[{},null]]){
  const st=oldState('en',[]);
  Object.assign(st,{goal:'loss',days:3,eqActive:'body',next:0,block:{id,next:0,starterMode:2,...mark},
   prof:{goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],prio:[],acc:'none'},
   program:b.J("quizFitMatch({goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],fitKit:'home-basic'}).gen.days")});
  if(mark.fitNoJump===1){
   const card=st.program[0].items.find(x=>x.exId==='walk-brisk');
   assert.ok(card,'red scenario must contain an actual incoming jump');
   card.exId='jump';
  }
  const r=await inChrome(st,'en',{},`
   const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
   const existing=JSON.stringify([S.program,S.workouts]);
   const status=()=>[!!q('#qfit-rematch'),!!q('#start'),quizFitPolicyAssess(S).status,S.block.fitNeedsReview??0,S.block.fitNoJump??0,S.block.fitKit??null];
   if(!sessionStorage.getItem('fit-self-reopen')){
    sessionStorage.setItem('fit-self-reopen',JSON.stringify(status()));save();location.reload();await new Promise(()=>{});
   }
   R.initial=JSON.parse(sessionStorage.getItem('fit-self-reopen'));R.after=status();R.sourceHadJump=S.program[0].items.some(x=>x.exId==='jump');
   if(q('#qfit-rematch')){
    startW(0);R.direct=[!S.active,JSON.stringify([S.program,S.workouts])===existing];
    click('#qfit-rematch');R.preference=q('#qf-fitNoJump').value;
    click('#qgo');R.noStart=[view,!q('#pstart'),!S.active];
   }else{
    click('#start');R.started=[S.active?.blk,S.active?.starterMode,!!S.prof.fitPolicy];
   }
  `,'',true,390);
  assert.deepEqual(r.errors,[],JSON.stringify(mark));
  const result=expected===null?[false,true,'legacy',0,0,null]:[true,false,'review',1,expected==='1'?1:0,null];
  assert.deepEqual(r.initial,result,JSON.stringify(mark));assert.deepEqual(r.after,result,JSON.stringify(mark));assert.equal(r.sourceHadJump,mark.fitNoJump===1);
  if(expected===null)assert.deepEqual(r.started,[id,2,false]);
  else{
   assert.deepEqual(r.direct,[true,true]);assert.equal(r.preference,expected);
   assert.deepEqual(r.noStart,['quiz',true,true]);
  }
 }
});

test('Individual-match missing, malformed or unknown block ID does not erase an explicit no-jump review', {skip}, async()=>{
 const b=boot();
 const matrix=[
  [undefined,{fitNoJump:1},null,'1'],
  [null,{fitNoJump:1},null,'1'],
  ['',{fitNoJump:1},null,'1'],
  [42,{fitNoJump:1},null,'1'],
  ['not a block!',{fitNoJump:1},null,'1'],
  ['unknown_block_b36',{fitNoJump:1},'unknown_block_b36','1'],
  [undefined,{fitKit:'unknown-type'},null,'unknown'],
  [undefined,{},null,null]
 ];
 for(const [id,markers,keptId,preference] of matrix){
  const st=oldState('en',[]);
  Object.assign(st,{goal:'loss',days:3,eqActive:'body',next:0,block:{id,next:0,starterMode:2,...markers},
   prof:{goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],prio:[],acc:'none'},
   program:b.J("quizFitMatch({goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],fitKit:'home-basic'}).gen.days")});
  const card=st.program[0].items.find(x=>x.exId==='walk-brisk');assert.ok(card);card.exId='jump';
  const r=await inChrome(st,'en',{},`
    const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
    const state=()=>[S.block?.id??null,S.block?.fitNeedsReview??0,S.block?.fitNoJump??0,!!q('#start'),quizFitPolicyAssess(S).status];
    if(!sessionStorage.getItem('fit-invalid-id')){
     sessionStorage.setItem('fit-invalid-id',JSON.stringify(state()));save();location.reload();await new Promise(()=>{});
    }
    R.initial=JSON.parse(sessionStorage.getItem('fit-invalid-id'));R.reopen=state();
    if(q('#qfit-rematch')){
     const before=JSON.stringify([S.program,S.workouts,S.pg]);
     startW(0);R.blocked=[!S.active,JSON.stringify([S.program,S.workouts,S.pg])===before,S.program[0].items.some(x=>x.exId==='jump')];
     click('#qfit-rematch');R.preference=q('#qf-fitNoJump').value;
     click('#qgo');R.still=[view,!q('#pstart'),!S.active];
    }else{
     click('#start');R.normal=[!!S.active,!S.prof.fitPolicy];
    }
  `,'',true,390);
  const description=JSON.stringify([id,markers]);assert.deepEqual(r.errors,[],description);
  const result=preference===null?[null,0,0,true,'legacy']:[keptId,1,preference==='1'?1:0,false,'review'];
  assert.deepEqual(r.initial,result,description);assert.deepEqual(r.reopen,result,description);
  if(preference===null)assert.deepEqual(r.normal,[true,true]);
  else{
   assert.deepEqual(r.blocked,[true,true,true]);assert.equal(r.preference,preference);
   assert.deepEqual(r.still,['quiz',true,true]);
  }
 }
});

test('Individual-match newer ID-less legacy sync cannot start jumps over known strict; history still merges', {skip}, async()=>{
 const id='loss_nov_3_b_nobar_b36_s2',b=boot(),st=oldState('en',[]);
 Object.assign(st,{goal:'loss',days:3,eqActive:'body',next:0,progAt:100,updatedAt:100,
  block:{id,next:0,starterMode:2,fitKit:'home',fitNoJump:1},
  prof:{goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],prio:[],acc:'none',fitPolicy:{v:1,assignment:'fixture-assignment-1',blockId:id,kit:'home',noJump:true}},
  program:b.J("quizFitMatch({goal:'loss',level:'nov',days:3,place:'b',bar:'0',lim:[],fitKit:'home-basic',fitNoJump:'1'}).gen.days")});
 const r=await inChrome(st,'en',{},`
  const q=s=>document.querySelector(s),click=s=>{const e=q(s);if(!e)throw Error('Missing '+s);e.click()};
  const source=await fetch('sync.js').then(r=>r.text()),end='  init();'+String.fromCharCode(10)+'})();';
  if(!source.includes(end))throw Error('Unexpected sync bootstrap');
  localStorage.setItem('gc_auth','synthetic-fit-policy-check');
  (0,eval)(source.replace(end,'window.testMergeIncomingFit=applyMerged;'+String.fromCharCode(10)+'})();'));
  const incoming=JSON.parse(JSON.stringify(S));
  incoming.block={next:0};delete incoming.prof.fitPolicy;
  incoming.progAt=200;incoming.updatedAt=200;
  const cardio=incoming.program[0].items.find(i=>i.exId==='walk-brisk');if(!cardio)throw Error('No walking exercise in fixture');
  cardio.exId='jump';incoming.workouts.push({id:'fixture-remote-workout',start:200,end:201,items:[]});
  const old=JSON.stringify(S.program);
  window.testMergeIncomingFit(incoming,200);save();go('today');
  R.after=[S.block.id,S.prof.fitPolicy?.noJump??null,JSON.stringify(S.program)===old,S.workouts.map(w=>w.id),!!q('#start'),!!q('#qfit-workout-kit')];
  click('#start');
  R.started=[!!S.active,S.active?.starterMode??null,S.active?.items.some(x=>x.exId==='jump'),S.active?.items.some(x=>x.exId==='walk-brisk')];
 `,'',true,390);
 assert.deepEqual(r.errors,[]);
 assert.deepEqual(r.after,[id,true,true,['h1','fixture-remote-workout'],true,true]);
 assert.deepEqual(r.started,[true,2,false,true]);
});
