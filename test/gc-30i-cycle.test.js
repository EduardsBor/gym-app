'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');
test('30i Y–T counts cycles, keeps past reps separate, and survives workout finish',()=>{
 const b=boot();
 assert.deepEqual(b.failed,[]);
 const first=b.J(`(()=>{
  const id='mk-prone-y-t-raises';
  const base={exId:id,sets:2,min:6,max:10,rest:60},cycle=itemFromBlock({...base,unit:'cycles',shelfNote:'Один цикл — подъём в Y и подъём в T.'});
  const plain=itemFromBlock(base);
  const old={id:'old-rep',start:Date.now()-40000,items:[{...plain,sets:[{w:0,r:16,done:true}]}]};
  S.workouts=[old];S.weightAsked=1;S.goal='fit';S.prof={goal:'fit',place:'b',days:2,level:'mid',len:60,lim:[],bar:'0'};
  S.program=[{name:'30i dry-run',n:1,items:[cycle]}];S.next=0;armAudio=()=>{};
  startW(0);const a=S.active,it=a.items[0];
  const before=app.innerHTML.includes('Циклы')&&app.innerHTML.includes('циклов');
  exOpen('m',0);
  const dose=exInfo(exList()[EXS.pos]);
  const details=app.innerHTML.includes('Циклы')&&app.innerHTML.includes('Один цикл');
  $('#exr').value='8';exLog(false);
  return {dose:dose.unit,prescribed:setTxt(cycle),perSide:it.perSide??false,shown:before&&details,
   baseline:exInfo({src:'m',id,it:{...it,doseUnit:null}}).unit,
   noCyclePrior:lastSets(id,a.id,'cycles'),repPrior:lastSets(id,a.id)[0].r,
   recorded:it.sets[0].r,done:it.sets[0].done,activeUnit:it.doseUnit,activeId:a.id};
 })()`);
 assert.equal(first.dose,'cycles');assert.equal(first.prescribed,'2×6–10 циклов');assert.equal(first.perSide,false);
 assert.equal(first.shown,true);assert.equal(first.baseline,'reps');assert.equal(first.noCyclePrior,null);
 assert.equal(first.repPrior,16);assert.equal(first.recorded,8);assert.equal(first.done,true);assert.equal(first.activeUnit,'cycles');
 const saved=b.J(`(()=>{go('today');$('#fin').onclick();const w=S.workouts.find(x=>x.id===${JSON.stringify(first.activeId)}); const id='mk-prone-y-t-raises';return [w?.items[0]?.doseUnit,w?.items[0]?.sets[0].r,lastSets(id)[0].r,lastSets(id,null,'cycles')[0].r]})()`);
 assert.deepEqual(saved,['cycles',8,16,8]);
 const re=boot({ls:{gym:b.store.get('gym')}});
 assert.deepEqual(re.J(`S.workouts.find(w=>w.id===${JSON.stringify(first.activeId)}).items.map(it=>[it.doseUnit,it.sets[0].r])`),[['cycles',8]]);
});
