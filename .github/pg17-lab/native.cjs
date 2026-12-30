'use strict';
// Disposable, unprivileged Linux with only loopback, pre-provisioned binaries. No input DSN.
const A=require('node:assert/strict'),fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const sleep=require('node:timers/promises').setTimeout;
const nonce=()=>require('node:crypto').randomBytes(12).toString('hex');
const {hash}=require('./pins.cjs');
const cmdArgs=['-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate','-w'];
const sessions=new Set();
let h,stage='preflight',num=0;
function ok(label){console.log('ok '+(++num)+' - '+label)}
function gate(){
 A.deepEqual(process.argv.slice(2),['--isolated','--postgrest']);
 A.equal(process.platform,'linux');A.ok(process.getuid()>0);A.equal(process.version,'v24.24.0');
 A.equal(process.arch,'x64');A.deepEqual(fs.readdirSync('/sys/class/net'),['lo']);
 A.ok(fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').some(x=>x.includes(' /tmp ')&&x.includes(' - tmpfs ')));
 A.ok(!Object.keys(process.env).some(k=>/^(PG|PGRST|SUPABASE|DATABASE_URL|NODE_OPTIONS|LD_PRELOAD)/.test(k)));
 A.equal(fs.realpathSync('/tmp'),'/tmp');process.umask(0o077);
 for(const tool of ['postgres','initdb','pg_ctl','psql','pg_dump','pg_restore','postgrest']){
  const r=cp.spawnSync(tool,['--version'],{env:{PATH:process.env.PATH,LANG:'C'},timeout:5000,encoding:'utf8'});
  A.equal(r.status,0);A.match(r.stdout,tool==='postgrest'?/^PostgREST 16\.8(?:\s|$)/:/PostgreSQL\) 17\.11(?:\s|$)/);
 }
 A.ok(fs.statSync(path.join(__dirname,'inputs')).isDirectory());h=require('./checks.cjs');
 const proof=JSON.parse(fs.readFileSync(path.join(__dirname,'inputs.json'),'utf8'));
 for(const name of ['sql/006_catalog_gateway.cjs','vendor/supabase.js']){
  const b=fs.readFileSync(path.join(__dirname,'inputs',name));
  A.equal(hash(b),proof.inputs.find(x=>x.name===name).sha256);
 }
 ok('private runtime, pinned local dependencies and staged SQL');
}
async function waitFor(fn){
 const until=Date.now()+8500;
 while(!fn()){if(Date.now()>until) throw Error('bounded gate');await sleep(25)}
}
function checkFail(r,state,reason){
 A.equal(r.status,3);A.ok(!r.error);
 A.ok(r.stderr.includes('ERROR:  '+state)||r.stderr.includes('ERROR: '+state));
 if(reason) A.ok(r.stderr.includes(reason));
}
const who="select pg_backend_pid()::text||'/'||extract(epoch from backend_start)::text from pg_stat_activity where pid=pg_backend_pid();";
const identity=s=>{A.match(s,/^[0-9]+\/[0-9]+\.[0-9]{6}$/);return s};
const stageSQL=x=>"select lab_stop.expect_stage('"+x+"');";
const command=parts=>[...cmdArgs,'-v','VERBOSITY=verbose',...parts.flatMap(s=>['-c',s])];
function migration(){
 const s=h.files['006'];A.equal(hash(s),'96d222f0021a498c3bf89d2f565989fc10745b282b7ab263b8d2d024c9217d22');
 return s;
}
function cluster(){
 const root=fs.mkdtempSync('/tmp/gc-workout-pg-'),data=root+'/data',mark='qa'+nonce();
 A.equal(fs.realpathSync(root),root);A.equal(fs.statSync(root).mode&0o077,0);
 const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,LANG:'C',LC_ALL:'C',PGHOST:root,PGPORT:'5432',
  PGDATABASE:'postgres',PGUSER:'postgres',PGCONNECT_TIMEOUT:'3',PGTZ:'UTC',PGOPTIONS:'-c statement_timeout=20000 -c lock_timeout=12000'};
 let live=false;
 function raw(tool,args,input,overrides={}){
  return cp.spawnSync(tool,args,{cwd:root,env:{...env,...overrides},encoding:'utf8',timeout:45000,maxBuffer:16000000,input});
 }
 function run(tool,args,input){
  const r=raw(tool,args,input);
  if(r.error||r.status!==0) throw Error('child failure');
  if(['pg_dump','pg_restore'].includes(tool))A.equal(r.stderr.trim(),'');
  return r.stdout.trim();
 }
 const sql=s=>run('psql',cmdArgs,s+'\n');
 function attest(){
  A.equal(sql("select current_database()='postgres' and current_user='postgres' and inet_server_addr() is null and current_setting('cluster_name')='"+mark+"' and current_setting('data_directory')='"+data+"' and current_setting('unix_socket_directories')='"+root+"' and current_setting('listen_addresses')='' and current_setting('server_version_num')='170011';"),'t');
 }
 function start(){
  run('pg_ctl',['-D',data,'-l',root+'/pg.log','-w','-t','25','-o',"-c listen_addresses='' -c unix_socket_directories="+root+
   " -c unix_socket_permissions=0700 -c cluster_name="+mark+" -c log_min_error_statement=panic -c log_error_verbosity=terse -c log_statement=none",'start']);
  live=true;attest();
 }
 function stop(){
  if(!live)return;attest();run('pg_ctl',['-D',data,'-w','-t','25','-m','fast','stop']);live=false;
 }
 function init(){
  run('initdb',['-D',data,'-U','postgres','--auth-local=trust','--auth-host=reject','--encoding=UTF8','--no-locale']);
  start();sql(h.roles+h.schema);
 }
 function session(tag){
  const p=cp.spawn('psql',cmdArgs,{env:{...env,PGAPPNAME:tag},cwd:root,stdio:['pipe','pipe','pipe']});
  let out='',err='',closed=false;
  p.stdout.on('data',v=>out+=v);p.stderr.on('data',v=>err+=v);
  p.stdin.on('error',()=>{closed=true});
  const done=new Promise(resolve=>p.on('close',status=>{closed=true;sessions.delete(api);resolve({status,stderr:err})}));
  const api={done,send:s=>p.stdin.write(s+'\n'),end:s=>{if(!p.stdin.writableEnded&&!closed)p.stdin.end((s||'')+'\n')},
   async step(s){
    const code='ready'+nonce();out='';api.send(s+'\n\\echo '+code);
    await waitFor(()=>closed||out.includes(code));A.ok(out.includes(code));return out.split(code)[0].trim();
   }};
  sessions.add(api);return api;
 }
 const deny=(s,code,why)=>{
  // Default PG verbosity gives the safe synthetic message, verbose includes the SQLSTATE.
  const r=raw('psql',[...cmdArgs,'-v','VERBOSITY=verbose'],s+'\n');checkFail(r,code,why);
 };
 const waits=tag=>sql("select count(*) from pg_stat_activity where application_name='"+tag+"' and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0;")==='1';
 const gateway=()=>require('./inputs/sql/006_catalog_gateway.cjs')(root,env);
 function denyExact(armed){
  // Identical -c bytes. DETAIL is emitted only after the full SHA, role, XID and trigger checks.
  const r=raw('psql',command([who,migration()]));
  A.ok(!r.error);A.equal(r.signal,null);A.equal(r.status,1);
  A.notEqual(identity(r.stdout.trim()),armed);
  A.match(r.stderr,/^ERROR:\s+P7501: lab_frozen$/m);
  A.match(r.stderr,/^DETAIL:\s+lab_exact_006_missing_ticket$/m);
 }
 function denyChanged(){
  const r=raw('psql',command([h.arm,migration()+'\n']));
  A.ok(!r.error);A.equal(r.signal,null);A.equal(r.status,1);
  A.match(r.stderr,/^ERROR:\s+P7501: lab_frozen$/m);
  A.ok(!r.stderr.includes('lab_exact_006_missing_ticket'));
 }
 return {init,start,stop,denyExact,denyChanged,runTool:run,run:sql,one:sql,deny,session,root,waits,gateway,attest};
}
function agree(a,b){A.ok(a===b,'restore mismatch')}
const script=n=>fs.readFileSync(path.join(__dirname,n+'.sql'),'utf8');
const readGate=script('exclusive-lab');
// The only non-controller backends allowed here are pinned, idle workers of this sandbox gateway.
function idleList(db){
 const list=db.one("select pid::text||'/'||extract(epoch from backend_start)::text from pg_stat_activity where usename='gc_gateway' and backend_type='client backend' and state='idle' and client_addr is null and datname=current_database() order by pid;");
 if(!list)return [];
 const values=list.split('\n');for(const v of values)A.match(v,/^[0-9]+\/[0-9]+\.[0-9]{6}$/);
 return values;
}
function fence(idle=[]){
 return readGate.replace('__PINNED_IDLE__',idle.map(x=>"'"+x+"'").join(','));
}
function single(db,parts){
 return db.runTool('psql',command(parts));
}
const authorized=new WeakSet();
function catalog(db,idle=[],ack=true){
 const boundary=fence(idle),probe=script('probe');
 authorized.delete(db);
 // Never split 006 at semicolons. Each -c is a separate simple-query message.
 const parts=[boundary,h.arm,probe,boundary,migration(),probe,boundary];
 if(ack) parts.push(h.ack,boundary);
 single(db,parts);
 if(ack)authorized.add(db);
}
function release(db,t0,t1,idle=[]){
 A.ok(authorized.has(db));authorized.delete(db);
 h.compare(t0,t1);agree(db.one(h.snapshot),t1);
 db.run(fence(idle)+h.release);
}
async function faults(){
 const F=cluster();
 try{
  F.init();F.run(h.acl+h.seed);F.run(fence());
  const other=F.session('untrusted');await other.step('select 1;');
  F.deny(fence(),'P7505','lab_exclusivity_unproved');
  other.end();A.equal((await other.done).status,0);F.run(fence());
  F.deny("begin; create trigger unexpected before update on public.user_state for each row execute function public.user_state_guard();"+fence(),'P7505','lab_exclusivity_unproved');
  F.run(fence());ok('reject unapproved connection and unexpected trigger');
  F.run(h.freeze);single(F,[h.files['005'],stageSQL('005')]);
  F.deny(h.release,'P7504','lab_unconfirmed');
  // Original operator gone. DDL rolled back on failed 006, no auto-open.
  F.deny(h.files['006'],'P7501','lab_frozen');
  F.deny(h.stale,'P7501','lab_frozen');
  F.deny(h.release,'P7504','lab_unconfirmed');
  A.equal(F.one("select count(*) from pg_attribute where attrelid='public.user_state'::regclass and not attisdropped and attname in ('workout_commit_v1','catalog_commit_v1');"),'1');
  ok('operator exit after 005 and failed 006 retain barrier');
  const unchanged=F.one(h.snapshot);
  const armed=identity(single(F,[h.arm,who]));
  F.denyExact(armed);
  F.run(stageSQL('005'));agree(F.one(h.snapshot),unchanged);
  F.deny(h.release,'P7504','lab_unconfirmed');F.deny(h.stale,'P7501','lab_frozen');
  ok('new backend identical -c 006 rejected for missing session ticket only');
  F.deny(h.ack,'P7504','lab_no_ticket');
  F.deny('update public.user_state set payload=payload;','P7501','lab_frozen');
  ok('disconnect after arm does not transfer operator ticket');
  // Modified request with a valid ticket must also fail; preserve the original stdin control.
  F.denyChanged();
  F.run(stageSQL('005'));agree(F.one(h.snapshot),unchanged);
  ok('armed backend changed -c SQL rejected before identity check');
  catalog(F,[],false);
  F.deny(h.ack,'P7504','lab_no_ticket');F.deny(h.release,'P7504','lab_unconfirmed');
  A.equal(F.one("select count(*) from pg_attribute where attrelid='public.user_state'::regclass and not attisdropped and attname in ('workout_commit_v1','catalog_commit_v1');"),'2');
  F.stop();F.start();F.deny(h.release,'P7504','lab_unconfirmed');F.deny(h.stale,'P7501','lab_frozen');
  ok('committed 006, missing application confirmation, cold restart still closed');
 }finally{F.stop()}
 // Each negative starts from an independent, ACKed T1 that can demonstrably open.
 const faults=[
  ['nextval',"begin; select nextval('public.health_consent_log_id_seq'); rollback;",'P7502'],
  ['setval',"begin; select setval('public.health_consent_log_id_seq',77,false); rollback;",'P7502'],
  ['DROP','drop trigger workout_revoke_v1 on public.health_consent_log;','P7506'],
  ['DISABLE','alter table public.user_state disable trigger user_state_z_catalog_commit_v1;','P7506'],
  ['REPLACE','create or replace function public.guard_catalog_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin return new; end $$;','P7506']
 ];
 const paths=new Set();
 for(const [name,mutate,code] of faults){
  stage='negative-'+name;
  const Q=cluster();A.ok(!paths.has(Q.root));paths.add(Q.root);
  try{
   Q.init();Q.run(h.acl+h.seed);Q.run(fence());Q.run(h.freeze);const t0=Q.one(h.snapshot);
   single(Q,[h.files['005'],stageSQL('005')]);catalog(Q);
   A.ok(authorized.has(Q));Q.run('select lab_stop.validate_cut();');
   A.equal(Q.one('select verified is not null and sealed is not null from lab_stop.cut;'),'t');
   const before=Q.one(h.snapshot);h.compare(t0,before);
   const dry=h.release.replace(/commit;\s*$/,'rollback;');A.notEqual(dry,h.release);
   Q.run(fence()+dry);Q.run(fence());agree(Q.one(h.snapshot),before);
   Q.run(mutate);
   const bad=Q.one(h.snapshot),why=code==='P7502'?'lab_side_changed':'lab_contract_drift';
   if(code==='P7502')A.ok(bad!==before);else agree(bad,before);
   Q.deny('select lab_stop.intact();',code,why);
   Q.deny(h.release,code,why);Q.deny(h.stale,'P7501','lab_frozen');
   agree(Q.one(h.snapshot),bad);ok('fresh ACK and dry release then '+name+' refused, late write blocked');
  }finally{Q.stop()}
 }
 A.equal(paths.size,5);
 ok('privileged sequence mutations persist but prevent release; discard fault cluster');
}
async function archive(S,R,t0,ok,times){
 const started=performance.now();
 const from=S.root+'/slice.dump',to=R.root+'/slice.dump';
 const rr=S.session('lab_snapshot');
 const snap=await rr.step('begin isolation level repeatable read read only; select pg_export_snapshot();');
 A.match(snap,/^[0-9A-F]+-[0-9A-F]+-[0-9]+$/i);
 agree(await rr.step(h.snapshot),t0);
 const tables=['user_state','health_consent_log','deleted_accounts','health_consent_log_id_seq'];
 S.runTool('pg_dump',['--format=custom','--strict-names','--data-only','--no-large-objects','--no-privileges','--no-owner','--no-password',
  '--snapshot='+snap,'--file='+from,...tables.map(t=>'--table=public.'+t),'postgres']);
 rr.end('commit;');A.equal((await rr.done).status,0);
 agree(S.one(h.snapshot),t0);
 const toc=S.runTool('pg_restore',['--list',from]).split(/\r?\n/).filter(l=>l.trim()&&!l.startsWith(';'));
 A.deepEqual(toc.map(l=>l.replace(/^\d+;\s+\d+\s+\d+\s+/,'')).sort(),
   tables.map((n,i)=>(i===3?'SEQUENCE SET':'TABLE DATA')+' public '+n+' postgres').sort());
 const sha=hash(fs.readFileSync(from));fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
 const copy=fs.readFileSync(to);A.equal(hash(copy),sha);
 const damaged=Buffer.from(copy);damaged[damaged.length-1]^=1;
 A.throws(()=>agree(sha,hash(damaged)),A.AssertionError);ok('snapshot, strict 4-object TOC, damaged bytes refused');
 const verified=performance.now();times.captureMs=Math.round(verified-started);
 function restoreInto(R){
 R.attest();
 A.deepEqual(h.exact(R.one(h.snapshot)),h.exact('[null,null,null,[1,false]]'));
 R.run(h.acl);
 // Disposable empty target. Two named application triggers only, FK retained and independently checked.
 R.run('begin; alter table public.user_state disable trigger user_state_guard; alter table public.health_consent_log disable trigger health_consent_log_set_uid; commit;');
 R.runTool('pg_restore',['--dbname=postgres','--exit-on-error','--single-transaction','--no-owner','--no-privileges','--no-password',to]);
 R.run('begin; alter table public.user_state enable trigger user_state_guard; alter table public.health_consent_log enable trigger health_consent_log_set_uid; commit;');
 agree(R.one(h.snapshot),t0);
 A.equal(R.one('select count(*) from public.user_state s left join auth.users u on u.id=s.user_id where u.id is null;'),'0');
 A.equal(R.one("select count(*) from pg_trigger where tgname in ('health_consent_log_set_uid','user_state_guard') and tgenabled='O';"),'2');
 h.audit(R.one(h.view),false);
 }
 // Deliberately break a separate restored copy. No sequence repair in the good restore.
 const negative=cluster();
 try{
  negative.init();restoreInto(negative);
  negative.run("begin;select setval('public.health_consent_log_id_seq',90,false);rollback;");
  A.throws(()=>agree(t0,negative.one(h.snapshot)),A.AssertionError);
 }finally{negative.stop()}
 restoreInto(R);
 const missing=R.one('begin; delete from public.health_consent_log where id=1; '+h.snapshot+' rollback;');
 A.throws(()=>agree(t0,missing),A.AssertionError);
 A.equal(R.one('select last_value=40 and is_called and (select max(id) from public.health_consent_log)=2 from public.health_consent_log_id_seq;'),'t');
 agree(t0,R.one(h.snapshot));times.restoreAndCompareMs=Math.round(performance.now()-verified);ok('exact T0 restored, missing log and wrong sequence rejected');
}
async function heldStart(S,mode,ok){
 const early=S.session('lab_early'),late=S.session('lab_late'),operator=S.session('lab_operator'),rr=S.session('lab_rr');
 await rr.step("prepare before_cut as update public.user_state set payload=payload where false; begin isolation level repeatable read; select txid_current_snapshot();");
 await early.step("begin; update public.user_state set payload=payload||'{\"early\":true}' where user_id='"+h.id(3)+"';");
 const armed=operator.step(h.freeze);armed.catch(()=>{});
 await waitFor(()=>S.waits('lab_operator'));
 late.end(h.stale);await waitFor(()=>S.waits('lab_late'));
 early.end(mode==='commit'?'commit;':'rollback;');A.equal((await early.done).status,0);
 await armed;checkFail(await late.done,'P7501');
 rr.end('execute before_cut;');checkFail(await rr.done,'P7501');
 A.equal(S.one("select (payload ? 'early') from public.user_state where user_id='"+h.id(3)+"';"),mode==='commit'?'t':'f');
 ok('in-flight '+mode+', queued upsert and pre-freeze RR prepared statement');
 return operator;
}
async function httpStop(S,gateway,ok,modern){
 const client=gateway.connect(h.id(1)),table=()=>client.from('user_state'),snap=S.one(h.snapshot);
 const body={user_id:h.id(1),payload:{workouts:[{id:'offline'}]},updated_at:new Date().toISOString()};
 if(modern){body.workout_commit_v1=null;body.catalog_commit_v1={request:h.id(31)}}
 const {user_id,...partial}=body;
 const acts=[()=>table().upsert(body),()=>table().update(partial).eq('user_id',h.id(1)).select('user_id'),
  ()=>client.from('health_consent_log').insert({action:'revoke',text_version:'2026-12-02'}),
  ()=>gateway.connect(h.id(3)).rpc('delete_my_account')];
 for(const send of acts){
  const res=await send();A.ok(res.status>=400&&res.status<600);A.equal(res.error?.code,'P7501');A.equal(res.data,null);
  agree(S.one(h.snapshot),snap);A.equal(S.one(h.extras),'[5, 1]');
 }
 ok('blocked HTTP write, PATCH, revoke and RPC '+(modern?'new':'legacy'));
}
async function httpLive(S,gw,ok){
 const a=gw.connect(h.id(1)),b=gw.connect(h.id(2)),fields='user_id,payload,workout_commit_v1,catalog_commit_v1';
 const get=async()=>{const r=await gw.connect(h.id(1)).from('user_state').select(fields).single();
  A.equal(r.status,200);A.equal(r.error,null);A.equal(r.data.user_id,h.id(1));return r.data};
 const denied=await b.from('user_state').select(fields).eq('user_id',h.id(1));A.equal(denied.status,200);A.deepEqual(denied.data,[]);
 const before=await get();
 const obj={user_id:h.id(1),updated_at:new Date().toISOString(),payload:{catalogV3:h.C1,catalogRevision:h.id(21),catalogParent:before.payload.catalogRevision,
   workouts:[{id:'queued-http'}]},workout_commit_v1:null,catalog_commit_v1:{request:h.id(22)}};
 const ack=await a.from('user_state').upsert(obj).select(fields).single();
 A.equal(ack.status,200);A.equal(ack.error,null);
 // Simulate losing a successful application ACK: retry decisions cannot consume its response data.
 const fresh=await get();A.equal(fresh.catalog_commit_v1.request,h.id(22));A.notEqual(before.workout_commit_v1,fresh.workout_commit_v1);
 const replay=await a.from('user_state').update({payload:obj.payload,updated_at:new Date().toISOString(),workout_commit_v1:null,catalog_commit_v1:{request:h.id(23)}})
  .eq('user_id',h.id(1)).eq('workout_commit_v1',fresh.workout_commit_v1).select(fields);
 A.equal(replay.status,200);A.equal(replay.error,null);A.equal(replay.data.length,1);
 const r=replay.data[0];A.notEqual(r.workout_commit_v1,fresh.workout_commit_v1);
 A.deepEqual(r.catalog_commit_v1,{request:h.id(23),revision:h.id(21),receipt:r.workout_commit_v1});
 const zero=await a.from('user_state').update({payload:obj.payload}).eq('user_id',h.id(1))
  .eq('workout_commit_v1',before.workout_commit_v1).select(fields);
 A.equal(zero.status,200);A.equal(zero.error,null);A.deepEqual(zero.data,[]);A.deepEqual(await get(),r);
 const old=await a.from('user_state').upsert({user_id:h.id(1),updated_at:new Date().toISOString(),payload:{workouts:[{id:'offline-http'}],pg:h.mirror(h.A0)}});
 A.equal(old.error,null);A.equal(old.status,200);A.equal(old.data,null);
 const c=await get();A.deepEqual(c.payload.workouts,[...h.base.workouts,{id:'queued-http'},{id:'offline-http'}]);
 A.deepEqual(c.payload.catalogV3,h.C1);A.deepEqual(c.payload.pg,h.mirror(h.C1));
 A.equal(c.catalog_commit_v1.receipt,c.workout_commit_v1);A.equal(c.catalog_commit_v1.request,null);
 const deleted=await gw.connect(h.id(3)).rpc('delete_my_account');
 A.ok([200,204].includes(deleted.status));A.equal(deleted.error,null);A.equal(deleted.data,null);
 A.equal(S.one(h.extras),'[4, 0]');
 const dead=await gw.connect(h.id(3)).rpc('account_is_deleted');A.equal(dead.error,null);A.equal(dead.data,true);
 ok('SDK fresh clients A/B/C, lost application ACK, new CAS, stale 200 empty, legacy upsert and delete');
}
async function round(mode){
 const S=cluster(),R=cluster(),times={mode};let gateway;
 const stamp=()=>Math.round(performance.now());const start=stamp();
 try{
  stage='init';S.init();R.init();
  stage='roles';await h.rights(S,ok);
  S.run("update public.user_state set payload=payload||'{\"huge\":9007199254740992,\"d\":0.012345678901234567891}' where user_id='"+h.id(1)+"';");
  S.run(script('gap'));S.run(fence());R.run(fence());
  stage='early-failure';
  const holder=S.session('lab_timeout');await holder.step('begin; lock table public.user_state in row exclusive mode;');
  S.deny("begin; set local lock_timeout='150ms'; lock table public.user_state in access exclusive mode; commit;",'55P03');
  holder.end('rollback;');A.equal((await holder.done).status,0);
  A.equal(S.one("select count(*) from pg_trigger where tgname='lab_no_write';"),'0');
  ok('pre-T0 lock timeout stopped before trigger installation');
  stage='old-gateway';S.run(fence());gateway=await S.gateway();
  const oldIdle=idleList(S);A.equal(oldIdle.length,1);S.run(fence(oldIdle));
  stage='freeze';const at=stamp(),m=await heldStart(S,mode,ok);
  const cut=stamp();times.drainMs=cut-at;
  m.end();A.equal((await m.done).status,0);
  stage='blocked';const t0=await h.frozen(S,ok);
  S.deny("copy public.deleted_accounts(user_id) from stdin;\n"+h.id(6)+"\n\\.\n",'P7501','lab_frozen');
  agree(S.one(h.snapshot),t0);
  await httpStop(S,gateway,ok,false);
  S.run(fence(oldIdle));
  stage='archive';const dump=stamp();await archive(S,R,t0,ok,times);times.archiveAndProofMs=stamp()-dump;
  stage='restore-migration';
  S.run(fence(oldIdle)+'select lab_stop.intact();');R.run(fence());R.run(h.freeze);
  single(R,[fence(),h.files['005'],stageSQL('005')]);catalog(R);
  h.compare(t0,R.one(h.snapshot));
  authorized.delete(R);
  R.run('select lab_stop.validate_cut(); update lab_stop.cut set verified=null;');
  await h.reversal(R,s=>s===h.files['006']?catalog(R):single(R,[fence(),s,stageSQL(s===h.files['005R']?'004':'005')]),ok);
  const restored=R.one(h.snapshot);h.compare(t0,restored);
  R.deny('update public.user_state set payload=payload;','P7501','lab_frozen');
  release(R,t0,restored);R.run(script('next'));ok('restored consent identity gap 2 to 40 gives unique 41');
  await h.after(R,ok);ok('restored migration and closed operator fail-safe');
  stage='source-migration';const migrating=stamp();
  const view5=h.snapshot.replace('to_jsonb(s)',"(to_jsonb(s)-'workout_commit_v1')");
  single(S,[fence(oldIdle),h.files['005'],stageSQL('005')]);agree(S.one(view5),t0);
  S.deny(h.stale,'P7501','lab_frozen');
  S.deny(h.release,'P7504','lab_unconfirmed');
  catalog(S,oldIdle);times.migrationMs=stamp()-migrating;
  const t1=S.one(h.snapshot);h.compare(t0,t1);
  const tampered=t1.replace('9007199254740992','9007199254740993');A.notEqual(t1,tampered);
  A.throws(()=>h.compare(t0,tampered),A.AssertionError);
  const probe="select lab_stop.projection((select original->'"+h.id(1)+"' from lab_stop.cut), to_jsonb(s)) from public.user_state s where user_id='"+h.id(1)+"';";
  A.equal(S.one(probe),'t');
  A.equal(S.one(probe.replace('to_jsonb(s)',"jsonb_set(to_jsonb(s),'{payload,huge}','9007199254740993'::jsonb)")),'f');
  ok('actual SQL and Node T1 detect adjacent int64 sentinels');
  S.deny('update public.user_state set payload=payload;','P7501','lab_frozen');
  const table=()=>gateway.connect(h.id(1)).from('user_state');
  const pending={payload:{},catalog_commit_v1:{request:h.id(24)}};
  for(const stale of [await table().upsert({user_id:h.id(1),...pending}).select('catalog_commit_v1'),
                     await table().update(pending).eq('user_id',h.id(1)).select('catalog_commit_v1')]){
   A.equal(stale.status,400);A.equal(stale.error?.code,'PGRST204');A.equal(stale.data,null);agree(S.one(h.snapshot),t1);
  }
  await gateway.close();gateway=null;ok('005→006 across commits, warm cache rejected');
  stage='restart';S.stop();S.start();agree(S.one(h.snapshot),t1);
  S.deny('update public.user_state set payload=payload;','P7501','lab_frozen');
  S.run(fence());gateway=await S.gateway();const newIdle=idleList(S);A.equal(newIdle.length,1);
  S.run(fence(newIdle));await httpStop(S,gateway,ok,true);
  stage='release';h.audit(S.one(h.view),false);agree(S.one(h.snapshot),t1);
  release(S,t0,t1,newIdle);times.frozenMs=stamp()-cut;
  stage='online';await httpLive(S,gateway,ok);times.totalMs=stamp()-start;
  console.log('# synthetic timings '+JSON.stringify(times));
 } finally{
  try{if(gateway)await gateway.close()}finally{
   for(const s of sessions)s.end('rollback;');
   await Promise.all([...sessions].map(s=>s.done));
   try{S.stop()}finally{R.stop()}
  }
 }
}
(async()=>{gate();stage='faults';await faults();await round('commit');await round('abort');A.equal(num,95);console.log('1..'+num);console.log('# synthetic PG17.11+SDK two rounds complete')})()
 .catch(e=>{const line=String(e.stack).match(/(native|checks)\.cjs:(\d+)/);console.log('not ok '+(num+1)+' - '+stage+' '+(line?line[1]+':'+line[2]:'guard'));process.exitCode=1});
