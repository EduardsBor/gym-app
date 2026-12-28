'use strict';
// Manual, isolated PG 16+ contract gate. Never accepts a URL or existing cluster.
// Requires unprivileged Linux with initdb, pg_ctl and psql already in PATH.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const httpGate=process.argv.length===4&&process.argv[3]==='--postgrest';
if((process.argv.length!==3&&!httpGate)||process.argv[2]!=='--isolated'||process.platform!=='linux'||process.getuid()===0)
  throw Error('Requires explicit --isolated on an unprivileged Linux host');
const root=fs.mkdtempSync('/tmp/gc-workout-pg-'),data=path.join(root,'data');
fs.chmodSync(root,0o700);
const env={PATH:process.env.PATH,HOME:root,LANG:'C',LC_ALL:'C',PGHOST:root,PGUSER:'postgres',PGDATABASE:'postgres',
  PGPORT:'5432',PGCONNECT_TIMEOUT:'3',PGOPTIONS:'-c statement_timeout=15000 -c lock_timeout=10000'};
const args=['-X','-qAt','-v','ON_ERROR_STOP=1','-h',root,'-p','5432','-U','postgres','postgres'];
function run(cmd,params,input){
 const r=cp.spawnSync(cmd,params,{env,cwd:root,input,encoding:'utf8',timeout:30000});
 if(r.error||r.status!==0)throw Error(cmd+' failed: '+(r.error?.message||r.stderr?.slice(-650)));
 return r.stdout.trim();
}
const sql=text=>run('psql',args,text+'\n');
const apply=file=>sql(fs.readFileSync(path.join(__dirname,file),'utf8'));
const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const asUser=(uid=id)=>"set role authenticated;set request.jwt.claim.sub='"+uid+"';\n";
const w=(x)=>({id:x,start:1,end:2,items:[{exId:'bp',sets:[{w:60,r:10,done:true}]}],notes:'note-'+x});
function write(ids,legacy=false,deleted=[],extras={}){
 const obj={workouts:ids.map(w),deletedWorkouts:deleted,...extras};
 const body=JSON.stringify(obj).replaceAll("'","''");
 return "insert into public.user_state(user_id,payload,updated_at"+(legacy?'':',workout_commit_v1')+
   ") values(auth.uid(),'"+body+"',clock_timestamp()"+(legacy?'':',null')+
   ") on conflict(user_id) do update set payload=excluded.payload,updated_at=excluded.updated_at"+
   (legacy?'':',workout_commit_v1=excluded.workout_commit_v1')+" returning workout_commit_v1;";
}
function read(){
 const row=JSON.parse(sql(asUser()+"select payload from public.user_state where user_id=auth.uid();"));
 return {ids:row.workouts.map(x=>x.id).sort(),deleted:(row.deletedWorkouts||[]).sort(),row};
}
function session(tag){
 const p=cp.spawn('psql',args,{env:{...env,PGAPPNAME:tag},cwd:root,stdio:['pipe','pipe','pipe']});
 let output='',errors='';
 p.stdout.on('data',x=>output+=x);
 p.stderr.on('data',x=>errors+=x);
 const done=new Promise(resolve=>p.on('close',code=>resolve({code,output,errors})));
 return {p,done,out:()=>output,send:s=>p.stdin.write(s+'\n')};
}
async function until(fn){
 const end=Date.now()+6000;
 while(!fn()){if(Date.now()>end)throw Error('barrier timeout');await sleep(35)}
}
async function race(first,second,rollback=false){
 const a=session('history_first'),b=session('history_second');
 try{
   for(const c of [a,b])c.send(asUser()+"begin; select coalesce((select md5(payload::text) from public.user_state where user_id=auth.uid()),'empty');\n\\echo baseline");
   await until(()=>[a,b].every(c=>c.out().includes('baseline')));
   assert.equal(a.out().trim(),b.out().trim());
   a.send(first+'\n\\echo held');
   await until(()=>a.out().includes('held'));
   b.send(second+'\ncommit;');
   await until(()=>sql("select count(*) from pg_stat_activity where application_name='history_second' and wait_event_type='Lock';")==='1');
   a.p.stdin.end(rollback?'rollback;\n':'commit;\n');b.p.stdin.end();
   const [x,y]=await Promise.all([a.done,b.done]);
   assert.equal(x.code,0,x.errors);assert.equal(y.code,0,y.errors);
   return [x.output,y.output];
 }finally{
   for(const c of [a,b])if(!c.p.stdin.writableEnded)c.p.stdin.end();
   await Promise.all([a.done,b.done]);
 }
}
const literal=x=>"'"+JSON.stringify(x).replaceAll("'","''")+"'::jsonb";
const update=p=>"update public.user_state set payload="+literal(p)+" where user_id=auth.uid() returning workout_commit_v1;";
const consent=action=>"insert into public.health_consent_log(action,text_version) values ('"+action+"','2026-12-02');";
const getReceipt=()=>sql(asUser()+'select workout_commit_v1 from public.user_state where user_id=auth.uid();');
function checkTriggerOrder(){
 for(const eventBit of [4,16]){ // row-level BEFORE INSERT / UPDATE
   const triggers=sql("select tgname from pg_trigger where tgrelid='public.user_state'::regclass "+
     "and not tgisinternal and tgenabled in ('O','A') and (tgtype & 3)=3 "+
     "and (tgtype & "+eventBit+")<>0 order by tgname;");
   assert.deepEqual(triggers.split('\n'),['user_state_guard','user_state_workout_guard_v1']);
 }
}
const progression={bp:{st:{pain:2,success:0,mod:1},next:{note:'pain2',weight:60,target:10},last:500},
                   a:{next:{note:'pain',sets:3}}};
const cleanProgress={bp:{st:{success:0,mod:1},next:{note:'same',weight:60,target:10},last:500},
                     a:{next:{note:'same',sets:3}}};
async function raceCorrections(){
 for(const [first,second] of [[12,14],[14,12]]){
   const key='race-'+first;
   sql(asUser()+write([key]));
   const base=getReceipt();
   const change=reps=>{
     const row=w(key);row.items[0].sets[0].r=reps;
     const payload={workouts:[row],_historyEdit:{base,id:key,i:0,k:0}};
     return "update public.user_state set payload="+literal(payload)+" where user_id=auth.uid() "+
       "and workout_commit_v1='"+base+"' returning 'ACK='||workout_commit_v1::text;";
   };
   const [winner,loser]=await race(change(first),change(second));
   const current=getReceipt();
   assert.notEqual(current,base);
   assert.deepEqual(winner.match(/ACK=[0-9a-f-]+/g),['ACK='+current]);
   assert.doesNotMatch(loser,/ACK=/);
   const fresh=read().row.workouts.filter(entry=>entry.id===key);
   assert.equal(fresh.length,1);
   assert.equal(fresh[0].items[0].sets[0].r,first);
   assert.equal(sql(asUser()+change(second)),'');
   assert.equal(getReceipt(),current);
 }
}
function privacy(){
 const state=read().row;
 assert.ok(state.healthConsentRevokedAt);
 assert.doesNotMatch(JSON.stringify(state),/"(hr|hrSamples|kcal|kcalSource|pain|limAck|swapped|limFrom|limStop|merged|body|height|age|weightKg|deletedBody|lim|sex|consentHealth|_historyRevoke)":/);
 const h=state.workouts.find(x=>x.id==='h');
 assert.deepEqual(h,{...w('h'),items:[w('h').items[0],{exId:'hold',sec:1,sets:[{r:45,done:true}]}]});
 assert.deepEqual(state.why,[['keep']]);assert.deepEqual(state.pg,cleanProgress);
 assert.deepEqual(state.program,[{items:[{exId:'bp'}]}]);
 return Date.parse(state.healthConsentRevokedAt);
}
async function extraGates(){
 const session=asUser();
 // A plain legacy INSERT without returning, then an UPDATE with no grant.
 const third='33333333-3333-4333-8333-333333333333';
 sql("insert into auth.users values ('"+third+"');");
 const stale={...w('h'),hr:80,kcal:200,kcalSource:'fixture',hrSamples:[80]};stale.items[0].pain=true;
 stale.items.push({exId:'hold',sec:1,sets:[{r:45,done:true}],pain:true});
 const noGrant={workouts:[stale],body:[{}],deletedBody:['oldM'],prof:{lim:['x'],sex:'m'},
   pg:progression,program:[{items:[{exId:'bp',pain:true}]}]};
 sql(asUser(third)+"insert into public.user_state(user_id,payload) values(auth.uid(),"+literal(noGrant)+");");
 for(const op of ['select',update(noGrant)]){
   if(op!=='select')sql(asUser(third)+op);
   const p=JSON.parse(sql(asUser(third)+'select payload from public.user_state;'));
   assert.doesNotMatch(JSON.stringify(p),/"(hr|hrSamples|kcal|pain|body|deletedBody|sex|lim)":/);
   assert.deepEqual(p.pg,cleanProgress);assert.deepEqual(p.program,[{items:[{exId:'bp'}]}]);
 }
 assert.equal(sql(asUser(third)+"update public.user_state set payload='{}' where user_id='"+id+"' returning 1;"),'');
 assert.equal(sql("select count(*) from pg_class where oid='public.user_state'::regclass and relrowsecurity and not relforcerowsecurity;"),'1');
 assert.equal(sql("select count(*) from pg_proc p join pg_class c on c.relowner=p.proowner where p.oid='public.delete_my_account()'::regprocedure and c.oid='public.user_state'::regclass and p.prosecdef;"),'1');
 assert.equal(sql("select has_function_privilege('authenticated','public.health_consent_is_active(uuid)','execute');"),'f');
 assert.equal(sql("select has_table_privilege('authenticated','public.health_consent_log','select');"),'t');
 for(const name of ['guard_workout_history_v1','scrub_workout_revoke_v1']){
   assert.equal(sql("select has_function_privilege('authenticated','public."+name+"()','execute');"),'f');
 }
 await race(write(['modern-A']),write(['modern-B']));
 assert.ok(read().ids.includes('modern-A')&&read().ids.includes('modern-B'));
 for(const reverse of [false,true]){
   sql('select pg_sleep(0.01);');sql(session+consent('grant'));
   const stamp=sql("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"');");
   const granted={...noGrant,consentHealth:{at:stamp,v:1,text_version:'2026-12-02'},
     why:[['Пол: x'],['Ограничения (x)'],['keep']]};
   sql(session+write([],false,[],granted));
   assert.deepEqual(read().row.workouts.find(x=>x.id==='h'),stale);
   assert.deepEqual(read().row.pg,progression);
   const delayed=write([],true,[],{...granted,workouts:[stale,w('delayed')]}).replace(' returning workout_commit_v1;',';');
   await race(...(reverse?[delayed,consent('revoke')]:[consent('revoke'),delayed]));
   const mark=privacy();
   const base=getReceipt();
   const delayedUpdate=update({...granted,healthConsentRevokedAt:'2020-01-01T00:00:00.000Z'})
     .replace(' returning workout_commit_v1;', " and workout_commit_v1='"+base+"' returning workout_commit_v1;");
   const accepted=sql(session+delayedUpdate);
   assert.equal(accepted,getReceipt());assert.notEqual(accepted,base);
   assert.equal(sql(session+delayedUpdate),'');
   assert.ok(privacy()>=mark);assert.ok(read().ids.includes('delayed'));
   sql(session+delayed);assert.ok(privacy()>=mark);
 }
 const old=w('correct'),fixed=structuredClone(old);fixed.items[0].sets[0].r=12;
 sql(session+write([],false,[],{workouts:[old]}));
 const change={workouts:[fixed],_historyEdit:{base:getReceipt(),id:old.id,i:0,k:0}};
 assert.throws(()=>sql(session+write([],true,[],change)),/history_version_conflict/);
 sql(session+update(change));const prior=read();assert.ok(!prior.row._historyEdit);
 assert.equal(prior.row.workouts.find(x=>x.id==='correct').items[0].sets[0].r,12);
 for(const wrong of [old,{...old,items:[]},{id:old.id,end:old.end}]){
   assert.throws(()=>sql(session+update({workouts:[wrong]})),/history_version_conflict/);
   assert.throws(()=>sql(session+write([],true,[],{workouts:[wrong]})),/history_version_conflict/);
 }
 assert.throws(()=>sql(session+update(change)),/history_version_conflict/);assert.deepEqual(read(),prior);
 await raceCorrections();
 sql(session+write([17,'17','opaque ? 1']));
 assert.equal(read().ids.filter(x=>x===17||x==='17').length,2);
 for(const x of [null,false,'  ',{},1.5,9007199254740992])assert.throws(()=>sql(session+write([x])),/history_invalid/);
 // Each statement fits by itself. Only the merged row exceeds 900 KiB.
 const large=name=>"insert into public.user_state(user_id,payload) values(auth.uid(), jsonb_build_object('workouts',jsonb_build_array("+
   literal(w(name))+"||jsonb_build_object('notes',repeat(chr(1071),245760))))) on conflict(user_id) do update set payload=excluded.payload;";
 sql(session+large('big1'));const receipt=getReceipt();
 assert.throws(()=>sql(session+large('big2')),/history_too_large/);
 assert.equal(getReceipt(),receipt);assert.ok(read().ids.includes('big1')&&!read().ids.includes('big2'));
}
// Emit only fixed stage names, an enumerated error type and source line numbers.
function reportFailure(stage,error){
 const type=error instanceof assert.AssertionError?'AssertionError':
   error instanceof TypeError?'TypeError':
   error instanceof SyntaxError?'SyntaxError':
   error instanceof Error?'Error':'Unknown';
 const stack=typeof error?.stack==='string'?error.stack:'';
 const frame=/^\s+at (?:[^()\r\n]+ \()?\/qa\/sql\/005_workout_history_(isolated|postgrest)\.cjs:([1-9]\d{0,3}):[1-9]\d{0,3}\)?$/gm;
 const locations=[...stack.matchAll(frame)].slice(0,3).map(([,file,line])=>file+':'+line);
 console.error('P0 diagnostic',stage,type,locations.length?locations.join(','):'unknown');
}
async function gatewayStage(stage,operation){
 try{return await operation()}
 catch(error){reportFailure(stage,error);throw error}
}
async function main(){
 run('initdb',['-D',data,'-U','postgres','--auth-local=trust','--auth-host=reject','--encoding=UTF8','--no-locale']);
 run('pg_ctl',['-D',data,'-l',root+'/pg.log','-w','-o',"-c listen_addresses='' -c unix_socket_directories="+root+" -c unix_socket_permissions=0700",'start']);
 try{
   assert.equal(sql('show listen_addresses;'),'');
   assert.equal(sql('show unix_socket_directories;'),root);
   assert.ok(+sql("show server_version_num;")>=160000);
   sql("create role authenticated nologin;create role anon nologin;create schema auth;create table auth.users(id uuid primary key);"+
       "create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;"+
       "grant usage on schema auth to authenticated,anon;insert into auth.users values ('"+id+"'),('"+other+"');");
   apply('001_stage2.sql');apply('004_preplay_consent_tombstone.sql');
   sql(asUser(other)+"insert into public.user_state(user_id,payload) values(auth.uid(),'{\"workouts\":[{\"id\":\"foreign\"}]}');");
   if(httpGate){
     const gateway=require('./005_workout_history_postgrest.cjs');
     const testId='44444444-4444-4444-8444-444444444444';
     sql("create role gc_gateway login noinherit;grant anon,authenticated to gc_gateway;insert into auth.users values ('"+testId+"'),('55555555-5555-4555-8555-555555555555');");
     const stale=await gatewayStage('stale-open',()=>gateway(root,env,testId,other));
     try{
       await gatewayStage('missing-schema',()=>stale.stale(false));
       await gatewayStage('migration',()=>apply('005_workout_history_draft.sql'));
       await gatewayStage('stale-schema',()=>stale.stale(true));
     }finally{await gatewayStage('stale-close',()=>stale.close())}
     const fresh=await gatewayStage('fresh-open',()=>gateway(root,env,testId,other));
     try{await gatewayStage('fresh-http',()=>fresh.check())}
     finally{await gatewayStage('fresh-close',()=>fresh.close())}
     await gatewayStage('fresh-verify',()=>{
       assert.equal(sql("select count(*) from public.user_state where user_id='"+testId+"';"),'0');
     });
     console.log('Isolated SDK/PostgREST gate passed');
   }else apply('005_workout_history_draft.sql');
   checkTriggerOrder();
   const receipt=/^[a-f0-9-]{36}$/;
   await race(write(['A']),write(['B'],true));assert.deepEqual(read().ids,['A','B']);
   await race(write(['C'],true),write(['D']));assert.deepEqual(read().ids,['A','B','C','D']);
   await race(write(['temp']),write(['E']),true);assert.deepEqual(read().ids,['A','B','C','D','E']);
   const r1=sql(asUser()+write(['E'])),r2=sql(asUser()+write(['E']));
   assert.match(r1,receipt);assert.match(r2,receipt);assert.notEqual(r1,r2);
   await race(write(['F']),write([],true,['B']));
   assert.deepEqual(read().ids,['A','C','D','E','F']);assert.deepEqual(read().deleted,['B']);
   const before=read();
   for(const legacy of [true,false])assert.throws(()=>sql(asUser()+write(['B','bad'],legacy)),/history_conflict_v1/);
   assert.throws(()=>sql(asUser()+write(['A','A'])),/history_invalid/);
   assert.deepEqual(read(),before);
   sql(asUser()+"delete from public.user_state;");assert.deepEqual(read(),before);
   assert.equal(sql(asUser()+"select count(*) from public.user_state;"),'1');
   assert.equal(sql(asUser(other)+"select payload->'workouts'->0->>'id' from public.user_state;"),'foreign');
   assert.throws(()=>sql(asUser()+"insert into public.user_state(user_id) values ('"+other+"');"),/row-level security/);
   sql(asUser()+write(['A'],false,[],{body:[{}],prof:{lim:['sensitive']}}));
   assert.ok(!read().row.body&&!read().row.prof.lim);
   sql(asUser()+consent('grant'));
   const stamp=sql("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"');");
   sql(asUser()+write([],false,[],{consentHealth:{at:stamp,v:1,text_version:'2026-12-02'},workouts:[{...w('private'),hr:90}]}));
   assert.equal(read().row.workouts.find(x=>x.id==='private').hr,90);
   assert.throws(()=>sql(asUser()+write(['G'])),/history_conflict_v1/);
   sql(asUser()+write(['private','G']));
   assert.deepEqual(read().ids,['A','C','D','E','F','G','private']);
   assert.deepEqual(read().deleted,['B']);
   await extraGates();
   sql(asUser(other)+'select public.delete_my_account();');
   assert.equal(sql("select count(*) from public.user_state where user_id='"+other+"';"),'0');
   assert.equal(sql("select count(*) from auth.users where id='"+other+"';"),'0');
   assert.equal(sql(asUser(other)+'select public.account_is_deleted();'),'t');
   assert.throws(()=>sql(asUser(other)+write(['stale'])),/account_deleted/);
   const saved=read();
   if(httpGate){
     // Inverse mismatch: the gateway saw 005 but the physical column is gone.
     const stale=await require('./005_workout_history_postgrest.cjs')(root,env,'55555555-5555-4555-8555-555555555555',other);
     try{
       apply('005_workout_history_rollback.sql');
       await gatewayStage('rollback-schema',()=>stale.stale(false));
     }finally{await stale.close()}
   }else apply('005_workout_history_rollback.sql');
   assert.deepEqual(read(),saved);
   assert.equal(sql("select count(*) from pg_trigger where tgname in ('workout_revoke_v1','user_state_workout_guard_v1');"),'0');
   assert.throws(()=>sql(asUser()+write(['no-downgrade'])),/workout_commit_v1/);
   console.log('Isolated PG gate passed, scratch retained at '+root);
 }finally{run('pg_ctl',['-D',data,'-w','-m','fast','stop'])}
}
main().catch(error=>{reportFailure('pg-harness',error);process.exitCode=1});
