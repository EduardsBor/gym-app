'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');

test('Strength: 18 exact profiles preserve 6,893 dose rows and equipment-valid catalog media',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 const actual=b.J(`(()=>{
  const errors=[],counts={plans:0,sessions:0,warm:0,lead:0,work:0,cool:0,hints:0};
  const media=new Set(),ids=new Set();
  for(const id of COACH_STRENGTH_RELEASE){
   counts.plans++;
   const p=getBlock(id);if(!p){errors.push(id+' missing file');continue}
   const q={goal:'str',level:p.level,place:p.place,days:p.days_per_week,bar:'0',lim:[],acc:'none'};
   const checks=[validateBlock(p).ok,coachStrengthRoute(q)===id,coach30iRoute(q)===null,
     coach30iMatch({...q,lim:['p']},id).status==='RESTRICTION_NOT_COVERED',
     coach30iMatch({...q,acc:'abs'},id).status==='RESTRICTION_NOT_COVERED'];
   if(!checks.every(Boolean))errors.push(id+' eligibility');
   const m=coach30iMatch(q,id);
   if(m.status!=='match'){errors.push(id+' '+m.status);continue}
   if(m.hint)counts.hints++;
   if(!!m.hint!==(p.place==='b'&&p.level!=='nov'))errors.push(id+' hint');
   m.gen.days.forEach((d,i)=>{
    const w=p.workouts[i],prefix=id+'/'+d.n;
    counts.sessions++;
    if(d.n!==w.n||d.week!==w.week||!!d.deload!==!!w.deload||d.items.length!==w.items.length)
      errors.push(prefix+' session');
    const checkMedia=(id)=>{
      ids.add(id);const f=movekitFile(id,p.place);
      if(!f||!catalogHasEx(id)||!eqAvail(id,p.place))errors.push(prefix+' media '+id);
      else media.add(f);
    };
    const phases=[[wuRows(d.wu),w.shelf_wu.mob,'warm'],[cdRows(d.cd),w.shelf_cd.stretch,'cool']];
    for(const [rs,raw,key] of phases){
     counts[key]+=rs.length;
     if(rs.length!==raw.length)errors.push(prefix+' '+key+' count');
     rs.forEach((r,j)=>{if(r.id!==raw[j]?.id||r.d!==strengthDose(raw[j].coachStrengthPhase)||r.x!==raw[j].note)errors.push(prefix+' '+key+' dose');checkMedia(r.id)});
    }
    counts.work+=d.items.length;
    d.items.forEach((r,j)=>{
     const x=w.items[j];checkMedia(r.exId);
     if(JSON.stringify([r.exId,r.sets,r.min,r.max,r.rest,!!r.sec,!!r.perSide,r.shelfEffort,r.shelfNote])!==
        JSON.stringify([x.exId,x.sets,x.min,x.max,x.rest,x.unit==='sec',x.perSide,x.shelfEffort,x.shelfNote]))errors.push(prefix+' work dose '+j);
     counts.lead+=r.coachLeadIn?.length||0;
     if(JSON.stringify(r.coachLeadIn)!==JSON.stringify(x.coachLeadIn))errors.push(prefix+' ramp anchor '+j);
    });
   });
  }
  return {counts,errors,ids:ids.size,media:media.size};
 })()`);
 assert.deepEqual(actual.errors,[]);
 assert.deepEqual(actual.counts,{plans:18,sessions:624,warm:1872,lead:1022,work:2751,cool:1248,hints:6});
 assert.equal(actual.ids,41);assert.equal(actual.media,40);
});

test('Strength route does not change Fit or opt existing bar-equipped paths into new blocks',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 assert.equal(b.run("coachExactRoute({goal:'fit',level:'nov',place:'b',days:2,bar:'0'})"),'fit_gf_b_h2_30i');
 assert.equal(b.run("coachExactRoute({goal:'str',level:'nov',place:'b',days:2,bar:'1'})"),null);
 assert.equal(b.run("coachExactRoute({goal:'str',level:'nov',place:'g',days:5,bar:'0'})"),null);
 assert.equal(b.run("coachExactRoute({goal:'mass',level:'nov',place:'g',days:2,bar:'0'})"),'mass_coach_n_g2_v1');
});
