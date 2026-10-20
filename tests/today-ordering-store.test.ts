import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { ScheduleStore } from '../src/core/schedule-store';
import { HolidayStore } from '../src/core/holiday-store';
import type { CoreChangeEvent, ResourcePorts } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `d2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const query = { date: '2026-10-20', timeZone: 'Asia/Taipei' }, now = '2026-10-20T01:00:00.000Z';
const day = (date = query.date) => ({ kind: 'date' as const, date });
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const error = (result: Result<unknown>) => { assert.ok(!result.ok); return result.error; };
function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-today-order-'));
  const filename = path.join(dir, 'tasks.sqlite'), events: CoreChangeEvent[] = [];
  const connect = () => new TaskStore({ databasePath: filename, now: () => now, timeZone: () => 'UTC',
    onResourceChanged: event => events.push(event) });
  let store = connect();
  const db = new Database(filename); db.pragma('foreign_keys = ON');
  t.after(() => { store.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const create = (n: number) => take(store.create({ id: id(n), title: `Task ${n}`, planned: day() }));
  const visible = () => take(store.schedule.today(query)).todayTasks.map(entry => entry.task.id);
  const record = () => db.prepare('SELECT * FROM today_task_orders ORDER BY date,time_zone').all();
  const reorder = (numbers: number[], expectedRevision = 0, context = query) =>
    store.todayOrdering.reorder({ ...context, expectedRevision, taskIds: numbers.map(id) });
  return { get store() { return store; }, db, filename, events, create, visible, record, reorder,
    reopen() { store.close(); store = connect(); } };
}

test('sorting survives reopen, appends new members and preserves all task fields and other groups', t => {
  const s = setup(t), tasks = [s.create(1), s.create(2), s.create(3)];
  const before = take(s.store.schedule.today(query));
  assert.deepEqual(s.record(), []);
  assert.deepEqual(take(s.reorder([3, 1, 2])), { ...query, revision: 1, taskIds: [id(3), id(1), id(2)] });
  assert.deepEqual(s.events, [{ type: 'today-ordering.changed', ...query, revision: 1 }]);
  assert.deepEqual(tasks.map(task => take(s.store.get({ id: task.id }))), tasks);
  const after = take(s.store.schedule.today(query));
  assert.deepEqual({ ...after, todayTasks: before.todayTasks, taskOrder: before.taskOrder }, before);
  s.create(4);
  assert.deepEqual(s.visible(), [id(3), id(1), id(2), id(4)]);
  s.reopen();
  assert.deepEqual(s.visible(), [id(3), id(1), id(2), id(4)]);
  assert.equal(take(s.store.schedule.today(query)).taskOrder.revision, 1);
});

test('no-op validates revision and membership first and never persists new members', t => {
  const s = setup(t); s.create(1); s.create(2);
  assert.equal(take(s.reorder([1, 2])).revision, 0);
  assert.deepEqual(s.record(), []); assert.deepEqual(s.events, []);
  take(s.reorder([2, 1]));
  const saved = s.record(), count = s.events.length;
  s.create(3);
  assert.equal(take(s.reorder([2, 1, 3], 1)).revision, 1);
  assert.deepEqual(s.record(), saved); assert.equal(s.events.length, count);
  const stale = error(s.reorder([2, 1, 3], 0));
  assert.ok(stale.code === 'TODAY_ORDERING_CONFLICT' && stale.reason === 'revision');
  const missing = error(s.reorder([2, 1], 1));
  assert.ok(missing.code === 'TODAY_ORDERING_CONFLICT' && missing.reason === 'membership');
  assert.deepEqual(s.record(), saved); assert.equal(s.events.length, count);
});

test('completion, child completion, project archive and rescheduling retain hidden slots', t => {
  const s = setup(t); s.create(1); let b = s.create(2); s.create(3);
  take(s.reorder([3, 2, 1])); take(s.reorder([1, 2, 3], 1));
  b = take(s.store.setCompleted({ id: b.id, expectedRevision: b.revision, completed: true }));
  take(s.reorder([3, 1], 2));
  assert.deepEqual(JSON.parse((s.record()[0] as { task_ids_json: string }).task_ids_json), [id(3), id(2), id(1)]);
  b = take(s.store.setCompleted({ id: b.id, expectedRevision: b.revision, completed: false }));
  assert.deepEqual(s.visible(), [id(3), id(2), id(1)]);
  b = take(s.store.createSubtask({ id: b.id, expectedRevision: b.revision, subtaskId: id(20), title: 'Child' }));
  b = take(s.store.setSubtaskCompleted({ id: b.id, expectedRevision: b.revision, subtaskId: id(20), completed: true }));
  assert.deepEqual(s.visible(), [id(3), id(1)]);
  b = take(s.store.setCompleted({ id: b.id, expectedRevision: b.revision, completed: false }));
  const p = take(s.store.createProject({ id: id(30), name: 'Project' }));
  b = take(s.store.setProject({ id: b.id, expectedRevision: b.revision, projectId: p.id }));
  take(s.store.setProjectArchived({ id: p.id, expectedRevision: p.revision, archived: true }));
  assert.deepEqual(s.visible(), [id(3), id(1)]);
  assert.equal(error(s.reorder([3, 2, 1], 3)).code, 'TODAY_ORDERING_CONFLICT');
  take(s.store.setProjectArchived({ id: p.id, expectedRevision: 2, archived: false }));
  b = take(s.store.update({ id: b.id, expectedRevision: b.revision, changes: { planned: day('2026-10-21') } }));
  assert.deepEqual(s.visible(), [id(3), id(1)]);
  take(s.store.update({ id: b.id, expectedRevision: b.revision, changes: { planned: day() } }));
  assert.deepEqual(s.visible(), [id(3), id(2), id(1)]);
});

test('ordering preserves a recurrence completion undo and task ID across advance and restore', t => {
  const s = setup(t); let a = s.create(1); s.create(2); s.create(3);
  a = take(s.store.update({ id: a.id, expectedRevision: a.revision, changes: { due: day() } }));
  a = take(s.store.setRecurrence({ id: a.id, expectedRevision: a.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } } }));
  a = take(s.store.setCompleted({ id: a.id, expectedRevision: a.revision, completed: true }));
  const recurrence = s.db.prepare('SELECT * FROM task_recurrences').all();
  // Both dates advance, so only B and C remain today. An actual save must preserve A's undo.
  assert.equal(take(s.store.schedule.today(query)).taskOrder.revision, 0);
  take(s.reorder([3, 2]));
  assert.deepEqual(s.db.prepare('SELECT * FROM task_recurrences').all(), recurrence);
  assert.deepEqual(take(s.store.get({ id: a.id })), a);
  a = take(s.store.undoRecurrenceCompletion({ id: a.id, expectedRevision: a.revision }));
  take(s.reorder([2, 1, 3], 1));
  a = take(s.store.setCompleted({ id: a.id, expectedRevision: a.revision, completed: true }));
  const advanced = structuredClone(a);
  // A can be hidden without dropping its saved slot, then restored by the existing undo.
  take(s.reorder([3, 2], 2));
  assert.deepEqual(take(s.store.get({ id: a.id })), advanced);
  take(s.store.undoRecurrenceCompletion({ id: a.id, expectedRevision: a.revision }));
  assert.deepEqual(s.visible(), [id(3), id(1), id(2)]);
});

test('date and literal timezone contexts are independent, with no read-time record creation', t => {
  const s = setup(t); s.create(1); s.create(2);
  take(s.reorder([2, 1]));
  for (const context of [{ ...query, date: '2026-10-21' }, { ...query, timeZone: 'asia/taipei' },
    { ...query, timeZone: 'Asia/Shanghai' }]) {
    const snapshot = take(s.store.schedule.today(context));
    assert.equal(snapshot.taskOrder.revision, 0);
    assert.deepEqual(snapshot.todayTasks.map(entry => entry.task.id), context.date === query.date ? [id(1), id(2)] : []);
  }
  assert.equal(s.record().length, 1);
  take(s.reorder([2, 1], 0, { ...query, timeZone: 'asia/taipei' }));
  assert.equal(s.record().length, 2);
});

test('a recurrence still due today retains its saved task position and undo after a real reorder', t => {
  const s = setup(t); let a = s.create(1); s.create(2);
  a = take(s.store.update({ id: a.id, expectedRevision: a.revision, changes: { due: day('2026-10-19') } }));
  a = take(s.store.setRecurrence({ id: a.id, expectedRevision: a.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } } }));
  take(s.reorder([2, 1]));
  a = take(s.store.setCompleted({ id: a.id, expectedRevision: a.revision, completed: true }));
  assert.deepEqual(a.planned, day('2026-10-21')); assert.deepEqual(a.due, day());
  assert.deepEqual(s.visible(), [id(2), id(1)]);
  take(s.reorder([1, 2], 1));
  assert.deepEqual(take(s.store.get({ id: a.id })), a);
  take(s.store.undoRecurrenceCompletion({ id: a.id, expectedRevision: a.revision }));
  assert.deepEqual(s.visible(), [id(1), id(2)]);
});

test('write errors roll back all ordering state and publish no event', t => {
  const s = setup(t); s.create(1); s.create(2); take(s.reorder([2, 1]));
  const before = s.record(), count = s.events.length;
  s.db.exec("CREATE TRIGGER fail_order AFTER UPDATE ON today_task_orders BEGIN SELECT RAISE(ABORT, 'injected'); END");
  assert.equal(error(s.reorder([1, 2], 1)).writeOutcome, 'not_committed');
  assert.deepEqual(s.record(), before); assert.equal(s.events.length, count);
});

test('corrupt saved data, exhausted revisions and unrelated read failure reject before any save', t => {
  const s = setup(t); s.create(1); s.create(2); take(s.reorder([2, 1]));
  const count = s.events.length;
  s.db.prepare('UPDATE today_task_orders SET task_ids_json=?').run(JSON.stringify([id(1), id(1)]));
  assert.equal(error(s.store.schedule.today(query)).code, 'STORAGE_UNAVAILABLE');
  assert.equal(error(s.reorder([1, 2], 1)).writeOutcome, 'not_committed');
  s.db.pragma('ignore_check_constraints = ON');
  s.db.prepare('UPDATE today_task_orders SET task_ids_json=?,revision=0').run(JSON.stringify([id(2), id(1)]));
  assert.equal(error(s.store.schedule.today(query)).code, 'STORAGE_UNAVAILABLE');
  s.db.pragma('ignore_check_constraints = OFF');
  s.db.prepare('UPDATE today_task_orders SET task_ids_json=?,revision=?').run(JSON.stringify([id(2), id(1)]), Number.MAX_SAFE_INTEGER);
  assert.equal(take(s.reorder([2, 1], Number.MAX_SAFE_INTEGER)).revision, Number.MAX_SAFE_INTEGER);
  assert.equal(error(s.reorder([1, 2], Number.MAX_SAFE_INTEGER)).writeOutcome, 'not_committed');
  const before = s.record();
  s.db.exec('DROP TABLE milestones');
  assert.equal(error(s.reorder([1, 2], Number.MAX_SAFE_INTEGER)).writeOutcome, 'not_committed');
  assert.deepEqual(s.record(), before); assert.equal(s.events.length, count);
});

test('a Today read sees ordering and members in one snapshot during a second-connection commit', t => {
  const s = setup(t); s.create(1); s.create(2); take(s.reorder([2, 1]));
  let changed = false;
  const db = new Database(s.filename, { verbose(sql) {
    if (!changed && typeof sql === 'string' && sql.includes('FROM calendar_events s')) {
      changed = true; s.create(3); take(s.reorder([3, 1, 2], 1));
    }
  } }); t.after(() => db.close());
  const ports: ResourcePorts = { db, now: () => now, findTask: () => { throw new Error('unused'); },
    findProject: () => { throw new Error('unused'); }, read: work => db.transaction(work)(),
    transaction: () => { throw new Error('read only'); } };
  const schedule = new ScheduleStore(ports, new HolidayStore(ports));
  const first = take(schedule.today(query));
  assert.equal(changed, true);
  assert.deepEqual(first.todayTasks.map(entry => entry.task.id), [id(2), id(1)]);
  assert.equal(first.taskOrder.revision, 1);
  const second = take(schedule.today(query));
  assert.deepEqual(second.todayTasks.map(entry => entry.task.id), [id(3), id(1), id(2)]);
  assert.equal(second.taskOrder.revision, 2);
});

test('invalid input rejects before opening storage; empty snapshots accept only an empty permutation', t => {
  const s = setup(t);
  assert.equal(take(s.reorder([])).revision, 0);
  assert.equal(error(s.reorder([1])).code, 'TODAY_ORDERING_CONFLICT');
  assert.deepEqual(s.record(), []);
  s.store.close();
  assert.equal(error(s.store.todayOrdering.reorder({ ...query, taskIds: [], expectedRevision: -1 })).code, 'VALIDATION_ERROR');
});
