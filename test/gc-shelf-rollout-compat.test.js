'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {boot}=require('./fixtures/tf1-boot.js');
const legacyPath=process.env.GC_SHELF_PREVIOUS;
const oldBoot=legacyPath?require(path.join(legacyPath,'test/fixtures/tf1-boot.js')).boot:null;
const id='fit_nov_2_b_nobar_b32', mount={lang:'ru',workouts:[{id:'unchanged-history',start:1795906800000,end:1795906860000,items:[]}],custom:[],templates:[],body:[],pg:{}};
const route='preview(catalogFind("starter-'+id+'"),"catalog");confirm=()=>true;$("#pstart").onclick()';
test('compatibility build assigns only IDs an older app knows; resume from a thin backup preserves cursor and history', {skip:!oldBoot},()=>{
 const n=boot({state:mount});n.run(route);
 const raw=n.J('S');assert.equal(raw.block.id,id);
 assert.equal(raw.progName,'Домашний старт на 2 раза в неделю');
 assert.equal(raw.program.some(d=>d.items.some(x=>x.exId==='pu-incline-home')),false);
 const b=oldBoot({state:{...raw,program:null,block:{...raw.block,next:3,dueOn:'2026-12-02'}}});
 b.run('renderBlockToday()');
 assert.deepEqual(b.J('[S.block.id,S.block.next,S.block.dueOn,S.program.length,S.workouts[0].id]'),[id,3,'2026-12-02',32,'unchanged-history']);
 assert.equal(b.J('S.program.every(d=>d.items.every(x=>exBy(x.exId).name!=="?"))'),true);
 b.run('startW(3)');
 assert.equal(b.J('S.active.blk'),id);
 b.run('S.active.items[0].sets[0].done=true; $("#fin2").onclick();');
 const after=b.J('S');
 assert.deepEqual([after.block.id,after.block.next,after.workouts.length,after.workouts[0].id,after.workouts.at(-1).items[0].sets.length],[id,4,2,'unchanged-history',1]);
 const upgraded=boot({state:{...after,program:null}});
 upgraded.run('renderBlockToday()');
 assert.deepEqual(upgraded.J('[S.block.id,S.block.next,S.program.length,S.workouts.map(w=>w.id)]'),[id,4,32,after.workouts.map(w=>w.id)]);

});
test('compatibility build always reads reserved shelf revisions and their alternative after reload',()=>{
 const b=boot({state:{...mount,block:{id:id+'_s2',next:3,dueOn:'2026-12-02',passAt:1790000000000,starterMode:2},program:null,prof:{place:'b',bar:'0',lim:[]}}});
 b.run('renderBlockToday()');
 assert.deepEqual(b.J('[S.block.id,S.block.next,S.program.length,S.workouts[0].id,starterSessionContext(null).starterMode]'),[id+'_s2',3,32,'unchanged-history',2]);
 assert.ok(b.J('S.program.every(d=>d.items.some(x=>x.exId==="pu-incline-home")&&!d.items.some(x=>starterLowImpactIsJump(x.exId)))'));
 assert.notEqual(b.J('exBy("pu-incline-home").name'),'?');
 assert.equal(b.J('movekitFile("pu-incline-home","b")'), 'incline-push-up.mp4');
 assert.equal(b.J('movekitFile("starter-incline-pushup","b")'), '');
 assert.equal(b.J('movekitFile("pu","b")'),'push-up.mp4');
 assert.deepEqual(b.J('Object.keys(STARTER_SHELF_REVISIONS).map(id=>catalogFind("starter-"+id).blockId)'),b.J('Object.values(STARTER_SHELF_REVISIONS).map(row=>row[0])'));
 assert.ok(b.J('catalogFind("starter-loss_nov_3_b_nobar_b36").desc.includes("По умолчанию ходьба")'));
 assert.ok(b.J('catalogFind("starter-mass_mid_4_b_nobar_b36").desc.includes("два на ноги")'));
});
