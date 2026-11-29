'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {boot,read}=require('./fixtures/tf1-boot.js');
const id='pu-incline-home',expected=process.env.GC_EXPECT_INCLINE==='yes';
test('licensed incline asset is exact and is allowed only for the scoped exercise, with a localized height note',()=>{
 const ln=read('supabase/functions/movekit-sign/index.ts');
 assert.equal((ln.match(/^  "incline-push-up",$/gm)||[]).length,1);
 for(const [lang,caption] of [['ru','невысокой опоры'],['en','low support'],['lv','zemu balstu']]){
   const {J}=boot({state:{lang,workouts:[],custom:[],body:[],pg:{}}});
   assert.equal(J('movekitFile("pu","b")'),'push-up.mp4');
   assert.equal(J('movekitFile("starter-incline-pushup","b")'),'');
   assert.equal(J('allEx().some(e=>e.id==="'+id+'")'),false);
   assert.equal(J('movekitFile("'+id+'","b")'),expected?'incline-push-up.mp4':'');
   const html=J('animMedia("'+id+'")');
   if(expected){assert.match(html,/data-mk="pu-incline-home"/);assert.ok(html.includes(caption),lang);assert.doesNotMatch(html,/https?:\/\//);}
   else assert.equal(html,'');
   assert.ok(J('TECH["'+id+'"][0].length>=3'));
 }
});
