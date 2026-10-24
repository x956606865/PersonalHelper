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
import type { WorkspaceClient } from '../src/mocks/workspace';
import { createTasksClient } from '../src/client/tasks-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { TaskCore } from '../src/main/task-core';
import type { Result } from '../src/contracts/result';
import type { TaskChangedEvent } from '../src/contracts/tasks';
import type { OrganizationEvent } from '../src/contracts/organization-wire';

const id = (n: number) => '40000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-10-19T03:00:00.000Z';
const take = <T>(r: Result<T>): T => { if (!r.ok) assert.fail(JSON.stringify(r.error)); return r.value; };
const code = (r: Result<unknown>): string => { if (r.ok) assert.fail('Expected rejection'); return r.error.code; };
const directory = (t: TestContext) => { const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-organization-'));
  t.after(() => rmSync(dir, { force: true, recursive: true })); return dir; };
function sqliteClient(t: TestContext) {
  const filename = path.join(directory(t), 'workspace.sqlite');
  const taskListeners = new Set<(event: TaskChangedEvent) => void>();
  const organizationListeners = new Set<(event: OrganizationEvent) => void>();
  const store = new TaskStore({ databasePath: filename, now: () => now,
    onChanged: (event) => { for (const listener of taskListeners) listener(event); },
    onOrganizationChanged: (event) => { for (const listener of organizationListeners) listener(event); } });
  t.after(() => store.close());
  const client: Pick<WorkspaceClient, 'tasks' | 'projects' | 'taskLists'> = {
    tasks: { create: async (x) => store.create(x), get: async (x) => store.get(x), list: async (x) => store.list(x),
      update: async (x) => store.update(x), setCompleted: async (x) => store.setCompleted(x),
      setProject: async (x) => store.setProject(x), setListMembership: async (x) => store.setListMembership(x),
      setRecurrence: async (x) => store.setRecurrence(x), undoRecurrenceCompletion: async (x) => store.undoRecurrenceCompletion(x),
      createSubtask: async (x) => store.createSubtask(x), updateSubtask: async (x) => store.updateSubtask(x),
      setSubtaskCompleted: async (x) => store.setSubtaskCompleted(x), deleteSubtask: async (x) => store.deleteSubtask(x),
      reorderSubtasks: async (x) => store.reorderSubtasks(x),
      subscribe: (fn) => { taskListeners.add(fn); return () => { taskListeners.delete(fn); }; } },
    projects: { getOverview: async (x) => store.getProjectOverview(x), create: async (x) => store.createProject(x), get: async (x) => store.getProject(x), list: async (x) => store.listProjects(x),
      update: async (x) => store.updateProject(x), setArchived: async (x) => store.setProjectArchived(x),
      getLinks: async (x) => store.readProjectLinks(x), setLinks: async (x) => store.storeProjectLinks(x),
      subscribe: (fn) => { const wrapped = (e: OrganizationEvent) => { if (e.type === 'project.changed') fn(e); };
        organizationListeners.add(wrapped); return () => { organizationListeners.delete(wrapped); }; } },
    taskLists: { create: async (x) => store.createList(x), get: async (x) => store.getList(x), list: async (x) => store.listLists(x),
      update: async (x) => store.updateList(x), delete: async (x) => store.deleteList(x),
      subscribe: (fn) => { const wrapped = (e: OrganizationEvent) => { if (e.type === 'task-list.changed') fn(e); };
        organizationListeners.add(wrapped); return () => { organizationListeners.delete(wrapped); }; } },
  };
  return { client, filename, store };
}
async function seed(c: Pick<WorkspaceClient, 'tasks' | 'projects' | 'taskLists'>) {
  take(await c.projects.create({ id: id(1), name: ' 项目 A ' }));
  take(await c.projects.create({ id: id(2), name: '项目 B', category: 'software' }));
  take(await c.taskLists.create({ id: id(11), name: '全局' }));
  take(await c.taskLists.create({ id: id(12), name: 'A 清单', projectId: id(1) }));
  take(await c.taskLists.create({ id: id(13), name: 'B 清单', projectId: id(2) }));
}
for (const engine of ['Mock', 'SQLite'] as const) {
  const make = (t: TestContext) => engine === 'Mock' ? createMockWorkspaceClient({ now: () => now }) : sqliteClient(t).client;
  test(engine + ': dates preserve Inbox; project/list changes are atomic and keep global memberships', async (t) => {
    const c = make(t); await seed(c);
    let task = take(await c.tasks.create({ id: id(21), title: '有日期任务', planned: { kind: 'date', date: '2026-10-21' } }));
    assert.equal(take(await c.tasks.list({ view: { kind: 'inbox', projectId: null } })).items.length, 1);
    task = take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(1) }));
    assert.equal(take(await c.tasks.list({ view: { kind: 'inbox', projectId: null } })).items.length, 0);
    assert.equal(take(await c.tasks.list({ view: { kind: 'inbox', projectId: id(1) } })).items.length, 1);
    for (const listId of [id(12), id(11)]) task = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId, member: true }));
    assert.equal(take(await c.tasks.list({ view: { kind: 'inbox', projectId: id(1) } })).items.length, 0);
    task = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(13), member: true }));
    assert.equal(task.projectId, id(2)); assert.deepEqual(task.listIds, [id(11), id(13)]);
    assert.equal(take(await c.tasks.list({ view: { kind: 'list', listId: id(12) } })).items.length, 0);
    assert.equal(take(await c.tasks.list({ view: { kind: 'list', listId: id(13) } })).items[0]!.id, task.id);
    const unchanged = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(13), member: true }));
    assert.deepEqual(unchanged, task);
    assert.equal(code(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision - 1, projectId: id(2) })), 'CONFLICT');
    task = take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: null }));
    assert.deepEqual(task.listIds, [id(11)]); assert.equal(task.projectId, null);
    task = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(11), member: false }));
    assert.equal(take(await c.tasks.list({ view: { kind: 'inbox', projectId: null } })).items[0]!.id, task.id);
    assert.deepEqual(task.planned, { kind: 'date', date: '2026-10-21' }); assert.equal(task.status, 'open');
  });
  test(engine + ': creation resolves project lists, rejects contradictory ownership and preserves all-or-nothing state', async (t) => {
    const c = make(t); await seed(c);
    const task = take(await c.tasks.create({ id: id(21), title: '直接在清单创建', listIds: [id(12), id(11)] }));
    assert.equal(task.projectId, id(1)); assert.deepEqual(task.listIds, [id(11), id(12)]);
    assert.equal(code(await c.tasks.create({ id: id(22), title: '不同项目清单', listIds: [id(12), id(13)] })), 'VALIDATION_ERROR');
    assert.equal(code(await c.tasks.create({ id: id(22), title: '显式项目冲突', projectId: id(2), listIds: [id(12)] })), 'VALIDATION_ERROR');
    assert.equal(code(await c.tasks.create({ id: id(22), title: '不存在清单', listIds: [id(99)] })), 'LIST_NOT_FOUND');
    assert.equal(code(await c.tasks.create({ id: id(22), title: '不存在项目', projectId: id(99) })), 'PROJECT_NOT_FOUND');
    assert.equal(code(await c.tasks.create({ id: id(22), title: '重复清单', listIds: [id(11), id(11)] })), 'VALIDATION_ERROR');
    assert.equal(take(await c.tasks.list()).items.length, 1);
    assert.equal(take(await c.taskLists.get({ id: id(11) })).revision, 2);
  });
  test(engine + ': deleting a nonempty list preserves tasks and other lists; stale list revisions cannot delete changed membership', async (t) => {
    const c = make(t); await seed(c);
    const first = take(await c.tasks.create({ id: id(21), title: '保留另一个清单', listIds: [id(11), id(12)] }));
    let second = take(await c.tasks.create({ id: id(22), title: '完成后回 Inbox', listIds: [id(11)], projectId: id(2) }));
    second = take(await c.tasks.setCompleted({ id: second.id, expectedRevision: second.revision, completed: true }));
    assert.equal(code(await c.taskLists.delete({ id: id(11), expectedRevision: 1 })), 'LIST_CONFLICT');
    const before = take(await c.taskLists.get({ id: id(11) }));
    assert.deepEqual(take(await c.taskLists.delete({ id: before.id, expectedRevision: before.revision })), { id: id(11), affectedTaskCount: 2 });
    const savedFirst = take(await c.tasks.get({ id: first.id })); const savedSecond = take(await c.tasks.get({ id: second.id }));
    assert.deepEqual(savedFirst.listIds, [id(12)]); assert.equal(savedFirst.revision, first.revision + 1);
    assert.deepEqual(savedSecond.listIds, []); assert.equal(savedSecond.completedAt, second.completedAt);
    assert.equal(savedSecond.status, 'completed'); assert.equal(savedSecond.projectId, id(2));
    assert.equal(take(await c.tasks.list({ status: 'completed', view: { kind: 'inbox', projectId: id(2) } })).items[0]!.id, second.id);
    assert.equal(code(await c.taskLists.get({ id: id(11) })), 'LIST_NOT_FOUND');
    assert.equal(code(await c.taskLists.delete({ id: id(11), expectedRevision: before.revision })), 'LIST_NOT_FOUND');
  });
  test(engine + ': archive changes query visibility without editing task data and allows editing/completing/relocating archived tasks', async (t) => {
    const c = make(t); await seed(c);
    const original = take(await c.tasks.create({ id: id(21), title: '归档前', listIds: [id(11)], projectId: id(1),
      due: { kind: 'date', date: '2026-10-19' } }));
    const archived = take(await c.projects.setArchived({ id: id(1), expectedRevision: 1, archived: true }));
    assert.deepEqual(take(await c.tasks.get({ id: original.id })), original);
    assert.equal(take(await c.tasks.list()).items.length, 0);
    assert.equal(take(await c.tasks.list({ view: { kind: 'list', listId: id(11) } })).items.length, 0);
    assert.equal(take(await c.tasks.list({ includeArchived: true, view: { kind: 'project', projectId: id(1) } })).items.length, 1);
    let task = take(await c.tasks.update({ id: original.id, expectedRevision: original.revision, changes: { title: '归档后编辑' } }));
    task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false }));
    task = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(12), member: true }));
    const noOp = take(await c.projects.setArchived({ id: id(1), expectedRevision: archived.revision, archived: true }));
    assert.deepEqual(noOp, archived);
    take(await c.projects.setArchived({ id: id(1), expectedRevision: archived.revision, archived: false }));
    assert.equal(take(await c.tasks.list()).items[0]!.id, task.id);
    assert.deepEqual(task.due, original.due); assert.equal(task.createdAt, original.createdAt);
    assert.equal(take(await c.projects.get({ id: id(1) })).status, 'active');
  });
  test(engine + ': project/list lifecycle validates fields, default category, unique IDs, revision guards and bound pagination', async (t) => {
    const c = make(t); await seed(c);
    assert.equal(take(await c.projects.get({ id: id(1) })).category, 'other');
    assert.equal(take(await c.projects.get({ id: id(1) })).name, '项目 A');
    assert.equal(code(await c.projects.create({ id: id(1), name: '重复' })), 'PROJECT_ALREADY_EXISTS');
    assert.equal(code(await c.taskLists.create({ id: id(11), name: '重复' })), 'LIST_ALREADY_EXISTS');
    assert.equal(code(await c.projects.create({ id: id(3), name: ' ', category: 'other' })), 'VALIDATION_ERROR');
    assert.equal(code(await c.projects.create({ id: id(3), name: '自定义分类', category: 'invalid' } as never)), 'VALIDATION_ERROR');
    assert.equal(code(await c.taskLists.create({ id: id(14), name: '无效项目', projectId: id(99) })), 'PROJECT_NOT_FOUND');
    const renamed = take(await c.projects.update({ id: id(1), expectedRevision: 1, changes: { name: '新名称', category: 'study' } }));
    assert.equal(renamed.revision, 2);
    assert.equal(code(await c.projects.update({ id: id(1), expectedRevision: 1, changes: { name: '过期' } })), 'PROJECT_CONFLICT');
    assert.equal(take(await c.projects.update({ id: id(1), expectedRevision: 2, changes: { name: '新名称' } })).revision, 2);
    take(await c.taskLists.update({ id: id(11), expectedRevision: 1, name: '全局新名称' }));
    assert.equal(code(await c.taskLists.update({ id: id(11), expectedRevision: 1, name: '过期' })), 'LIST_CONFLICT');
    assert.equal(code(await c.taskLists.update({ id: id(11), expectedRevision: 2, name: '改范围', projectId: id(2) } as never)), 'VALIDATION_ERROR');
    const page = take(await c.projects.list({ limit: 1 }));
    assert.equal(take(await c.projects.list({ cursor: page.nextCursor })).items.length, 1);
    assert.equal(code(await c.projects.list({ category: 'study', cursor: page.nextCursor })), 'VALIDATION_ERROR');
    take(await c.taskLists.create({ id: id(14), name: '第二个全局' }));
    const listPage = take(await c.taskLists.list({ limit: 1 }));
    assert.equal(code(await c.taskLists.list({ projectId: id(1), cursor: listPage.nextCursor })), 'VALIDATION_ERROR');
    for (let n = 21; n <= 23; n++) take(await c.tasks.create({ id: id(n), title: '分页', projectId: id(1) }));
    const tasks = take(await c.tasks.list({ view: { kind: 'project', projectId: id(1) }, limit: 1 }));
    assert.equal(code(await c.tasks.list({ cursor: tasks.nextCursor })), 'VALIDATION_ERROR');
    assert.equal(code(await c.tasks.list({ view: { kind: 'project', projectId: id(1) }, includeArchived: true, cursor: tasks.nextCursor })), 'VALIDATION_ERROR');
    const more = take(await c.tasks.list({ view: { kind: 'project', projectId: id(1) }, cursor: tasks.nextCursor }));
    assert.deepEqual(more.items.map((task) => task.id), [id(22), id(21)]);
  });
  test(engine + ': project links save as one ordered list under the project revision and reject unsafe URLs', async (t) => {
    const c = make(t); await seed(c);
    assert.deepEqual(take(await c.projects.getLinks({ id: id(1) })), { projectId: id(1), items: [] });
    const items = [{ id: id(31), kind: 'link' as const, name: 'Jira', url: 'https://example.atlassian.net/browse/RP' },
      { id: id(32), kind: 'text' as const, name: '工单前缀', value: 'RP-' }];
    const saved = take(await c.projects.setLinks({ id: id(1), expectedRevision: 1, items }));
    assert.equal(saved.revision, 2);
    assert.deepEqual(take(await c.projects.getLinks({ id: id(1) })).items, items);
    assert.equal(take(await c.projects.setLinks({ id: id(1), expectedRevision: 2, items })).revision, 2);
    assert.equal(code(await c.projects.setLinks({ id: id(1), expectedRevision: 1, items: [] })), 'PROJECT_CONFLICT');
    assert.equal(code(await c.projects.setLinks({ id: id(1), expectedRevision: 2,
      items: [{ id: id(33), kind: 'link', name: 'x', url: 'javascript:alert(1)' }] })), 'VALIDATION_ERROR');
    assert.deepEqual(take(await c.projects.getLinks({ id: id(1) })).items, items);
  });
  test(engine + ': no-op operations emit no events, inputs/results are detached and unsubscribing is effective', async (t) => {
    const c = make(t); await seed(c);
    const events: (TaskChangedEvent | OrganizationEvent)[] = [];
    const off = [c.tasks.subscribe((e) => events.push(e)), c.projects.subscribe((e) => events.push(e)), c.taskLists.subscribe((e) => events.push(e))];
    const input = { id: id(21), title: '开始', listIds: [id(11)] };
    const pending = c.tasks.create(input); input.listIds.push(id(12));
    let task = take(await pending); assert.deepEqual(task.listIds, [id(11)]);
    task.listIds.push(id(13)); task = take(await c.tasks.get({ id: task.id })); assert.deepEqual(task.listIds, [id(11)]);
    const before = events.length;
    take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(11), member: true }));
    take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: null }));
    take(await c.projects.setArchived({ id: id(1), expectedRevision: 1, archived: false }));
    take(await c.taskLists.update({ id: id(11), expectedRevision: 2, name: '全局' }));
    assert.equal(events.length, before);
    for (const cancel of off) cancel();
    take(await c.projects.update({ id: id(1), expectedRevision: 1, changes: { name: '取消订阅后' } }));
    take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(2) }));
    assert.equal(events.length, before);
  });
}

test('version 1 upgrade preserves every original column and revision and initializes derived Inbox without rewriting migration 1', (t) => {
  const filename = path.join(directory(t), 'v1.sqlite'); const db = new Database(filename);
  migrateTaskDatabase(db, [taskMigrations[0]!]);
  db.prepare('INSERT INTO tasks (id, title, planned_kind, planned_date, completed_at, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id(21), '旧任务', 'date', '2026-10-21', now, now, now, 7);
  const old = db.prepare('SELECT * FROM tasks').get() as Record<string, unknown>;
  const oldChecksum = db.prepare('SELECT checksum FROM schema_migrations WHERE version = 1').get();
  db.close();
  const store = new TaskStore({ databasePath: filename }); t.after(() => store.close());
  const inspect = new Database(filename); t.after(() => inspect.close());
  const upgraded = inspect.prepare('SELECT * FROM tasks').get() as Record<string, unknown>;
  assert.deepEqual(Object.fromEntries(Object.keys(old).map((key) => [key, upgraded[key]])), old);
  assert.equal(upgraded.project_id, null); assert.equal(store.schemaVersion, taskMigrations.length);
  assert.deepEqual(inspect.prepare('SELECT checksum FROM schema_migrations WHERE version = 1').get(), oldChecksum);
  const result = take(store.list({ status: 'completed', view: { kind: 'inbox', projectId: null } }));
  assert.equal(result.items[0]!.revision, 7); assert.deepEqual(result.items[0]!.listIds, []);
});

test('version 1 failure during migration 2 rolls back added tables, column, data, checksum history and version', (t) => {
  const db = new Database(path.join(directory(t), 'migration-failure.sqlite')); t.after(() => db.close());
  migrateTaskDatabase(db, [taskMigrations[0]!]);
  db.prepare('INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id(21), '升级失败仍保留', now, now);
  assert.throws(() => migrateTaskDatabase(db, [taskMigrations[0]!, taskMigrations[1]! + '\nINSERT INTO absent_table VALUES (1);']));
  assert.equal(db.pragma('user_version', { simple: true }), 1);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'projects'").get(), undefined);
  assert.equal((db.pragma('table_info(tasks)') as { name: string }[]).some((column) => column.name === 'project_id'), false);
  assert.equal((db.prepare('SELECT title FROM tasks').get() as { title: string }).title, '升级失败仍保留');
  assert.equal((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n, 1);
});

test('database foreign keys and triggers reject cross-project membership, duplicates, scope changes and dangling references', async (t) => {
  const { client: c, filename } = sqliteClient(t); await seed(c);
  take(await c.tasks.create({ id: id(21), title: '约束', listIds: [id(12)] }));
  const db = new Database(filename); db.pragma('foreign_keys = ON'); t.after(() => db.close());
  assert.throws(() => db.prepare('INSERT INTO task_list_items VALUES (?, ?)').run(id(21), id(13)), /MISMATCH/);
  assert.throws(() => db.prepare('INSERT INTO task_list_items VALUES (?, ?)').run(id(21), id(12)), /UNIQUE/);
  assert.throws(() => db.prepare('INSERT INTO task_list_items VALUES (?, ?)').run(id(21), id(99)), /FOREIGN KEY/);
  assert.throws(() => db.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(id(2), id(21)), /MISMATCH/);
  assert.throws(() => db.prepare('UPDATE task_lists SET project_id = ? WHERE id = ?').run(id(2), id(12)), /IMMUTABLE/);
  assert.throws(() => db.prepare('UPDATE task_list_items SET list_id = ? WHERE task_id = ?').run(id(13), id(21)), /MISMATCH/);
  assert.throws(() => db.prepare('DELETE FROM projects WHERE id = ?').run(id(1)), /FOREIGN KEY/);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('failed cross-project add and failed list deletion roll back every row/revision and emit no changes', async (t) => {
  const { client: c, filename } = sqliteClient(t); await seed(c);
  const task = take(await c.tasks.create({ id: id(21), title: '回滚任务', listIds: [id(11), id(12)] }));
  const events: (TaskChangedEvent | OrganizationEvent)[] = [];
  c.tasks.subscribe((e) => events.push(e)); c.taskLists.subscribe((e) => events.push(e));
  const db = new Database(filename); t.after(() => db.close());
  const beforeLists = take(await c.taskLists.list({ projectId: id(1) }));
  db.exec("CREATE TRIGGER fail_membership BEFORE INSERT ON task_list_items BEGIN SELECT RAISE(ABORT, 'injected membership failure'); END;");
  assert.equal(code(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(13), member: true })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(await c.tasks.get({ id: task.id })), task);
  assert.deepEqual(take(await c.taskLists.list({ projectId: id(1) })), beforeLists);
  db.exec('DROP TRIGGER fail_membership');
  db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON task_lists BEGIN SELECT RAISE(ABORT, 'injected list deletion failure'); END;");
  const global = take(await c.taskLists.get({ id: id(11) }));
  assert.equal(code(await c.taskLists.delete({ id: global.id, expectedRevision: global.revision })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(await c.tasks.get({ id: task.id })), task);
  assert.deepEqual(take(await c.taskLists.get({ id: id(11) })), global);
  assert.equal(events.length, 0);
});

test('real Worker organization clients share revisions, events, archive filters and durable relationships across restart', async (t) => {
  const databasePath = path.join(directory(t), 'worker.sqlite');
  const connect = () => {
    const taskListeners = new Set<(e: unknown) => void>(); const orgListeners = new Set<(e: unknown) => void>();
    const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, 'tasks-worker.cjs'),
      onChanged: (e) => { for (const fn of taskListeners) fn(e); },
      onOrganizationChanged: (e) => { for (const fn of orgListeners) fn(e); } });
    const c: Pick<WorkspaceClient, 'tasks' | 'projects' | 'taskLists'> = { tasks: createTasksClient({ invoke: (op, input) => core.request(op, input),
      onChanged: (fn) => { taskListeners.add(fn); return () => { taskListeners.delete(fn); }; } }),
      ...createOrganizationClients({ invoke: (op, input) => core.request(op, input),
        onChanged: (fn) => { orgListeners.add(fn); return () => { orgListeners.delete(fn); }; } }) };
    return { core, c };
  };
  const first = connect(); const observed: OrganizationEvent[] = [];
  try {
    first.c.projects.subscribe((event) => observed.push(event)); first.c.taskLists.subscribe((event) => observed.push(event));
    await seed(first.c);
    const task = take(await first.c.tasks.create({ id: id(21), title: '跨 Worker', listIds: [id(12)] }));
    const raced = await Promise.all([id(11), id(13)].map((listId) => first.c.tasks.setListMembership({ id: task.id, expectedRevision: 1, listId, member: true })));
    assert.equal(raced.filter((result) => result.ok).length, 1); assert.equal(raced.filter((result) => !result.ok && result.error.code === 'CONFLICT').length, 1);
    const current = take(await first.c.tasks.get({ id: task.id }));
    take(await first.c.tasks.setListMembership({ id: task.id, expectedRevision: current.revision, listId: id(13), member: true }));
    take(await first.c.projects.setArchived({ id: id(2), expectedRevision: 1, archived: true }));
    assert.equal(take(await first.c.tasks.list()).items.length, 0);
    assert.ok(observed.some((event) => event.reason === 'membership')); assert.ok(observed.some((event) => event.reason === 'archived'));
  } finally { await first.core.close(); }
  const second = connect();
  try {
    const task = take(await second.c.tasks.get({ id: id(21) }));
    assert.equal(task.projectId, id(2)); assert.ok(task.listIds.includes(id(13)));
    assert.equal(take(await second.c.projects.get({ id: id(2) })).status, 'archived');
    assert.equal(take(await second.c.tasks.list({ includeArchived: true })).items.length, 1);
  } finally { await second.core.close(); }
});

test('organization transport validates inputs before invoking, validates output and distinguishes unknown writes from unavailable reads', async () => {
  let calls = 0;
  const { projects, taskLists } = createOrganizationClients({ invoke: async () => { calls++; return { ok: true, value: {} }; }, onChanged: () => () => {} });
  assert.equal(code(await projects.create({ id: id(1), name: ' ' })), 'VALIDATION_ERROR'); assert.equal(calls, 0);
  assert.equal(code(await projects.create({ id: id(1), name: '项目' })), 'OUTCOME_UNKNOWN');
  assert.equal(code(await projects.get({ id: id(1) })), 'CORE_UNAVAILABLE');
  assert.equal(code(await taskLists.delete({ id: id(11), expectedRevision: 1 })), 'OUTCOME_UNKNOWN');
  assert.equal(code(await taskLists.list()), 'CORE_UNAVAILABLE');
});

for (const mode of ['timeout', 'crash', 'malformed']) {
  test('organization ' + mode + ': committed project creation is recoverable by original ID after a lost reply', async (t) => {
    const databasePath = path.join(directory(t), mode + '.sqlite');
    const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, 'fault-worker.cjs'), requestTimeoutMs: 30, onChanged: () => {} });
    const clients = createOrganizationClients({ invoke: (op, input) => core.request(op, input), onChanged: () => () => {} });
    try {
      take(await core.info());
      const result = await clients.projects.create({ id: id(1), name: '已保存项目' });
      assert.equal(code(result), 'OUTCOME_UNKNOWN');
      if (!result.ok) assert.equal(result.error.writeOutcome, 'unknown');
    } finally { await core.close(); }
    const store = new TaskStore({ databasePath }); t.after(() => store.close());
    assert.equal(take(store.getProject({ id: id(1) })).name, '已保存项目');
    assert.equal(code(store.createProject({ id: id(1), name: '重试不会覆盖' })), 'PROJECT_ALREADY_EXISTS');
  });
}

test('a lost list-deletion response preserves tasks and is recoverable as LIST_NOT_FOUND without blind retries', async (t) => {
  const databasePath = path.join(directory(t), 'timeout.sqlite');
  const setup = new TaskStore({ databasePath, now: () => now });
  take(setup.createList({ id: id(11), name: '删除测试' }));
  take(setup.create({ id: id(21), title: '仍然存在', listIds: [id(11)] }));
  const list = take(setup.getList({ id: id(11) })); setup.close();
  const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, 'fault-worker.cjs'), requestTimeoutMs: 30, onChanged: () => {} });
  const { taskLists } = createOrganizationClients({ invoke: (op, input) => core.request(op, input), onChanged: () => () => {} });
  try { take(await core.info()); assert.equal(code(await taskLists.delete({ id: list.id, expectedRevision: list.revision })), 'OUTCOME_UNKNOWN'); }
  finally { await core.close(); }
  const store = new TaskStore({ databasePath }); t.after(() => store.close());
  assert.equal(code(store.getList({ id: list.id })), 'LIST_NOT_FOUND');
  const task = take(store.get({ id: id(21) }));
  assert.equal(task.title, '仍然存在'); assert.equal(task.revision, 2); assert.deepEqual(task.listIds, []);
});

test('SQLite and Mock reject revision overflow during multi-task deletion without partially changing other tasks', async (t) => {
  const { client: c, filename } = sqliteClient(t); await seed(c);
  const first = take(await c.tasks.create({ id: id(21), title: '正常版本', listIds: [id(11)] }));
  const second = take(await c.tasks.create({ id: id(22), title: '上限版本', listIds: [id(11)] }));
  const db = new Database(filename); t.after(() => db.close());
  db.prepare('UPDATE tasks SET revision = ? WHERE id = ?').run(Number.MAX_SAFE_INTEGER, second.id);
  const list = take(await c.taskLists.get({ id: id(11) }));
  const mock = createMockWorkspaceClient({ initialLists: [list], initialTasks: [first, { ...second, revision: Number.MAX_SAFE_INTEGER }], now: () => now });
  for (const client of [c, mock]) {
    const events: TaskChangedEvent[] = []; client.tasks.subscribe((event) => events.push(event));
    assert.equal(code(await client.taskLists.delete({ id: list.id, expectedRevision: list.revision })), 'STORAGE_UNAVAILABLE');
    assert.deepEqual(take(await client.tasks.get({ id: first.id })), first);
    assert.equal(take(await client.taskLists.get({ id: list.id })).revision, list.revision);
    assert.equal(events.length, 0);
  }
});
