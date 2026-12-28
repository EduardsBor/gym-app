'use strict';
// Imported only by the opt-in private cluster harness. No URL, existing DB,
// real users or externally supplied keys. SDK HTTP goes to a private socket.
const {spawn}=require('node:child_process'),http=require('node:http');
const {randomBytes,createHmac}=require('node:crypto'),assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const fs=require('node:fs');
module.exports=async function start(root,env,uid,foreign){
 if(process.platform!=='linux'||process.getuid()===0||!/^\/tmp\/gc-workout-pg-[\w-]+$/.test(root)||
    env.PGHOST!==root||fs.realpathSync(root)!==root||fs.statSync(root).mode&0o077||
    process.argv[2]!=='--isolated'||process.argv[3]!=='--postgrest')throw Error('private cluster required');
 const socketPath=root+'/api-'+randomBytes(4).toString('hex')+'.sock',secret=randomBytes(48).toString('hex');
 const token=()=>{
   const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
   const body=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub:uid,role:'authenticated',exp:Math.floor(Date.now()/1000)+180});
   return body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
 };
 const key=token();
 const proc=spawn('postgrest',[],{cwd:root,env:{...env,PGUSER:'gc_gateway',
   PGRST_DB_URI:'postgresql://gc_gateway@/postgres?host='+encodeURIComponent(root),
   PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_CHANNEL_ENABLED:'false',
   PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_UNIX_SOCKET:socketPath,PGRST_JWT_SECRET:secret,
   PGRST_LOG_LEVEL:'crit'},stdio:'ignore'});
 const end=new Promise(r=>{proc.once('error',r);proc.once('exit',r)});
 const close=async()=>{
   if(proc.pid&&proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGTERM');
   await Promise.race([end,sleep(4000,null,{ref:false}).then(()=>{throw Error('test gateway did not exit')})]);
 };
 const send=(url,init={})=>new Promise((resolve,reject)=>{
   const u=new URL(url);
   if(u.origin!=='https://synthetic.invalid'||!u.pathname.startsWith('/rest/v1/'))return reject(Error('unexpected route'));
   const headers=Object.fromEntries(new Headers(init.headers));
   delete headers.apikey;
   const req=http.request({socketPath,path:u.pathname.slice(8)+u.search,method:init.method,headers,agent:false},res=>{
     const buffers=[];res.on('data',x=>buffers.push(x));res.on('error',reject);
     res.on('end',()=>resolve(new Response(res.statusCode===204?null:Buffer.concat(buffers),{status:res.statusCode,headers:res.headers})));
   });
   req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('test gateway timeout')));req.end(init.body);
 });
 try{
   global.self=global;
   const {createClient}=require('../vendor/supabase.js');
   const client=createClient('https://synthetic.invalid',key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:send}});
   const users=()=>client.from('user_state');
   const until=Date.now()+10000;
   while(true){
     if(proc.exitCode!==null||Date.now()>until)throw Error('test gateway unavailable');
     if(fs.existsSync(socketPath)&&(await users().select('user_id')).status===200)break;
     await sleep(100);
   }
   const columns='user_id,workout_commit_v1';
   const old={user_id:uid,payload:{workouts:[{id:'http',end:2,items:[{sets:[{r:10}]}]}]}};
   const snapshot={...old,workout_commit_v1:null};
   // workout_commit_v1 is a column. Never fall back to another writer or RPC.
   return {close,async stale(columnExists){
     const read=await users().select('payload,updated_at,workout_commit_v1').eq('user_id',uid).maybeSingle();
     const unmatched='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
     const patch=await users().update({payload:old.payload}).eq('user_id',uid)
       .eq('workout_commit_v1',unmatched).select(columns);
     const post=await users().upsert(snapshot).select(columns);
     for(const [name,res] of [['SELECT',read],['PATCH',patch],['UPSERT',post]]){
       // With a stale cache some versions pass projections/filters directly
       // to PG. An empty read or unmatched PATCH never constitutes an ACK.
       if(columnExists&&name!=='UPSERT'&&!res.error){
         assert.equal(res.status,200);assert.deepEqual(res.data,name==='SELECT'?null:[]);
       }else{
         assert.ok([400,404].includes(res.status),name+' missing column status '+res.status);
         assert.ok(['PGRST204','42703'].includes(res.error?.code),name+' missing column code');
         assert.equal(res.data,null);
       }
       console.log('schema gate',columnExists?'stale':'missing',name,res.status,res.error?.code||'empty');
     }
     assert.deepEqual((await users().select('user_id')).data,[]);
   },async check(){
     const ok=await users().upsert(snapshot).select(columns);
     assert.equal(ok.status,201);assert.equal(ok.data.length,1);assert.equal(ok.data[0].user_id,uid);
     const receipt=ok.data[0].workout_commit_v1;assert.match(receipt,/^[a-f0-9-]{36}$/);
     const read=await users().select('payload,updated_at,workout_commit_v1').eq('user_id',uid).maybeSingle();
     assert.equal(read.status,200);assert.equal(read.data.workout_commit_v1,receipt);
     assert.deepEqual(read.data.payload,old.payload);
     const changed=structuredClone(old.payload);changed.workouts[0].items[0].sets[0].r=12;
     changed._historyEdit={id:'http',base:receipt,i:0,k:0};
     const patch=()=>users().update({payload:changed}).eq('user_id',uid).eq('workout_commit_v1',receipt).select(columns);
     const accepted=await patch();assert.equal(accepted.status,200);assert.notEqual(accepted.data[0].workout_commit_v1,receipt);
     assert.deepEqual((await patch()).data,[]);
     const stale=await users().upsert(old);assert.equal(stale.error?.code,'P0001');assert.equal(stale.error.message,'history_version_conflict');
     const pendingOld={user_id:uid,payload:{workouts:[{id:'legacy'}],
       pg:{bp:{st:{pain:2,success:0},next:{note:'pain2',weight:60}}}}};
     const legacy=await users().upsert(pendingOld);
     // PostgREST 16.8 POST merge-duplicates updates the existing PK (zero inserts).
     // No return=representation: 200 with an empty body. The initial insert above is 201.
     assert.equal(legacy.error,null);
     assert.equal(legacy.status,200);
     assert.equal(legacy.data,null);
     const other=await users().upsert({...old,user_id:foreign});assert.equal(other.status,403);
     const mine=await users().select('payload,workout_commit_v1').single();assert.equal(mine.status,200);
     assert.match(mine.data.workout_commit_v1,/^[a-f0-9-]{36}$/);
     assert.notEqual(mine.data.workout_commit_v1,accepted.data[0].workout_commit_v1);
     assert.deepEqual(mine.data.payload.workouts,[...changed.workouts,...pendingOld.payload.workouts]);
     assert.deepEqual(mine.data.payload.pg.bp,{st:{success:0},next:{note:'same',weight:60}});
     assert.equal(mine.data.payload.workouts.find(x=>x.id==='http').items[0].sets[0].r,12);
     assert.ok(!mine.data.payload._historyEdit);
     assert.equal((await client.from('health_consent_log').insert({action:'revoke',text_version:'2026-12-02'})).error,null);
     const withdrawn=(await users().select('payload,workout_commit_v1').single()).data;
     assert.ok(withdrawn.payload.healthConsentRevokedAt);
     assert.equal((await users().upsert(pendingOld)).error,null);
     const after=(await users().select('payload,workout_commit_v1').single()).data;
     assert.notEqual(after.workout_commit_v1,withdrawn.workout_commit_v1);
     assert.equal(after.payload.healthConsentRevokedAt,withdrawn.payload.healthConsentRevokedAt);
     assert.deepEqual(after.payload.pg.bp,{st:{success:0},next:{note:'same',weight:60}});
     assert.equal(after.payload.workouts.find(x=>x.id==='http').items[0].sets[0].r,12);
     assert.equal((await client.rpc('delete_my_account')).error,null);
     assert.deepEqual((await users().select('user_id')).data,[]);
   }};
 }catch(e){await close();throw e}
};
