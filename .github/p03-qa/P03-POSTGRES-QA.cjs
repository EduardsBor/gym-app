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
  'schema-draft.sql': 'a1bcad4de1a9b17d8c5eac44f46c32f762c3b345',
  'expiry-draft.sql': 'cbcc0fa2a6f766c7929fbaa917d85af24d1d9d22',
  'rollback-draft.sql': 'c5e73c3bcd097527e1a89680280d6f6f6f43e56e',
  'receiver.cjs': '71ada854b1b7f58934274e776bf2756d3f5e37f8',
  'request.cjs': '9a24aee23e8e7be8865339d2321a8ea6336e1c5e'
};
const names = ['anon','authenticated','service_role','p03_ingest','p03_purge','p03_qa_unprivileged'];
const tables = ['milestone','revoked'];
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
    assert.equal(await one("SELECT count(*)::int v FROM pg_class WHERE relnamespace='p03_private'::regnamespace AND relkind='r' AND relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) NOT IN ('p03_ingest','p03_purge')"),2);
    for (const role of names) {
      assert.equal(await one("SELECT has_schema_privilege($1,'p03_private','USAGE') v",[role]),['p03_ingest','p03_purge'].includes(role));
      assert.equal(await one("SELECT has_schema_privilege($1,'p03_private','CREATE') v",[role]),false);
      for (const table of tables) {
        const rel = 'p03_private.' + table;
        const expected = role==='p03_ingest' ? table==='milestone'?['SELECT','INSERT','DELETE']:['SELECT','INSERT'] :
          role==='p03_purge'?['DELETE']:[];
        for (const op of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'])
          assert.equal(await one('SELECT has_table_privilege($1::text,$2::text,$3::text) v',[role,rel,op]),expected.includes(op));
        const att = (await q('SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped',[rel])).rows;
        for (const {attname} of att) for (const op of ['SELECT','INSERT','UPDATE','REFERENCES']) {
          const enabled = expected.includes(op) || (role==='p03_purge' && op==='SELECT' && ['event_day','expires_ms'].includes(attname));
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

    stage = 'receiver identity and row isolation';
    const key = randomBytes(32);
    const pg = postgres(ingest);
    const handle = receiver(pg,key);
    const send = (op,body,proof,fn=handle) => localExchange(fn,{operation:op,body,proof});
    const grant = async (fn=handle) => {
      const r = await send('grant','',undefined,fn);
      assert.equal(r.status,200);
      const value=JSON.parse(r.body);
      assert.deepEqual(Object.keys(value),['participant_id','write','erase']);
      assert.match(value.write,/^write\.\d{13}\.[A-Za-z0-9_-]{43}$/);
      assert.match(value.erase,/^erase\.\d{13}\.[A-Za-z0-9_-]{43}$/);
      assert.equal(value.write.split('.')[1],value.erase.split('.')[1]);
      return value;
    };
    const write = (g,fn=handle,proof=g.write) => send('event',
      JSON.stringify({participant_id:g.participant_id,event,event_day:new Date().toISOString().slice(0,10)}),proof,fn);
    const revoke = (g,fn=handle,proof=g.erase) => send('revoke',JSON.stringify({participant_id:g.participant_id}),proof,fn);
    const receipt = response => assert.deepEqual(response,{status:200,body:'{"deleted":true}'});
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
      await scoped.query('COMMIT');
      assert.equal((await scoped.query('SELECT count(*)::int n FROM p03_private.milestone')).rows[0].n,0);
    } finally { scoped.release(); }
    assert.equal(await rowsFor(b.participant_id),1);
    pass(stage);

    stage = 'write and erase capability isolation';
    await verifyCapabilityIsolation({a,b,key,handle,grant,write,revoke,rowsFor,markerCount,history,initialHistory,
      totalRows:()=>one('SELECT count(*)::int v FROM p03_private.milestone')});
    pass(stage);

    for (const first of ['event','revoke']) {
      stage = 'real contention ' + first + ' first';
      const g = await grant(), reachedCommit = pause(), finishCommit = pause(), startedSecond = pause();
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
        }}),key);
      }
      const begin = first==='event' ? write : revoke, follow = first==='event' ? revoke : write;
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
      if (first==='event') { assert.equal(firstResult.status,200); receipt(secondResult); }
      else { receipt(firstResult); assert.equal(secondResult.status,400); }
      assert.equal(await rowsFor(g.participant_id),0);
      assert.equal(await markerCount(),before+1);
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
    receipt(await revoke(replay));
    assert.equal(await rowsFor(replay.participant_id),0);
    pass(stage);

    stage = 'grant expiry';
    const expired = await grant(receiver(pg,key,()=>Date.now()-30*DAY-60000));
    // Model an event stored before this participant's write right expired.
    await q("INSERT INTO p03_private.milestone VALUES ($1,'plan_selected',(now() AT TIME ZONE 'UTC')::date-1)",[expired.participant_id]);
    const beforeExpiredErase=await markerCount();
    assert.equal((await write(expired)).status,400);
    assert.equal(await rowsFor(expired.participant_id),1);
    assert.equal(await markerCount(),beforeExpiredErase);
    assert.equal((await revoke(expired,handle,expired.write)).status,400);
    assert.equal(await rowsFor(expired.participant_id),1);
    receipt(await revoke(expired));
    receipt(await revoke(expired));
    assert.equal(await rowsFor(expired.participant_id),0);
    assert.equal(await markerCount(),beforeExpiredErase);
    const now = Number(await one("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint v"));
    const fresh = await grant(receiver(pg,key,()=>now-30*DAY+60000));
    assert.equal((await write(fresh)).status,200);
    receipt(await revoke(fresh));
    assert.equal((await write(fresh)).status,400);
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
    assert.equal((await write(expired)).status,400);
    assert.equal((await write(fresh)).status,400);
    assert.equal((await purge.query("DELETE FROM p03_private.milestone WHERE event_day > (now() AT TIME ZONE 'UTC')::date-28")).rowCount,0);
    assert.deepEqual(await history(),initialHistory);
    assert.equal((await purge.query("SELECT count(*)::int v FROM p03_private.milestone WHERE event_day > (now() AT TIME ZONE 'UTC')::date-28")).rows[0].v,0);
    await assert.rejects(purge.query('SELECT participant_id FROM p03_private.milestone'),{code:'42501'});
    pass(stage);

    stage = 'rollback retains erasure';
    await q(contents['rollback-draft.sql']);
    assert.equal(await one("SELECT has_table_privilege('p03_ingest','p03_private.milestone','INSERT') v"),false);
    assert.equal((await write(a)).status,503);
    assert.equal(await rowsFor(a.participant_id),1);
    receipt(await revoke(a));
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
