'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');

test('Loss home: 9 exact routes, 312 Jumping Jack blocks, easy walks only for warmup/cooldown',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 assert.deepEqual(b.J(`(()=>{
  const errors=[],counts={plans:0,sessions:0,walks:0,intervals:0};
  for(const id of COACH_LOSS_HOME_RELEASE){
   counts.plans++;
   const p=getBlock(id);if(!p){errors.push(id+' missing');continue}
   const q={goal:'loss',level:p.level,place:'b',days:p.days_per_week,bar:'0',lim:[],acc:'none'};
   const m=coach30iMatch(q,id);
   if(coachExactRoute(q)!==id||!validateBlock(p).ok||m.status!=='match'||!blockFileUrl(id).includes('/coachloss/')){errors.push(id+' routing '+m.status);continue}
   if(coach30iMatch({...q,lim:['k']},id).status!=='RESTRICTION_NOT_COVERED'||
      coach30iMatch({...q,fitNoJump:'1'},id).status!=='JUMP_REQUIRED')errors.push(id+' restrictions');
   m.gen.days.forEach((d,i)=>{
    const prefix=id+'/'+d.n;
    counts.sessions++;
    if(d.n!==p.workouts[i].n||d.week!==p.workouts[i].week)errors.push(prefix+' session');
    const dw=wuRows(d.wu),dc=cdRows(d.cd);
    if(dw[0]?.id==='walk-brisk'&&dw[0].d==='5 мин'&&dc[0]?.id==='walk-brisk'&&dc[0].d==='3 мин'&&
       [...dw,...dc].every(x=>x.id!=='jump'))counts.walks+=2;
    const c=d.items.filter(x=>isCardio(x.exId));
    if(c.length!==1||c[0]!==d.items.at(-1)||c[0].exId!=='jump'||movekitFile('jump','b')!=='jumping-jack.mp4'||
       c[0].sets!==1||c[0].min!==c[0].max||!c[0].shelfNote.startsWith(c[0].min+' серии по ')||
       (p.level==='nov'&&(c[0].min>5||!c[0].shelfNote.includes('20 секунд'))))errors.push(prefix+' intervals');
    else counts.intervals++;
   });
   for(const a of [{place:'g'},{days:5},{days:6},{bar:'1'}])if(coachLossHomeRoute({...q,...a}))errors.push(id+' outside scope');
  }
  return {counts,errors};
 })()`),{counts:{plans:9,sessions:312,walks:624,intervals:312},errors:[]});
});
