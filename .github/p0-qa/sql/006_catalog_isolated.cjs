'use strict';
// New, independent cluster after both pinned history gates. Linux runner only.
// Requires unprivileged Linux with initdb, pg_ctl and psql already in PATH.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const httpGate=process.argv.length===4&&process.argv[3]==='--postgrest';
if(!httpGate||process.argv[2]!=='--isolated'||process.platform!=='linux'||process.getuid()===0)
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
const source=file=>fs.readFileSync(path.join(__dirname,file),'utf8');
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

// Prove both writers are actually waiting on the same row, then release.
// No retry, timing-based winner or transaction pooling assumption.
async function blocked(uid,first,second){
 assert.match(uid,/^[a-f0-9-]{36}$/);
 const hold=session('catalog_barrier'),started=[];
 const waiters=()=>sql("select count(distinct pid) from pg_stat_activity where usename='gc_gateway' and wait_event_type='Lock' "+
   "and cardinality(pg_blocking_pids(pid))>0;");
 try{
   hold.send("begin; select 1 from public.user_state where user_id='"+uid+"' for update;\n\\echo held");
   await until(()=>hold.out().includes('held'));
   assert.equal(hold.out().trim(),'1\nheld');
   assert.equal(waiters(),'0');
   for(const action of [first,second]){
     const result=Promise.resolve(action());
     started.push(result);
     result.catch(()=>{}); // joined below, including on barrier failure
     await until(()=>waiters()===String(started.length));
   }
   hold.p.stdin.end('commit;\n');
   assert.equal((await hold.done).code,0);
   return await Promise.all(started);
 }finally{
   if(!hold.p.stdin.writableEnded)hold.p.stdin.end('rollback;\n');
   await hold.done;await Promise.allSettled(started);
 }
}
let phase='bootstrap';
const stages=['migration','missing','warm','mixed','choices','proof','triggers','privacy','rollback'];
let completed=0;
function stage(name){
 assert.equal(stages[completed],name);
 if(completed)console.log('C6 passed',phase);
 phase=name;completed++;
}
async function main(){
 run('initdb',['-D',data,'-U','postgres','--auth-local=trust','--auth-host=reject','--encoding=UTF8','--no-locale']);
 run('pg_ctl',['-D',data,'-l',root+'/pg.log','-w','-o',"-c listen_addresses='' -c unix_socket_directories="+root+" -c unix_socket_permissions=0700",'start']);
 try{
   assert.equal(sql('show listen_addresses;'),'');
   assert.equal(sql('show unix_socket_directories;'),root);
   assert.equal(sql('show server_version_num;'),'160016');
   sql("create role authenticated nologin;create role anon nologin;create schema auth;create table auth.users(id uuid primary key);"+
       "create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;"+
       "grant usage on schema auth to authenticated,anon;create role gc_gateway login noinherit;grant anon,authenticated to gc_gateway;");

   await require('./006_catalog_cases.cjs')({
     execute:async text=>sql(text),query:async text=>JSON.parse(sql('select coalesce(json_agg(r),\x27[]\x27) from ('+text+') r;')),
     source,blocked,stage,open:()=>require('./006_catalog_gateway.cjs')(root,env)
   });
   assert.equal(completed,stages.length);
 }finally{run('pg_ctl',['-D',data,'-w','-m','fast','stop'])}
 console.log('C6 passed',phase);
 console.log('Isolated catalogue SDK/PostgREST gate passed');
 console.log('Isolated catalogue PG gate passed');
}
main().catch(e=>{
 const kind=e instanceof assert.AssertionError?'assert':'error';
 const line=String(e?.stack||'').match(/\/qa\/sql\/006_catalog_(?:cases|isolated|gateway)\.cjs:([1-9][0-9]{0,3}):/);
 console.error('C6 diagnostic',phase,kind,line?line[1]:0);
 process.exitCode=1;
});
