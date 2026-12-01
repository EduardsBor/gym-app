'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');
test('Loss gym: 9 exact routes, 312 workouts, cycling in all three phases and no changes to legacy routes',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 assert.deepEqual(b.J(`(()=>{
  const errors=[], counts={plans:0,sessions:0,ride:0,warm:0,cool:0,lifts:0,lead:0};
  const spin='mk-indoor-cycling-spin',files=new Set();
  for(const level of ['nov','mid','adv'])for(const days of [2,3,4]){
   const q={goal:'loss',level,days,place:'g',bar:'0',lim:[],acc:'none',fitNoJump:'1'};
   const id=coachExactRoute(q),p=getBlock(id),m=coach30iMatch(q,id);
   if(!p||!validateBlock(p).ok||m.status!=='match'||!coachLossGymId(id)||coachExactRoute({...q,days:5})||
      coach30iMatch({...q,lim:['k']},id).status!=='RESTRICTION_NOT_COVERED'||
      coach30iMatch({...q,acc:'abs'},id).status!=='RESTRICTION_NOT_COVERED'){errors.push(id+' route');continue}
   counts.plans++;
   m.gen.days.forEach((d,i)=>{
    const prefix=id+'/'+d.n,w=p.workouts[i],wu=wuRows(d.wu),cd=cdRows(d.cd);
    if(d.n!==w.n||d.week!==w.week||!!d.deload!==!!w.deload||d.items.length!==w.items.length)errors.push(prefix+' session');
    counts.sessions++;
    if(wu[0]?.id===spin&&wu[0]?.d==='5 мин')counts.warm++;
    if(cd[0]?.id===spin&&cd[0]?.d==='3 мин')counts.cool++;
    const cardio=d.items.filter(x=>isCardio(x.exId));
    if(cardio.length===1&&cardio[0].exId===spin&&cardio[0]===d.items.at(-1)&&cardio[0].min===w.items.at(-1).min&&cardio[0].max===w.items.at(-1).max)counts.ride++;
    for(const id of [...wu.map(x=>x.id),...cd.map(x=>x.id),...d.items.map(x=>x.exId)]){
     const f=movekitFile(id,'g');
     if(!f||!catalogHasEx(id)||!eqAvail(id,'g'))errors.push(prefix+' missing '+id);
     else files.add(f);
    }
    for(const [j,l] of d.items.entries()){
     if(isCardio(l.exId))continue;
     const x=w.items[j];counts.lifts++;counts.lead+=l.coachLeadIn?.length||0;
     if(JSON.stringify([l.exId,l.sets,l.min,l.max,l.rest,!!l.sec,!!l.perSide,l.shelfEffort,l.shelfNote,l.coachLeadIn])!==
        JSON.stringify([x.exId,x.sets,x.min,x.max,x.rest,x.unit==='sec',x.perSide,x.shelfEffort,x.shelfNote,x.coachLeadIn]))
      errors.push(prefix+' strength '+x.exId);
    }
   });
  }
  if(cdRows({pl:'g',cardio:{id:spin,min:3}})[0].id!=='mk-incline-treadmill-walk')errors.push('legacy cooldown');
  return {counts,errors,files:files.size};
 })()`),{counts:{plans:9,sessions:312,ride:312,warm:312,cool:312,lifts:1398,lead:624},errors:[],files:17});
});
