import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { createTasksClient } from '../src/client/tasks-client';
import { TaskCore } from '../src/main/task-core';
import { taskSchema } from '../src/contracts/tasks';
import type { Task, TaskChangedEvent, TasksClient } from '../src/contracts/tasks';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '50000000-0000-4000-8000-' + String(n).padStart(12, '0');
const firstTime = '2026-10-19T03:00:00.000Z';
const secondTime = '2026-10-19T04:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error.code; };
function directory(t: TestContext) { const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-subtasks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
function sqlite(t: TestContext, now = () => firstTime) {
  const filename = path.join(directory(t), 'workspace.sqlite');
  const listeners = new Set<(event: TaskChangedEvent) => void>();
  const store = new TaskStore({ databasePath: filename, now, onChanged: (event) => { for (const fn of listeners) fn(event); } });
  t.after(() => store.close());
  const client: TasksClient = createTasksClient({ invoke: async (op, input) => {
    switch (op) {
      case 'create': return store.create(input); case 'get': return store.get(input); case 'list': return store.list(input);
      case 'update': return store.update(input); case 'setCompleted': return store.setCompleted(input);
      case 'setProject': return store.setProject(input); case 'setListMembership': return store.setListMembership(input);
      case 'setRecurrence': return store.setRecurrence(input); case 'undoRecurrenceCompletion': return store.undoRecurrenceCompletion(input);
      case 'createSubtask': return store.createSubtask(input); case 'updateSubtask': return store.updateSubtask(input);
      case 'setSubtaskCompleted': return store.setSubtaskCompleted(input); case 'deleteSubtask': return store.deleteSubtask(input);
      case 'reorderSubtasks': return store.reorderSubtasks(input);
    }
  }, onChanged: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } });
  return { client, store, filename };
}
async function seed(client: TasksClient, count = 2) {
  let task = take(await client.create({ id: id(1), title: '父任务', planned: { kind: 'date', date: '2026-10-21' } }));
  for (let n = 0; n < count; n++) task = take(await client.createSubtask({ id: task.id, expectedRevision: task.revision,
    subtaskId: id(10 + n), title: '步骤 ' + n }));
  return task;
}
for (const engine of ['Mock', 'SQLite'] as const) {
  const make = (t: TestContext, now = () => firstTime) => engine === 'Mock' ? createMockWorkspaceClient({ now }).tasks : sqlite(t, now).client;
  test(engine + ': child completion and reopening update the parent atomically; adding a child reopens a manually completed parent', async (t) => {
    let time = firstTime; const c = make(t, () => time); let task = await seed(c);
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    assert.equal(task.status, 'open'); assert.equal(task.subtasks[0]!.completedAt, firstTime);
    time = secondTime;
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(11), completed: true }));
    assert.equal(task.status, 'completed'); assert.equal(task.completedAt, secondTime);
    assert.equal(task.subtasks[0]!.completedAt, firstTime);
    assert.deepEqual(take(await c.list({ status: 'completed' })).items, [task]);
    assert.equal(take(await c.list()).items.length, 0);
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: false }));
    assert.equal(task.status, 'open'); assert.equal(task.completedAt, null); assert.equal(task.subtasks[1]!.status, 'completed');
    task = take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    task = take(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(12), title: '新增' }));
    assert.equal(task.status, 'open'); assert.deepEqual(task.subtasks.map((x) => x.status), ['completed', 'completed', 'open']);
    assert.deepEqual(task.planned, { kind: 'date', date: '2026-10-21' });
    assert.deepEqual(take(await c.get({ id: task.id })), task);
  });
  test(engine + ': parent completion finishes remaining children, preserves earlier completion times, and parent undo resets every child', async (t) => {
    let time = firstTime; const c = make(t, () => time); let task = await seed(c);
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    const alreadyDone = task.subtasks[0]!; time = secondTime;
    task = take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    assert.deepEqual(task.subtasks[0], alreadyDone); assert.equal(task.subtasks[1]!.completedAt, secondTime);
    assert.equal(task.completedAt, secondTime);
    assert.deepEqual(take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })), task);
    task = take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false }));
    assert.equal(task.completedAt, null); assert.ok(task.subtasks.every((x) => x.status === 'open' && x.completedAt === null));
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    assert.deepEqual(take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false })), task,
      'already-open parent is a no-op and does not erase partially completed steps');
  });
  test(engine + ': deletion auto-completes remaining done children and preserves either parent state when the final child is removed', async (t) => {
    const c = make(t); let task = await seed(c);
    task = take(await c.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: true }));
    task = take(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(11) }));
    assert.equal(task.status, 'completed'); const completedAt = task.completedAt;
    task = take(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10) }));
    assert.equal(task.status, 'completed'); assert.equal(task.completedAt, completedAt); assert.deepEqual(task.subtasks, []);
    task = take(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(12), title: '重新拆分' }));
    assert.equal(task.status, 'open');
    task = take(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(12) }));
    assert.equal(task.status, 'open'); assert.deepEqual(task.subtasks, []);
    assert.equal(code(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(12) })), 'SUBTASK_NOT_FOUND');
  });
  test(engine + ': full-list ordering retains IDs and timestamps; wrong-parent, incomplete and duplicate orders are rejected', async (t) => {
    let time = firstTime; const c = make(t, () => time); let task = await seed(c, 3); time = secondTime;
    task = take(await c.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), title: '  修改标题  ' }));
    assert.equal(task.subtasks[0]!.title, '修改标题'); const children = task.subtasks;
    task = take(await c.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [id(12), id(10), id(11)] }));
    assert.deepEqual(task.subtasks, [children[2], children[0], children[1]]);
    for (const subtaskIds of [[id(10)], [id(10), id(11), id(99)], [id(10), id(10), id(11)]])
      assert.equal(code(await c.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds })), 'VALIDATION_ERROR');
    const other = take(await c.create({ id: id(2), title: '另一个父任务' }));
    assert.equal(code(await c.createSubtask({ id: other.id, expectedRevision: 1, subtaskId: id(10), title: '重复 ID' })), 'SUBTASK_ALREADY_EXISTS');
    assert.equal(code(await c.setSubtaskCompleted({ id: other.id, expectedRevision: 1, subtaskId: id(10), completed: true })), 'SUBTASK_NOT_FOUND');
    assert.equal(code(await c.createSubtask({ id: id(10), expectedRevision: 1, subtaskId: id(20), title: '第二层' })), 'NOT_FOUND');
    assert.deepEqual(take(await c.get({ id: task.id })), task);
  });
  test(engine + ': parent revision conflicts guard child edits and ordering; no-ops, failures and unsubscribe emit no notifications', async (t) => {
    const c = make(t); let task = await seed(c); const events: TaskChangedEvent[] = [];
    const off = c.subscribe((event) => events.push(event));
    const results = await Promise.all([
      c.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), title: '窗口 A' }),
      c.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [id(11), id(10)] }),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1); assert.equal(results.filter((r) => !r.ok && r.error.code === 'CONFLICT').length, 1);
    task = take(await c.get({ id: task.id })); assert.equal(events.length, 1); assert.equal(events[0]!.reason, 'subtasks');
    assert.equal(events[0]!.revision, task.revision);
    assert.deepEqual(take(await c.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), title: task.subtasks[0]!.title })), task);
    assert.deepEqual(take(await c.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: task.subtasks.map((x) => x.id) })), task);
    assert.equal(code(await c.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(12), title: ' ' })), 'VALIDATION_ERROR');
    assert.equal(code(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision - 1, subtaskId: id(11) })), 'CONFLICT');
    assert.equal(events.length, 1); off();
    take(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    assert.equal(events.length, 1);
  });
}

test('child organization follows the parent through project moves, list deletion and archive visibility without rewriting child records', async (t) => {
  const { client: c, store } = sqlite(t); let task = await seed(c);
  take(store.createProject({ id: id(100), name: '项目' }));
  take(store.createList({ id: id(101), name: '清单', projectId: id(100) }));
  const children = task.subtasks;
  task = take(await c.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(101), member: true }));
  assert.deepEqual(task.subtasks, children);
  take(store.setProjectArchived({ id: id(100), expectedRevision: 1, archived: true }));
  assert.equal(take(await c.list()).items.length, 0);
  task = take(await c.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), title: '归档后仍可编辑' }));
  assert.equal(take(await c.list({ includeArchived: true })).items.length, 1);
  take(store.deleteList({ id: id(101), expectedRevision: 2 }));
  const saved = take(await c.get({ id: task.id })); assert.deepEqual(saved.subtasks, task.subtasks); assert.deepEqual(saved.listIds, []);
});

test('schema 2 upgrades preserve every task/project/list value; failed schema 3 upgrade rolls back all new DDL and history', (t) => {
  const filename = path.join(directory(t), 'v2.sqlite'); const db = new Database(filename); db.pragma('foreign_keys = ON');
  migrateTaskDatabase(db, taskMigrations.slice(0, 2));
  db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id(100), '旧项目', firstTime, firstTime);
  db.prepare('INSERT INTO task_lists (id, name, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id(101), '旧清单', id(100), firstTime, firstTime);
  db.prepare('INSERT INTO tasks (id, title, project_id, completed_at, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id(1), '旧任务', id(100), firstTime, firstTime, firstTime, 9);
  db.prepare('INSERT INTO task_list_items VALUES (?, ?)').run(id(1), id(101));
  const tables = ['tasks', 'projects', 'task_lists', 'task_list_items', 'schema_migrations'];
  const before = tables.map((table) => db.prepare('SELECT * FROM ' + table).all());
  assert.throws(() => migrateTaskDatabase(db, [...taskMigrations.slice(0, 2), taskMigrations[2]! + '\nINSERT INTO missing_table VALUES (1);']));
  assert.equal(db.pragma('user_version', { simple: true }), 2);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'subtasks'").get(), undefined);
  assert.deepEqual(tables.map((table) => db.prepare('SELECT * FROM ' + table).all()), before);
  db.close(); const store = new TaskStore({ databasePath: filename }); t.after(() => store.close());
  const task = take(store.get({ id: id(1) })); assert.equal(task.revision, 9); assert.equal(task.completedAt, firstTime);
  assert.deepEqual(task.subtasks, []); assert.deepEqual(task.listIds, [id(101)]);
  const inspect = new Database(filename); t.after(() => inspect.close());
  assert.equal(store.schemaVersion, taskMigrations.length);
  // Schema 14 adds tasks.source_json; schemas 16 and 18 add projects.directory and projects.links_json.
  for (let n = 0; n < 4; n++) assert.deepEqual(inspect.prepare('SELECT * FROM ' + tables[n]!).all(),
    n === 0
      ? before[n]!.map((row) => ({ ...(row as object), source_json: null }))
      : n === 1
        ? before[n]!.map((row) => ({ ...(row as object), directory: null, links_json: '[]' }))
        : before[n]);
  assert.deepEqual(inspect.prepare('SELECT * FROM schema_migrations WHERE version <= 2').all(), before[4]);
});

test('database rejects grandchildren, invalid identity/title/order/time and child-parent reassignment', async (t) => {
  const { client, filename } = sqlite(t); await seed(client);
  take(await client.create({ id: id(2), title: '另一父任务' }));
  const db = new Database(filename); db.pragma('foreign_keys = ON'); t.after(() => db.close());
  const insert = db.prepare('INSERT INTO subtasks (id, task_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  assert.throws(() => insert.run(id(20), id(10), '第二层', 0, firstTime, firstTime), /FOREIGN KEY/);
  assert.throws(() => insert.run(id(20), id(1), '重复位置', 0, firstTime, firstTime), /UNIQUE/);
  for (const args of [[id(1), id(1), '相同身份', 2, firstTime, firstTime], ['bad-id', id(1), '标题', 2, firstTime, firstTime],
    [id(20), id(1), '', 2, firstTime, firstTime], [id(20), id(1), '标题', -1, firstTime, firstTime],
    [id(20), id(1), '标题', 2, 'not-a-date', firstTime]]) assert.throws(() => insert.run(...args), /CHECK/);
  assert.throws(() => db.prepare('UPDATE subtasks SET task_id = ? WHERE id = ?').run(id(2), id(10)), /IMMUTABLE/);
});

test('failures halfway through parent completion, child deletion and reorder restore every row and emit no event', async (t) => {
  const { client: c, filename } = sqlite(t); const task = await seed(c);
  const events: TaskChangedEvent[] = []; c.subscribe((e) => events.push(e));
  const db = new Database(filename); t.after(() => db.close());
  const before = db.prepare('SELECT * FROM subtasks ORDER BY position').all();
  db.exec("CREATE TRIGGER fail_child BEFORE UPDATE ON subtasks WHEN OLD.id = '" + id(11) + "' BEGIN SELECT RAISE(ABORT, 'injected child failure'); END;");
  assert.equal(code(await c.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true })), 'STORAGE_UNAVAILABLE');
  assert.equal(code(await c.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [id(11), id(10)] })), 'STORAGE_UNAVAILABLE');
  assert.equal(code(await c.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(10) })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(await c.get({ id: task.id })), task);
  assert.deepEqual(db.prepare('SELECT * FROM subtasks ORDER BY position').all(), before); assert.deepEqual(events, []);
});

test('revision overflow rolls back parent-child mutation in SQLite and Mock', async (t) => {
  const { client, filename } = sqlite(t); const task = await seed(client);
  const db = new Database(filename); db.prepare('UPDATE tasks SET revision = ?').run(Number.MAX_SAFE_INTEGER); db.close();
  const maximum = { ...task, revision: Number.MAX_SAFE_INTEGER };
  const mock = createMockWorkspaceClient({ initialTasks: [maximum] }).tasks;
  for (const c of [client, mock]) {
    assert.equal(code(await c.setCompleted({ id: task.id, expectedRevision: maximum.revision, completed: true })), 'STORAGE_UNAVAILABLE');
    assert.deepEqual(take(await c.get({ id: task.id })), maximum);
  }
});

function worker(filename: string, fault = false) {
  const listeners = new Set<(event: unknown) => void>();
  const core = new TaskCore({ databasePath: filename, workerPath: path.join(__dirname, fault ? 'fault-worker.cjs' : 'tasks-worker.cjs'),
    requestTimeoutMs: fault ? 50 : 10_000, onChanged: (event) => { for (const fn of listeners) fn(event); } });
  const client = createTasksClient({ invoke: (op, input) => core.request(op, input),
    onChanged: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } });
  return { core, client };
}

test('real Worker keeps ordered children and parent completion across restart and rejects concurrent stale commands', async (t) => {
  const filename = path.join(directory(t), 'restart.sqlite'); const first = worker(filename); t.after(() => first.core.close());
  let task = await seed(first.client);
  task = take(await first.client.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [id(11), id(10)] }));
  task = take(await first.client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  assert.equal(await first.core.close(), true);
  const next = worker(filename); t.after(() => next.core.close());
  assert.deepEqual(take(await next.client.get({ id: task.id })), task);
  const results = await Promise.all([
    next.client.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: id(10), completed: false }),
    next.client.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(11) }),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1); assert.equal(results.filter((r) => !r.ok && r.error.code === 'CONFLICT').length, 1);
  const saved = take(await next.client.get({ id: task.id })); assert.equal(saved.status, 'open'); assert.equal(saved.subtasks.length, 2);
});
for (const mode of ['timeout', 'crash', 'malformed']) test('child ' + mode + ': lost replies are unknown and original parent/child IDs recover the committed mutation', async (t) => {
  const filename = path.join(directory(t), mode + '.sqlite');
  const store = new TaskStore({ databasePath: filename }); take(store.create({ id: id(1), title: '父任务' })); store.close();
  const connection = worker(filename, true);
  const result = await connection.client.createSubtask({ id: id(1), expectedRevision: 1, subtaskId: id(10), title: '已保存' });
  assert.equal(code(result), 'OUTCOME_UNKNOWN'); await connection.core.close();
  const reopened = new TaskStore({ databasePath: filename }); t.after(() => reopened.close());
  const saved = take(reopened.get({ id: id(1) })); assert.equal(saved.revision, 2); assert.equal(saved.subtasks[0]!.id, id(10));
});

test('subtask runtime inputs reject unsupported fields; output validation rejects inconsistent completion, duplicate children and missing child payloads', async () => {
  const mock = createMockWorkspaceClient().tasks; const task = await seed(mock); let invoked = 0;
  const transport = createTasksClient({ invoke: async () => { invoked++; return { ok: true, value: task }; }, onChanged: () => () => {} });
  const base = { id: task.id, expectedRevision: task.revision, subtaskId: id(20), title: '步骤' };
  for (const extra of [{ due: null }, { projectId: id(100) }, { listIds: [] }, { subtasks: [] }, { notes: '不支持' }])
    assert.equal(code(await transport.createSubtask({ ...base, ...extra } as never)), 'VALIDATION_ERROR');
  assert.equal(code(await transport.createSubtask({ ...base, subtaskId: task.id })), 'VALIDATION_ERROR');
  assert.equal(code(await transport.createSubtask({ ...base, title: '😀'.repeat(501) })), 'VALIDATION_ERROR');
  assert.equal(invoked, 0);
  assert.equal(taskSchema.safeParse({ ...task, status: 'completed', completedAt: firstTime }).success, false);
  assert.equal(taskSchema.safeParse({ ...task, subtasks: [task.subtasks[0], task.subtasks[0]] }).success, false);
  const bad = createTasksClient({ invoke: async () => ({ ok: true, value: { ...task, subtasks: undefined } }), onChanged: () => () => {} });
  assert.equal(code(await bad.createSubtask(base)), 'OUTCOME_UNKNOWN'); assert.equal(code(await bad.get({ id: task.id })), 'CORE_UNAVAILABLE');
  const a = take(await mock.get({ id: task.id })); a.subtasks[0]!.title = '外部修改';
  assert.deepEqual(take(await mock.get({ id: task.id })), task);
});
