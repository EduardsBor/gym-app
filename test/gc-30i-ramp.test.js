'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');
test('30i two-set per-side prep preserves dose, rest and completion on a cold reload',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const a=b.J(`(()=>{
  S.weightAsked=1;S.prof={goal:'fit',place:'g',days:2,level:'adv',len:60,lim:[],bar:'0'};
  S.program=[{name:'30i ramp fixture',n:1,items:[{exId:'dbr',sets:2,min:8,max:12,rest:60}],
   wu:{ramp:[{exId:'dbr',coachDose:{sets:2,min:6,max:8,rest:60,perSide:true},coachNote:'Облегчённая версия первого движения.'}]}}];
  S.next=0;armAudio=()=>{};startW(0);exOpen('w',0);
  const e=exList()[EXS.pos],info=exInfo(e);
  let observed=null;startTimer=v=>observed=v;
  exLog(false);
  return [info.plan,info.rng,info.cap,info.rest,e.r.d,observed,S.active.warm.n[0],S.active.warm.c[0]];
 })()`);
 assert.deepEqual(a,[2,'6–8','Повторов на каждую сторону',60,'2×6–8 · на каждую сторону',60,1,false]);
 const re=boot({ls:{gym:b.store.get('gym')}});assert.deepEqual(re.failed,[]);
 assert.deepEqual(re.J(`(()=>{
    exOpen('w',0);const e=exList()[EXS.pos],info=exInfo(e);
    const before=[info.done,info.plan,S.active.warm.c[0]];startTimer=()=>{};exLog(false);
    return [...before,S.active.warm.n[0],S.active.warm.c[0],exInfo(e).done];
 })()`),[1,2,false,2,true,2]);
 const end=boot({ls:{gym:re.store.get('gym')}});
 assert.deepEqual(end.J('[S.active.warm.n[0],S.active.warm.c[0]]'),[2,true]);
});
test('existing shelf-style ramp keeps legacy text, counter and rest',()=>{
 const b=boot();const a=b.J(`(()=>{
  S.program=[{items:[]}];
  const r=wuRows({ramp:[{exId:'dbr',reps:'8'}]})[0];
  const info=exInfo({src:'w',r,id:'dbr',i:0});
  return [r.d,info.plan,info.rng,info.rest];
 })()`);
 assert.deepEqual(a,['Лёгкий подход × 8',1,'8',20]);
});
