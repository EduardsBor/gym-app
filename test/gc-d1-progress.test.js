'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { server, device, start, read } = require('./fixtures/int-boot.js');

const owner = {id: 'trainee-a', email: 'a@example.invalid'};
const other = {id: 'trainee-b', email: 'b@example.invalid'};

async function open(srv, dev) {
  const app = await start(srv, dev);
  for (const file of ['blocks.js', 'progress.js', 'autow.js']) app.run(read(file));
  app.run("registerBlock({id:'qa_plan',workouts:[{n:1},{n:2},{n:3}]})");
  app.run("registerBlock({id:'qa_new_plan',workouts:[{n:1},{n:2},{n:3}]})");
  return app;
}

test('D1: a newer plan and prescription on the second device survive offline recovery', async () => {
  const srv = server(), shared = device('shared'), second = device('second');
  const a = await open(srv, shared), a2 = await open(srv, second);
  await a.signIn(owner);
  assignPlan(a, true);
  await finishBenchWorkout(a, 40);
  await a.sync();
  await a2.signIn(owner);
  shared.online = false;
  await finishBenchWorkout(a, 42.5);
  await a.run('mzDoLogout()');
  await a.run("$('#mzoutanyway').onclick()");

  // The account owner changes plans and trains on the still-online device.
  a2.run("blockOnApplied({blockId:'qa_new_plan'}); S.progName='New plan'; S.next=0; save()");
  await finishBenchWorkout(a2, 70);
  await a2.sync();
  const newPrescription = a2.J('S.pg.bp');
  assert.equal(a2.run('dayDue()+1'), 2);

  shared.online = true;
  await a.signIn(other);
  await a.run('mzDoLogout()');
  await a.signIn(owner);
  await a.sync();
  await a2.sync();
  for (const client of [a, a2]) {
    assert.equal(client.run('S.block.id'), 'qa_new_plan');
    assert.equal(client.run('dayDue()+1'), 2);
    assert.deepEqual(client.J('S.pg.bp'), newPrescription);
    assert.equal(client.ids().length, 3);
  }
});

test('D1: an earlier client can advance a regular plan without changing its program timestamp', async () => {
  const srv = server(), dev = device('current client');
  const a = await open(srv, dev);
  await a.signIn(owner);
  assignPlan(a, false);
  await finishBenchWorkout(a, 40);
  await a.sync();
  // v181 only tracked changes to program/profile/block. A newer upload can
  // therefore have the identical progAt and still contain a newer next day.
  const row = srv.rows.get(owner.id);
  row.payload.next = 2;
  row.payload.updatedAt += 1000;
  row.updated_at = new Date(row.payload.updatedAt).toISOString();
  await a.sync();
  assert.equal(a.run('dayDue()+1'), 3);
  assert.equal(srv.rows.get(owner.id).payload.next, 2);
});

async function finishBenchWorkout(client, weight) {
  client.run('startW(dayDue())');
  client.run(`{
    const item = S.active.items[0];
    item.feel = 'normal';
    item.sets.forEach((s, i) => { s.w = ${weight}; s.r = 10; setDone(item, i); });
    $('#fin2').onclick();
  }`);
  await client.settle();
}

function assignPlan(client, withBlock) {
  client.run(`S.goal='fit'; S.days=3; S.next=0; S.sound=false;
    S.prof={goal:'fit',level:'mid',place:'g',days:3,lim:[],prio:[]};
    S.program=[1,2,3].map(n=>({name:'День '+n,n,items:[{exId:'bp',sets:2,min:8,max:12,rest:90}]}));
    ${withBlock ? "S.block={id:'qa_plan', next:0, passAt:Date.now()};" : ''}
    save()`);
}

for (const withBlock of [true, false]) {
  test('D1: recover the recommended day and weights on two devices, ' + (withBlock ? 'block plan' : 'regular plan'), async () => {
    const srv = server(), shared = device('shared'), second = device('second');
    let a = await open(srv, shared);
    await a.signIn(owner);
    assignPlan(a, withBlock);
    await finishBenchWorkout(a, 40);
    await a.sync();
    let a2 = await open(srv, second);
    await a2.signIn(owner);
    assert.equal(a2.run('dayDue()+1'), 2);
    const oldSuggestion = a2.run('S.pg.bp.next.weight');

    shared.online = false;
    await finishBenchWorkout(a, 42.5);
    assert.equal(a.run('dayDue()+1'), 3);
    const ids = a.ids();
    const weights = a.J('S.pg.bp');
    assert.notEqual(weights.next.weight, oldSuggestion, 'the offline workout changed the prescription');
    await a.run('mzDoLogout()');
    await a.run("$('#mzoutanyway').onclick()");
    shared.online = true;
    await a.signIn(other);
    assert.deepEqual(a.ids(), []);
    assert.equal(a.run('S.pg?.bp'), undefined);
    assignPlan(a, withBlock);
    await finishBenchWorkout(a, 70);
    const otherIds = a.ids();
    const otherPrescription = a.J('S.pg.bp');
    await a.sync();
    await a.run('mzDoLogout()');

    a = await open(srv, shared);
    await a.signIn(owner);
    await a.sync();
    await a2.sync();
    await a.sync();
    a2 = await open(srv, second);
    await a2.sync();
    const results = [];
    for (const client of [a, a2]) {
      assert.deepEqual(client.ids(), ids);
      results.push(client.J('({day:dayDue()+1, nextWeight:S.pg.bp.next.weight})'));
      assert.deepEqual(client.J('S.workouts.find(w=>w.dayIdx===1).items[0].sets.map(s=>s.w)'), [42.5, 42.5]);
    }
    assert.deepEqual(results, [a, a2].map(() => ({day:3, nextWeight:weights.next.weight})));
    for (const client of [a, a2]) {
      assert.deepEqual(client.J('S.pg.bp'), weights);
      client.run('startW(dayDue())');
      assert.equal(client.run('S.active.dayIdx+1'), 3);
      assert.deepEqual(client.J('S.active.items[0].sets.map(s=>s.w)'), [weights.next.weight, weights.next.weight]);
    }
    const otherState = srv.rows.get(other.id).payload;
    assert.deepEqual(otherState.workouts.map(w=>w.id), otherIds);
    assert.deepEqual(otherState.pg.bp, otherPrescription);
  });
}
