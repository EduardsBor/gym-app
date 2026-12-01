'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot');
test('30i phase preview preserves authored timing ranges and movement notes',()=>{
  const b=boot();assert.deepEqual(b.failed,[]);
  const out=b.J(`(()=>{
    const a=wuRows({cardio:{id:'walk-brisk',min:4,max:6,note:'Начните спокойно.'},
      mob:[{id:'mk-broomstick-pass-throughs',dose:'10 повторов',note:'Палка или полотенце.'}]});
    const z=cdRows({pl:'b',cardio:{id:'walk-brisk',min:3,max:5,note:'Постепенно снизьте темп.'},
      stretch:[{id:'chest-wall-stretch',dose:'20 секунд',note:'Не тяните через боль.'}]});
    return [a,z].map(rows=>rows.map(({d,x})=>[d,x]));
  })()`);
  assert.deepEqual(out,[[['4–6 мин','Начните спокойно.'],['10 повторов','Палка или полотенце.']],
    [['3–5 мин','Постепенно снизьте темп.'],['20 секунд','Не тяните через боль.']]]);
});
test('existing phase rows without coach metadata preserve their rendering',()=>{
  const b=boot();assert.deepEqual(b.failed,[]);
  assert.deepEqual(b.J(`[wuRows({cardio:{id:'walk-brisk',min:5},mob:[{id:'mk-broomstick-pass-throughs',dose:'10 повторов'}]}),
    cdRows({pl:'g',cardio:{id:'mk-indoor-cycling-spin',min:3}})].map(rows=>rows.map(({id,d,x})=>[id,d,x]))`),
    [[['walk-brisk','5 мин',''],['mk-broomstick-pass-throughs','10 повторов','']],[['mk-incline-treadmill-walk','3 мин','']]]);
});
test('distinct Coach variants keep ordinary walking and the exact push-up pause cue',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 assert.deepEqual(b.J(`[
  isCardio('coach30i-brisk-walk'),eqAvail('coach30i-brisk-walk','g'),eqAvail('walk-brisk','g'),
  movekitFile('coach30i-push-up-pause'),exBy('pu').name,
  wuRows({cardio:{id:'coach30i-brisk-walk',coachLabel:'Ходьба на месте или по залу',min:4,max:6}})[0].n,
  cdRows({pl:'g',cardio:{id:'coach30i-brisk-walk',coachLabel:'Спокойная ходьба',min:3,max:5}})[0].n
 ]`),[true,true,false,'push-up.mp4','Отжимания от пола','Ходьба на месте или по залу','Спокойная ходьба']);
 assert.match(b.J("TECH['coach30i-push-up-pause'][0][1]"),/1 секунду/);
});
test('approved ordinary walk binds only to its own private video and JPEG poster names',()=>{
 const b=boot();assert.deepEqual(b.failed,[]);
 assert.deepEqual(b.J(`[
  movekitFile('coach30i-brisk-walk'),movekitPosterPath('coach30i-brisk-walk'),
  movekitFile('walk-brisk'),movekitFile('mk-incline-treadmill-walk')
 ]`),['wlk-app-v3.mp4','posters/wlk-app-v3.jpg','','incline-treadmill-walk.mp4']);
 const panel=b.J("animMedia('coach30i-brisk-walk')");
 assert.doesNotMatch(panel,/(?:\bsrc=|https?:)/);
});
