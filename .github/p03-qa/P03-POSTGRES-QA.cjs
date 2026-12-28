'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash, createHmac} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');
const DAY = 86400000;
const dbName = 'p03_qa_4b5d8246';
const port = 55437;
const blobs = {
  'schema-draft.sql': '834b8d02a64cee392b5f243c1df89ab6179de753',
  'expiry-draft.sql': '063b0aeda7dd7fb2ea94a6e9dd05cc777949e011',
  'rollback-draft.sql': '2f9fe10ce065452f2403d16f87fd019543c27e18',
  'receiver.cjs': '5dc2b448892063170b92071fca9f6b5bade4e2f1',
  'request.cjs': '3ef9e6ed127c8e3ad5be8685ceda7acc58c87dbc'
};
const names = ['anon','authenticated','service_role','p03_ingest','p03_purge','p03_qa_unprivileged'];
const tables = ['milestone','revoked','counted'];
const event = 'first_workout_saved';
const pause = () => {
  let release;
  return {ready: new Promise(resolve => { release = resolve; }), release};
};
const pass = label => console.log('PASS', label);
let stage = 'preflight';

function preflight(check, verify) {
  stage = 'preflight/' + check;
  verify();
}

async function verifyCapabilityIsolation({a,b,key,handle,grant,write,revoke,
  rowsFor,markerCount,totalRows,history,initialHistory}) {
  const untouched=await grant();
  const expiry=untouched.write.split('.')[1];
  // Issue a synthetic proof exactly as the previous contract did.
  const oldTag=createHmac('sha256',key).update('p03-v1/'+untouched.participant_id+'/'+expiry).digest('base64url');
  const legacy=expiry+'.'+oldTag;
  const count=await totalRows(), marks=await markerCount();
  const deny={status:400,body:'{"accepted":false}'};
  for (const [name,attempt] of [
    ['erase used to write',()=>write(untouched,handle,untouched.erase)],
    ['write used to erase',()=>revoke(a,handle,a.write)],
    ['erasure right from B on A',()=>revoke(a,handle,b.erase)],
    ['write right from B on A',()=>write(a,handle,b.write)],
    ['erasure right relabeled as write',()=>write(untouched,handle,untouched.erase.replace(/^erase/,'write'))],
    ['write right relabeled as erase',()=>revoke(a,handle,a.write.replace(/^write/,'erase'))],
    ['previous proof on event',()=>write(untouched,handle,legacy)],
    ['previous proof on revoke',()=>revoke(untouched,handle,legacy)]
  ]) {
    assert.deepEqual(await attempt(),deny,name);
    assert.equal(await rowsFor(a.participant_id),1,name);
    assert.equal(await rowsFor(b.participant_id),1,name);
    assert.equal(await rowsFor(untouched.participant_id),0,name);
    assert.equal(await totalRows(),count,name);
    assert.equal(await markerCount(),marks,name);
    assert.deepEqual(await history(),initialHistory,name);
  }
}

async function main() {
  const [socketArg, sourceArg] = process.argv.slice(2);
  preflight('platform', () => assert(process.platform !== 'win32'));
  preflight('socket-argument', () => assert(socketArg));
  preflight('source-argument', () => assert(sourceArg));
  preflight('socket-absolute', () => assert(path.isAbsolute(socketArg)));
  preflight('pg-environment', () => assert(!Object.keys(process.env).some(k => k.startsWith('PG'))));
  stage = 'preflight/socket-realpath';
  const socket = fs.realpathSync(socketArg);
  stage = 'preflight/socket-directory-stat';
  const st = fs.statSync(socket);
  preflight('socket-directory-mode', () => assert.equal(st.mode & 0o777, 0o700));
  preflight('socket-directory-owner', () => assert.equal(st.uid, process.getuid()));
  preflight('socket-file', () => assert(fs.statSync(path.join(socket, '.s.PGSQL.' + port)).isSocket()));
  const source = path.resolve(sourceArg, '.github/p03-qa');
  const contents = {};
  for (const [file, hash] of Object.entries(blobs)) {
    preflight('pin-' + file, () => assert.match(hash,/^[0-9a-f]{40}$/));
    stage = 'preflight/read-' + file;
    const bytes = fs.readFileSync(path.join(source, file));
    const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    preflight('blob-' + file, () => assert.equal(blob, hash));
    contents[file] = bytes.toString('utf8');
  }
  stage = 'preflight/load-dependencies';
  const {Pool} = require('pg');
  const {receiver, postgres} = require(path.join(source, 'receiver.cjs'));
  const {localExchange} = require(path.join(source, 'request.cjs'));
  const pools = [];
  function pool(user) {
    const p = new Pool({host:socket, port, database:dbName, user, ssl:false,
      application_name:'p03-offline-qa', connectionTimeoutMillis:1500, max:4});
    pools.push(p);
    return p;
  }
  const admin = pool('p03_qa_owner');
  const q = (s, args) => admin.query(s,args);
  const one = async (s,args) => (await q(s,args)).rows[0].v;
  const rowsFor = id => one('SELECT count(*)::int v FROM p03_private.milestone WHERE participant_id=$1',[id]);
  const markerCount = () => one('SELECT count(*)::int v FROM p03_private.revoked');
  try {
    stage = 'preflight/cluster-query';
    const {rows:[cluster]} = await q(`SELECT
      inet_server_addr() IS NULL AS unix_socket,
      current_database()=$1 AS target_database,
      current_user='p03_qa_owner' AS owner_role,
      current_setting('listen_addresses')='' AS tcp_disabled,
      current_setting('cluster_name')='p03_offline_4b5d8246' AS cluster_name`,[dbName]);
    for (const check of ['unix_socket','target_database','owner_role','tcp_disabled','cluster_name'])
      preflight(check, () => assert.equal(cluster?.[check],true));

    stage = 'preflight/empty-target-query';
    const {rows:[empty]} = await q(`SELECT
      to_regnamespace('p03_private') IS NULL AS private_schema_absent,
      to_regclass('public.p03_qa_workouts') IS NULL AS fixture_table_absent,
      to_regclass('public.events') IS NULL AS public_events_absent,
      EXISTS (SELECT FROM pg_extension WHERE extname='pg_cron') AS cron_installed`);
    for (const check of ['private_schema_absent','fixture_table_absent','public_events_absent','cron_installed'])
      preflight(check, () => assert.equal(empty?.[check],true));

    stage = 'preflight/fixture-roles-absent';
    assert.equal(await one('SELECT count(*)::int v FROM pg_roles WHERE rolname=ANY($1)',[names]),0);
    stage = 'preflight/create-fixture-roles';
    for (const name of names) await q('CREATE ROLE ' + name + ' LOGIN NOINHERIT');
    stage = 'preflight/apply-schema';
    await q(contents['schema-draft.sql']);
    stage = 'preflight/create-workout-fixture';
    await q("CREATE TABLE public.p03_qa_workouts (label text PRIMARY KEY, reps int); INSERT INTO public.p03_qa_workouts VALUES ('A',8),('B',11)");
    const history = async () => (await q('SELECT label,reps FROM public.p03_qa_workouts ORDER BY label')).rows;
    stage = 'preflight/read-workout-fixture';
    const initialHistory = await history();
    const ingest = pool('p03_ingest'), purge = pool('p03_purge');
    stage = 'preflight/ingest-session-role';
    assert.equal((await ingest.query('SELECT session_user u')).rows[0].u,'p03_ingest');
    stage = 'preflight/purge-session-role';
    assert.equal((await purge.query('SELECT session_user u')).rows[0].u,'p03_purge');

    stage = 'effective rights';
    assert.equal(await one('SELECT count(*)::int v FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid,m.member) WHERE r.rolname=ANY($1)',[names]),0);
    assert.equal(await one('SELECT count(*)::int v FROM pg_roles WHERE rolname=ANY($1) AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)',[names]),0);
    assert.equal(await one("SELECT count(*)::int v FROM pg_class WHERE relnamespace='p03_private'::regnamespace AND relkind='r' AND relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) NOT IN ('p03_ingest','p03_purge')"),3);
    for (const role of names) {
      assert.equal(await one("SELECT has_schema_privilege($1,'p03_private','USAGE') v",[role]),['p03_ingest','p03_purge'].includes(role));
      assert.equal(await one("SELECT has_schema_privilege($1,'p03_private','CREATE') v",[role]),false);
      for (const table of tables) {
        const rel = 'p03_private.' + table;
        const expected = role==='p03_ingest' ? table==='milestone'?['SELECT','INSERT','DELETE']:table==='counted'?['DELETE']:['SELECT','INSERT'] :
          role==='p03_purge'?['DELETE']:[];
        for (const op of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])
          assert.equal(await one('SELECT has_table_privilege($1::text,$2::text,$3::text) v',[role,rel,op]),expected.includes(op));
        const att = (await q('SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped',[rel])).rows;
        for (const {attname} of att) for (const op of ['SELECT','INSERT','UPDATE','REFERENCES']) {
          const scopedColumn=role==='p03_ingest' && table==='counted' &&
            (op==='INSERT' || (op==='SELECT' && attname==='marker'));
          const enabled = scopedColumn || expected.includes(op) || (role==='p03_purge' && op==='SELECT' && ['event_day','expires_ms'].includes(attname));
          assert.equal(await one('SELECT has_column_privilege($1::text,$2::text,$3::text,$4::text) v',[role,rel,attname,op]),enabled);
        }
      }
    }
    for (const role of names.filter(n=>!['p03_ingest','p03_purge'].includes(n))) {
      const conn = pool(role);
      for (const table of tables)
        await assert.rejects(conn.query('SELECT * FROM p03_private.'+table), {code:'42501'});
    }
    pass(stage);

    stage = 'counted columns and deferred deadline trigger';
    assert.deepEqual((await q("SELECT attname FROM pg_attribute WHERE attrelid='p03_private.counted'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum")).rows.map(r=>r.attname),['marker','expires_ms']);
    assert.equal(await one("SELECT count(*)::int v FROM pg_trigger WHERE tgrelid='p03_private.counted'::regclass AND tgname='p03_write_deadline' AND tgdeferrable AND tginitdeferred AND tgenabled='O'"),1);
    for(const role of names)
      assert.equal(await one("SELECT has_function_privilege($1::text,'p03_private.check_write_deadline()','EXECUTE') v",[role]),false);
    await assert.rejects(ingest.query('SELECT expires_ms FROM p03_private.counted'),{code:'42501'});
    await assert.rejects(purge.query('SELECT marker FROM p03_private.counted'),{code:'42501'});
    pass(stage);

    stage = 'receiver identity and row isolation';
    const key = randomBytes(32);
    const pg = postgres(ingest);
    const keys=require('node:crypto').generateKeyPairSync('rsa',{modulusLength:2048});
    const handle = receiver(pg,key,keys);
    const send = (op,body,proof,fn=handle) => localExchange(fn,{operation:op,body,proof});
    const approve = async (fn=handle)=>{
      const r=await send('consent','',undefined,fn);
      assert.equal(r.status,200);
      const ack=JSON.parse(r.body);
      assert.deepEqual(Object.keys(ack),['receipt']);
      assert.ok(/^consent\.\d{13}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{342}$/.test(ack.receipt));
      return ack.receipt;
    };
    const grant = async (fn=handle,proof) => {
      const r = await send('grant','',proof??await approve(fn),fn);
      assert.equal(r.status,200);
      const value=JSON.parse(r.body);
      assert.deepEqual(Object.keys(value),['participant_id','write','erase']);
      assert.ok(typeof value.write==='string' && /^write\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(value.write));
      assert.ok(typeof value.erase==='string' && /^erase\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(value.erase));
      assert.equal(value.write.split('.')[1],value.erase.split('.')[1]);
      return value;
    };
    const write = (g,fn=handle,proof=g.write) => send('event',
      JSON.stringify({participant_id:g.participant_id,event,event_day:new Date().toISOString().slice(0,10)}),proof,fn);
    const revoke = (g,fn=handle,proof=g.erase) => send('revoke',JSON.stringify({participant_id:g.participant_id}),proof,fn);
    const receipt = response => assert.deepEqual(response,{status:200,body:'{"deleted":true}'});
    const cancelledBy = stamp=>'cancel.'+stamp.split('.').slice(1,4).join('.');
    const cancel = (stamp,fn=handle)=>send('revoke','',cancelledBy(stamp),fn);
    const expiredReply={status:400,body:'{"accepted":false,"expired":true}'};
    const deniedReply={status:400,body:'{"accepted":false}'};
    const dbNow=async()=>Number(await one("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint v"));
    const endOf=g=>Number(g.write.split('.')[1]);
    // Synthetic near-cutoff proofs only. Every write and erase uses actual PG time.
    // Only the already-expired fixture needs historical grant redemption.
    // Time on actual events, erases and all other redemptions comes from PG.
    const endingAt=async deadline=>{
      const now=()=>deadline-29*DAY;
      const historical=receiver({now,transaction:(id,marker,fn,opts)=>
        pg.transaction(id,marker,tx=>fn({...tx,now}),opts)},key,keys);
      const stamp=await approve(historical);
      return grant(deadline<=await dbNow()?historical:handle,stamp);
    };
    const hash=text=>createHmac('sha256',key).update('p03-v1/'+text).digest('hex');
    const tag=(g,name=event)=>hash('counted/v1/'+g.participant_id+'/'+endOf(g)+'/'+name);
    const veto=g=>hash('revoked/'+g.participant_id);
    const counted=async(g,name=event)=>Number(await one('SELECT coalesce(max(expires_ms),0) v FROM p03_private.counted WHERE marker=$1',[tag(g,name)]));
    const barred=async g=>Number(await one('SELECT coalesce(max(expires_ms),0) v FROM p03_private.revoked WHERE marker=$1',[veto(g)]));
    const sweep=contents['expiry-draft.sql'].split('$job$')[1];
    assert.match(sweep,/pg_advisory_xact_lock\(503, 29\)/);
    const submit=(g,name,date,fn=handle)=>send('event',JSON.stringify({participant_id:g.participant_id,event:name,event_day:date}),g.write,fn);
    const utcDay=async()=>one("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text v");

    const b = await grant(), a = await grant();
    assert.equal((await write(b)).status,200);
    assert.equal((await write(a)).status,200);
    for (const [writeProof,eraseProof] of [[a.write,a.erase],['invalid','invalid']]) {
      assert.equal((await revoke(b,handle,eraseProof)).status,400);
      assert.equal((await write(b,handle,writeProof)).status,400);
    }
    const scoped = await ingest.connect();
    try {
      assert.equal((await scoped.query('SELECT count(*)::int n FROM p03_private.milestone')).rows[0].n,0);
      await scoped.query('BEGIN');
      await scoped.query("SELECT set_config('p03.participant',$1,true)",[a.participant_id]);
      assert.equal((await scoped.query('SELECT count(*)::int n FROM p03_private.milestone WHERE participant_id=$1',[b.participant_id])).rows[0].n,0);
      assert.equal((await scoped.query('DELETE FROM p03_private.milestone WHERE participant_id=$1',[b.participant_id])).rowCount,0);
      assert.equal((await scoped.query('SELECT marker FROM p03_private.counted')).rowCount,0);
      await scoped.query("SELECT set_config('p03.counted',$1,true)",[tag(a)]);
      assert.equal((await scoped.query('SELECT marker FROM p03_private.counted')).rowCount,1);
      assert.equal((await scoped.query('SELECT marker FROM p03_private.counted WHERE marker=$1',[tag(b)])).rowCount,0);
      assert.equal((await scoped.query('DELETE FROM p03_private.counted WHERE marker=$1',[tag(a)])).rowCount,0);
      assert.equal((await scoped.query('DELETE FROM p03_private.counted WHERE marker=$1',[tag(b)])).rowCount,0);
      await scoped.query('COMMIT');
      assert.equal((await scoped.query('SELECT count(*)::int n FROM p03_private.milestone')).rows[0].n,0);
    } finally { scoped.release(); }
    assert.equal(await rowsFor(b.participant_id),1);
    pass(stage);

    stage = 'write and erase capability isolation';
    const countsBefore=await one('SELECT count(*)::int v FROM p03_private.counted');
    await verifyCapabilityIsolation({a,b,key,handle,grant,write,revoke,rowsFor,markerCount,history,initialHistory,
      totalRows:()=>one('SELECT count(*)::int v FROM p03_private.milestone')});
    assert.equal(await one('SELECT count(*)::int v FROM p03_private.counted'),countsBefore);
    pass(stage);

    stage = 'ingest role cannot extend either deadline beyond 29 days';
    for (const [table,setting] of [['counted','p03.counted'],['revoked','p03.marker']]) {
      const conn=await ingest.connect();
      const marker=randomBytes(32).toString('hex');
      const excessive=String(await dbNow()+30*DAY);
      try {
        await conn.query('BEGIN');
        await conn.query("SELECT set_config($1,$2,true),set_config('p03.deadline',$3,true)",[setting,marker,excessive]);
        await assert.rejects(conn.query('INSERT INTO p03_private.'+table+'(marker,expires_ms) VALUES ($1,$2)',[marker,excessive]),{code:'42501'});
      } finally {
        try {await conn.query('ROLLBACK')} finally {conn.release(true)}
      }
      assert.equal(await one('SELECT count(*)::int v FROM p03_private.'+table+' WHERE marker=$1',[marker]),0);
    }
    pass(stage);

    stage = 'stateless consent and nonrenewable redemption';
    const inventory=async()=>Promise.all(['milestone','counted','revoked'].map(table=>
      one('SELECT count(*)::int v FROM p03_private.'+table)));
    const prior=await inventory();
    const beforeConsent=await dbNow();
    const stamp=await approve();
    const afterConsent=await dbNow();
    const cut=Number(stamp.split('.')[1]);
    assert(cut>=beforeConsent+29*DAY && cut<=afterConsent+29*DAY);
    assert.deepEqual(await inventory(),prior);
    for(const invalid of [undefined,stamp.slice(1),stamp.replace(String(cut),String(cut+1)),a.write,a.erase])
      assert.equal((await send('grant','',invalid)).status,400);
    assert.equal((await send('consent','{}')).status,400);
    assert.equal((await send('consent','',stamp)).status,400);
    const expiredStamp=await approve(receiver({now:()=>beforeConsent-29*DAY},key,keys));
    assert.deepEqual(await send('grant','',expiredStamp),expiredReply);
    receipt(await cancel(expiredStamp));
    assert.deepEqual(await inventory(),prior);
    const lateStamp=await approve(receiver({now:()=>beforeConsent-DAY},key,keys));
    const later=await grant(handle,lateStamp);
    assert.equal(endOf(later),beforeConsent+28*DAY);
    const stamped=await grant(handle,stamp);
    assert.equal(endOf(stamped),cut);
    const repeated=await grant(receiver(postgres(ingest),key,keys),stamp);
    assert.ok(JSON.stringify(stamped)===JSON.stringify(repeated));
    assert.deepEqual(await inventory(),prior);
    assert.equal((await write(stamped,handle,stamp)).status,400);
    assert.equal((await revoke(stamped,handle,stamp)).status,400);
    assert.equal((await write(stamped)).status,200);
    assert.equal(await counted(stamped),cut);
    receipt(await revoke(stamped));
    assert.equal(await barred(stamped),cut);
    assert.equal((await send('grant','',stamp)).status,400);
    assert.equal((await write(stamped)).status,400);
    assert.equal(await counted(stamped),0);
    assert.equal(await rowsFor(stamped.participant_id),0);
    pass(stage);

    stage = 'cancel before grant and after lost grant ACK, no scope confusion';
    const unused=await approve(), orphan=await approve();
    const beforeCancel=await inventory();
    const cancelOnly=cancelledBy(unused);
    const swapped=cancelOnly.split('.').slice(0,3).join('.')+'.'+cancelledBy(orphan).split('.')[3];
    for(const bad of [unused,swapped,cancelOnly.slice(1),a.erase,a.write])
      assert.deepEqual(await send('revoke','',bad),deniedReply);
    assert.deepEqual(await send('grant','',cancelOnly),deniedReply);
    assert.deepEqual(await revoke(b,handle,cancelOnly),deniedReply);
    assert.deepEqual(await write(b,handle,cancelOnly),deniedReply);
    assert.deepEqual(await inventory(),beforeCancel);
    receipt(await cancel(unused));
    receipt(await cancel(unused));
    assert.deepEqual(await send('grant','',unused),deniedReply);
    assert.deepEqual(await inventory(),[beforeCancel[0],beforeCancel[1],beforeCancel[2]+1]);
    const orphaned=await grant(handle,orphan);
    assert.equal((await write(orphaned)).status,200);
    assert.equal(await counted(orphaned),endOf(orphaned));
    receipt(await cancel(orphan));
    assert.equal(await barred(orphaned),endOf(orphaned));
    assert.deepEqual(await write(orphaned),deniedReply);
    assert.deepEqual(await send('grant','',orphan),deniedReply);
    assert.equal(await rowsFor(orphaned.participant_id),0);
    assert.equal(await counted(orphaned),0);
    assert.deepEqual(await inventory(),[beforeCancel[0],beforeCancel[1],beforeCancel[2]+2]);
    assert.equal(await rowsFor(b.participant_id),1);
    assert.deepEqual(await history(),initialHistory);
    pass(stage);

    stage = 'DB issuance, immediate admission and issuer skew';
    for (const skew of [-60000,60000]) {
      const wall=Date.now;
      const low=await dbNow();
      let issued;
      try {
        Date.now=()=>wall()+skew;
        issued=await grant();
        assert.equal((await write(issued)).status,200);
      } finally {Date.now=wall}
      const high=await dbNow();
      assert(high-low<60000);
      assert(endOf(issued)>=low+29*DAY && endOf(issued)<=high+29*DAY);
      assert.equal(await counted(issued),endOf(issued));
      receipt(await revoke(issued));
      assert.equal(await counted(issued),0);
      assert.equal(await barred(issued),endOf(issued));
      receipt(await revoke(issued));
      assert.equal(await barred(issued),endOf(issued));
    }
    pass(stage);

    for (const [first,second] of [['event','revoke'],['revoke','event'],
        ['grant','cancel'],['cancel','grant'],['event','cancel'],['cancel','event']]) {
      stage = 'real contention ' + first + ' first'+([first,second].includes('cancel')?' vs '+second:'');
      const raceStamp=await approve();
      const g = await grant(handle,raceStamp), reachedCommit = pause(), finishCommit = pause(), startedSecond = pause();
      let leaderPid, waiterPid;
      // Delay only the first COMMIT call. Both operations run unchanged receiver SQL.
      function wrapped(gate) {
        return receiver(postgres({async connect() {
          const c = await ingest.connect();
          const pid = Number((await c.query('SELECT pg_backend_pid() v')).rows[0].v);
          if (gate) leaderPid = pid;
          else { waiterPid = pid; startedSecond.release(); }
          return {release: bad => c.release(bad), async query(sql,args) {
            if (gate && sql==='COMMIT') { reachedCommit.release(); await finishCommit.ready; }
            return c.query(sql,args);
          }};
        }}),key,keys);
      }
      const operations={event:write,revoke,grant:(_,fn)=>send('grant','',raceStamp,fn),
        cancel:(_,fn)=>cancel(raceStamp,fn)};
      const begin=operations[first],follow=operations[second];
      const before = await markerCount();
      let acknowledged = false;
      const p1 = begin(g,wrapped(true)).then(response => { acknowledged = true; return response; });
      let p2;
      try {
        await Promise.race([reachedCommit.ready,sleep(1500).then(()=>{throw Error('first COMMIT not reached');})]);
        p2 = follow(g,wrapped(false));
        await Promise.race([startedSecond.ready,sleep(800).then(()=>{throw Error('no second backend');})]);
        assert.notEqual(leaderPid,waiterPid);
        let blocked = false;
        for (let i=0;i<30 && !blocked;i++) {
          blocked = await one('SELECT $1::int=ANY(pg_blocking_pids($2::int)) v',[leaderPid,waiterPid]);
          if (!blocked) await sleep(20);
        }
        assert(blocked);
        assert.equal(acknowledged,false);
        assert.equal(await markerCount(),before);
        assert.equal(await rowsFor(g.participant_id),0);
      } finally { finishCommit.release(); await Promise.allSettled([p1,p2]); }
      const [firstResult, secondResult] = await Promise.all([p1,p2]);
      if (first==='event'||first==='grant') { assert.equal(firstResult.status,200); receipt(secondResult); }
      else { receipt(firstResult); assert.deepEqual(secondResult,deniedReply); }
      assert.deepEqual(await send('grant','',raceStamp),deniedReply);
      assert.equal(await rowsFor(g.participant_id),0);
      assert.equal(await markerCount(),before+1);
      assert.equal(await counted(g),0);
      assert.equal(await barred(g),endOf(g));
      assert.equal((await write(g)).status,400);
      receipt(await revoke(g));
      assert.equal(await markerCount(),before+1);
      assert.equal(await rowsFor(b.participant_id),1);
      assert.deepEqual(await history(),initialHistory);
      pass(stage);
    }

    stage = 'event replay does not extend retention';
    const replay = await grant();
    const day = offset => new Date(Date.now()+offset*DAY).toISOString().slice(0,10);
    const originalDay = day(-1), changedDay = day(0);
    const replayWrite = event_day => send('event', JSON.stringify({participant_id:replay.participant_id,event,event_day}),replay.write);
    const storedDay = () => one("SELECT to_char(event_day,'YYYY-MM-DD') v FROM p03_private.milestone WHERE participant_id=$1 AND event=$2",[replay.participant_id,event]);
    assert.equal((await replayWrite(originalDay)).status,200);
    assert.equal((await replayWrite(originalDay)).status,200);
    assert.equal((await replayWrite(changedDay)).status,400);
    assert.equal(await rowsFor(replay.participant_id),1);
    assert.equal(await storedDay(),originalDay);
    pass(stage);

    stage = 'physical event purge, duplicate receipt, independent late milestone';
    assert.equal(await counted(replay),endOf(replay));
    // Backdate only this synthetic row. Run the exact purge command as p03_purge.
    await q("UPDATE p03_private.milestone SET event_day=(now() AT TIME ZONE 'UTC')::date-28 WHERE participant_id=$1",[replay.participant_id]);
    await purge.query(sweep);
    assert.equal(await rowsFor(replay.participant_id),0);
    for(const date of [originalDay,changedDay]) {
      assert.deepEqual(await replayWrite(date),{status:409,body:'{"accepted":false}'});
      assert.equal(await rowsFor(replay.participant_id),0);
      assert.equal(await counted(replay),endOf(replay));
    }
    const plan='plan_selected', returning='return_d1_d7';
    assert.equal((await submit(replay,plan,await utcDay())).status,200);
    assert.equal(await counted(replay,plan),endOf(replay));
    receipt(await revoke(replay));
    assert.equal(await counted(replay),0);
    assert.equal(await counted(replay,plan),0);
    assert.equal(await barred(replay),endOf(replay));
    assert.equal(await rowsFor(replay.participant_id),0);
    assert.equal((await write(replay)).status,400);
    pass(stage);

    stage = 'late training and D1-D7 in the 29-day window';
    const late=await endingAt(await dbNow()+DAY);
    assert.equal((await write(late)).status,200);
    const today=await utcDay();
    assert.equal((await submit(late,returning,today)).status,400);
    for(const distance of [8,6]) {
      await q("UPDATE p03_private.milestone SET event_day=$2::date-$3::int WHERE participant_id=$1 AND event=$4",[late.participant_id,today,distance,event]);
      assert.equal((await submit(late,returning,today)).status,distance===6?200:400);
    }
    assert.equal(await counted(late,returning),endOf(late));
    receipt(await revoke(late));
    assert.equal(await counted(late,returning),0);
    assert.equal(await counted(late),0);
    pass(stage);

    stage = 'grant expiry';
    const expired = await endingAt(await dbNow()-60000);
    // Model an event stored before this participant's write right expired.
    await q("INSERT INTO p03_private.milestone VALUES ($1,'plan_selected',(now() AT TIME ZONE 'UTC')::date-1)",[expired.participant_id]);
    const beforeExpiredErase=await markerCount();
    assert.deepEqual(await write(expired),expiredReply);
    assert.equal(await rowsFor(expired.participant_id),1);
    assert.equal(await markerCount(),beforeExpiredErase);
    assert.equal((await revoke(expired,handle,expired.write)).status,400);
    assert.equal(await rowsFor(expired.participant_id),1);
    receipt(await revoke(expired));
    receipt(await revoke(expired));
    assert.equal(await rowsFor(expired.participant_id),0);
    assert.equal(await markerCount(),beforeExpiredErase);
    const now = Number(await one("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint v"));
    const fresh = await endingAt(now+60000);
    assert.equal((await write(fresh)).status,200);
    receipt(await revoke(fresh));
    assert.equal((await write(fresh)).status,400);
    pass(stage);

    // Only the disposable connection is instrumented. No alternate write path.
    function commitProbe(onCommit) {
      return receiver(postgres({async connect(){
        const c=await ingest.connect();
        return {release:bad=>c.release(bad),query:(sql,args)=>
          sql==='COMMIT'?onCommit(c):c.query(sql,args)};
      }}),key);
    }
    stage = 'write rollback, retry, lost ACK and erasure rollback';
    const retry=await grant();
    const beforeCommit=commitProbe(async()=>{throw Error('synthetic precommit failure')});
    const lostAck=commitProbe(async c=>{
      assert.equal((await c.query('COMMIT')).command,'COMMIT');
      throw Error('synthetic lost receipt');
    });
    const retryDay=await utcDay();
    assert.equal((await submit(retry,event,retryDay,beforeCommit)).status,503);
    assert.equal(await rowsFor(retry.participant_id),0);
    assert.equal(await counted(retry),0);
    assert.equal((await submit(retry,event,retryDay,lostAck)).status,503);
    assert.equal(await rowsFor(retry.participant_id),1);
    assert.equal(await counted(retry),endOf(retry));
    assert.equal((await submit(retry,event,retryDay)).status,200);
    assert.equal(await rowsFor(retry.participant_id),1);
    assert.equal((await revoke(retry,beforeCommit)).status,503);
    assert.equal(await barred(retry),0);
    assert.equal(await counted(retry),endOf(retry));
    assert.equal(await rowsFor(retry.participant_id),1);
    receipt(await revoke(retry));
    assert.equal(await counted(retry),0);
    assert.equal(await barred(retry),endOf(retry));
    pass(stage);

    stage = 'receipt cancellation rollback and lost ACK';
    const retryStamp=await approve();
    const retryGrant=await grant(handle,retryStamp);
    assert.equal((await write(retryGrant)).status,200);
    assert.equal((await cancel(retryStamp,beforeCommit)).status,503);
    assert.equal(await barred(retryGrant),0);
    assert.equal(await rowsFor(retryGrant.participant_id),1);
    assert.equal(await counted(retryGrant),endOf(retryGrant));
    assert.equal((await cancel(retryStamp,lostAck)).status,503);
    assert.equal(await barred(retryGrant),endOf(retryGrant));
    assert.equal(await rowsFor(retryGrant.participant_id),0);
    assert.equal(await counted(retryGrant),0);
    assert.deepEqual(await send('grant','',retryStamp),deniedReply);
    receipt(await cancel(retryStamp));
    assert.equal(await barred(retryGrant),endOf(retryGrant));
    pass(stage);

    stage = 'transaction age budget aborts both inserts and permits a retry';
    const aged=await grant();
    let ageCode;
    const overBudget=commitProbe(async c=>{
      // Each statement stays below 4s and the connection never idles for 6s.
      for(let i=0;i<5;i++) await c.query('SELECT pg_sleep(3.05)');
      try { return await c.query('COMMIT') }
      catch (error) { ageCode=error.code; throw error }
    });
    const ageDay=await utcDay();
    assert.equal((await submit(aged,event,ageDay,overBudget)).status,503);
    assert.equal(ageCode,'P0315');
    assert.equal(await counted(aged),0);
    assert.equal(await rowsFor(aged.participant_id),0);
    assert.equal((await submit(aged,event,ageDay)).status,200);
    assert.equal(await counted(aged),endOf(aged));
    receipt(await revoke(aged));
    pass(stage);

    stage = 'late COMMIT, waiting revoke and blocked physical sweep';
    const boundary=await endingAt(await dbNow()+2200);
    const reached=pause(), release=pause();
    let writerPid, deferredCode;
    const delayed=commitProbe(async c=>{
      writerPid=c.processID;
      reached.release();
      await release.ready;
      try { return await c.query('COMMIT') }
      catch (error) { deferredCode=error.code; throw error }
    });
    const cleaner=await purge.connect();
    const eraser=await ingest.connect();
    const eraserHandle=receiver(postgres({connect:async()=>({
      query:(sql,args)=>eraser.query(sql,args),release:()=>{}
    })}),key);
    const waitingFor=async(waiter,owner)=>{
      for(let i=0;i<30;i++){
        if(await one('SELECT $1::int=ANY(pg_blocking_pids($2::int)) v',[owner,waiter]))return true;
        await sleep(20);
      }
      return false;
    };
    let withdrawal, cleanup;
    const inFlight=write(boundary,delayed);
    try {
      await Promise.race([reached.ready,sleep(1500).then(()=>{throw Error('COMMIT checkpoint missing')})]);
      withdrawal=revoke(boundary,eraserHandle);
      assert(await waitingFor(eraser.processID,writerPid));
      cleanup=cleaner.query(sweep);
      cleanup.catch(()=>{});
      assert(await waitingFor(cleaner.processID,writerPid));
      assert.equal(await rowsFor(boundary.participant_id),0);
      assert.equal(await counted(boundary),0);
      await sleep(Math.max(0,endOf(boundary)-await dbNow()+25));
      assert(await dbNow()>=endOf(boundary));
      release.release();
      assert.deepEqual(await inFlight,expiredReply);
      assert.equal(deferredCode,'P0329');
      receipt(await withdrawal);
      await cleanup;
      assert.equal(await rowsFor(boundary.participant_id),0);
      assert.equal(await counted(boundary),0);
      assert.equal(await barred(boundary),0);
      assert.deepEqual(await write(boundary),expiredReply);
    } finally {
      release.release();
      await Promise.allSettled([inFlight,withdrawal,cleanup]);
      cleaner.release();
      eraser.release(true);
    }
    pass(stage);

    stage = 'sweep owns barrier before waiting write';
    const leader=await purge.connect();
    const waiter=await ingest.connect();
    const queued=await endingAt(await dbNow()+1500);
    const queuedHandle=receiver(postgres({connect:async()=>({
      query:(sql,args)=>waiter.query(sql,args),release:()=>{}
    })}),key);
    let queuedWrite, committed=false;
    try {
      await leader.query('BEGIN');
      await leader.query(sweep);
      queuedWrite=write(queued,queuedHandle);
      assert(await waitingFor(waiter.processID,leader.processID));
      await sleep(Math.max(0,endOf(queued)-await dbNow()+25));
      await leader.query('COMMIT');
      committed=true;
      assert.deepEqual(await queuedWrite,expiredReply);
      assert.equal(await rowsFor(queued.participant_id),0);
      assert.equal(await counted(queued),0);
    } finally {
      if (!committed) await leader.query('ROLLBACK').catch(()=>{});
      await Promise.allSettled([queuedWrite]);
      leader.release(true);
      waiter.release(true);
    }
    pass(stage);

    stage = 'expired tags are still physically present until scheduled sweep';
    const short=await endingAt(await dbNow()+1800);
    const shortVeto=await endingAt(endOf(short));
    const shortStamp=await approve(receiver({now:()=>endOf(short)-29*DAY},key,keys));
    const shortGrant=await grant(handle,shortStamp);
    receipt(await cancel(shortStamp));
    assert.deepEqual(await send('grant','',shortStamp),deniedReply);
    assert.equal(await barred(shortGrant),endOf(short));
    assert.equal((await write(short)).status,200);
    assert.equal((await write(shortVeto)).status,200);
    receipt(await revoke(shortVeto));
    await purge.query(sweep);
    assert(await dbNow()<endOf(short));
    assert.equal(await counted(short),endOf(short));
    assert.equal(await counted(shortVeto),0);
    assert.equal(await barred(shortVeto),endOf(short));
    await sleep(Math.max(0,endOf(short)-await dbNow()+25));
    assert(await dbNow()>=endOf(short));
    for (const grant of [short,shortVeto]) assert.deepEqual(await write(grant),expiredReply);
    assert.deepEqual(await send('grant','',shortStamp),expiredReply);
    assert.equal(await barred(shortGrant),endOf(short));
    assert.equal(await counted(short),endOf(short));
    assert.equal(await barred(shortVeto),endOf(short));
    assert.equal(await rowsFor(short.participant_id),1);
    pass(stage);

    stage = 'cron retention';
    const daysAgo = [26,27,28,29];
    const sample = daysAgo.map(() => randomUUID());
    const seedDay = await one("SELECT (now() AT TIME ZONE 'UTC')::date::text v");
    const pastMarker = randomBytes(32).toString('hex'), futureMarker = randomBytes(32).toString('hex');
    for (const [i, age] of daysAgo.entries()) {
      await q("INSERT INTO p03_private.milestone VALUES ($1,'plan_selected',$2::date-$3::int)",[sample[i],seedDay,age]);
      assert.equal(await rowsFor(sample[i]),1);
    }
    await q('INSERT INTO p03_private.revoked VALUES ($1,$3),($2,$4)',[pastMarker,futureMarker,now-1,now+DAY]);
    await q('GRANT USAGE ON SCHEMA cron TO p03_purge');
    await q('GRANT SELECT ON cron.job TO p03_purge');
    await q('GRANT EXECUTE ON FUNCTION cron.schedule(text,text,text) TO p03_purge');
    await purge.query(contents['expiry-draft.sql']);
    stage = 'cron retention/schedule record';
    const job = (await q("SELECT jobid v FROM cron.job WHERE jobname='p03-expiry-v1' AND username='p03_purge' AND schedule='*/15 * * * *' AND database=current_database() AND active")).rows[0]?.v;
    assert(job);
    stage = 'cron retention/wait for first completed run';
    const until = Date.now()+16*60000;
    let run;
    do {
      // Before its first scheduled tick the job legitimately has no history row.
      run = (await q("SELECT status v FROM cron.job_run_details WHERE jobid=$1 AND status IN ('succeeded','failed') ORDER BY runid DESC LIMIT 1",[job])).rows[0]?.v;
      if (!run) await sleep(2500);
    } while (!run && Date.now()<until);
    stage = 'cron retention/completed run status';
    assert.equal(run,'succeeded');
    stage = 'cron retention';
    // The owner measures stored rows, independent of the purge role visibility.
    assert.equal(await one("SELECT (now() AT TIME ZONE 'UTC')::date::text v"),seedDay,
      'Cron run crossed UTC midnight; the -27 sample could have aged into eligibility');
    for (const [i, age] of daysAgo.entries()) assert.equal(await rowsFor(sample[i]),age<28?1:0);
    // Client dates may be one UTC day ahead. Day +28 and a 15-minute
    // schedule leave at least 23h45m before 30 days from earliest ingest.
    assert.equal((30-1-28)*DAY-15*60000,23*3600000+45*60000);
    assert.equal(await rowsFor(b.participant_id),1);
    assert.equal(await one('SELECT count(*)::int v FROM p03_private.revoked WHERE marker=$1',[pastMarker]),0);
    assert.equal(await one('SELECT count(*)::int v FROM p03_private.revoked WHERE marker=$1',[futureMarker]),1);
    assert.deepEqual(await write(expired),expiredReply);
    assert.equal((await write(fresh)).status,400);
    assert.equal(await counted(short),0);
    assert.equal(await barred(shortVeto),0);
    assert.equal(await barred(shortGrant),0);
    assert.deepEqual(await send('grant','',shortStamp),expiredReply);
    receipt(await cancel(shortStamp));
    assert.equal(await barred(shortGrant),0);
    assert.equal(await counted(b),endOf(b));
    assert.equal(await barred(replay),endOf(replay));
    assert.equal(await rowsFor(short.participant_id),1);
    for(const grant of [short,shortVeto]) {
      assert.equal((await write(grant)).status,400);
      receipt(await revoke(grant));
      assert.equal(await barred(grant),0);
      assert.equal(await rowsFor(grant.participant_id),0);
    }
    assert.equal(30*DAY-(29*DAY+15*60000-1),23*3600000+45*60000+1);
    assert.equal((await purge.query("DELETE FROM p03_private.milestone WHERE event_day > (now() AT TIME ZONE 'UTC')::date-28")).rowCount,0);
    assert.deepEqual(await history(),initialHistory);
    assert.equal((await purge.query("SELECT count(*)::int v FROM p03_private.milestone WHERE event_day > (now() AT TIME ZONE 'UTC')::date-28")).rows[0].v,0);
    await assert.rejects(purge.query('SELECT participant_id FROM p03_private.milestone'),{code:'42501'});
    pass(stage);

    stage = 'rollback retains erasure';
    await q(contents['rollback-draft.sql']);
    assert.equal(await one("SELECT has_table_privilege('p03_ingest','p03_private.milestone','INSERT') v"),false);
    for (const column of ['marker','expires_ms'])
      assert.equal(await one("SELECT has_column_privilege('p03_ingest','p03_private.counted',$1::text,'INSERT') v",[column]),false);
    assert.equal(await one("SELECT has_table_privilege('p03_ingest','p03_private.counted','DELETE') v"),true);
    // A replay of an already accepted row does not require INSERT. Try a new one.
    assert.equal((await submit(a,plan,await utcDay())).status,503);
    assert.equal(await counted(a,plan),0);
    assert.equal(await counted(a),endOf(a));
    assert.equal(await rowsFor(a.participant_id),1);
    receipt(await revoke(a));
    assert.equal(await counted(a),0);
    assert.equal(await barred(a),endOf(a));
    assert.equal(await counted(b),endOf(b));
    assert.equal((await write(a)).status,400);
    assert.equal(await rowsFor(a.participant_id),0);
    assert.equal(await rowsFor(b.participant_id),1);
    assert.deepEqual(await history(),initialHistory);
    pass(stage);
  } finally { await Promise.all(pools.map(p=>p.end())); }
}

main().catch(error => {
  console.error('FAIL',stage,error.code || error.name);
  process.exitCode = 1;
});
