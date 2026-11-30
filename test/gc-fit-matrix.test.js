'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {boot}=require('./fixtures/tf1-boot.js');

const approved=[
 ['fit','nov',2,'g','fit_nov_2_g_b32',true],
 ['fit','nov',3,'g','fit_nov_3_g_b36',true],
 ['mass','nov',3,'g','mass_nov_3_g_b36_s2',false],
 ['mass','nov',4,'g','mass_nov_4_g_b36_r2',true],
 ['str','nov',3,'g','str_nov_3_g_b36',false],
 ['loss','nov',3,'g','loss_nov_3_g_b36',false],
 ['mass','mid',4,'g','mass_mid_4_g_b36_s2',true],
 ['fit','nov',2,'b','fit_nov_2_b_nobar_b32_s2',true,'home-slides'],
 ['fit','nov',3,'b','fit_nov_3_b_nobar_b36_s2',true,'home-basic'],
 ['loss','nov',3,'b','loss_nov_3_b_nobar_b36_s2',false,'home-basic'],
 ['str','nov',3,'b','str_nov_3_b_nobar_b36_s2',false,'home-basic'],
 ['mass','nov',3,'b','mass_nov_3_b_nobar_b36_s2',false,'home-slides'],
 ['mass','mid',4,'b','mass_mid_4_b_nobar_b36_s2',true,'home-slides'],
];

test('individual fit exact editions and equipment in all phases match the approved first matrix',()=>{
 const b=boot();
 for(const [goal,level,days,place,id,stick,kit='gym-full'] of approved){
  const q={goal,level,days,place,fitKit:kit,fitAnchor:'1',fitWarmKit:'1',fitCross:'1',bar:'0',lim:[]};
  const actual=b.J(`(()=>{const q=${JSON.stringify(q)}, r=quizFitMatch(q);
   if(r.status!=='match')return [r.status];
   const rows=r.gen.days.flatMap(d=>d.items.map(x=>x.exId).concat(wuRows(d.wu).map(x=>x.id),cdRows(d.cd).map(x=>x.id)));
   const kit=quizFitEquipment(r.row);
   return [r.gen.blockId,rows.includes('mk-broomstick-pass-throughs'),quizFitNeedsStick(r.row),r.gen.days.length,
     !r.walk||!rows.some(starterLowImpactIsJump),kit.some(k=>k.includes('крепление')||k.includes('закрепление')),
     rows.includes('mk-band-row'),kit.some(k=>k.includes('кроссовер')||k.includes('Кроссовер')),rows.includes('mk-cable-pec-fly'),quizFitNeedsCross(r.row)];
  })()`);
  assert.equal(actual[0],id);
  assert.equal(actual[1],stick,id);
  assert.equal(actual[2],stick,id);
  assert.equal(actual[3],days===2?32:36,id);
  assert.equal(actual[4],true,id);
  if(['mass_mid_4_g_b36_s2','mass_nov_4_g_b36_r2'].includes(id))assert.deepEqual(actual.slice(5,8),[true,true,true],id);
  if(actual[8])assert.equal(actual[9],true,id);
  if(actual[9])assert.equal(b.J(`quizFitMatch(${JSON.stringify({...q,fitCross:'0'})}).status`),'EQUIPMENT_MISSING',id);
  if(stick)assert.equal(b.J(`quizFitMatch(${JSON.stringify({...q,fitWarmKit:'0'})}).status`),'EQUIPMENT_MISSING',id);
 }
 assert.equal(b.J('QUIZ_FIT_PILOT.length'),approved.length);
});

test('individual fit never substitutes for an excluded place, missing kit, movement limit or jump rule',()=>{
 const b=boot();
 const status=q=>b.J(`quizFitMatch(${JSON.stringify({goal:'fit',level:'nov',days:3,place:'b',bar:'0',fitKit:'home-basic',fitWarmKit:'1',fitCross:'1',...q})}).status`);
 assert.equal(status({days:2}),'EQUIPMENT_MISSING');
 assert.equal(status({goal:'mass',fitKit:'home-slides',fitAnchor:'1',fitNoJump:'1'}),'JUMP_REQUIRED');
 assert.equal(status({goal:'mass',level:'mid',days:4,fitKit:'home-slides'}),'EQUIPMENT_MISSING');
 assert.equal(status({goal:'str',lim:['s']}),'RESTRICTION_NOT_COVERED');
 assert.equal(status({goal:'str',level:'mid',days:2,place:'g',fitKit:'gym-full'}),'NO_APPROVED_PROFILE');
 assert.equal(status({bar:'1'}),'NO_APPROVED_PROFILE');
 assert.equal(status({goal:'mass',days:4,fitKit:'home-slides',fitAnchor:'1'}),'NO_APPROVED_PROFILE');
 assert.equal(status({place:'g',fitKit:'gym-full',fitNoJump:'1'}),'NO_JUMP_SCOPE');
});
