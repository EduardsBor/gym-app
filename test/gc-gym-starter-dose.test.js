'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {boot,read}=require('./fixtures/tf1-boot.js');
const ids=['mass_nov_3_g_b36','mass_mid_4_g_b36'];
const arm=new Set('bc dbc hc concentration-curl incline-db-curl mk-ez-bar-preacher-curl cable-overhead-extension mk-cable-bar-pushdown mk-dumbbell-seated-overhead-tricep-extension mk-ez-bar-skullcrusher'.split(' '));
const readBlk=(id)=>JSON.parse(read('data/blocks/'+(id.endsWith('_s2')?'shelf/':'')+id+'.json'));
const state={lang:'ru',workouts:[],custom:[],templates:[],body:[],pg:{}};
const count=(days,filter)=>days.reduce((s,w)=>s+w.items.filter(filter).reduce((c,x)=>c+x.sets,0),0);
for(const [i,id] of ids.entries()) test('gym featured method, exact preserved fields and starts independent of legacy '+id,()=>{
 const {run,J}=boot({state});
 const ref=JSON.stringify(id);
 const b=readBlk(id), card=J('catalogFind("starter-"+'+ref+')'), revised=readBlk(card.blockId);
 const w1=revised.workouts.slice(0,revised.days_per_week);
 assert.equal(count(w1,x=>arm.has(x.exId)),i===0?6:9,'direct arm sets in week one');
 for(let j=0;j<revised.workouts.length;j++){
   const w=revised.workouts[j], before=b.workouts[j];
   const {items,est_min,...meta}=w;
   const {items:old,est_min:oldMin,...oldMeta}=before;
   assert.deepEqual(meta,oldMeta);
   const v=old.flatMap(x=>{
     const set=i===0&&arm.has(x.exId)?Math.min(x.sets,w.week<=2?1:2):
       i===1&&w.day_code.startsWith('L')&&(arm.has(x.exId)||x.exId==='mk-diamond-push-ups')?0:x.sets;
     return set?[{...x,sets:set}]:[];
   });
   assert.deepEqual(items,v);
   const newSets=new Map(items.map(x=>[x.exId,x.sets]));
   assert.equal(est_min,Math.round(10*(oldMin-old.reduce((n,x)=>n+(x.sets-(newSets.get(x.exId)||0))*(x.rest+40),0)/60))/10);
 }
 if(i===1)assert.deepEqual(revised.workouts.filter(x=>x.deload).map(x=>x.week),[6,6,6,6]);
 assert.equal(card.blockId,id+'_s2');assert.equal(getNormalLength(revised),36);
 assert.equal(J('blockIdForProfile({goal:"mass",level:'+JSON.stringify(card.a.level)+',days:'+card.a.days+',place:"g"})'),id);
 run('S.block={id:'+ref+',next:5,dueOn:"2026-12-02",passAt:1790000000000}; S.workouts=[{id:"keep"}]; S.program=null; renderBlockToday()');
 assert.deepEqual(J('[S.block.id,S.block.next,S.block.dueOn,S.workouts[0].id]'),[id,5,'2026-12-02','keep']);
 const picked=J('S.program[5].items.map(x=>x.sets)');
 assert.deepEqual(picked,b.workouts[5].items.map(x=>x.sets));
 run('preview(catalogFind("starter-"+'+ref+'),"catalog")');
 assert.equal(J('PV.gen.blockId'),id+'_s2');
 assert.equal(J('S.block.id'),id);
 run('confirm=()=>true; $("#pstart").onclick()');
 assert.deepEqual(J('[S.block.id,S.block.next,S.workouts[0].id]'),[id+'_s2',0,'keep']);
 assert.ok(read('sw.js').includes('data/blocks/'+id+'.json')&&read('sw.js').includes('data/blocks/shelf/'+id+'_s2.json'));
});
function getNormalLength(b){return b.workouts.length}

test('shelf card and preview use revised duration in RU, LV and EN while the full catalogue remains on the original',()=>{
 for(const [lang,unit] of [['ru','мин'],['lv','min'],['en','min']]){
  const {J,run}=boot({state:{...state,lang}});
  for(const [id,span] of [[ids[0],'60–70'],[ids[1],'55–80']]){
   const cardExpr='catalogFind("starter-'+id+'")';
   assert.ok(J('catalogStarterInfo('+cardExpr+',true)').includes(span+' '+unit));
   run('preview('+cardExpr+',"catalog")');
   assert.equal(J('PV.pr.a.lenLabel'),span+' мин');
   assert.equal(J('PV.gen.blockId'),id+'_s2');
   assert.ok(J('catalogCards().some(c=>blockIdForProfile(c.a)==="'+id+'")'));
  }
 }
});
