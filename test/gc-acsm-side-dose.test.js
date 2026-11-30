'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot.js');
test('explicit ACSM per-side dose survives plan, session and Finish',()=>{
  const b=boot({state:{lang:'ru',workouts:[],custom:[],obDone:1}});
  assert.deepEqual(b.failed,[]);
  const x=b.J(`(()=>{
    const side=itemFromBlock({exId:'bpl',unit:'sec',sets:2,min:25,max:35,rest:70,perSide:true});
    const reps=itemFromBlock({exId:'dbug',sets:2,min:6,max:10,rest:60,perSide:true});
    const control=itemFromBlock({exId:'smith-squat',sets:2,min:6,max:10,rest:60});
    S.program=[{name:'Тест',items:[side,reps,control]}];
    startW(0);
    const before=S.active.items.map(it=>[!!it.perSide,!!it.sec,it.min,it.max]);
    workoutView();
    const html=app.innerHTML;
    const detail=[0,1].map(i=>exInfo({src:'m',id:S.active.items[i].exId,it:S.active.items[i]}).cap);
    S.active.items.forEach((it,i)=>{it.sets[0].r=[30,8,10][i];it.sets[0].done=true});
    $("#fin2").onclick();
    return {before,detail,sideLabel:html.includes('на каждую сторону'),saved:S.workouts.at(-1).items.map(it=>[!!it.perSide,!!it.sec,it.sets[0].r])};
  })()`);
  assert.deepEqual(x.before,[[true,true,25,35],[true,false,6,10],[false,false,6,10]]);
  assert.deepEqual(x.detail,['Секунд на каждую сторону','Повторов на каждую сторону']);
  assert.equal(x.sideLabel,true);
  assert.deepEqual(x.saved,[[true,true,30],[true,false,8],[false,false,10]]);
});
