import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '81000000-0000-4000-8000-' + String(n).padStart(12, '0');
const initialTime = '2027-01-01T10:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };
function setup(t: TestContext) {
  const root = path.resolve('.cache/milestone-unit'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'database-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const filename = path.join(directory, 'tasks.sqlite');
  const events: CoreChangeEvent[] = []; let timestamp = initialTime;
  const store = new TaskStore({ databasePath: filename, now: () => timestamp, timeZone: () => 'UTC',
    onChanged: (event) => events.push(event), onOrganizationChanged: (event) => events.push(event),
    onResourceChanged: (event) => events.push(event) });
  t.after(() => store.close());
  take(store.createProject({ id: id(1), name: '项目 A' }));
  take(store.createProject({ id: id(2), name: '项目 B' }));
  events.length = 0;
  return { store, milestones: store.milestones, events, filename, advance: () => { timestamp = '2027-01-02T11:00:00.000Z'; } };
}
function seedTask(store: TaskStore, n = 10, projectId: string | null = id(1)) {
  return take(store.create({ id: id(n), title: '任务 ' + n, projectId }));
}

test('milestone CRUD validates titles and civil dates, preserves same-name milestones, and reports precise identity errors', (t) => {
  const { store, milestones, events, advance } = setup(t);
  let milestone = take(milestones.create({ id: id(100), projectId: id(1), title: '  第一阶段  ' }));
  assert.deepEqual(milestone, { id: id(100), projectId: id(1), title: '第一阶段', targetDate: null, taskIds: [],
    status: 'open', achievedAt: null, revision: 1, createdAt: initialTime, updatedAt: initialTime });
  take(milestones.create({ id: id(101), projectId: id(1), title: '第一阶段', targetDate: '2028-02-29' }));
  take(milestones.create({ id: id(102), projectId: id(1), title: '🚀'.repeat(200) }));
  for (const input of [{ title: ' ' }, { title: '🚀'.repeat(201) }, { targetDate: '2027-02-29' },
    { targetDate: '2027-01-01T12:00:00.000Z' }, { title: '空\0字符' }]) {
    assert.equal(error(milestones.create({ id: id(103), projectId: id(1), title: '目标', ...input })).code, 'VALIDATION_ERROR');
  }
  assert.equal(error(milestones.create({ id: id(100), projectId: id(1), title: '重复 ID' })).code, 'MILESTONE_ALREADY_EXISTS');
  assert.equal(error(milestones.create({ id: id(103), projectId: id(99), title: '无项目' })).code, 'PROJECT_NOT_FOUND');
  assert.equal(error(milestones.get({ id: id(99) })).code, 'MILESTONE_NOT_FOUND');
  assert.equal(error(milestones.get({ id: 'bad' })).code, 'VALIDATION_ERROR');
  advance(); milestone = take(milestones.update({ id: milestone.id, expectedRevision: 1,
    changes: { title: '  发布版本  ', targetDate: '2028-02-29' } }));
  assert.equal(milestone.title, '发布版本'); assert.equal(milestone.targetDate, '2028-02-29');
  assert.equal(milestone.revision, 2); assert.equal(milestone.createdAt, initialTime);
  assert.equal(milestone.updatedAt, '2027-01-02T11:00:00.000Z');
  milestone = take(milestones.update({ id: milestone.id, expectedRevision: 2, changes: { targetDate: null } }));
  assert.equal(milestone.targetDate, null); assert.equal(take(store.getProject({ id: id(1) })).revision, 1);
  assert.deepEqual(events.map((event) => event.type === 'milestone.changed' && event.reason), ['created', 'created', 'created', 'updated', 'updated']);
});

test('milestone CAS precedes no-op checks; membership order is immaterial and task revisions remain independent', (t) => {
  const { store, milestones, events, advance } = setup(t);
  const first = seedTask(store); const second = seedTask(store, 11);
  let milestone = take(milestones.create({ id: id(100), projectId: id(1), title: '阶段', taskIds: [second.id, first.id] }));
  assert.deepEqual(milestone.taskIds, [first.id, second.id]);
  events.length = 0; advance();
  assert.deepEqual(take(milestones.update({ id: milestone.id, expectedRevision: 1, changes: { title: ' 阶段 ' } })), milestone);
  assert.deepEqual(take(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [second.id, first.id] })), milestone);
  assert.deepEqual(take(milestones.setAchieved({ id: milestone.id, expectedRevision: 1, achieved: false })), milestone);
  assert.equal(events.length, 0);
  milestone = take(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [first.id] }));
  assert.equal(milestone.revision, 2);
  for (const result of [milestones.update({ id: milestone.id, expectedRevision: 1, changes: { title: milestone.title } }),
    milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: milestone.taskIds }),
    milestones.setAchieved({ id: milestone.id, expectedRevision: 1, achieved: false }),
    milestones.delete({ id: milestone.id, expectedRevision: 1 })]) {
    const rejected = error(result); assert.equal(rejected.code, 'MILESTONE_CONFLICT');
    if (rejected.code === 'MILESTONE_CONFLICT') assert.deepEqual([rejected.expectedRevision, rejected.currentRevision], [1, 2]);
  }
  assert.deepEqual(take(store.get({ id: first.id })), first); assert.deepEqual(take(store.get({ id: second.id })), second);
  milestone.taskIds.push(second.id);
  assert.deepEqual(take(milestones.get({ id: milestone.id })).taskIds, [first.id]);
  assert.deepEqual(events, [{ type: 'milestone.changed', milestoneId: milestone.id, projectId: id(1), revision: 2, reason: 'membership' }]);
});

test('only same-project parent tasks can be linked; every failed replacement is atomic and tasks support multiple milestones', (t) => {
  const { store, milestones, events } = setup(t);
  let parent = seedTask(store); const foreign = seedTask(store, 11, id(2)); const inbox = seedTask(store, 12, null);
  parent = take(store.createSubtask({ id: parent.id, expectedRevision: parent.revision, subtaskId: id(20), title: '子任务' }));
  const milestone = take(milestones.create({ id: id(100), projectId: id(1), title: '阶段', taskIds: [parent.id] }));
  const other = take(milestones.create({ id: id(101), projectId: id(1), title: '另一个阶段', taskIds: [parent.id] }));
  events.length = 0;
  for (const taskId of [foreign.id, inbox.id]) {
    const rejected = error(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [parent.id, taskId] }));
    assert.equal(rejected.code, 'VALIDATION_ERROR');
    if (rejected.code === 'VALIDATION_ERROR') assert.equal(rejected.issues[0]!.field, 'taskIds');
  }
  for (const taskId of [id(20), id(99)]) {
    const rejected = error(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [taskId] }));
    assert.equal(rejected.code, 'NOT_FOUND'); if (rejected.code === 'NOT_FOUND') assert.equal(rejected.taskId, taskId);
  }
  assert.equal(error(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [parent.id, parent.id] })).code, 'VALIDATION_ERROR');
  assert.equal(error(milestones.create({ id: id(102), projectId: id(1), title: '错误关联', taskIds: [parent.id, foreign.id] })).code, 'VALIDATION_ERROR');
  assert.equal(error(milestones.get({ id: id(102) })).code, 'MILESTONE_NOT_FOUND');
  assert.deepEqual(take(milestones.get({ id: milestone.id })), milestone);
  assert.deepEqual(take(milestones.get({ id: other.id })), other);
  assert.deepEqual(take(store.get({ id: parent.id })), parent); assert.equal(events.length, 0);
});

test('milestone achievement is manual, reversible, and editable in archived projects; deleting preserves tasks', (t) => {
  const { store, milestones, events, advance } = setup(t); let task = seedTask(store);
  let milestone = take(milestones.create({ id: id(100), projectId: id(1), title: '手动阶段', taskIds: [task.id] }));
  task = take(store.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  assert.deepEqual(take(milestones.get({ id: milestone.id })), milestone);
  take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  advance(); milestone = take(milestones.setAchieved({ id: milestone.id, expectedRevision: 1, achieved: true }));
  assert.equal(milestone.status, 'achieved'); assert.equal(milestone.achievedAt, '2027-01-02T11:00:00.000Z');
  const achieved = milestone; events.length = 0;
  assert.deepEqual(take(milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: true })), milestone);
  assert.equal(events.length, 0);
  milestone = take(milestones.update({ id: milestone.id, expectedRevision: milestone.revision, changes: { title: '归档后编辑' } }));
  assert.equal(milestone.achievedAt, achieved.achievedAt);
  milestone = take(milestones.setTasks({ id: milestone.id, expectedRevision: milestone.revision, taskIds: [] }));
  milestone = take(milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: false }));
  assert.equal(milestone.status, 'open'); assert.equal(milestone.achievedAt, null);
  const archivedNew = take(milestones.create({ id: id(101), projectId: id(1), title: '归档后新增', taskIds: [task.id] }));
  assert.deepEqual(take(milestones.delete({ id: archivedNew.id, expectedRevision: 1 })), { id: archivedNew.id, projectId: id(1) });
  assert.equal(error(milestones.delete({ id: archivedNew.id, expectedRevision: 1 })).code, 'MILESTONE_NOT_FOUND');
  assert.equal(error(milestones.get({ id: archivedNew.id })).code, 'MILESTONE_NOT_FOUND');
  assert.deepEqual(take(store.get({ id: task.id })), task);
  assert.deepEqual(events.filter((event) => event.type === 'milestone.changed').map((event) => event.reason),
    ['updated', 'membership', 'reopened', 'created', 'deleted']);
  assert.deepEqual(events.at(-1), { type: 'milestone.changed', milestoneId: archivedNew.id, projectId: id(1), revision: 2, reason: 'deleted' });
});

test('milestone keyset pages bind project, status and task filters and preserve created-time ordering across edits', (t) => {
  const { store, milestones, advance } = setup(t); const task = seedTask(store);
  for (const n of [100, 101, 102]) take(milestones.create({ id: id(n), projectId: id(1), title: '阶段', taskIds: [task.id] }));
  advance(); take(milestones.create({ id: id(90), projectId: id(1), title: '新阶段' }));
  take(milestones.update({ id: id(100), expectedRevision: 1, changes: { title: '改名不改顺序' } }));
  take(milestones.setAchieved({ id: id(102), expectedRevision: 1, achieved: true }));
  const first = take(milestones.list({ projectId: id(1), limit: 2 }));
  assert.deepEqual(first.items.map((item) => item.id), [id(90), id(102)]); assert.ok(first.nextCursor);
  const second = take(milestones.list({ projectId: id(1), limit: 2, cursor: first.nextCursor }));
  assert.deepEqual(second.items.map((item) => item.id), [id(101), id(100)]); assert.equal(second.nextCursor, null);
  for (const filters of [{ projectId: id(2) }, { status: 'open' }, { taskId: task.id }]) {
    assert.equal(error(milestones.list({ projectId: id(1), ...filters, cursor: first.nextCursor })).code, 'VALIDATION_ERROR');
  }
  const linked = take(milestones.list({ projectId: id(1), taskId: task.id, limit: 1 }));
  assert.deepEqual(linked.items.map((item) => item.id), [id(102)]);
  assert.deepEqual(take(milestones.list({ projectId: id(1), taskId: task.id, cursor: linked.nextCursor })).items.map((item) => item.id), [id(101), id(100)]);
  assert.deepEqual(take(milestones.list({ projectId: id(1), status: 'achieved' })).items.map((item) => item.id), [id(102)]);
  assert.deepEqual(take(milestones.list({ projectId: id(1), status: 'open', taskId: task.id })).items.map((item) => item.id), [id(101), id(100)]);
  assert.equal(error(milestones.list({ projectId: id(99) })).code, 'PROJECT_NOT_FOUND');
});

test('membership replacement rollback preserves links, revisions and notifications when association insertion fails', (t) => {
  const { store, milestones, events, filename } = setup(t); const first = seedTask(store); const second = seedTask(store, 11);
  const milestone = take(milestones.create({ id: id(100), projectId: id(1), title: '阶段', taskIds: [first.id] }));
  const db = new Database(filename); t.after(() => db.close());
  db.exec("CREATE TRIGGER fail_milestone_link BEFORE INSERT ON milestone_tasks BEGIN SELECT RAISE(ABORT, 'injected membership failure'); END");
  events.length = 0;
  assert.equal(error(milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [second.id] })).code, 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(milestones.get({ id: milestone.id })), milestone);
  assert.deepEqual(take(store.get({ id: first.id })), first); assert.deepEqual(take(store.get({ id: second.id })), second);
  assert.equal(events.length, 0);
});

for (const move of ['project', 'project-list'] as const) {
  test('moving through ' + move + ' unlinks every old milestone exactly once within the task transaction', (t) => {
    const { store, milestones, events, advance } = setup(t); let task = seedTask(store);
    const retained = seedTask(store, 11);
    take(store.createList({ id: id(30), name: '项目 B 清单', projectId: id(2) }));
    const first = take(milestones.create({ id: id(100), projectId: id(1), title: '阶段一', taskIds: [task.id, retained.id] }));
    const second = take(milestones.create({ id: id(101), projectId: id(1), title: '阶段二', taskIds: [task.id] }));
    const untouched = take(milestones.create({ id: id(102), projectId: id(1), title: '不受影响', taskIds: [retained.id] }));
    assert.deepEqual(take(store.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(1) })), task);
    advance(); events.length = 0; const originalRevision = task.revision;
    task = take(move === 'project' ? store.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(2) })
      : store.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(30), member: true }));
    assert.equal(task.revision, originalRevision + 1); assert.equal(task.projectId, id(2));
    const savedFirst = take(milestones.get({ id: first.id })); const savedSecond = take(milestones.get({ id: second.id }));
    assert.deepEqual(savedFirst.taskIds, [retained.id]); assert.deepEqual(savedSecond.taskIds, []);
    assert.equal(savedFirst.revision, 2); assert.equal(savedSecond.revision, 2);
    assert.equal(savedFirst.updatedAt, task.updatedAt); assert.equal(savedSecond.updatedAt, task.updatedAt);
    assert.deepEqual(take(milestones.get({ id: untouched.id })), untouched);
    assert.deepEqual(take(store.get({ id: retained.id })), retained);
    assert.deepEqual(events.filter((event) => event.type === 'milestone.changed'), [first, second].map((item) => ({
      type: 'milestone.changed', milestoneId: item.id, projectId: id(1), revision: 2, reason: 'membership' })));
    assert.equal(events.filter((event) => event.type === 'task.changed').length, 1);
  });
}

test('a failed task move rolls back milestone unlinks, and saturated revisions reject the entire move before links change', (t) => {
  const { store, milestones, events, filename } = setup(t); const task = seedTask(store);
  const first = take(milestones.create({ id: id(100), projectId: id(1), title: '阶段一', taskIds: [task.id] }));
  take(milestones.create({ id: id(101), projectId: id(1), title: '阶段二', taskIds: [task.id] }));
  const db = new Database(filename); t.after(() => db.close());
  db.exec("CREATE TRIGGER fail_task_move BEFORE UPDATE OF project_id ON tasks BEGIN SELECT RAISE(ABORT, 'injected move failure'); END");
  events.length = 0;
  assert.equal(error(store.setProject({ id: task.id, expectedRevision: task.revision, projectId: null })).code, 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(store.get({ id: task.id })), task); assert.deepEqual(take(milestones.get({ id: first.id })), first);
  assert.deepEqual(take(milestones.get({ id: id(101) })).taskIds, [task.id]); assert.equal(events.length, 0);
  db.exec('DROP TRIGGER fail_task_move');
  db.prepare('UPDATE milestones SET revision = ? WHERE id = ?').run(Number.MAX_SAFE_INTEGER, id(101));
  const saturated = take(milestones.get({ id: id(101) }));
  assert.deepEqual(take(milestones.setTasks({ id: saturated.id, expectedRevision: saturated.revision, taskIds: [task.id] })), saturated);
  assert.equal(error(milestones.setTasks({ id: saturated.id, expectedRevision: saturated.revision, taskIds: [] })).code, 'STORAGE_UNAVAILABLE');
  assert.equal(error(store.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(2) })).code, 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(store.get({ id: task.id })), task); assert.deepEqual(take(milestones.get({ id: first.id })), first);
  assert.deepEqual(take(milestones.get({ id: saturated.id })), saturated); assert.equal(events.length, 0);
});

test('overview counts current parent tasks and independent milestone states, without children or recurring history duplication', (t) => {
  const { store, milestones } = setup(t);
  assert.deepEqual(take(store.getProjectOverview({ id: id(1) })), { projectId: id(1),
    tasks: { open: 0, completed: 0, total: 0 }, milestones: { open: 0, achieved: 0, total: 0 } });
  let parent = seedTask(store); seedTask(store, 11, id(2));
  for (const n of [20, 21]) parent = take(store.createSubtask({ id: parent.id, expectedRevision: parent.revision, subtaskId: id(n), title: '步骤' }));
  parent = take(store.setSubtaskCompleted({ id: parent.id, expectedRevision: parent.revision, subtaskId: id(20), completed: true }));
  let recurring = take(store.create({ id: id(12), title: '重复任务', projectId: id(1), planned: { kind: 'date', date: '2027-01-02' } }));
  recurring = take(store.setRecurrence({ id: recurring.id, expectedRevision: recurring.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } } }));
  take(milestones.create({ id: id(100), projectId: id(1), title: '手动目标', taskIds: [parent.id, recurring.id] }));
  take(milestones.create({ id: id(101), projectId: id(1), title: '独立目标' }));
  take(milestones.setAchieved({ id: id(101), expectedRevision: 1, achieved: true }));
  for (let n = 0; n < 2; n++) recurring = take(store.setCompleted({ id: recurring.id, expectedRevision: recurring.revision, completed: true }));
  assert.equal(recurring.status, 'open'); assert.equal(recurring.recurrence!.completedCount, 2);
  assert.deepEqual(take(milestones.overview(id(1))), { projectId: id(1),
    tasks: { open: 2, completed: 0, total: 2 }, milestones: { open: 1, achieved: 1, total: 2 } });
  parent = take(store.setCompleted({ id: parent.id, expectedRevision: parent.revision, completed: true }));
  take(store.setCompleted({ id: recurring.id, expectedRevision: recurring.revision, completed: true }));
  take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  assert.deepEqual(take(store.getProjectOverview({ id: id(1) })), { projectId: id(1),
    tasks: { open: 0, completed: 2, total: 2 }, milestones: { open: 1, achieved: 1, total: 2 } });
  assert.equal(error(milestones.overview(id(99))).code, 'PROJECT_NOT_FOUND');
  assert.equal(error(store.getProjectOverview({ id: 'bad' })).code, 'VALIDATION_ERROR');
});
