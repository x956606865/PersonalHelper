import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { createScheduleClient } from '../src/client/schedule-client';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', timeZone = 'Asia/Taipei';
const today = { date, timeZone }, calendar = { startDate: date, endDate: date, timeZone };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
function connect(databasePath: string, fault = false) {
  const core = new TaskCore({ workerPath: path.join(__dirname, fault ? 'fault-worker.cjs' : 'tasks-worker.cjs'),
    databasePath, onChanged: () => {}, requestTimeoutMs: fault ? 30 : 10_000 });
  const schedule = createScheduleClient({ invoke: (operation, input) => core.request(`schedule.${operation}`, input),
    onChanged: () => () => {} });
  return { core, schedule };
}

test('schedule real client reads all three persisted sources across a Worker restart', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-schedule-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'data.sqlite'), first = connect(filename);
  try {
    take(await first.core.info());
    take(await first.core.request('projects.create', { id: id(1), name: '跨启动聚合' }));
    take(await first.core.request('create', { id: id(2), title: '同日双日期', projectId: id(1),
      planned: { kind: 'date', date }, due: { kind: 'date', date } }));
    take(await first.core.request('calendarEvents.create', { id: id(3), title: '全天日程', projectId: id(1),
      time: { kind: 'all-day', startDate: date, endDate: date } }));
    take(await first.core.request('milestones.create', { id: id(4), title: '目标', projectId: id(1), targetDate: date }));
    assert.deepEqual(take(await first.schedule.calendar(calendar)).entries.map((entry) => entry.kind), ['event', 'task', 'milestone']);
  } finally { assert.equal(await first.core.close(), true); }
  const second = connect(filename);
  try {
    const snapshot = take(await second.schedule.today(today));
    assert.deepEqual(snapshot.events.map((entry) => entry.event.id), [id(3)]);
    assert.deepEqual(snapshot.todayTasks.map((entry) => entry.task.id), [id(2)]);
    assert.deepEqual(snapshot.milestones.map((entry) => entry.milestone.id), [id(4)]);
    const entries = take(await second.schedule.calendar(calendar)).entries;
    const task = entries.find((entry) => entry.kind === 'task')!;
    assert.deepEqual(task.roles, ['planned', 'due']); assert.equal(task.task.revision, 1);
    const invalid = await second.core.request('schedule.today', { ...today, includeArchived: true });
    assert.ok(!invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
    assert.equal(take(await second.schedule.calendar(calendar)).entries.length, 3);
  } finally { assert.equal(await second.core.close(), true); }
});

for (const operation of ['today', 'calendar'] as const) for (const mode of ['timeout', 'crash', 'malformed']) {
  test(`schedule.${operation} ${mode} is a read failure and can be retried without source changes`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-schedule-read-fault-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const filename = path.join(root, `read-${mode}.sqlite`), setup = connect(filename);
    try { take(await setup.core.request('create', { id: id(1), title: '保留任务', planned: { kind: 'date', date } })); }
    finally { assert.equal(await setup.core.close(), true); }
    const fault = connect(filename, true);
    try {
      take(await fault.core.info());
      const result = await fault.core.request(`schedule.${operation}`, operation === 'today' ? today : calendar);
      assert.ok(!result.ok && result.error.code === 'CORE_UNAVAILABLE' && result.error.writeOutcome === 'not_committed', JSON.stringify(result));
    } finally { await fault.core.close(); }
    const recovered = connect(filename);
    try {
      const snapshot = take(await recovered.schedule.today(today));
      assert.equal(snapshot.todayTasks.length, 1);
      assert.equal(snapshot.todayTasks[0]!.task.revision, 1);
      assert.equal(snapshot.todayTasks[0]!.task.title, '保留任务');
    } finally { assert.equal(await recovered.core.close(), true); }
  });
}
