'use strict';
// Private prototype. No listener, connection string, secrets or production routes.
const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const DAY = 86400000;
const names = ['plan_selected', 'first_workout_saved', 'return_d1_d7'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reply = (status, data) => ({status, body: JSON.stringify(data)});
const denied = () => reply(400, {accepted:false});

function validDay(day, now) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(day);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== day) return false;
  const age = Math.floor(now / DAY) - time / DAY;
  return age >= -1 && age <= 3;
}

// The receiver mints independent capabilities scoped to their operation,
// participant and expiry. Erase remains usable after write expiry.
function receiver(store, key, clock = Date.now) {
  if (!Buffer.isBuffer(key) || key.length < 32) throw Error('Missing signing material');
  const mac = data => createHmac('sha256',key).update('p03-v1/' + data).digest();
  const capability = (scope,id,expiry) =>
    scope+'.'+expiry+'.'+mac('capability/v2/'+scope+'/'+id+'/'+expiry).toString('base64url');
  return async function handle({operation, proof, body}) {
    try {
      if (operation === 'grant') {
        if (body !== '' || proof !== undefined) return denied();
        const participant_id = randomUUID();
        const expiry = clock() + 30 * DAY;
        return reply(200,{participant_id,
          write:capability('write',participant_id,expiry),
          erase:capability('erase',participant_id,expiry)});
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
      // Both paths share the same transaction lock. The transaction promise
      // resolves only after commit, including the idempotent retry path.
      const ok = await store.transaction(id,marker,async tx => {
        const now = await tx.now(clock);
        if (remove) {
          if (now < Number(expiry)) await tx.block(marker,Number(expiry));
          await tx.erase(id);
          if (await tx.any(id) || (now < Number(expiry) && !await tx.blocked(marker))) {
            throw Error('Unconfirmed erasure');
          }
          return true;
        }
        // A purge may remove the marker at expiry. Recheck the clock after
        // reading it, including when a transaction waited behind another.
        if (await tx.blocked(marker) || await tx.now(clock) >= Number(expiry) || !validDay(day,now)) return false;
        if (event === 'return_d1_d7') {
          const first = await tx.day(id,'first_workout_saved');
          const gap = (Date.parse(day)-Date.parse(first))/DAY;
          if (!(gap >= 1 && gap <= 7)) return false;
        }
        await tx.insert(id,event,day);
        return (await tx.day(id,event)) === day;
      });
      return ok === true ? reply(200,remove ? {deleted:true} : {accepted:true}) : denied();
    } catch {
      return reply(503,{accepted:false});
    }
  };
}

// A PostgreSQL pool must use the dedicated ingest role. No service-role key.
// Keep read committed so the statement following the lock sees its predecessor.
function postgres(pool) {
  return {async transaction(id,marker,run) {
    const db = await pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await db.query("SET LOCAL statement_timeout = '4s'");
      await db.query("SELECT set_config('p03.participant',$1,true),set_config('p03.marker',$2,true)",[id,marker]);
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[id]);
      const scalar = async (sql,args) => (await db.query(sql,args)).rows[0]?.value;
      const result = await run({
        now:async () => Number(await scalar('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS value')),
        block:(hash,until) => db.query('INSERT INTO p03_private.revoked VALUES ($1,$2) ON CONFLICT DO NOTHING',[hash,until]),
        blocked:hash => scalar('SELECT true AS value FROM p03_private.revoked WHERE marker=$1',[hash]),
        erase:pid => db.query('DELETE FROM p03_private.milestone WHERE participant_id=$1',[pid]),
        any:pid => scalar('SELECT true AS value FROM p03_private.milestone WHERE participant_id=$1 LIMIT 1',[pid]),
        day:(pid,name) => scalar("SELECT to_char(event_day,'YYYY-MM-DD') AS value FROM p03_private.milestone WHERE participant_id=$1 AND event=$2",[pid,name]),
        insert:(pid,name,day) => db.query('INSERT INTO p03_private.milestone VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[pid,name,day])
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
