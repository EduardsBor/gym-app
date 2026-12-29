'use strict';
// Synthetic contract fixtures only. Full application flows are a separate,
// source-pinned local gate. The HTTP responses below come from the real SDK.
const A=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const key='gc24-v3-H-M2',head='@gc24-v3/current',slot='@gc24-v3/'+key;
const token=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fields='user_id,workout_commit_v1,catalog_commit_v1';
const stamp=()=>new Date().toISOString();
const set=id=>({id,start:100,end:200,notes:'set-'+id,items:[{exId:'bp',sets:[{w:60,r:10,done:true}]}]});
const history=()=>({workouts:Array.from({length:20},(_,i)=>set(i+1)),deletedWorkouts:['gone'],pg:{bp:{last:60}}});
function plan(n,kit){
 const c=kit==='C',row={n,m:1,picks:{},verifiedKit:kit,updatedAt:100+n,bandRowAnchor:c,
   kit:c?['pair','bench','tube','anchor']:['pair','towel','slide','wall','step']};
 return {current:key,selectedAt:101,plans:{[key]:row}};
}
function project(c){return {[head]:{current:c.current,upd:c.selectedAt},[slot]:structuredClone(c.plans[key])}}
function command(p,n,kit,parent,revision=uuid()){
 const c=plan(n,kit);
 return {...structuredClone(p),catalogV3:c,catalogParent:parent,catalogRevision:revision,pg:{...p.pg,...project(c)}};
}
function legacy(p){
 const copy=structuredClone(p);
 for(const k of ['catalogV3','catalogParent','catalogRevision'])delete copy[k];
 return copy;
}
function verify(p,c,expected){
 A.deepEqual(p.catalogV3,c);A.match(p.catalogRevision,token);
 A.deepEqual(p.pg[head],project(c)[head]);A.deepEqual(p.pg[slot],c.plans[key]);
 A.deepEqual(p.deletedWorkouts,['gone']);A.equal(p.pg.bp.last,60);
 A.equal(p.workouts.length,expected.length);
 A.equal(new Set(p.workouts.map(w=>w.id)).size,expected.length);
 for(const w of expected)A.deepEqual(p.workouts.find(x=>x.id===w.id),w);
 A.ok(!Object.hasOwn(p,'active'));A.ok(!JSON.stringify(p).includes('local-only'));
}
// Digests cover ordered, non-identifying shape projections of the six
// frozen local JS serializations (71e55b1e, 90f23d05). No private client
// source or exercise/program content is needed by this public test.
function shape(row){
 const p=row.payload,k=p.pg[slot];
 return {fields:Object.keys(row).sort(),proof:Object.keys(row.catalog_commit_v1||{}).sort(),
   count:p.workouts.length,private:Object.hasOwn(p,'active'),revision:!!p.catalogRevision,
   parent:!Object.hasOwn(p,'catalogParent')?'absent':p.catalogParent===null?'null':'version',
   plan:p.catalogV3?.plans[key]?.n??null,mirror:k.n,kit:k.verifiedKit,anchor:k.bandRowAnchor,
   current:p.pg[head].current===key,header:Object.keys(p.pg[head]).sort(),row:Object.keys(k).sort()};
}
const digest=rows=>require('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const wire=(id,p,request)=>({user_id:id,payload:p,updated_at:stamp(),
 ...(request?{workout_commit_v1:null,catalog_commit_v1:{request}}:{})});
function valid(r,id,request,revision,prior){
 const row=Array.isArray(r?.data)&&r.data.length===1&&r.data[0],proof=row?.catalog_commit_v1;
 return !!(r?.error===null&&[200,201].includes(r.status)&&row?.user_id===id&&token.test(row.workout_commit_v1)&&
   row.workout_commit_v1!==prior&&proof?.request===request&&proof.receipt===row.workout_commit_v1&&
   token.test(proof.revision)&&proof.revision===revision);
}
function ok(r,status){A.equal(r.error,null);A.equal(r.status,status);return r.data}
function missing(r){
 A.equal(r.status,400);A.ok(['42703','PGRST204'].includes(r.error?.code));A.equal(r.data,null);
}
function denied(r,message,code='P0001'){
 A.ok(r.status>=400&&r.status<500);A.equal(r.data,null);A.equal(r.error?.code,code);
 if(message)A.equal(r.error.message,message);
}
const json=x=>"'"+JSON.stringify(x).replaceAll("'","''")+"'::jsonb";
const quoted=id=>{A.match(id,token);return "'"+id+"'"};
const withoutVersion=p=>{
 const rest=legacy(p);delete rest.pg[head];delete rest.pg[slot];return rest;
};
module.exports=async function run({execute,source,query,open,blocked,stage}){
 const up=source('006_catalog_state_draft.sql'),down=source('006_catalog_state_rollback.sql');
 const one=async s=>{const rows=await query(s);A.equal(rows.length,1);return rows[0]};
 const snapshot=async()=>query('select * from public.user_state order by user_id');
 const raw=id=>one('select * from public.user_state where user_id='+quoted(id));
 const newOwner=async()=>{const id=uuid();await execute('insert into auth.users values ('+quoted(id)+');');return id};
 const count=async()=>Number((await one("select count(*) as n from pg_attribute where attrelid='public.user_state'::regclass and not attisdropped and attname='catalog_commit_v1'")).n);
 async function definition(){
   A.equal(await count(),1);
   const grants=await one("select not has_table_privilege('anon','public.user_state','SELECT,INSERT,UPDATE,DELETE') "+
      "and not has_column_privilege('anon','public.user_state','catalog_commit_v1','SELECT,INSERT,UPDATE') "+
      "and has_column_privilege('authenticated','public.user_state','catalog_commit_v1','SELECT') "+
      "and has_column_privilege('authenticated','public.user_state','catalog_commit_v1','INSERT') "+
      "and has_column_privilege('authenticated','public.user_state','catalog_commit_v1','UPDATE') as permitted");
   A.equal(grants.permitted,true);
   await A.rejects(execute('begin;set local role anon;select catalog_commit_v1 from public.user_state;rollback;'),/permission denied/);
   const meta=await query("select t.tgname as name,t.tgtype as bits,t.tgenabled as enabled,t.tgqual is null and t.tgattr::text='' and t.tgnargs=0 as allrows,"+
     "p.proname as fn,p.prosrc as body,p.prosecdef as definer,n.nspname as ns,has_function_privilege('authenticated',p.oid,'execute') as auth,"+
     "has_function_privilege('anon',p.oid,'execute') as anon from pg_trigger t join pg_proc p on t.tgfoid=p.oid join pg_namespace n on n.oid=p.pronamespace "+
     "where not t.tgisinternal and t.tgrelid='public.user_state'::regclass order by tgname");
   const def=[
     ['user_state_guard',23,'user_state_guard','004_preplay_consent_tombstone.sql'],
     ['user_state_v3_catalog_insert_v1',5,'guard_catalog_v1'],
     ['user_state_v3_catalog_v1',23,'guard_catalog_v1'],
     ['user_state_workout_guard_v1',23,'guard_workout_history_v1','005_workout_history_draft.sql'],
     ['user_state_z_catalog_commit_v1',23,'stamp_catalog_commit_v1']
   ];
   A.equal(meta.length,def.length);
   for(const [i,t] of meta.entries()){
     const [name,bits,fn,file]=def[i];
     A.deepEqual([t.name,t.bits,t.fn,t.enabled,t.ns,t.allrows,t.definer],[name,bits,fn,'O','public',true,i===0]);
     A.ok(t.body.length>50&&(file?source(file):up).includes('$$'+t.body+'$$'));
     if(!file)A.deepEqual([t.auth,t.anon],[false,false]);
   }
   A.ok((await one("select c.relrowsecurity and k.convalidated as checked from pg_class c join pg_constraint k on c.oid=k.conrelid where c.oid='public.user_state'::regclass and k.conname='catalog_receipt_required_v1'")).checked);
 }
 // Test-only maintenance. No worker outside this private cluster exists.
 // Remove table DML and ancillary RPC paths as well as draining live calls.
 async function maintenance(operation){
   await execute("revoke insert,update,delete on public.user_state from authenticated;"+
     "revoke insert on public.health_consent_log from authenticated;revoke execute on function public.delete_my_account() from authenticated;");
   const locked=await one("select not has_table_privilege('authenticated','public.user_state','INSERT,UPDATE,DELETE') "+
      "and not has_table_privilege('anon','public.user_state','INSERT,UPDATE,DELETE') "+
      "and not has_table_privilege('authenticated','public.health_consent_log','INSERT') "+
      "and not has_function_privilege('authenticated','public.delete_my_account()','execute') "+
      "and not exists(select 1 from pg_stat_activity where usename='gc_gateway' and state is distinct from 'idle') as held");
   A.equal(locked.held,true);
   await operation();
   await execute("grant insert,update,delete on public.user_state to authenticated;grant insert on public.health_consent_log to authenticated;"+
     "grant execute on function public.delete_my_account() to authenticated;");
   if(await count())await definition();
 }
 async function uninstall(){
   const before=await snapshot();
   await execute(down);A.equal(await count(),0);
   A.deepEqual(await snapshot(),before.map(({catalog_commit_v1,...row})=>row));
 }
 const install=async()=>{await execute(up);A.equal(await count(),1)};
 const rollback=()=>maintenance(uninstall),restore=()=>maintenance(install);
 stage('migration');
 for(const f of ['001_stage2','004_preplay_consent_tombstone','005_workout_history_draft'])await execute(source(f+'.sql'));
 A.deepEqual(await snapshot(),[]);
 await restore();await rollback();A.deepEqual(await snapshot(),[]);
 const c=plan(21,'A'),rev=uuid(),pair={...history(),catalogV3:c,pg:{...history().pg,...project(c)}};
 const fixtures=[history(),legacy(pair),{...history(),catalogV3:c},pair,{...pair,catalogRevision:rev,catalogParent:null},
   {...pair,catalogV3:plan(22,'C')}];
 const ids=[];
 for(const p of fixtures){
   const id=await newOwner();ids.push(id);
   await execute('insert into public.user_state(user_id,payload) values('+quoted(id)+','+json(p)+');');
 }
 await maintenance(async()=>{
   const before=await snapshot();
   await A.rejects(execute(up),/catalog_review_required/);
   A.equal(await count(),0);A.deepEqual(await snapshot(),before);
   // Remove only the injected disagreement in this synthetic control.
   await execute('update public.user_state set payload='+json(pair)+' where user_id='+quoted(ids[5])+';');
   await install();
   A.deepEqual(await raw(ids[0]),{...before.find(x=>x.user_id===ids[0]),catalog_commit_v1:null});
   for(const id of ids.slice(1)){
     const row=await raw(id);verify(row.payload,c,history().workouts);
     A.deepEqual(withoutVersion(row.payload),history());
     A.equal(row.updated_at,before.find(x=>x.user_id===id).updated_at);
     A.equal(row.catalog_commit_v1.receipt,row.workout_commit_v1);
     A.equal(row.catalog_commit_v1.revision,row.payload.catalogRevision);
   }
   A.equal((await raw(ids[4])).payload.catalogRevision,rev);
   await uninstall();
 });

 let api;
 async function fresh(){
   if(api){const old=api;api=null;await old.close()}
   api=await open();
 }
 const table=id=>api.connect(id).from('user_state');
 const fetchRow=async(id,extended=false)=>ok(await table(id).select('payload,updated_at,workout_commit_v1'+
   (extended?',catalog_commit_v1':'')).eq('user_id',id).maybeSingle(),200);
 const post=(id,p,r)=>table(id).upsert(wire(id,p,r)).select(fields);
 const oldPost=(id,p)=>table(id).upsert(wire(id,p));
 const patch=(id,p,r,base)=>{
   const {user_id,...body}=wire(id,p,r);
   return table(id).update(body).eq('user_id',id).eq('workout_commit_v1',base).select(fields);
 };
 const accept=async(id,p,status,base)=>{
   const r=uuid(),res=await post(id,p,r);
   ok(res,status);A.ok(valid(res,id,r,p.catalogRevision,base));
   const stored=await fetchRow(id,true);
   A.equal(stored.workout_commit_v1,res.data[0].workout_commit_v1);
   A.deepEqual(stored.catalog_commit_v1,res.data[0].catalog_commit_v1);
   return stored;
 };
 async function seed(){
   const id=await newOwner(),p=command(history(),21,'A',null);
   A.equal(await fetchRow(id),null);
   const row=await accept(id,p,201);
   verify(row.payload,c,p.workouts);
   return {id,row};
 }
 function advance(p,kit='C'){
   const next=command(p,22,kit,p.catalogRevision);
   next.workouts.push(set('new-21'));return next;
 }
 function unrelated(p,modern){
   const b=modern?structuredClone(p):legacy(p);
   delete b.catalogParent;b.workouts.push(set('old-extra'));
   return b;
 }
 async function rejectMissing(id,p,base){
   const before=await snapshot();
   missing(await post(id,p,uuid()));
   missing(await patch(id,p,uuid(),base));
   A.deepEqual(await snapshot(),before);
 }
 try{
   stage('missing');
   await fresh();
   const absent=await newOwner(),initial=command(history(),21,'A',null);
   missing(await post(absent,initial,uuid()));A.equal(await fetchRow(absent),null);
   const plain=await newOwner();
   const only=await table(plain).upsert({...wire(plain,history()),workout_commit_v1:null}).select('user_id,workout_commit_v1');
   ok(only,201);A.match(only.data[0].workout_commit_v1,token);
   A.ok(!valid(only,plain,uuid(),initial.catalogRevision));
   ok(await api.connect(plain).from('health_consent_log').insert({action:'revoke',text_version:'2026-12-02'}),201);
   A.ok((await fetchRow(plain)).payload.healthConsentRevokedAt);
   const oldRow=await fetchRow(ids[1]),proposal=advance(oldRow.payload);
   await rejectMissing(ids[1],proposal,oldRow.workout_commit_v1);
   await restore();
   // PostgREST still knows only 005, so the new body column is unknown.
   await rejectMissing(ids[1],proposal,(await raw(ids[1])).workout_commit_v1);
   await fresh();
   await accept(absent,initial,201);
   await accept(ids[1],proposal,200);
   stage('warm');
   const {id:warm,row:stored}=await seed();
   A.equal(ok(await oldPost(warm,unrelated(stored.payload,false)),200),null);
   const baseline=await fetchRow(warm);
   A.notEqual(baseline.workout_commit_v1,stored.workout_commit_v1);
   A.equal(baseline.payload.catalogRevision,stored.payload.catalogRevision);
   verify(baseline.payload,c,[...history().workouts,set('old-extra')]);
   const change=advance(baseline.payload);
   // No client rediscovery or service restart between successful GET and failed DML.
   await rollback();
   missing(await table(warm).select(fields).eq('user_id',warm));
   await rejectMissing(warm,change,baseline.workout_commit_v1);
   await fresh();missing(await table(warm).select(fields).eq('user_id',warm));
   await rejectMissing(warm,change,baseline.workout_commit_v1);
   await restore();await fresh();
   const retryBase=await fetchRow(warm,true);
   A.equal(retryBase.payload.catalogRevision,change.catalogParent);
   const retried=await accept(warm,change,200,retryBase.workout_commit_v1);
   A.equal(change.workouts.length,22);
   verify(retried.payload,plan(22,'C'),[...history().workouts,set('old-extra'),set('new-21')]);
   A.deepEqual(await fetchRow(warm,true),retried);
   const strippedOwner=await seed();
   const late=await seed(),pending=advance(late.row.payload);
   await rollback();
   missing(await post(late.id,pending,uuid()));
   // Inject a proxy losing both request column and proof projection.
   const dropped=advance(strippedOwner.row.payload),nonce=uuid();
   const {catalog_commit_v1,...strippedRequest}=wire(strippedOwner.id,dropped,nonce);
   const historyOnly=await table(strippedOwner.id).upsert(strippedRequest).select('user_id,workout_commit_v1');
   ok(historyOnly,200);A.match(historyOnly.data[0].workout_commit_v1,token);
   A.ok(!valid(historyOnly,strippedOwner.id,nonce,dropped.catalogRevision));
   const incomplete=await raw(strippedOwner.id);
   A.equal(incomplete.payload.catalogParent,strippedOwner.row.payload.catalogRevision);
   A.equal(incomplete.workout_commit_v1,historyOnly.data[0].workout_commit_v1);
   // A parent-bearing command persisted without 006 must stop installation.
   // Observe this independently before the delayed legacy writer arrives.
   await maintenance(async()=>{
     const before=await snapshot();
     await A.rejects(execute(up),/catalog_review_required/);
     A.equal(await count(),0);A.deepEqual(await snapshot(),before);
   });
   const delayed=unrelated(strippedOwner.row.payload,false);
   A.equal(ok(await oldPost(strippedOwner.id,delayed),200),null);
   const degraded=await fetchRow(strippedOwner.id);
   A.ok(!degraded.payload.catalogV3&&!degraded.payload.catalogRevision);
   A.deepEqual(degraded.payload.pg[slot],c.plans[key]);
   A.deepEqual(degraded.payload.workouts,[set('new-21'),...delayed.workouts]);
   A.equal(ok(await oldPost(late.id,unrelated(late.row.payload,false)),200),null);
   const stripped=await fetchRow(late.id);
   A.ok(!stripped.payload.catalogRevision&&!stripped.payload.catalogV3);
   await restore();await fresh();
   const rebuilt=await fetchRow(late.id,true);
   A.notEqual(rebuilt.payload.catalogRevision,pending.catalogParent);
   const left=await fetchRow(strippedOwner.id,true);
   verify(left.payload,c,[...delayed.workouts,set('new-21')]);
   denied(await post(strippedOwner.id,dropped,uuid()),'catalog_conflict');
   A.deepEqual(await fetchRow(strippedOwner.id,true),left);
   denied(await post(late.id,pending,uuid()),'catalog_conflict');
   A.deepEqual(await fetchRow(late.id,true),rebuilt);
   stage('mixed');
   const writers=[],peers=[];
   const cases=[['NL'],['LN'],['NL',true],['NL',false,true],['LN',false,true],['NL',false,false,true]];
   for(const [order,serial,swap,modern] of cases){
     const {id,row}=await seed(),a=await fetchRow(id),b=await fetchRow(id);
     A.deepEqual(a,b);A.deepEqual(a,rowWithoutStamp(row));
     const n=advance(a.payload,swap?'C':'A'),rn=uuid(),rl=uuid();
     const first=()=>{
       const a=wire(id,n,rn);writers.push(shape(a));
       return table(id).upsert(a).select(fields);
     };
     const last=p=>{
       const b=wire(id,unrelated(p,modern),modern?rl:null);peers.push(shape(b));
       const write=table(id).upsert(b);
       return modern?write.select(fields):write;
     };
     let nr,lr;
     if(serial){
       nr=await first();const latest=await fetchRow(id);
       A.equal(latest.payload.catalogRevision,n.catalogRevision);lr=await last(latest.payload);
     }else{
       const pair=order==='NL'?[first,()=>last(b.payload)]:[()=>last(b.payload),first];
       const responses=await blocked(id,...pair);
       [nr,lr]=order==='NL'?responses:responses.reverse();
     }
     ok(nr,200);A.ok(valid(nr,id,rn,n.catalogRevision,a.workout_commit_v1));
     if(modern){ok(lr,200);A.ok(valid(lr,id,rl,n.catalogRevision,nr.data[0].workout_commit_v1))}
     else A.equal(ok(lr,200),null);
     const freshC=await fetchRow(id,true);
     verify(freshC.payload,plan(22,swap?'C':'A'),[...n.workouts,set('old-extra')]);
     A.equal(freshC.payload.catalogRevision,n.catalogRevision);
     A.equal(freshC.catalog_commit_v1.receipt,freshC.workout_commit_v1);
     A.equal(freshC.catalog_commit_v1.revision,n.catalogRevision);
     A.equal(freshC.catalog_commit_v1.request,order==='LN'?rn:modern?rl:null);
     A.deepEqual(await fetchRow(id,true),freshC);
     A.equal(await fetchRow(await newOwner()),null);
   }
   function rowWithoutStamp({catalog_commit_v1,...row}){return row}
   A.equal(digest(writers),'3e9a8400d239b8840d9385dd8058598af39f82cb624ee30ac769e64c933a4d31');
   A.equal(digest(peers),'db6dc42e5b60b9f235e86965dbac74ea5023e07f39998c1f577aa19421df269b');
   stage('choices');
   for(const reverse of [false,true]){
     const {id,row}=await seed(),baseline=await fetchRow(id);
     A.deepEqual(baseline,rowWithoutStamp(row));
     const options=[advance(row.payload),command(row.payload,21,'C',row.payload.catalogRevision)];
     if(reverse)options.reverse();
     const a=uuid(),b=uuid();
     const [win,lose]=await blocked(id,()=>post(id,options[0],a),()=>post(id,options[1],b));
     ok(win,200);A.ok(valid(win,id,a,options[0].catalogRevision,row.workout_commit_v1));
     denied(lose,'catalog_conflict');
     const state=await fetchRow(id,true);
     verify(state.payload,options[0].catalogV3,options[0].workouts);
     A.equal(state.payload.catalogRevision,options[0].catalogRevision);
     A.equal(state.workout_commit_v1,win.data[0].workout_commit_v1);
     A.notEqual(options[1].catalogRevision,state.payload.catalogRevision);
   }

   stage('proof');
   const {id,row}=await seed(),base=row.workout_commit_v1;
   const update=advance(row.payload),req=uuid(),foreign=await newOwner();
   update._historyEdit={id:1,i:0,k:0,base};update.workouts[0].items[0].sets[0].r=12;
   const accepted=await patch(id,update,req,base);
   ok(accepted,200);A.ok(valid(accepted,id,req,update.catalogRevision,base));
   const replay=await patch(id,update,uuid(),base);
   A.deepEqual(ok(replay,200),[]);A.ok(!valid(replay,id,req,update.catalogRevision,base));
   const after=await fetchRow(id,true);verify(after.payload,plan(22,'C'),update.workouts);
   A.ok(!after.payload._historyEdit);A.equal(after.workout_commit_v1,accepted.data[0].workout_commit_v1);
   A.deepEqual(after.catalog_commit_v1,accepted.data[0].catalog_commit_v1);
   const payload=advance(row.payload);
   const cross=await table(foreign).update({payload}).eq('user_id',id).select(fields);
   A.deepEqual(ok(cross,200),[]);
   A.deepEqual(ok(await table(foreign).select(fields).eq('user_id',id),200),[]);
   denied(await table(foreign).upsert(wire(id,payload,uuid())).select(fields),null,'42501');
   A.deepEqual(await fetchRow(id,true),after);
   const command2=command(after.payload,22,'A',after.payload.catalogRevision);
   denied(await post(id,command2,'bad-request'),'catalog_schema');
   denied(await post(id,{...command2,catalogParent:null},uuid()),'catalog_conflict');
   denied(await post(id,{...command2,catalogRevision:after.payload.catalogRevision},uuid()),'catalog_conflict');
   const unsafe=structuredClone(command2);unsafe.catalogV3.plans[key].active='local-only';
   denied(await post(id,unsafe,uuid()),'catalog_conflict');
   A.deepEqual(await fetchRow(id,true),after);
   denied(await post(foreign,command2,uuid()),'catalog_conflict');
   A.equal(await fetchRow(foreign),null);
   const challenge=uuid(),truth=await post(id,command2,challenge);
   ok(truth,200);A.ok(valid(truth,id,challenge,command2.catalogRevision,after.workout_commit_v1));
   const receipt=truth.data[0],proof=receipt.catalog_commit_v1;
   const fake=x=>({...truth,data:[{...receipt,...x}]});
   const fakeProof=x=>fake({catalog_commit_v1:{...proof,...x}});
   const faults=[null,{status:200,error:null},{status:200,error:null,data:null},{status:200,error:null,data:[]},
     {...truth,data:[receipt,receipt]},fake({user_id:foreign}),fake({catalog_commit_v1:undefined}),
     fake({catalog_commit_v1:{request:challenge}}),fake({workout_commit_v1:base}),
     fakeProof({request:req}),fakeProof({revision:after.payload.catalogRevision}),fakeProof({receipt:base}),
     accepted,{...truth,status:503},{...truth,error:{code:'PGRST204'}}];
   for(const failure of faults)A.equal(valid(failure,id,challenge,command2.catalogRevision,after.workout_commit_v1),false);
   // Lost ACK after a real commit. Reissue the immutable command with a fresh challenge.
   const again=await accept(id,command2,200,receipt.workout_commit_v1);
   A.notEqual(again.catalog_commit_v1.request,challenge);
   A.equal(again.payload.catalogRevision,command2.catalogRevision);
   verify(again.payload,plan(22,'A'),command2.workouts);
   stage('triggers');
   const guardSet=[
     ['user_state_guard','004_preplay_consent_tombstone.sql'],
     ['user_state_workout_guard_v1','005_workout_history_draft.sql'],
     ['user_state_v3_catalog_v1'],['user_state_v3_catalog_insert_v1'],['user_state_z_catalog_commit_v1']
   ];
   for(const [name,file] of guardSet)for(const mode of ['disable','drop']){
     const before=await raw(id);
     const create=(file?source(file):up).match(new RegExp('create trigger '+name+'\\s[^;]*;','i'))?.[0];
     A.ok(create);
     await execute(mode==='drop'?'drop trigger '+name+' on public.user_state;':
       'alter table public.user_state disable trigger '+name+';');
     const expected=name==='user_state_z_catalog_commit_v1'?'23514':'P0001';
     const r=await post(id,command(before.payload,23,'C',before.payload.catalogRevision),uuid());
     denied(r,expected==='P0001'?'catalog_schema':null,expected);
     A.deepEqual(await raw(id),before);
     const delayed=await oldPost(id,unrelated(before.payload,false));
     const code=name==='user_state_workout_guard_v1'?'23514':expected;
     denied(delayed,code==='P0001'?'catalog_schema':null,code);
     A.deepEqual(await raw(id),before);
     await execute(mode==='drop'?create:'alter table public.user_state enable trigger '+name+';');
     await definition();
   }
   stage('privacy');
   const original=await raw(id);
   ok(await api.connect(id).from('health_consent_log').insert({action:'revoke',text_version:'2026-12-02'}),201);
   const revoked=await fetchRow(id,true);
   A.ok(revoked.payload.healthConsentRevokedAt);A.notEqual(revoked.workout_commit_v1,original.workout_commit_v1);
   A.deepEqual(revoked.catalog_commit_v1,{request:null,receipt:revoked.workout_commit_v1,revision:original.payload.catalogRevision});
   const old=legacy(original.payload);old.workouts[0].hr=110;old.workouts[0].items[0].pain=true;
   old.body=[{}];old.pg.bp.st={pain:2};old.pg.bp.next={note:'pain2',weight:60};
   A.equal(ok(await oldPost(id,old),200),null);
   const priv=await fetchRow(id,true);verify(priv.payload,plan(22,'A'),original.payload.workouts);
   A.equal(priv.payload.healthConsentRevokedAt,revoked.payload.healthConsentRevokedAt);
   A.ok(!priv.payload.body);A.deepEqual(priv.payload.pg.bp,{last:60,st:{},next:{note:'same',weight:60}});
   const stale=legacy(priv.payload);stale.workouts.push(set('gone'));
   denied(await oldPost(id,stale),'history_conflict_v1');
   denied(await post(id,{...command2,oversize:'z'.repeat(921601)},uuid()),'history_too_large');
   A.deepEqual(await fetchRow(id,true),priv);
   stage('rollback');
   await maintenance(async()=>{
     const before=await raw(id);
     const stopped=await oldPost(id,legacy(before.payload));denied(stopped,null,'42501');
     await uninstall();
     denied(await oldPost(id,legacy(before.payload)),null,'42501');
     await install();
     const final=await raw(id);
     A.deepEqual(final.payload,before.payload);A.equal(final.updated_at,before.updated_at);
     A.notEqual(final.workout_commit_v1,before.workout_commit_v1);
     A.equal(final.catalog_commit_v1.receipt,final.workout_commit_v1);
   });
   await fresh();const last=await fetchRow(id,true);
   const changeKit=command(last.payload,22,'C',last.payload.catalogRevision);
   verify((await accept(id,changeKit,200,last.workout_commit_v1)).payload,plan(22,'C'),last.payload.workouts);
   const deletion=await api.connect(id).rpc('delete_my_account');A.equal(deletion.error,null);
   A.equal(await fetchRow(id),null);
   denied(await post(id,changeKit,uuid()),'account_deleted');
   A.equal(await fetchRow(id),null);
 }finally{if(api)await api.close()}
};
