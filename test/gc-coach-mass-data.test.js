'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {boot}=require('./fixtures/tf1-boot');
const dir=path.join(__dirname,'../data/blocks/coachmass');
const plans=fs.readdirSync(dir).filter(x=>x.endsWith('.json')).sort().map(f=>JSON.parse(fs.readFileSync(path.join(dir,f))));
const workbook='001ef348e757be5df590c303817cb8b78c3e298f403955a9650a5b46cb37ff84';
test('Mass workbook revision 01.12.2026b: 18 exact plans, equipment, all 624 sessions and 8,957 dose rows',()=>{
 assert.equal(plans.length,18);
 const b=boot();assert.deepEqual(b.failed,[]);
 const actual=b.J(`(()=>{
  const blocks=${JSON.stringify(plans)};
  const result={sessions:0,warm:0,lead:0,work:0,cool:0,errors:[]};
  const media=new Set(),places=new Set(),ids=new Set();
  for(const p of blocks){
   const {id,place,workouts}=p;
   if(!validateBlock(p).ok)result.errors.push(id+' invalid block');
   if(workouts.length!==(p.days_per_week===2?32:36))result.errors.push(id+' invalid count');
   if(!p.coachEquipment.length||((place==='d')!==Boolean(p.coachHint)))result.errors.push(id+' equipment');
   if(place==='d'&&!p.coachEquipment.join(' ').match(/гантел.*скамь/))result.errors.push(id+' missing home equipment');
   result.sessions+=workouts.length;
   for(const w of workouts){
    result.warm+=w.shelf_wu.mob.length;
    result.cool+=w.shelf_cd.stretch.length;
    result.work+=w.items.length;
    result.lead+=w.items.reduce((n,x)=>n+(x.coachLeadIn?.length||0),0);
    const all=[...w.shelf_wu.mob.map(x=>x.id),...w.items.map(x=>x.exId),...w.shelf_cd.stretch.map(x=>x.id)];
    for(const id of all){
     let f=movekitFile(id,place);
     if(!catalogHasEx(id)||!eqAvail(id,place)||!f)result.errors.push(p.id+' workout '+w.n+' unavailable exercise '+id);
     else{media.add(f);ids.add(id);places.add(place+' '+id);}
    }
   }
  }
  return {...result,media:media.size,places:places.size,ids:ids.size};
 })()`);
 assert.deepEqual(actual,{sessions:624,warm:1872,lead:2083,work:3754,cool:1248,errors:[],media:40,places:53,ids:40});
 assert.ok(plans.every(p=>p.sourceSha256===workbook && p.coachEdition==='mass-v1'));
});

test('Mass expert home: all 32 sessions preserve exact working sets per group; own leads before both paired lifts',()=>{
 const p=plans.find(x=>x.id==='mass_coach_a_h2_v1');
 assert.equal(p.duration_label,'38–77 мин');
 assert.ok(plans.filter(x=>x!==p).every(x=>x.workouts.every(w=>!w.coachPairs)));
 for(const w of p.workouts){
  assert.deepEqual(w.coachPairs.map(seq=>Array.from(new Set(seq)).length),[3,2,2]);
  const items=new Map(w.items.map(x=>[x.exId,x]));
  for(const id of items.keys())assert.equal(w.coachPairs.flat().filter(x=>x===id).length,items.get(id).sets);
  assert.ok(items.get('dbp').coachLeadIn.length && items.get('dbr').coachLeadIn.length);
  assert.equal(items.get('dbp').rest,75);assert.equal(items.get('dbr').rest,75);
  assert.equal(items.get('dbr').perSide,true);
  assert.deepEqual(w.coachPairs[1],Array.from({length:items.get('dbp').sets},()=>['dbp','dbr']).flat());
 }
 const nine=p.workouts[8];assert.deepEqual(nine.coachPairs[0],['mk-dumbbell-step-up-low','lr','mk-dumbbell-step-up-low','lr','mk-dumbbell-step-up-low','calf-db','mk-dumbbell-step-up-low','calf-db']);
});
