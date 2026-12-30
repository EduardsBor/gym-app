'use strict';
const fs=require('node:fs'),path=require('node:path');
const A=require('node:assert/strict');
const files=require('./pins.cjs').sql(), read=n=>fs.readFileSync(path.join(__dirname,n+'.sql'),'utf8');
const acl=read('acl-minimal'),review=read('acl-review'), freeze=read('freeze-lab'), release=read('release-lab');
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const q=o=>"'"+JSON.stringify(o).replaceAll("'","''")+"'::jsonb";
const as=(cmd,n=1,role='authenticated')=>"begin; set local role "+role+"; set local request.jwt.claim.sub='"+id(n)+"'; "+cmd+"; commit;";
const roles='create role anon; create role authenticated; create role service_role bypassrls; create role indirect; create role gc_gateway login noinherit; grant authenticated,anon to gc_gateway;';
const schema=`
create schema lab_fixture;
create table lab_fixture.only_synthetic(k integer);
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
 select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$$;
grant usage on schema auth to anon,authenticated,service_role;
insert into auth.users select ('10000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,5)i;
`+files['001']+'\n'+files['004']+`
grant all on public.user_state, public.health_consent_log, public.deleted_accounts to anon,authenticated,service_role;
`;
const plan=(n,kit)=>({current:'gc24-v3-H-M2',selectedAt:10,plans:{'gc24-v3-H-M2':{n,m:1,kit:kit==='A'?['pair','towel','slide','wall','step']:['pair','bench','tube','anchor'],bandRowAnchor:kit==='C',verifiedKit:kit,picks:{},updatedAt:n}}});
const A0=plan(21,'A'),C1=plan(22,'C');
const mirror=c=>({'@gc24-v3/current':{current:c.current,upd:c.selectedAt},['@gc24-v3/'+c.current]:c.plans[c.current]});
const base={workouts:[{id:17,notes:'kept',items:[{sec:true,sets:[{r:45}]}]},{id:'17',items:[{sets:[{r:10,w:60}]}]}],deletedWorkouts:['gone'],catalogV3:A0};
const old=(obj,n=1)=>as("insert into public.user_state(user_id,payload) values(auth.uid(),"+q(obj)+") on conflict(user_id) do update set payload=excluded.payload",n);
const consent=action=>as("insert into public.health_consent_log(action,text_version) values ('"+action+"','2026-12-02')");
const rpc=as('select public.delete_my_account()',3);
const seed=as("insert into public.health_consent_log(action,text_version) values ('revoke','2026-12-02')",4)+consent('grant')+old(base)+old({workouts:[],pg:mirror(A0)},2)+old({workouts:[]},3)+old({workouts:[],pad:'x'.repeat(910000)},4)+
 "insert into public.deleted_accounts(user_id) values ('"+id(9)+"'); insert into public.events(name,user_id) values ('app_open','"+id(3)+"');";
const snapshot=`select jsonb_build_array(
 (select jsonb_agg(to_jsonb(s) order by user_id) from public.user_state s),
 (select jsonb_agg(to_jsonb(l) order by id) from public.health_consent_log l),
 (select jsonb_agg(to_jsonb(d) order by user_id) from public.deleted_accounts d),
 (select jsonb_build_array(last_value,is_called) from public.health_consent_log_id_seq)
 )::text as v;`;
const extras="select jsonb_build_array((select count(*) from auth.users),(select count(*) from public.events))::text as v;";
const readOne=(n=1)=>as("select to_jsonb(s)::text as v from public.user_state s where user_id=auth.uid()",n);
const readAfter=async db=>JSON.parse(await db.one(readOne()));
const view="select jsonb_agg(to_jsonb(x))::text as v from ("+review.trim().replace(/;$/,'')+") as x;";
function audit(raw,before){
 const rows=JSON.parse(raw);A.equal(rows.length,18);
 for(const r of rows){
  A.ok(r.relrowsecurity&&r.owner_ok&&!r.can_grant&&!r.via_public&&!r.via_inheritance&&!r.via_set_role);
  A.equal(r.direct_ok,before);A.equal(r.effective,before);
 }
}
async function rights(db,ok){
 audit(await db.one(view),true);
 for(const [name,add,undo] of [
  ['PUBLIC','grant truncate on public.user_state to public;','revoke truncate on public.user_state from public;'],
  ['INHERIT','grant trigger on public.health_consent_log to indirect; grant indirect to anon;','revoke indirect from anon; revoke trigger on public.health_consent_log from indirect;'],
  ['SET','grant maintain on public.deleted_accounts to indirect; grant indirect to authenticated with inherit false, set true;','revoke indirect from authenticated; revoke maintain on public.deleted_accounts from indirect;'],
  ['option','grant trigger on public.user_state to authenticated with grant option;','revoke grant option for trigger on public.user_state from authenticated;']
 ]){
  await db.run(add);await db.deny(acl,'P0001',name==='option'?'acl_direct_drift':'acl_residual_access');
  A.equal(JSON.parse(await db.one(view)).filter(x=>x.direct_ok).length,name==='option'?17:18);
  await db.run(undo);audit(await db.one(view),true);ok('ACL rollback '+name);
 }
 await db.run(acl);audit(await db.one(view),false);ok('18 revoked and preserved non-target ACL');
 await db.run(seed);
 A.deepEqual((await readAfter(db)).payload,base);
 A.equal(await db.one(as("select count(*)::text as v from public.user_state",2)),'1');
 A.equal(await db.one(as("select count(*)::text as v from public.user_state",1,'anon')),'0');
 await db.deny(as("insert into public.user_state(user_id) values('"+id(5)+"')"),'42501');
 await db.deny(as("select public.delete_my_account()",1,'anon'),'42501');
 await db.deny(as("truncate public.user_state"),'42501');
 A.equal(await db.one(as('select public.account_is_deleted()::text as v')),'false');
 ok('old upsert, own read, cross-owner, anon, RPC and TRUNCATE');
 await db.run('grant usage on public.health_consent_log_id_seq to service_role;');
 await db.deny(freeze,'P0001','lab_scope_or_sequence');
 await db.run('revoke usage on public.health_consent_log_id_seq from service_role;');ok('sequence leak stops freeze');
}
const stale=old({workouts:[{id:'offline'}],pg:mirror(A0)});
const blocked=[
 ['old queued upsert',stale],['owner PATCH',as("update public.user_state set payload=payload")],
 ['zero-row update',as("update public.user_state set payload=payload where false")],
 ['new insert',as("insert into public.user_state(user_id) values(auth.uid())",5)],
 ['client delete',as('delete from public.user_state')],['grant',consent('grant')],['revoke',consent('revoke')],
 ['service update',as("update public.user_state set payload=payload",1,'service_role')],
 ['service log delete',as("delete from public.health_consent_log",1,'service_role')],
 ['service tombstone',as("delete from public.deleted_accounts",1,'service_role')],
 ['service TRUNCATE',as("truncate public.health_consent_log",1,'service_role')],
 ['account RPC',rpc],['parent cascade',"delete from auth.users where id='"+id(3)+"';"],
 ['direct TRUNCATE','truncate public.user_state;'],
 ['replica mode','begin; set local session_replication_role=replica; delete from public.user_state; commit;']
];
async function frozen(db,ok){
 const before=await db.one(snapshot), side=await db.one(extras);
 for(const [name,cmd] of blocked){
  await db.deny(cmd,'P7501','lab_frozen');
  A.equal(await db.one(snapshot),before);A.equal(await db.one(extras),side);ok('freeze '+name);
 }
 for(const role of ['anon','authenticated','service_role']){
  for(const cmd of ["nextval('public.health_consent_log_id_seq')","setval('public.health_consent_log_id_seq',50)"])
   await db.deny(as("select "+cmd,1,role),'42501');
  A.equal(await db.one(snapshot),before);ok('no sequence change '+role);
 }
 return before;
}
// Node 24 supplies the original token even for numbers beyond IEEE-754 precision.
// Raw numeric tokens never compare equal to a quoted string or JSON object.
function exact(s){
 return JSON.parse(s,(_,value,ctx)=>{
  if(typeof value!=='number')return value;
  A.equal(typeof ctx.source,'string');
  return JSON.rawJSON(ctx.source);
 });
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function compare(t0,t1){
 const [rows,...other]=exact(t0),[after,...o]=exact(t1);
 A.deepEqual(other,o);A.equal(other.length,3);A.equal(rows.length,4);A.equal(after.length,4);
 for(let i=0;i<rows.length;i++){
  const src=rows[i],dst=after[i],{workout_commit_v1:w,catalog_commit_v1:c,...core}=dst;
  A.equal(src.user_id,id(i+1));
  if(i>=2){A.equal(w,null);A.equal(c,null);A.deepEqual(core,src);continue;}
  A.ok(w&&c&&c.receipt===w&&c.revision===core.payload.catalogRevision&&c.request===null);
  A.match(w,uuid);A.match(c.revision,uuid);
  A.deepEqual(c,{request:null,receipt:w,revision:c.revision});
  const direct=exact(JSON.stringify(A0)), twin=exact(JSON.stringify(mirror(A0)));
  if(i===0||Object.hasOwn(src.payload,'catalogV3'))A.deepEqual(src.payload.catalogV3,direct);
  const known=Object.fromEntries(Object.entries(src.payload.pg??{}).filter(([k])=>k.startsWith('@gc24-v3/')));
  if(i===1||Object.keys(known).length)A.deepEqual(known,twin);
  A.ok(!Object.hasOwn(src.payload,'catalogParent'));
  if(Object.hasOwn(src.payload,'catalogRevision'))A.equal(src.payload.catalogRevision,c.revision);
  A.deepEqual(core,{...src,payload:{...src.payload,catalogV3:direct,pg:{...src.payload.pg,...twin},catalogRevision:c.revision}});
 }
}
function compareRollback(t1,raw,again=false){
 const [prev,...side]=exact(t1),[rows,...rest]=exact(raw);
 A.deepEqual(side,rest);A.equal(side.length,3);A.equal(prev.length,4);A.equal(rows.length,4);
 for(let i=0;i<4;i++){
  const {workout_commit_v1:w,catalog_commit_v1:c,...core}=prev[i];
  if(!again){A.deepEqual(rows[i],core);continue;}
  if(i>1){A.deepEqual(rows[i],prev[i]);continue;}
  const receipt=rows[i].workout_commit_v1;A.match(receipt,uuid);A.notEqual(receipt,w);
  A.deepEqual(rows[i],{...core,workout_commit_v1:receipt,catalog_commit_v1:{receipt,request:null,revision:c.revision}});
 }
}
async function after(db,ok){
 audit(await db.one(view),false);
 const initial=await readAfter(db);
 const payload={workouts:[{id:'new',notes:'one'}],catalogV3:C1,catalogRevision:id(10),catalogParent:initial.payload.catalogRevision};
 const patch=nonce=>as('update public.user_state set payload='+q(payload)+',catalog_commit_v1='+q({request:nonce})+' where user_id=auth.uid() returning to_jsonb(user_state)::text as v');
 await db.run(patch(id(11))); // commit, deliberately discard the first returning row
 const seen=await readAfter(db);A.equal(seen.catalog_commit_v1.request,id(11));
 const second=JSON.parse(await db.one(patch(id(12))));
 A.notEqual(second.workout_commit_v1,seen.workout_commit_v1);
 A.deepEqual(second.catalog_commit_v1,{request:id(12),receipt:second.workout_commit_v1,revision:id(10)});
 A.deepEqual(second.payload.workouts,[...base.workouts,...payload.workouts]);
 ok('new PATCH, lost ACK, retry, bound receipt once');
 await db.run(stale);const fresh=await readAfter(db);
 A.deepEqual(fresh.payload.catalogV3,C1);A.deepEqual(fresh.payload.pg,mirror(C1));
 A.deepEqual(fresh.payload.workouts,[...second.payload.workouts,{id:'offline'}]);
 A.equal(fresh.catalog_commit_v1.receipt,fresh.workout_commit_v1);A.equal(fresh.catalog_commit_v1.request,null);
 await db.deny(old({workouts:[{id:'gone'}]}),'P0001','history_conflict_v1');
 A.deepEqual(await readAfter(db),fresh);ok('old queue and fresh C, no stale mirror or resurrection');
 await db.run(consent('revoke'));
 await db.run(old({workouts:[{id:'late',hr:80,kcal:200,items:[{pain:true,sets:[{w:60,r:10}]}]}]}));
 const revoked=await readAfter(db);A.ok(revoked.payload.healthConsentRevokedAt);
 A.deepEqual(revoked.payload.workouts,[...fresh.payload.workouts,{id:'late',items:[{sets:[{w:60,r:10}]}]}]);
 ok('revoke and delayed old writer, 45s and history unchanged');
 await db.run(rpc);
 A.equal(await db.one(as("select public.account_is_deleted()::text as v",3)),'true');
 A.equal(await db.one(extras),'[4, 0]');
 await db.deny(old({workouts:[]},3),'P0001','account_deleted');
 A.equal(await db.one("select count(*)::text as v from public.user_state where user_id='"+id(3)+"'"),'0');
 ok('delete RPC, auth, events and tombstone deny stale JWT');
}
async function reversal(db,exec,ok){
 const original=await db.one(snapshot);
 await exec(files['006R']);await db.deny(stale,'P7501','lab_frozen');
 const [priorRows,...others]=exact(original);
 A.deepEqual(exact(await db.one(snapshot)),[priorRows.map(({catalog_commit_v1,...rest})=>rest),...others]);
 await exec(files['005R']);await db.deny(stale,'P7501','lab_frozen');
 await db.deny("update public.user_state set payload=payload||'{\"huge\":9007199254740993}' where user_id='"+id(1)+"'",'P7501');
 compareRollback(original,await db.one(snapshot));
 await exec(files['005']);
 A.deepEqual(exact(await db.one(snapshot)),[priorRows.map(({catalog_commit_v1,...rest})=>({...rest,workout_commit_v1:null})),...others]);
 await exec(files['006']);
 compareRollback(original,await db.one(snapshot),true);
 ok('restored copy only: rollback and re-protect without interim writers');
}
module.exports={exact,compareRollback,seed,arm:read('arm-lab'),ack:read('ack-lab'),reversal,files,roles,schema,rights,freeze,frozen,release,after,snapshot,extras,compare,as,acl,stale,id,readAfter,view,audit,A0,C1,mirror,base,old,consent};
