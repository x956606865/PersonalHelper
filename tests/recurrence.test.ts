import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { createTasksClient } from '../src/client/tasks-client';
import { TaskCore } from '../src/main/task-core';
import { recurrenceRuleSchema } from '../src/contracts/task-recurrence';
import type { RecurrenceRule } from '../src/contracts/task-recurrence';
import type { Task, TasksClient, TaskChangedEvent } from '../src/contracts/tasks';
import type { TaskDate } from '../src/contracts/task-dates';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const initialTime = '2027-01-01T10:00:00.000Z';
const take = <T>(r: Result<T>): T => { if (!r.ok) assert.fail(JSON.stringify(r.error)); return r.value; };
const code = (r: Result<unknown>) => { if (r.ok) assert.fail('Expected failure'); return r.error.code; };
const day = (date: string): TaskDate => ({ kind: 'date', date });
const timed = (instant: string, timeZone = 'UTC'): TaskDate => ({ kind: 'datetime', instant, timeZone });
const rule = (unit: RecurrenceRule['schedule']['unit'] = 'month', interval = 1): RecurrenceRule => ({
  mode: 'fixed', anchor: 'planned', schedule: { unit, interval }, end: { kind: 'never' },
});
function directory(t: TestContext) { const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-recurrence-'));
  t.after(() => rmSync(dir, { force: true, recursive: true })); return dir; }
function sqlite(t: TestContext, now = () => initialTime, timeZone = () => 'UTC') {
  const filename = path.join(directory(t), 'tasks.sqlite');
  const listeners = new Set<(event: TaskChangedEvent) => void>();
  const store = new TaskStore({ databasePath: filename, now, timeZone, onChanged: (e) => { for (const fn of listeners) fn(e); } });
  t.after(() => store.close());
  const client = createTasksClient({ invoke: async (op, input) => store[op](input),
    onChanged: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } });
  return { client, store, filename };
}
async function seed(c: TasksClient, planned: TaskDate = day('2027-01-31'), due: TaskDate | null = day('2027-02-02'), r = rule()) {
  let task = take(await c.create({ id: id(1), title: '重复任务', planned, due }));
  return take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: r }));
}
const finish = async (c: TasksClient, task: Task) => take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
const undo = async (c: TasksClient, task: Task) => take(await c.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision }));
for (const engine of ['Mock', 'SQLite'] as const) {
  const make = (t: TestContext, now = () => initialTime, timeZone = () => 'UTC') => engine === 'Mock'
    ? createMockWorkspaceClient({ now, timeZone }).tasks : sqlite(t, now, timeZone).client;
  test(engine + ': original month-end and companion offset survive clamp; early completion advances exactly once and undo restores all fields', async (t) => {
    const c = make(t); let task = await seed(c); const original = task;
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-02-28')); assert.deepEqual(task.due, day('2027-03-02'));
    assert.equal(task.id, original.id); assert.equal(task.status, 'open'); assert.equal(task.recurrence!.completedCount, 1);
    assert.equal(task.canUndoRecurrence, true); assert.equal(task.revision, original.revision + 1);
    assert.equal(code(await c.setCompleted({ id: task.id, expectedRevision: original.revision, completed: true })), 'CONFLICT');
    task = await undo(c, task); assert.deepEqual({ ...task, revision: original.revision, updatedAt: original.updatedAt }, original);
    task = await finish(c, task); task = await finish(c, task); assert.deepEqual(task.planned, day('2027-03-31'));
    assert.equal(task.recurrence!.anchorDate, '2027-01-31');
  });
  test(engine + ': leap-year template returns to February 29; overdue fixed schedules skip missed cycles without counting them', async (t) => {
    let now = '2028-02-01T10:00:00.000Z'; const c = make(t, () => now); let task = await seed(c, day('2028-02-29'), null, rule('year'));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2029-02-28'));
    now = '2031-03-01T10:00:00.000Z'; task = await finish(c, task);
    assert.deepEqual(task.planned, day('2032-02-29')); assert.equal(task.recurrence!.completedCount, 2);
    assert.equal(take(await c.list({ status: 'all' })).items.length, 1);
  });
  test(engine + ': weekly selected weekdays use Monday-based N-week cycles and default to the anchor weekday', async (t) => {
    let now = '2027-01-01T10:00:00.000Z'; const c = make(t, () => now);
    let task = await seed(c, day('2027-01-04'), null, { ...rule('week', 2), schedule: { unit: 'week', interval: 2, weekdays: [5, 1, 3] } });
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-01-06'));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-01-08'));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-01-18'));
    now = '2027-02-01T10:00:00.000Z'; task = await finish(c, task); assert.deepEqual(task.planned, day('2027-02-03'));
    task = take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: rule('week', 2) }));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-02-17'));
  });
  test(engine + ': date-only skips today while timed fixed recurrence can still select a later time today', async (t) => {
    const c = make(t, () => '2027-01-05T08:00:00.000Z');
    let task = await seed(c, timed('2027-01-01T09:00:00.000Z'), null, rule('day'));
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-01-05T09:00:00.000Z'));
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'series', changes: { planned: day('2027-01-01') } }));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-01-06'));
  });
  test(engine + ': DST generated gap moves forward and overlap takes earlier instant without changing the wall-clock template', async (t) => {
    let now = '2027-03-01T00:00:00.000Z'; const c = make(t, () => now, () => 'America/New_York');
    let task = await seed(c, timed('2027-03-13T07:30:00.000Z', 'America/New_York'), null, rule('day'));
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-03-14T07:30:00.000Z', 'America/New_York'));
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-03-15T06:30:00.000Z', 'America/New_York'));
    now = '2027-11-01T00:00:00.000Z';
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'series', changes: { planned: timed('2027-11-06T05:30:00.000Z', 'America/New_York') } }));
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-11-07T05:30:00.000Z', 'America/New_York'));
  });
  test(engine + ': completion-relative intervals use actual completion local clock and preserve mixed-granularity companion dates', async (t) => {
    const c = make(t, () => '2027-03-13T15:20:30.123Z', () => 'America/New_York');
    let task = await seed(c, timed('2027-01-31T14:00:00.000Z', 'America/New_York'), day('2027-02-02'), { ...rule('day'), mode: 'after_completion' });
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-03-14T14:20:30.123Z', 'America/New_York'));
    assert.deepEqual(task.due, day('2027-03-16'));
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'series', changes: { planned: day('2027-01-31') } }));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-03-14'));
  });
  test(engine + ': Mac timezone changes preserve stored instants and generate the next date in the new zone with original clock time', async (t) => {
    let zone = 'Asia/Taipei'; const c = make(t, () => initialTime, () => zone);
    let task = await seed(c, timed('2027-01-03T01:00:00.000Z', 'Asia/Taipei'), null, rule('day'));
    zone = 'America/New_York'; assert.deepEqual(take(await c.get({ id: task.id })).planned, task.planned);
    task = await finish(c, task); assert.deepEqual(task.planned, timed('2027-01-04T14:00:00.000Z', 'America/New_York'));
  });
  test(engine + ': count and inclusive until end retain completed final task; undo restores the last open occurrence and count', async (t) => {
    const c = make(t); let task = await seed(c, day('2027-01-02'), null, { ...rule('day'), end: { kind: 'count', count: 2 } });
    task = await finish(c, task); task = await finish(c, task);
    assert.equal(task.status, 'completed'); assert.equal(task.recurrence!.ended, true); assert.equal(task.recurrence!.completedCount, 2);
    assert.deepEqual(task.planned, day('2027-01-03')); task = await undo(c, task); assert.equal(task.recurrence!.completedCount, 1);
    task = take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: { ...rule('day'), end: { kind: 'until', date: '2027-01-04' } } }));
    task = await finish(c, task); assert.deepEqual(task.planned, day('2027-01-04')); task = await finish(c, task);
    assert.equal(task.status, 'completed'); assert.deepEqual(task.planned, day('2027-01-04'));
  });
  test(engine + ': current-only date edits leave future template intact; series edits rebase dates while rule replacement resets count and disabling preserves task', async (t) => {
    const c = make(t); let task = await seed(c); task = await finish(c, task);
    assert.equal(code(await c.update({ id: task.id, expectedRevision: task.revision, changes: { planned: day('2027-02-20') } })), 'VALIDATION_ERROR');
    assert.equal(take(await c.get({ id: task.id })).canUndoRecurrence, true);
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'current', changes: { planned: day('2027-02-20') } }));
    assert.equal(task.canUndoRecurrence, false); task = await finish(c, task); assert.deepEqual(task.planned, day('2027-03-31'));
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'series', changes: { planned: day('2027-03-20'), due: null } }));
    assert.equal(task.recurrence!.completedCount, 2); task = await finish(c, task); assert.deepEqual(task.planned, day('2027-04-20')); assert.equal(task.due, null);
    task = take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: task.recurrence!.rule })); assert.equal(task.recurrence!.completedCount, 0);
    const before = task; task = take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: null }));
    assert.deepEqual(task.planned, before.planned); assert.equal(task.status, before.status); assert.equal(task.recurrence, null);
  });
  test(engine + ': last-child and deletion auto-completions advance once; undo restores the triggering edit including deleted child and partial progress', async (t) => {
    const c = make(t); let task = await seed(c);
    for (const n of [10, 11]) task = take(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(n), title: '步骤' + n }));
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    const before = task;
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(11), completed: true }));
    assert.equal(task.recurrence!.completedCount, 1); assert.equal(task.status, 'open'); assert.ok(task.subtasks.every((s) => s.status === 'open'));
    task = await undo(c, task); assert.deepEqual(task.subtasks, before.subtasks);
    task = take(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(11) }));
    assert.equal(task.subtasks.length, 1); assert.equal(task.subtasks[0]!.status, 'open');
    task = await undo(c, task); assert.deepEqual(task.subtasks, before.subtasks);
    task = await finish(c, task); task = await undo(c, task); assert.deepEqual(task.subtasks, before.subtasks);
  });
  test(engine + ': no-op and rejected edits preserve undo; actual edits invalidate it and concurrent completion cannot double-advance', async (t) => {
    const c = make(t); let task = await seed(c); const events: TaskChangedEvent[] = []; c.subscribe((event) => events.push(event));
    const outcomes = await Promise.all([c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }),
      c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })]);
    assert.equal(outcomes.filter((r) => r.ok).length, 1); assert.equal(outcomes.filter((r) => !r.ok && r.error.code === 'CONFLICT').length, 1);
    task = take(await c.get({ id: task.id })); assert.equal(events.length, 1); assert.equal(events[0]!.reason, 'recurrence');
    assert.deepEqual(take(await c.update({ id: task.id, expectedRevision: task.revision, changes: { title: task.title } })), task);
    assert.deepEqual(take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false })), task);
    assert.equal(events.length, 1); task = take(await c.update({ id: task.id, expectedRevision: task.revision, changes: { title: '改名' } }));
    assert.equal(task.canUndoRecurrence, false); assert.equal(code(await c.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision })), 'RECURRENCE_UNDO_UNAVAILABLE');
  });
  test(engine + ': dates outside supported range reject atomically; explicit end at year 9999 completes successfully', async (t) => {
    const c = make(t); let task = await seed(c, day('9999-12-31'), null, rule('day'));
    assert.equal(code(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })), 'RECURRENCE_DATE_RANGE');
    assert.deepEqual(take(await c.get({ id: task.id })), task);
    task = take(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: { ...rule('day'), end: { kind: 'until', date: '9999-12-31' } } }));
    task = await finish(c, task); assert.equal(task.status, 'completed');
  });
}

test('schema 3 upgrade preserves all rows and history; failed migration 4 rolls back DDL and version', (t) => {
  const filename = path.join(directory(t), 'v3.sqlite'); const db = new Database(filename); db.pragma('foreign_keys = ON');
  migrateTaskDatabase(db, taskMigrations.slice(0, 3));
  db.prepare('INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id(1), '原任务', initialTime, initialTime);
  db.prepare('INSERT INTO subtasks (id, task_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id(10), id(1), '原步骤', 0, initialTime, initialTime);
  const tables = ['tasks', 'subtasks', 'projects', 'task_lists', 'task_list_items', 'schema_migrations'];
  const before = tables.map((name) => db.prepare('SELECT * FROM ' + name).all());
  assert.throws(() => migrateTaskDatabase(db, [...taskMigrations.slice(0, 3), taskMigrations[3]! + '\nINSERT INTO missing_table VALUES (1);']));
  assert.equal(db.pragma('user_version', { simple: true }), 3);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'task_recurrences'").get(), undefined);
  assert.deepEqual(tables.map((name) => db.prepare('SELECT * FROM ' + name).all()), before);
  migrateTaskDatabase(db); assert.equal(db.pragma('user_version', { simple: true }), taskMigrations.length);
  // Schema 14 adds tasks.source_json, NULL for existing rows.
  for (let n = 0; n < tables.length - 1; n++) assert.deepEqual(db.prepare('SELECT * FROM ' + tables[n]!).all(),
    n === 0 ? before[n]!.map((row) => ({ ...(row as object), source_json: null })) : before[n]);
  assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version <= 3').all(), before.at(-1));
  db.close(); const store = new TaskStore({ databasePath: filename }); t.after(() => store.close());
  assert.equal(take(store.get({ id: id(1) })).recurrence, null); assert.equal(take(store.get({ id: id(1) })).subtasks.length, 1);
});

test('recurrence snapshot write failures roll back task, children, dates, counts and notifications; undo failures preserve snapshot', async (t) => {
  const { client: c, filename } = sqlite(t); let task = await seed(c);
  task = take(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), title: '步骤' }));
  const db = new Database(filename); t.after(() => db.close()); const events: TaskChangedEvent[] = []; c.subscribe((e) => events.push(e));
  db.exec("CREATE TRIGGER fail_recurrence BEFORE UPDATE ON task_recurrences BEGIN SELECT RAISE(ABORT, 'injected recurrence failure'); END;");
  assert.equal(code(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(await c.get({ id: task.id })), task); assert.equal(events.length, 0);
  db.exec('DROP TRIGGER fail_recurrence'); task = await finish(c, task); const before = task;
  db.exec("CREATE TRIGGER fail_undo BEFORE UPDATE ON task_recurrences BEGIN SELECT RAISE(ABORT, 'injected undo failure'); END;");
  assert.equal(code(await c.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(await c.get({ id: task.id })), before); assert.equal(events.length, 1);
});

test('organization edits and list deletion invalidate undo while archive keeps it, for both engines', async (t) => {
  for (const engine of ['Mock', 'SQLite']) {
    const mock = createMockWorkspaceClient({ now: () => initialTime, timeZone: () => 'UTC' }); const sql = sqlite(t);
    const c = engine === 'Mock' ? mock.tasks : sql.client;
    const createProject = async () => engine === 'Mock' ? mock.projects.create({ id: id(100), name: '项目' }) : sql.store.createProject({ id: id(100), name: '项目' });
    take(await createProject()); let task = await seed(c);
    task = take(await c.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(100) })); task = await finish(c, task);
    if (engine === 'Mock') take(await mock.projects.setArchived({ id: id(100), expectedRevision: 1, archived: true }));
    else take(sql.store.setProjectArchived({ id: id(100), expectedRevision: 1, archived: true }));
    assert.equal(take(await c.get({ id: task.id })).canUndoRecurrence, true);
    task = take(await c.setProject({ id: task.id, expectedRevision: task.revision, projectId: null })); assert.equal(task.canUndoRecurrence, false);
    if (engine === 'Mock') take(await mock.taskLists.create({ id: id(101), name: '清单' }));
    else take(sql.store.createList({ id: id(101), name: '清单' }));
    task = take(await c.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(101), member: true })); task = await finish(c, task);
    if (engine === 'Mock') take(await mock.taskLists.delete({ id: id(101), expectedRevision: 2 }));
    else take(sql.store.deleteList({ id: id(101), expectedRevision: 2 }));
    task = take(await c.get({ id: task.id })); assert.equal(task.canUndoRecurrence, false);
    assert.equal(code(await c.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision })), 'RECURRENCE_UNDO_UNAVAILABLE');
  }
});
function worker(filename: string, fault = false) {
  const core = new TaskCore({ databasePath: filename, workerPath: path.join(__dirname, fault ? 'fault-worker.cjs' : 'tasks-worker.cjs'), requestTimeoutMs: fault ? 50 : 10_000, onChanged: () => {} });
  return { core, client: createTasksClient({ invoke: (op, input) => core.request(op, input), onChanged: () => () => {} }) };
}
test('real Worker restart preserves recurrence and undo; stale completion after recovery does not advance again', async (t) => {
  const filename = path.join(directory(t), 'restart.sqlite'); const first = worker(filename); t.after(() => first.core.close());
  let task = await seed(first.client, day('2030-01-31')); const before = task;
  task = await finish(first.client, task); assert.equal(await first.core.close(), true);
  const next = worker(filename); t.after(() => next.core.close());
  assert.deepEqual(take(await next.client.get({ id: task.id })), task);
  assert.equal(code(await next.client.setCompleted({ id: task.id, expectedRevision: before.revision, completed: true })), 'CONFLICT');
  const restored = await undo(next.client, task); assert.deepEqual(restored.planned, before.planned); assert.equal(restored.recurrence!.completedCount, 0);
});
for (const mode of ['timeout', 'crash', 'malformed']) test('recurrence ' + mode + ': original ID and revision recover exactly one committed occurrence and its undo', async (t) => {
  const filename = path.join(directory(t), mode + '.sqlite'); const store = new TaskStore({ databasePath: filename });
  let task = take(store.create({ id: id(1), title: '重复', planned: day('2030-01-31') }));
  task = take(store.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: rule() })); store.close();
  const connection = worker(filename, true);
  assert.equal(code(await connection.client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })), 'OUTCOME_UNKNOWN');
  await connection.core.close(); const reopened = new TaskStore({ databasePath: filename }); t.after(() => reopened.close());
  const saved = take(reopened.get({ id: task.id })); assert.equal(saved.revision, task.revision + 1); assert.equal(saved.recurrence!.completedCount, 1);
  assert.equal(saved.canUndoRecurrence, true); assert.deepEqual(saved.planned, day('2030-02-28'));
});

test('runtime contract rejects malformed and unsupported rules before transport; missing anchor and ambiguous date scope never mutate', async () => {
  const c = createMockWorkspaceClient().tasks; let task = take(await c.create({ id: id(1), title: '无日期' }));
  assert.equal(code(await c.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: rule() })), 'VALIDATION_ERROR');
  let calls = 0; const transport = createTasksClient({ invoke: async () => { calls++; return { ok: true, value: task }; }, onChanged: () => () => {} });
  for (const schedule of [{ unit: 'day', interval: 0 }, { unit: 'month', interval: 1, weekdays: [1] },
    { unit: 'week', interval: 1, weekdays: [] }, { unit: 'week', interval: 1, weekdays: [1, 1] }, { unit: 'day', interval: 1.5 }]) {
    assert.equal(code(await transport.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: { ...rule(), schedule } } as never)), 'VALIDATION_ERROR');
  }
  assert.equal(recurrenceRuleSchema.safeParse({ ...rule('week'), mode: 'after_completion', schedule: { unit: 'week', interval: 1, weekdays: [1] } }).success, false);
  assert.equal(calls, 0); assert.equal(take(await c.get({ id: task.id })).revision, task.revision);
});

for (const engine of ['Mock', 'SQLite'] as const) {
  const make = (t: TestContext, now: () => string) => engine === 'Mock'
    ? createMockWorkspaceClient({ now, timeZone: () => 'UTC' }).tasks : sqlite(t, now).client;
  test(engine + ': completion-relative week/month/year intervals and due anchoring preserve a negative companion offset', async (t) => {
    for (const [unit, now, expected] of [
      ['week', '2027-01-31T10:00:00.000Z', '2027-02-14T10:00:00.000Z'],
      ['month', '2027-01-31T10:00:00.000Z', '2027-03-31T10:00:00.000Z'],
      ['year', '2028-02-29T10:00:00.000Z', '2030-02-28T10:00:00.000Z'],
    ] as const) {
      const c = make(t, () => now);
      let task = await seed(c, day('2027-01-29'), timed('2027-01-31T16:00:00.000Z'),
        { ...rule(unit, 2), anchor: 'due', mode: 'after_completion' });
      task = await finish(c, task); assert.deepEqual(task.due, timed(expected));
      assert.equal(task.recurrence!.companion!.dayOffset, -2);
      assert.equal(task.planned?.kind, 'date');
    }
  });
  test(engine + ': fixed schedules jump across millennia and exclude the original occurrence even after a current-only move', async (t) => {
    const c = make(t, () => '9000-12-30T10:00:00.000Z');
    let task = await seed(c, day('0001-01-01'), null, rule('day'));
    task = await finish(c, task); assert.deepEqual(task.planned, day('9000-12-31')); assert.equal(task.recurrence!.completedCount, 1);
    task = take(await c.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'current', changes: { planned: day('8000-01-01') } }));
    task = await finish(c, task); assert.deepEqual(task.planned, day('9001-01-01'));
  });
  test(engine + ': undo refuses a deleted child ID reused under another task and leaves both tasks intact', async (t) => {
    const c = make(t, () => initialTime); let task = await seed(c);
    for (const n of [10, 11]) task = take(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(n), title: '步骤' }));
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    task = take(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(11) }));
    let other = take(await c.create({ id: id(2), title: '其他' }));
    other = take(await c.createSubtask({ id: other.id, expectedRevision: other.revision, subtaskId: id(11), title: '新步骤' }));
    assert.equal(code(await c.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision })), 'RECURRENCE_UNDO_UNAVAILABLE');
    assert.deepEqual(take(await c.get({ id: task.id })), task); assert.deepEqual(take(await c.get({ id: other.id })), other);
  });
}

test('recurrence SQL rejects missing state fields, invalid counts, wrong undo identities and foreign task references', async (t) => {
  const { client, filename } = sqlite(t); const task = await seed(client);
  const db = new Database(filename); db.pragma('foreign_keys = ON'); t.after(() => db.close());
  const update = db.prepare('UPDATE task_recurrences SET state_json = ? WHERE task_id = ?');
  const { ended: _ended, ...withoutEnded } = task.recurrence!;
  for (const state of [withoutEnded, { ...task.recurrence, completedCount: -1 }, { ...task.recurrence, rule: null }])
    assert.throws(() => update.run(JSON.stringify(state), task.id), /CHECK/);
  assert.throws(() => update.run('invalid-json', task.id));
  assert.throws(() => db.prepare('UPDATE task_recurrences SET undo_json = ?').run(JSON.stringify({ ...task, id: id(2) })), /CHECK/);
  assert.throws(() => db.prepare('INSERT INTO task_recurrences (task_id, state_json) VALUES (?, ?)').run(id(2), JSON.stringify(task.recurrence)), /FOREIGN KEY/);
  assert.deepEqual(take(await client.get({ id: task.id })), task);
});

test('lost undo reply recovers the restored occurrence without replaying or resurrecting a second snapshot', async (t) => {
  const filename = path.join(directory(t), 'timeout.sqlite'); const store = new TaskStore({ databasePath: filename, now: () => initialTime });
  let task = take(store.create({ id: id(1), title: '撤销', planned: day('2030-01-31') }));
  task = take(store.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: rule() }));
  task = take(store.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })); store.close();
  const connection = worker(filename, true);
  assert.equal(code(await connection.client.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision })), 'OUTCOME_UNKNOWN');
  await connection.core.close(); const reopened = new TaskStore({ databasePath: filename }); t.after(() => reopened.close());
  const saved = take(reopened.get({ id: task.id })); assert.equal(saved.revision, task.revision + 1);
  assert.equal(saved.canUndoRecurrence, false); assert.equal(saved.recurrence!.completedCount, 0); assert.deepEqual(saved.planned, day('2030-01-31'));
});
