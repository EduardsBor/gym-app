'use strict';
// Private prototype. No listener, connection string, secrets or production routes.
const { randomBytes, createHmac, timingSafeEqual, constants, sign, verify } = require('node:crypto');
const DAY = 86400000;
const WRITE_WINDOW = 29 * DAY;
const DB_CLOCK = 'SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS value';
async function databaseTime(connection) {
  const value = (await connection.query(DB_CLOCK)).rows[0]?.value;
  return value == null ? NaN : Number(value);
}
const names = ['plan_selected', 'first_workout_saved', 'return_d1_d7'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reply = (status, data) => ({status, body: JSON.stringify(data)});
const denied = () => reply(400, {accepted:false});
class WriteExpired extends Error {}

async function checkedTime(source) {
  const time = await source.now();
  if (!Number.isSafeInteger(time) || time <= 0) throw Error('Unconfirmed server clock');
  return time;
}

function validDay(day, now) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(day);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== day) return false;
  const age = Math.floor(now / DAY) - time / DAY;
  return age >= -1 && age <= 3;
}

// The receiver mints independent capabilities scoped to their operation,
// participant and expiry. Erase remains usable after write expiry.
// A randomized signature authenticates the deadline without allocating an ID
// or writing a consent row. The verification key is pinned outside the reply.
const stampOptions = key => ({key,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32});
const message = cancel => Buffer.from('p03/consent/v2/'+cancel);
function receiver(store, key, consentKeys) {
  if (!Buffer.isBuffer(key) || key.length < 32) throw Error('Missing signing material');
  const mac = data => createHmac('sha256',key).update('p03-v1/' + data).digest();
  const cancellation = (end,nonce) => 'cancel.'+end+'.'+nonce+'.'+
    mac('cancel/v1/'+end+'/'+nonce).toString('base64url');
  function resolveParticipant(cancel) {
    const bytes=mac('participant/v2/'+cancel).subarray(0,16);
    bytes[6]=(bytes[6]&15)|64;
    bytes[8]=(bytes[8]&63)|128;
    const hex=bytes.toString('hex');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  }
  const capability = (scope,id,expiry) =>
    scope+'.'+expiry+'.'+mac((scope==='write'?'capability/v3/':'capability/v2/')+scope+'/'+id+'/'+expiry).toString('base64url');
  return async function handle({operation, proof, body}) {
    try {
      if (operation === 'consent') {
        if (body !== '' || proof !== undefined) return denied();
        const expiry = await checkedTime(store) + WRITE_WINDOW;
        // Randomness is part of the one-shot signed credential. No participant
        // is derived, registered or returned at consent. Only its cancel prefix
        // may survive withdrawal; it cannot be used to redeem the receipt.
        const nonce=randomBytes(32).toString('base64url');
        const cancel=cancellation(expiry,nonce);
        const signature = sign('sha256',message(cancel),stampOptions(consentKeys.privateKey));
        return reply(200,{receipt:'consent.'+cancel.slice(7)+'.'+signature.toString('base64url')});
      }
      if (operation === 'grant') {
        if (body !== '' || typeof proof !== 'string' ||
            !/^consent\.\d{13}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{342}$/.test(proof)) return denied();
        const [,end,nonce,tag,encoded]=proof.split('.');
        const cancel=cancellation(end,nonce);
        const signature=Buffer.from(encoded,'base64url');
        if (!timingSafeEqual(Buffer.from(cancel),Buffer.from('cancel.'+end+'.'+nonce+'.'+tag)) ||
            signature.toString('base64url')!==encoded ||
            !verify('sha256',message(cancel),stampOptions(consentKeys.publicKey),signature)) return denied();
        const participant_id=resolveParticipant(cancel);
        const expiry=Number(end), marker=mac('revoked/'+participant_id).toString('hex');
        const allowed=await store.transaction(participant_id,marker,async tx=>{
          const now=await checkedTime(tx);
          if (now>=expiry) throw new WriteExpired();
          if (now<expiry-WRITE_WINDOW || await tx.blocked(marker)) return false;
          if (await checkedTime(tx)>=expiry) throw new WriteExpired();
          return true;
        },{tags:[],deadline:expiry});
        if (allowed!==true) return denied();
        return reply(200,{participant_id,
          write:capability('write',participant_id,expiry),
          erase:capability('erase',participant_id,expiry)});
      }
      if (operation==='revoke' && body==='' && typeof proof==='string' &&
          /^cancel\.\d{13}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(proof)) {
        const [,end,nonce]=proof.split('.');
        if (!timingSafeEqual(Buffer.from(cancellation(end,nonce)),Buffer.from(proof))) return denied();
        // One authenticated cancellation maps to exactly one existing lock,
        // tag set and veto, even if the grant response was never received.
        const participant_id=resolveParticipant(proof);
        body=JSON.stringify({participant_id});
        proof=capability('erase',participant_id,end);
      }
      if (!['event','revoke'].includes(operation) || typeof body !== 'string' ||
          Buffer.byteLength(body) > 256 || typeof proof !== 'string' ||
          !/^(?:write|erase)\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(proof)) return denied();
      let data;
      try { data = JSON.parse(body); } catch { return denied(); }
      if (!data || Array.isArray(data) || typeof data !== 'object') return denied();
      // The client uses exactly one canonical encoding, so repeated keys,
      // alternate representations, surplus fields and arrays are rejected.
      const {participant_id:id, event, event_day:day} = data;
      if (typeof id !== 'string' || !uuid.test(id)) return denied();
      const remove = operation === 'revoke';
      const expected = remove ? {participant_id:id} : {participant_id:id,event,event_day:day};
      if (JSON.stringify(expected) !== body) return denied();
      const [scope,expiry] = proof.split('.');
      const requiredScope = remove ? 'erase' : 'write';
      if (scope !== requiredScope ||
          !timingSafeEqual(Buffer.from(capability(requiredScope,id,expiry)), Buffer.from(proof))) return denied();
      if (!remove && !names.includes(event)) return denied();
      const marker = mac('revoked/'+id).toString('hex');
      // Only a scoped tag and the original deadline survive event retention.
      // Erasure can reconstruct all three tags without retaining the event dates.
      const tags = (remove ? names : [event]).map(name =>
        mac('counted/v1/'+id+'/'+expiry+'/'+name).toString('hex'));
      const deadline = Number(expiry);
      // Both paths share the same transaction lock. The transaction promise
      // resolves only after commit, including the idempotent retry path.
      const ok = await store.transaction(id,marker,async tx => {
        const now = await checkedTime(tx);
        if (remove) {
          if (now < deadline) await tx.block(marker,deadline);
          await tx.erase(id);
          await tx.forget();
          if (await tx.any(id) || await tx.counted() !== false ||
              (now < deadline && !await tx.blocked(marker))) {
            throw Error('Unconfirmed erasure');
          }
          return true;
        }
        if (now >= deadline) return 'expired';
        if (!validDay(day,now) || await tx.blocked(marker)) return false;
        if (deadline > now + WRITE_WINDOW) throw Error('Clock skew exceeds grant lifetime');
        const seen = await tx.counted();
        if (typeof seen !== 'boolean') throw Error('Unconfirmed count state');
        // Expiry can race the purge of both the veto and the counted tag.
        if (await checkedTime(tx) >= deadline) return 'expired';
        if (seen) {
          const prior = await tx.day(id,event);
          if (await checkedTime(tx) >= deadline) return 'expired';
          // Only a matching live row can confirm the exact date after a lost ACK.
          return prior === undefined ? 'purged' : prior === day;
        }
        if (event === 'return_d1_d7') {
          const first = await tx.day(id,'first_workout_saved');
          const gap = (Date.parse(day)-Date.parse(first))/DAY;
          if (!(gap >= 1 && gap <= 7)) return false;
        }
        await tx.record();
        await tx.insert(id,event,day);
        if (await tx.day(id,event) !== day || await tx.counted() !== true)
          throw Error('Unconfirmed milestone write');
        // Throw to roll back both inserts if the write expired while waiting.
        if (await checkedTime(tx) >= deadline) throw new WriteExpired();
        return true;
      }, {tags,deadline});
      // Existing client treats 409 as terminal without claiming a fresh save.
      if (ok === 'expired') throw new WriteExpired();
      if (ok === 'purged') return reply(409,{accepted:false});
      return ok === true ? reply(200,remove ? {deleted:true} : {accepted:true}) : denied();
    } catch (error) {
      if (error instanceof WriteExpired || error?.code === 'P0329') return reply(400,{accepted:false,expired:true});
      return reply(503,{accepted:false});
    }
  };
}

// A PostgreSQL pool must use the dedicated ingest role. No service-role key.
// Keep read committed so the statement following the lock sees its predecessor.
function postgres(pool) {
  return {now:()=>databaseTime(pool), async transaction(id,marker,run,{tags,deadline}) {
    const db = await pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await db.query("SET LOCAL statement_timeout = '4s'");
      await db.query("SET LOCAL lock_timeout = '3s'");
      await db.query("SET LOCAL idle_in_transaction_session_timeout = '6s'");
      // Two-int lock space is separate from the per-participant bigint lock.
      // The sweep takes this lock exclusively before touching any of the tables.
      await db.query('SELECT pg_advisory_xact_lock_shared(503, 29)');
      await db.query("SELECT set_config('p03.participant',$1,true),set_config('p03.marker',$2,true)",[id,marker]);
      await db.query("SELECT set_config('p03.counted',$1,true),set_config('p03.deadline',$2,true)",
        [tags.join(','),String(deadline)]);
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[id]);
      const scalar = async (sql,args) => (await db.query(sql,args)).rows[0]?.value;
      const result = await run({
        now:()=>databaseTime(db),
        block:(hash,until) => db.query('INSERT INTO p03_private.revoked VALUES ($1,$2) ON CONFLICT DO NOTHING',[hash,until]),
        blocked:hash => scalar('SELECT true AS value FROM p03_private.revoked WHERE marker=$1',[hash]),
        counted:() => scalar('SELECT EXISTS (SELECT 1 FROM p03_private.counted WHERE marker=ANY($1::text[])) AS value',[tags]),
        record:() => db.query('INSERT INTO p03_private.counted (marker,expires_ms) VALUES ($1,$2)',[tags[0],deadline]),
        forget:() => db.query('DELETE FROM p03_private.counted WHERE marker=ANY($1::text[])',[tags]),
        erase:pid => db.query('DELETE FROM p03_private.milestone WHERE participant_id=$1',[pid]),
        any:pid => scalar('SELECT true AS value FROM p03_private.milestone WHERE participant_id=$1 LIMIT 1',[pid]),
        day:(pid,name) => scalar("SELECT to_char(event_day,'YYYY-MM-DD') AS value FROM p03_private.milestone WHERE participant_id=$1 AND event=$2",[pid,name]),
        insert:(pid,name,day) => db.query('INSERT INTO p03_private.milestone VALUES ($1,$2,$3)',[pid,name,day])
      });
      const commit = await db.query('COMMIT');
      if (commit.command !== 'COMMIT') throw Error('Unconfirmed commit');
      return result;
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally { db.release(discard); }
  }};
}
module.exports = {receiver,postgres};
