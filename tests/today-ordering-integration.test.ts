import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { createScheduleClient } from '../src/client/schedule-client';
import { createTodayOrderingClient } from '../src/client/today-ordering-client';
import type { Result } from '../src/contracts/result';
import type { ResourceEvent } from '../src/contracts/task-wire';

const id = (n: number) => `98100000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { date: '2026-10-20', timeZone: 'Asia/Taipei' };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
function connect(databasePath: string, fault = false) {
  const listeners = new Set<(event: ResourceEvent) => void>();
  const core = new TaskCore({ workerPath: path.join(__dirname, fault ? 'fault-worker.cjs' : 'tasks-worker.cjs'),
    databasePath, onChanged: () => {}, onResourceChanged: event => listeners.forEach(listener => listener(event)),
    requestTimeoutMs: fault ? 30 : 10_000 });
  return { core,
    ordering: createTodayOrderingClient({ invoke: (operation, input) => core.request(operation, input) }),
    schedule: createScheduleClient({ invoke: (operation, input) => core.request(`schedule.${operation}`, input),
      onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }),
  };
}

for (const mode of ['normal', 'timeout', 'crash', 'malformed']) test(`real ordering ${mode} preserves committed order across restart`, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-ordering-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filename = path.join(root, `${mode}.sqlite`), setup = connect(filename);
  let taskIds: string[];
  try {
    for (let n = 1; n <= 3; n++) take(await setup.core.request('create', { id: id(n), title: String(n),
      planned: { kind: 'date', date: context.date } }));
    taskIds = take(await setup.schedule.today(context)).todayTasks.map(entry => entry.task.id).reverse();
  } finally { assert.equal(await setup.core.close(), true); }
  const connection = connect(filename, mode !== 'normal');
  try {
    take(await connection.core.info());
    const events: unknown[] = [];
    const off = connection.schedule.subscribe(event => events.push(event));
    const result = await connection.ordering.reorder({ ...context, expectedRevision: 0, taskIds });
    if (mode === 'normal') {
      assert.equal(take(result).revision, 1);
      assert.deepEqual(events, [{ ...context, type: 'today-ordering.changed', revision: 1 }]);
      const conflict = await connection.ordering.reorder({ ...context, expectedRevision: 0, taskIds });
      assert.ok(!conflict.ok && conflict.error.code === 'TODAY_ORDERING_CONFLICT');
      off();
      take(await connection.ordering.reorder({ ...context, expectedRevision: 1, taskIds }));
      assert.equal(events.length, 1);
    } else assert.ok(!result.ok && result.error.code === 'OUTCOME_UNKNOWN' && result.error.writeOutcome === 'unknown');
  } finally { await connection.core.close(); }
  const recovered = connect(filename);
  try {
    const snapshot = take(await recovered.schedule.today(context));
    assert.deepEqual(snapshot.todayTasks.map(entry => entry.task.id), taskIds);
    assert.equal(snapshot.taskOrder.revision, 1);
    assert.ok(snapshot.todayTasks.every(entry => entry.task.revision === 1));
  } finally { assert.equal(await recovered.core.close(), true); }
});
