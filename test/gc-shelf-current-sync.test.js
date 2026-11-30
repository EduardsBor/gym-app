'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { boot, read } = require('./fixtures/tf1-boot.js');
const owner = 'synthetic-qa-owner';
const clone = x => JSON.parse(JSON.stringify(x));
let clock = Date.UTC(2026, 10, 29, 15);
class TestDate extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const seed = () => ({lang:'ru', workouts:[], custom:[], templates:[], body:[], pg:{}, obDone:1, ownerUid:owner});
async function device(state, cloud, label) {
  const b = boot({state});
  assert.deepEqual(b.failed, []);
  const events = {};
  Object.assign(b.ctx, {
    Date:TestDate, TextEncoder, crypto:require('node:crypto').webcrypto,
    MZ_SB:{url:'https://offline-fixture.invalid',anon:'synthetic-fixture'},
    addEventListener(type, fn){events[type]=fn;},
    supabase:{createClient(){return {
      auth:{onAuthStateChange(){},async getSession(){return {data:{session:{user:{id:owner}}}};}},
      async rpc(){return {data:false,error:null};},
      from(name){
        assert.equal(name,'user_state');
        return {
          select(){return {eq(key,value){assert.equal(key,'user_id'); assert.equal(value,owner);return {async maybeSingle(){cloud.reads++;return {data:clone(cloud.row),error:null};}};}};},
          async upsert(row){assert.equal(row.user_id,owner);cloud.writes++;cloud.row=clone(row);return {error:null};}
        };
      }
    };}}
  });
  b.ctx.navigator.onLine=false;
  const source=read('sync.js');
  const end='  init();\n})();';
  assert.ok(source.includes(end));
  vm.runInContext(source.replace(end,'  window.qaSync=syncNow; window.qaInit=init();\n})();'),b.ctx,{filename:'sync.js'});
  await b.ctx.qaInit;
  assert.equal(b.ctx.mzSignedIn(),true,label);
  assert.equal(typeof events.online,'function');
  b.reconnect = async () => {
    b.ctx.navigator.onLine=true;
    await events.online();
    await b.ctx.qaSync();
  };
  b.offline = () => {b.ctx.navigator.onLine=false;};
  return b;
}
function openWorkout(b, day, reps) {
  clock+=1000;
  b.run(`startW(${day}); S.active.items[0].sets[0].done=true; S.active.items[0].sets[0].r=${reps}; $("#fin2").onclick()`);
  const w=b.J('S.workouts.at(-1)');
  assert.equal(w.dayIdx,day); assert.equal(w.items[0].sets[0].r,reps);
  return w.id;
}
const names=boot({state:seed()}).J('catalogStarters().map(c=>[c.id,c.blockId])');
assert.equal(names.length,12);
assert.equal(names.filter(([,id])=>id.endsWith('_s3')).length,12);

for (const [card,id] of names) test('new shelf: '+id+' saves and restores from two current clients',async()=>{
  const cloud={row:null,reads:0,writes:0};
  const a=await device(seed(),cloud,'source');
  a.run(`preview(catalogFind(${JSON.stringify(card)}),"catalog");confirm=()=>true;const lim=$("#limok");if(lim.onclick)lim.onclick();$("#pstart").onclick()`);
  assert.equal(a.J('S.block.id'),id);
  const total=a.J('S.program.length');
  const first=openWorkout(a,0,8);
  await a.ctx.qaSync();
  assert.equal(cloud.writes,0,'no uploads while offline');
  await a.reconnect();
  assert.equal(cloud.row.payload.block.id,id);
  assert.equal(cloud.row.payload.block.next,1);
  const b=await device(seed(),cloud,'receiver');
  await b.reconnect();
  assert.deepEqual(b.J('[S.block.id,S.block.next,S.program.length,S.workouts.map(w=>w.id)]'),[id,1,total,[first]]);
  assert.ok(b.J('S.program.every(d=>d.items.every(x=>exBy(x.exId).name!=="?"))'));
  b.offline();
  const second=openWorkout(b,1,9);
  const prevWrites=cloud.writes;
  await b.ctx.qaSync();
  assert.equal(cloud.writes,prevWrites);
  await b.reconnect();
  await a.ctx.qaSync();
  const rebooted=boot({ls:{gym:a.store.get('gym')}});
  assert.deepEqual(rebooted.J('[S.block.id,S.block.next,S.program.length,S.workouts.map(w=>w.id)]'),[id,2,total,[first,second]]);
  assert.deepEqual(rebooted.J('S.workouts.map(w=>w.items[0].sets[0].r)'),[8,9]);
});
