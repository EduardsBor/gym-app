'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {boot,read}=require('./fixtures/tf1-boot');
test('ACSM shelf: all 424 days resolve under the real app; old blocks and questionnaire route stay intact',()=>{
 const b=boot(); assert.deepEqual(b.failed,[]);
 const snap=b.J(`(()=>{
 const list=catalogStarters(),r={cards:[],days:0,items:0,warmCool:0,side:0,flat:0,mismatches:[],jumps:[],missing:[]};
 for(const card of list){
   const id=card.blockId, base=starterBaseId(id),B=getBlock(id),a=starterHomeContext(id,1,card.a);
   r.cards.push([id,!!getBlock(base),blockBaseForProfile(card.a)===id]);
   if(!B)continue;
   const v=validateBlock(B);if(!v.ok)r.missing.push(...v.errors);
   const p=planFromBlock(B,a), nj=starterLowImpact(p,card.a);
   B.workouts.forEach((w,i)=>{
     const d=p.days[i];r.days++;r.items+=d.items.length;
     r.warmCool+=wuRows(d.wu).length+cdRows(d.cd).length;
     if(d.n!==w.n||d.week!==w.week||d.items.length!==w.items.length)r.mismatches.push([id,i]);
     w.items.forEach((x,j)=>{
       const it=d.items[j],ex=exBy(it.exId);
       if(ex.name==='?'||it.exId!==resolveExId(x.exId)||it.sets!==x.sets||it.min!==x.min||it.max!==x.max||
          it.rest!==x.rest||!!it.perSide!==!!x.perSide||isCardio(it.exId)!==!!x.cardio||!!it.sec!==(x.unit==='sec'))r.mismatches.push([id,i,j,x,it]);
       if(it.perSide)r.side++;if(it.exId==='shelf-level-treadmill-walk')r.flat++;
     });
     for(const x of [...wuRows(d.wu),...cdRows(d.cd)])if(x.id&&exBy(x.id).name==='?')r.missing.push([id,i,x.id]);
     if(starterLowImpactAvailable(id)&&(nj.days[i].items.some(x=>starterLowImpactIsJump(x.exId))||starterLowImpactIsJump(nj.days[i].wu.cardio?.id)))r.jumps.push([id,i]);
   });
 }
 return r;
 })()`);
 assert.equal(snap.cards.length,12);
 for(const [id,oldOk,quizNew] of snap.cards){
   assert.ok(id.endsWith('_s3')&&oldOk&&!quizNew,id);
   assert.ok(read('sw.js').includes('data/blocks/shelf/'+id+'.json'),id);
 }
 assert.deepEqual(snap.mismatches,[]);
 assert.deepEqual(snap.missing,[]);
 assert.deepEqual(snap.jumps,[]);
 assert.deepEqual([snap.days,snap.items,snap.warmCool,snap.side,snap.flat],[424,3387,6303,785,12]);
});
test('gym treadmill is level without substitute video; cooldown not counted twice; strength uses three weight-aware rehearsals',()=>{
 const b=boot();const r=b.J(`(()=>{
 const flat='shelf-level-treadmill-walk',str=getBlock('str_nov_3_g_b36_s3'),a={place:'g',lim:[]};
 const days=planFromBlock(str,a).days, hyp=days.find(d=>d.items[0].exId==='hyp'),lift=days[0];
 const before=wuRows(lift.wu).slice(-3).map(r=>r.d);
 S.active={items:[{exId:lift.items[0].exId,sets:[{w:45}]}]};
 const after=wuRows(lift.wu).slice(-3).map(r=>r.d);
 S.active=null;
 const loss=planFromBlock(getBlock('loss_nov_3_g_b36_s3'),a).days.find(d=>d.items.some(i=>i.exId===flat));
 const row=cdRows(loss.cd)[0];
 return {cardio:isCardio(flat),clip:!!movekitFile(flat),gym:clipOk(flat,'g'),home:clipOk(flat,'b'),tech:[TECH[flat],TECH_EN[flat],TECH_LV[flat]].map(t=>t[0][1]),
        before,after,hyp:wuRows(hyp.wu).slice(-3).map(r=>r.d),included:row.included,extra:exHoldSec({r:row},{unit:'reps'})}
 })()`);
 assert.deepEqual([r.cardio,r.clip,r.gym,r.home,r.included,r.extra],[true,false,true,false,true,0]);
 assert.ok(r.tech.every(t=>t.includes('0%')));
 assert.ok(r.before.every(t=>t.startsWith('Лёгкий подход')));
 assert.ok(r.hyp.every(t=>!t.includes('%')));
 assert.deepEqual(r.after,['45% × 10','65% × 5','80% × 3']);
});
test('assisted pull-up and lat pulldown keep distinct doses, loads and completed sets',()=>{
 const b=boot();
 const r=b.J(`(()=>{
 const rows=catalogStarters().flatMap(c=>getBlock(c.blockId).workouts.flatMap(w=>w.items.filter(x=>x.shelfAssist)));
 const plan=itemFromBlock(rows[0]),options=shelfAssistOptions(plan,{place:'g'}).map(e=>e.id);
 const alt={...plan};shelfSwapPlan(alt,'lat');
 const sets=[{w:32,r:5,done:true},{w:32,r:5,done:false}];
 const source={...plan,ns:2,sets};
 S.block=null;S.autoW=false;
 const A={id:'f',items:[source]};
 const change=swapActiveItem(A,0,'lat');
 return {n:rows.length,options,alt:[alt.exId,alt.min,alt.max,!!alt.shelfAssist],
   change,saved:A.items.map(x=>[x.exId,x.sets.map(s=>[s.w,s.r,s.done]),x.min,x.max])};
 })()`);
 assert.equal(r.n,33);
 assert.deepEqual(r.options,['lat','pull']);
 assert.deepEqual(r.alt,['lat',8,12,false]);
 assert.equal(r.change,'split');
 assert.deepEqual(r.saved[0].slice(0,2),['assisted-pullup',[[32,5,true]]]);
 assert.deepEqual(r.saved[1],['lat',[['',12,false]],8,12]);
});
