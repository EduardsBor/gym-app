'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');
test('30i route manifest is all-or-nothing, excludes other goals and does not use a query flag',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const rows=['nov','mid','adv'].flatMap((level,i)=>['g','b'].flatMap(place=>[2,3,4].map(days=>({
  q:{goal:'fit',level,place,days,bar:'0'},
  id:'fit_gf_'+'bma'[i]+'_'+(place==='b'?'h':'g')+days+'_30i'
 }))));
 const release=Object.fromEntries(rows.map(({id})=>[id,true]));
 const ready=(q,r=release)=>b.J('coach30iRoute('+JSON.stringify(q)+','+JSON.stringify(r)+')');
 for(const {q,id} of rows){
  assert.equal(ready(q),id);
  for(const goal of ['str','mass','loss'])assert.equal(ready({...q,goal}),null);
 }
 const {q,id}=rows[0]; const partial={...release};delete partial[id];
 assert.equal(ready(rows[1].q,partial),null);
 assert.equal(ready({...q,days:5}),null);
 assert.equal(ready({...q,place:'b',bar:'1'}),null);
 assert.equal(b.J('typeof quizFitEnabled'), 'undefined');
});
test('a saved 30i home plan keeps the no-bar rule without changing the saved day',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const actual=b.J(`(()=>{
  const day={items:[{exId:'bwsq'}],wu:{mob:[{id:'w_scpull',dose:'6'}]},cd:{stretch:[{id:'dead-hang',dose:'30 с'}]}};
  S.prof={place:'b',bar:'0',lim:[]};
  function inspect(id){
   S.block={id};
   const shown=blockNoBarSavedDay(day);
   return [shown.wu.mob.map(x=>x.id),shown.cd.stretch.map(x=>x.id),day.wu.mob[0].id,day.cd.stretch[0].id];
  }
  return [inspect('fit_gf_b_h2_30i'),inspect('fit_gf_b_g2_30i'),inspect('fit_gf_b_h5_30i')];
 })()`);
 assert.deepEqual(actual,[
  [['mk-prone-y-t-raises'],['thoracic-rotation'],'w_scpull','dead-hang'],
  [['w_scpull'],['dead-hang'],'w_scpull','dead-hang'],
  [['w_scpull'],['dead-hang'],'w_scpull','dead-hang'],
 ]);
});
test('ordinary questionnaire integrates all 18 RELEASE FIXTURES without mutating state at preview',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const results=b.J(`(()=>{
   const variants=['nov','mid','adv'].flatMap((level,i)=>['g','b'].flatMap(place=>[2,3,4].map(days=>({
    level,place,days,id:'fit_gf_'+'bma'[i]+'_'+(place==='b'?'h':'g')+days+'_30i'
   }))));
   const manifest=Object.fromEntries(variants.map(a=>[a.id,true]));
   const genuinelyReleased=coach30iRoute;
   coach30iRoute=(q)=>genuinelyReleased(q,manifest);
   for(const a of variants){
    registerBlock({id:a.id,goal:'fit',level:a.level,place:a.place,pullup_bar:false,days_per_week:a.days,
     coachEdition:'30i',coachEquipment:['Пол'],coachNoJump:true,duration_label:'40–60 мин',
     workouts:Array.from({length:a.days===2?32:36},(_,i)=>({n:i+1,
      items:[{exId:'bwsq',sets:2,min:8,max:12,rest:60}],shelf_wu:{mob:[]},shelf_cd:{stretch:[]}}))});
   }
   const before=JSON.stringify(S), out=[];
   for(const a of variants){
    Q={...questionnaireSeed(),...a,goal:'fit',bar:'0',lim:[],acc:'none'};quiz();$('#qgo').onclick();
    out.push([a.id,PV?.gen?.blockId,PV?.gen?.days?.length,!!PV?.pr?.coachPreview,$('#pstart').disabled,JSON.stringify(S)===before]);
   }
   $('#coach30i-kit-confirm').checked=false;$('#pstart').onclick();out.push(JSON.stringify(S)===before);
   $('#coach30i-kit-confirm').checked=true;$('#coach30i-kit-confirm').onchange();$('#pstart').onclick();
   out.push([S.block.id,S.program.length]);
   return out;
 })()`);
 for(const [id,shown,count,preview,disabled,unchanged] of results.slice(0,18)){
  assert.equal(id,shown);assert.equal(count,id.includes('2_30i')?32:36);
  assert.ok(preview&&disabled&&unchanged);
 }
 assert.equal(results[18],true);
 assert.deepEqual(results[19],['fit_gf_a_h4_30i',36]);
 const cold=boot({state:JSON.parse(b.store.get('gym'))});
 assert.deepEqual(cold.J('[S.block.id,S.program.length,S.program[0].items[0].exId]'),['fit_gf_a_h4_30i',36,'bwsq']);
});
test('30i matching rejects missing catalog content and unsupported restrictions',()=>{
 const b=boot();
 const result=b.J(`(()=>{
 const q={goal:'fit',level:'adv',place:'b',days:2,bar:'0',lim:[],acc:'none'};
 const id='fit_gf_a_h2_30i';
 const empty=coach30iMatch(q,id+'_missing').status;
 registerBlock({id,goal:'fit',level:q.level,place:q.place,pullup_bar:false,days_per_week:2,
   coachEdition:'30i',coachEquipment:['Пол'],coachNoJump:false,workouts:Array.from({length:32},(_,i)=>({n:i+1,
      items:[{exId:'unknown-fixture',sets:2,min:8,max:12,rest:60}],shelf_wu:{mob:[]},shelf_cd:{stretch:[]}}))});
 return [empty,coach30iMatch(q,id).status,coach30iMatch({...q,lim:['k']},id).status,
  coach30iMatch({...q,acc:'back'},id).status,coach30iMatch({...q,fitNoJump:'1'},id).status];
 })()`);
 assert.deepEqual(result,['CONTENT_CONFLICT','CONTENT_CONFLICT','RESTRICTION_NOT_COVERED','RESTRICTION_NOT_COVERED','JUMP_REQUIRED']);
});
test('home 4-day week three asks at workout start and reloads the chosen exact workload',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const actual=b.J(`(()=>{
  const id='fit_gf_b_h4_30i',ns=[5,6,6,6], totals=[14,18,16,17];
  S.block={id,next:8,passAt:1};S.prof={goal:'fit',place:'b',bar:'0',lim:[]};eqOnProgramApplied(S.prof);
  S.program=Array.from({length:36},(_,i)=>({n:i+1,name:'Тренировка '+(i+1),items:[
    ...Array.from({length:ns[i-8]||5},(_,k)=>({exId:'bwsq',sets:k===0?(totals[i-8]||13)-2*((ns[i-8]||5)-1):2,min:8,max:12,rest:60})),
    {exId:'walk-brisk',sets:1,min:10,max:16,rest:0,cardio:1}]}));
  const dose=(i)=>coach30iWeek3Day(S,i).items.filter(x=>!x.cardio).reduce((n,x)=>n+x.sets,0);
  const untouched=JSON.stringify(S.program);
  startW(8);const before=[!!S.active,S.block.coachWeek3??null];
  $('#coach30i-week-cancel').onclick();const cancel=[!!S.active,S.block.coachWeek3??null];
  startW(8);$('#coach30i-week-light').onclick();
  return {before,cancel,doses:[dose(7),dose(8),dose(9),dose(10),dose(11),dose(12)],
   first:S.active.items.map(x=>x.sets.length),next:S.block.next,unchanged:JSON.stringify(S.program)===untouched};
 })()`);
 assert.deepEqual(actual,{before:[false,null],cancel:[false,null],doses:[13,10,12,12,12,13],first:[2,2,2,2,2,1],next:8,unchanged:true});
 const reload=boot({state:JSON.parse(b.store.get('gym'))});
 assert.deepEqual(reload.J("[S.block.coachWeek3,S.active.items[0].sets.length,S.program[8].items[0].sets]"),['light',2,6]);
});
