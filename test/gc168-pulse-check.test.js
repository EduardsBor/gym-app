'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), crypto=require('node:crypto'), vm=require('node:vm'), fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../pulse-check.html'),'utf8');
const inline=html.match(/<script>([\s\S]+?)<\/script>/)[1];
function setup({secure=true,available=true,cancel=false,paused=false}={}) {
  const ui={status:{},start:{},stop:{disabled:true}}, link={}, events={};
  let asks=0, closes=0, expire=null, resume=null;
  const ch={value:new DataView(Uint8Array.of(0,0).buffer), addEventListener(k,fn){link[k]=fn},removeEventListener(k,fn){assert.equal(link[k],fn);delete link[k]},startNotifications:async()=>{}};
  const gatt={connected:false,async connect(){if(paused)await new Promise(r=>{resume=r});this.connected=true;return this},async getPrimaryService(k){assert.equal(k,'heart_rate');return{async getCharacteristic(k){assert.equal(k,'heart_rate_measurement');return ch}}},disconnect(){this.connected=false;closes++}};
  const device={gatt,addEventListener(k,fn){link[k]=fn},removeEventListener(k){delete link[k]}};
  vm.runInNewContext(inline,{document:{querySelector:q=>ui[q.slice(1)]},isSecureContext:secure,navigator:{bluetooth:available?{async requestDevice(opts){asks++;assert.equal(opts.filters[0].services[0],'heart_rate');if(cancel)throw Object.assign(Error(),{name:'NotFoundError'});return device}}:null},
    addEventListener:(k,f)=>events[k]=f,setTimeout:fn=>{expire=fn;return 1},clearTimeout:()=>expire=null});
  return {ui,link,events,ch,gatt,asks:()=>asks,closes:()=>closes,expire:()=>expire(),resume:()=>resume()};
}
test('standalone page uses a hash-lock CSP and no APIs for storage, transmission, or account access',()=>{
  const digest=crypto.createHash('sha256').update(inline).digest('base64');
  assert.ok(html.includes("script-src 'sha256-"+digest+"'"));
  assert.ok(html.includes("connect-src 'none'"));
  assert.doesNotMatch(inline,/\b(?:fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB|console)\b/);
});
test('button only requests HR device, invalid sample ignored, first valid sample disconnects without showing value',async()=>{
  const x=setup();assert.equal(x.asks(),0);await x.ui.start.onclick();assert.equal(x.asks(),1);
  x.link.characteristicvaluechanged({target:x.ch});assert.equal(x.closes(),0);
  x.ch.value=new DataView(Uint8Array.of(1,123,0).buffer);
  x.link.characteristicvaluechanged({target:x.ch});
  assert.match(x.ui.status.textContent,/получен/);assert.doesNotMatch(x.ui.status.textContent,/123/);
  assert.equal(x.closes(),1);assert.equal(x.link.characteristicvaluechanged,undefined);
});
test('unavailable, cancel, timeout and leaving the page have distinct exits',async()=>{
  for(const cfg of [{secure:false},{available:false}]){const x=setup(cfg);assert.ok(x.ui.start.disabled);await x.ui.start.onclick();assert.equal(x.asks(),0)}
  const y=setup({cancel:true});await y.ui.start.onclick();assert.match(y.ui.status.textContent,/не выбран/);assert.equal(y.ui.start.disabled,false);
  const x=setup();await x.ui.start.onclick();x.expire();assert.match(x.ui.status.textContent,/не передал/);assert.equal(x.closes(),1);
  await x.ui.start.onclick();x.events.pagehide();assert.equal(x.closes(),2);
});
test('stop during asynchronous connect closes a late GATT link without reading a sample',async()=>{
  const x=setup({paused:true}), flight=x.ui.start.onclick();
  await new Promise(setImmediate);x.ui.stop.onclick();x.resume();await flight;
  assert.equal(x.gatt.connected,false);assert.equal(x.closes(),1);assert.equal(x.link.characteristicvaluechanged,undefined);
});
