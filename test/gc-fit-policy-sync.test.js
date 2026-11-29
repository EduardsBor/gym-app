'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {boot,read}=require('./fixtures/tf1-boot.js');
const clone=x=>JSON.parse(JSON.stringify(x));
const ID='loss_nov_3_b_nobar_b36_s2';
const other='fit_nov_3_b_nobar_b36_s2';
function state({id=ID,strict=true,assignment='fit-assignment-0001',progAt=100,next=0}={}){
 const b=boot(),goal=id===ID?'loss':'fit', q={goal,level:'nov',days:3,place:'b',bar:'0',lim:[],prio:[],acc:'none'};
 const program=b.J(`quizFitMatch(${JSON.stringify({...q,fitKit:'home-basic',fitWarmKit:'1',fitNoJump:strict?'1':'0'})}).gen.days`);
 const prof={...q,fitPolicy:{v:1,assignment,blockId:id,kit:'home',noJump:strict}};
 return {goal,days:3,prof,program,progAt,updatedAt:progAt,block:{id,next,fitKit:'home',starterMode:2,...(strict?{fitNoJump:1}:{})},next,
  custom:[],body:[],workouts:[{id:'local-log',start:2,end:3,items:[]}],pg:{}};
}
const sanitized=s=>{const r=clone(s);delete r.prof.fitPolicy;delete r.block.fitKit;delete r.block.fitNoJump;return r};
function merge(local,remote,{fresh=false}={}){
 const b=boot({state:local});
 const sync=read('sync.js');
 assert.match(sync,/  init\(\);\n\}\)\(\);\s*$/);
 vm.runInContext(sync.replace(/  init\(\);\n\}\)\(\);\s*$/,'  window.qaMerge=applyMerged; window.qaFresh=applyRemoteFresh;\n})();'),b.ctx,{filename:'sync.js'});
 if(fresh)b.ctx.qaFresh(clone(remote));else b.ctx.qaMerge(clone(remote),remote.updatedAt);
 return [b.J('S'),b.J('quizFitPolicyAssess(S).status')];
}
const remoteLog={id:'remote-log',start:4,end:5,items:[]};
const phaseHasJump=s=>s.program[0].items.some(x=>['jump','jump-rope'].includes(x.exId));

test('fit-policy synthetic sync: equal and newer stamps preserve explicit no-jump on the same assignment',()=>{
 const A=state();
 for(const stamp of [100,200]){
  const R=sanitized(A);R.progAt=stamp;R.updatedAt=stamp;R.block.next=2;R.next=2;R.workouts.push(remoteLog);
  // JSONB/network serialization can reorder an otherwise identical day object.
  R.program[0]=Object.fromEntries(Object.entries(R.program[0]).reverse());
  const [M,status]=merge(A,R);
  assert.equal(status,'ready');assert.equal(M.prof.fitPolicy.noJump,true);
  assert.equal(M.block.next,stamp===100?0:2);assert.equal(M.next,stamp===100?0:2);
  assert.deepEqual(M.workouts.map(w=>w.id),['local-log','remote-log']);
 }
});

test('fit-policy synthetic sync: missing/invalid or lowered incoming flags do not override the active known strict assignment',()=>{
 const A=state({next:1});A.active={id:'in-progress',blk:ID,items:[]};
 for(const kind of ['missing','invalid','downgraded','shortWarm','shortMain']){
  const R=sanitized(A);delete R.active;
  if(kind==='invalid')R.prof.fitPolicy={v:99,assignment:'invalid-policy',blockId:ID,kit:'home',noJump:false};
  if(kind==='downgraded')R.prof.fitPolicy={...A.prof.fitPolicy,noJump:false};
  if(kind==='shortWarm'||kind==='shortMain'){
   R.prof.fitPolicy=A.prof.fitPolicy;
   if(kind==='shortWarm')R.program[0].wu.mob=[];else R.program[0].items.pop();
  }else R.program[0].items[0].exId='jump';
  R.progAt=R.updatedAt=300;R.next=R.block.next=7;R.workouts.push(remoteLog);
  const [M,status]=merge(A,R);
  assert.equal(status,'ready',kind);assert.equal(M.prof.fitPolicy.noJump,true,kind);
  assert.equal(M.block.next,1,kind);assert.equal(M.next,1,kind);
  assert.equal(phaseHasJump(M),false,kind);assert.equal(M.active.id,'in-progress',kind);
  assert.deepEqual(M.workouts.map(w=>w.id),['local-log','remote-log'],kind);
 }
});

test('fit-policy synthetic sync: different assignments never inherit old strict policy; malformed replacements preserve current',()=>{
 const A=state();
 const next=state({id:other,strict:false,assignment:'fit-assignment-0002',progAt:250});
 const [B,status]=merge(A,next);
 assert.equal(status,'ready');assert.equal(B.block.id,other);assert.equal(B.prof.fitPolicy.noJump,false);
 const invalid=clone(next);invalid.prof.fitPolicy.blockId=ID;
 const [kept,keptStatus]=merge(A,invalid);
 assert.equal(keptStatus,'ready');assert.equal(kept.block.id,ID);
 const legacy=sanitized(next),[C,ordinary]=merge(A,legacy);
 assert.equal(ordinary,'legacy');assert.equal(C.block.id,other);assert.equal(C.prof.fitPolicy,undefined);
 const explicit=state({strict:false,assignment:'fit-assignment-0003',progAt:300});
 const [D,newStatus]=merge(A,explicit);
 assert.equal(newStatus,'ready');assert.equal(D.prof.fitPolicy.noJump,false);
});

test('fit-policy synthetic fresh current client: prof-only valid policy works; ambiguous or incomplete does not start; ordinary shelf is not tagged',()=>{
 const A=state(),blank={workouts:[],custom:[],body:[]};
 const profOnly=clone(A);delete profOnly.block.fitKit;delete profOnly.block.fitNoJump;profOnly.block.starterMode=1;
 const [incoming,ready]=merge(blank,profOnly,{fresh:true});
 assert.equal(ready,'ready');assert.equal(incoming.prof.fitPolicy.noJump,true);
 const rebooted=boot({state:incoming});
 assert.equal(rebooted.J('S.block.starterMode'),2);
 assert.equal(rebooted.J('starterSessionContext(null,S.prof).starterMode'),2);
 assert.equal(rebooted.J("starterReplacementOk(null,'jump')"),false);
 const markedButMissing=clone(A);delete markedButMissing.prof.fitPolicy;
 assert.equal(merge(blank,markedButMissing,{fresh:true})[1],'review');
 const bad=clone(A);delete bad.program[0].cd;
 assert.equal(merge(blank,bad,{fresh:true})[1],'review');
 const ordinary=sanitized(A);
 const [shelf,shelfStatus]=merge(blank,ordinary,{fresh:true});
 assert.equal(shelfStatus,'legacy');assert.equal(shelf.prof.fitPolicy,undefined);
});

test('fit-policy partial metadata remains review evidence after normalizing and does not copy arbitrary marker values',()=>{
 const original=state(),blank={workouts:[],custom:[],body:[]};
 for(const [markers,strict] of [[{fitNoJump:1},true],[{fitKit:'unrecognized-kit'},false],[{fitNoJump:'invalid'},false]]){
  const raw=sanitized(original);Object.assign(raw.block,markers);
  const [incoming,status]=merge(blank,raw,{fresh:true});
  assert.equal(status,'review');
  const current=boot({state:incoming});
  assert.equal(current.J('quizFitPolicyAssess(S).status'),'review');
  assert.equal(current.J('quizFitPolicyStrict(S)'),strict);
  assert.equal(current.J('S.block.fitNeedsReview'),1);
  assert.equal(current.J('S.block.fitKit??null'),null);
  assert.equal(current.J('S.block.fitNoJump??0'),strict?1:0);
 }
});

test('fit-policy normalizer keeps id-less review evidence without inventing an ID or tagging a legacy plan',()=>{
 const original=state(),blank={workouts:[],custom:[],body:[]};
 const cases=[[undefined,{fitNoJump:1},null,true],[null,{fitNoJump:1},null,true],
  [42,{fitNoJump:1},null,true],['', {fitNoJump:1},null,true],['not valid!', {fitNoJump:1},null,true],
  ['unknown_block_b36',{fitNoJump:1},'unknown_block_b36',true],[undefined,{fitKit:'odd-shape'},null,false]];
 for(const [id,marker,keptId,strict] of cases){
  const raw=sanitized(original);raw.block={id,next:0,...marker};
  const [received,status]=merge(blank,raw,{fresh:true});
  assert.equal(status,'review');
  const current=boot({state:received});
  assert.equal(current.J('S.block?.id??null'),keptId);
  assert.equal(current.J('S.block?.fitNeedsReview'),1);
  assert.equal(current.J('quizFitPolicyAssess(S).status'),'review');
  assert.equal(current.J('quizFitPolicyStrict(S)'),strict);
  current.run('migrateBlockState(S)');
  assert.equal(current.J('quizFitPolicyAssess(S).status'),'review');
  assert.equal(current.J('quizFitPolicyStrict(S)'),strict);
 }
 const ordinary=sanitized(original);ordinary.block={next:0};
 assert.equal(boot({state:ordinary}).J('quizFitPolicyAssess(S).status'),'legacy');
});

test('fit-policy newer marker-free sync cannot replace known strict when the different assignment is unproven',()=>{
 const A=state({next:1});
 for(const id of [undefined,null,'',42,'unrecognized_block_b36',other]){
  const R=sanitized(A);
  R.block={id,next:3};R.program[0].items[0].exId='jump';R.next=3;R.progAt=R.updatedAt=1000;
  R.workouts.push(remoteLog);
  const [S,status]=merge(A,R);
  assert.equal(status,'ready',String(id));assert.equal(S.prof.fitPolicy.noJump,true,String(id));
  assert.equal(S.block.id,ID,String(id));assert.equal(S.block.next,1,String(id));assert.equal(S.next,1,String(id));
  assert.equal(phaseHasJump(S),false,String(id));assert.deepEqual(S.workouts.map(w=>w.id),['local-log','remote-log']);
 }
 const next=sanitized(state({id:other,progAt:1500}));
 next.workouts.push(remoteLog);
 const [S,status]=merge(A,next);
 assert.equal(status,'legacy');assert.equal(S.block.id,other);
 assert.equal(S.prof.fitPolicy,undefined);assert.equal(S.prof.goal,'fit');
 assert.deepEqual(S.workouts.map(w=>w.id),['local-log','remote-log']);
});
