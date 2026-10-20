import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { Result } from '../src/contracts/result';
import type { ScheduleChangedEvent } from '../src/contracts/schedule';

const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { date: '2026-10-20', timeZone: 'Asia/Taipei' };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
async function setup() {
  const client = createMockWorkspaceClient({ now: () => '2026-10-20T00:00:00.000Z' });
  for (let n = 1; n <= 3; n++) take(await client.tasks.create({ id: id(n), title: String(n),
    planned: { kind: 'date', date: context.date } }));
  return client;
}

test('shared mock saves only ordering, retains hidden slots, validates before no-op and unsubscribes', async () => {
  const client = await setup(), before = take(await client.tasks.list({}));
  const events: ScheduleChangedEvent[] = [];
  const off = client.schedule.subscribe(event => events.push(event));
  const first = take(await client.schedule.today(context));
  const taskIds = first.todayTasks.map(entry => entry.task.id).reverse();
  const result = take(await client.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds }));
  assert.equal(result.revision, 1);
  assert.deepEqual(take(await client.tasks.list({})), before);
  assert.deepEqual(events, [{ ...context, type: 'today-ordering.changed', revision: 1 }]);
  take(await client.todayOrdering.reorder({ ...context, expectedRevision: 1, taskIds }));
  assert.equal(events.length, 1);
  assert.equal((await client.todayOrdering.reorder({ ...context, expectedRevision: 0, taskIds })).ok, false);
  const hidden = take(await client.tasks.setCompleted({ id: taskIds[1]!, expectedRevision: 1, completed: true }));
  assert.equal((await client.todayOrdering.reorder({ ...context, expectedRevision: 1, taskIds })).ok, false);
  take(await client.todayOrdering.reorder({ ...context, expectedRevision: 1, taskIds: [taskIds[2]!, taskIds[0]!] }));
  take(await client.tasks.setCompleted({ id: hidden.id, expectedRevision: hidden.revision, completed: false }));
  assert.deepEqual(take(await client.schedule.today(context)).todayTasks.map(entry => entry.task.id),
    [taskIds[2], taskIds[1], taskIds[0]]);
  assert.equal(take(await client.schedule.today({ ...context, timeZone: 'asia/taipei' })).taskOrder.revision, 0);
  off(); const count = events.length;
  take(await client.todayOrdering.reorder({ ...context, expectedRevision: 2, taskIds }));
  assert.equal(events.length, count);
});

test('mock rolls back a failure after replacing the ordering map and never emits success', async () => {
  const client = await setup(), before = take(await client.schedule.today(context));
  const events: ScheduleChangedEvent[] = []; client.schedule.subscribe(event => events.push(event));
  const original = Map.prototype.set;
  Map.prototype.set = function (key: unknown, value: unknown) {
    const result = original.call(this, key, value);
    if (key === JSON.stringify([context.date, context.timeZone])) throw new Error('injected after write');
    return result;
  };
  try {
    const result = await client.todayOrdering.reorder({ ...context, expectedRevision: 0,
      taskIds: before.todayTasks.map(entry => entry.task.id).reverse() });
    assert.ok(!result.ok && result.error.code === 'STORAGE_UNAVAILABLE');
  } finally { Map.prototype.set = original; }
  assert.deepEqual(take(await client.schedule.today(context)), before);
  assert.deepEqual(events, []);
});

test('fixtures, pending inputs, replies and events have no mutable aliases', async () => {
  const source = await setup(), tasks = take(await source.tasks.list({})).items;
  const fixture = { ...context, revision: 4, taskIds: [id(2), id(1), id(3)] };
  const client = createMockWorkspaceClient({ initialTasks: tasks, initialTodayOrders: [fixture], latencyMs: 1 });
  fixture.taskIds.reverse();
  assert.deepEqual(take(await client.schedule.today(context)).todayTasks.map(entry => entry.task.id), [id(2), id(1), id(3)]);
  const events: ScheduleChangedEvent[] = [];
  client.schedule.subscribe(event => { if (event.type === 'today-ordering.changed') event.revision = 999; });
  client.schedule.subscribe(event => events.push(event));
  const input = { ...context, expectedRevision: 4, taskIds: [id(3), id(2), id(1)] };
  const pending = client.todayOrdering.reorder(input); input.taskIds.reverse();
  const reply = take(await pending); reply.taskIds.reverse();
  assert.deepEqual(take(await client.schedule.today(context)).todayTasks.map(entry => entry.task.id), [id(3), id(2), id(1)]);
  assert.ok(events[0]?.type === 'today-ordering.changed');
  assert.equal(events[0].revision, 5);
  assert.throws(() => createMockWorkspaceClient({ initialTodayOrders: [fixture, fixture] }));
  assert.throws(() => createMockWorkspaceClient({ initialTodayOrders: [{ ...fixture, revision: 0 }] }));
});
