import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { createTasksClient } from '../src/client/tasks-client';
import { createMockTasksClient } from '../src/mocks/tasks';
import { TaskCore } from '../src/main/task-core';
import type { Result } from '../src/contracts/result';
import type { TaskChangedEvent, TasksClient } from '../src/contracts/tasks';

assert.ok(process.versions.electron, 'Use npm run test:core to test the pinned Electron runtime.');
const id = (n = 1) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T03:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = <T>(result: Result<T>): string => { if (result.ok) assert.fail('Expected failure'); return result.error.code; };
const directory = (t: TestContext) => {
  const value = mkdtempSync(path.join(os.tmpdir(), 'reipanel-core-test-'));
  t.after(() => rmSync(value, { recursive: true, force: true })); return value;
};
const storeClient = (store: TaskStore): TasksClient => ({
  create: async (value) => store.create(value), get: async (value) => store.get(value), list: async (value) => store.list(value),
  update: async (value) => store.update(value), setCompleted: async (value) => store.setCompleted(value), subscribe: () => () => {},
  setProject: async (value) => store.setProject(value), setListMembership: async (value) => store.setListMembership(value),
      setRecurrence: async (x) => store.setRecurrence(x), undoRecurrenceCompletion: async (x) => store.undoRecurrenceCompletion(x),
      createSubtask: async (x) => store.createSubtask(x), updateSubtask: async (x) => store.updateSubtask(x),
      setSubtaskCompleted: async (x) => store.setSubtaskCompleted(x), deleteSubtask: async (x) => store.deleteSubtask(x),
      reorderSubtasks: async (x) => store.reorderSubtasks(x),
});
function connect(databasePath: string, fault = false, timeout = 10_000) {
  const listeners = new Set<(event: unknown) => void>();
  const core = new TaskCore({ databasePath, workerPath: path.join(__dirname, fault ? 'fault-worker.cjs' : 'tasks-worker.cjs'),
    requestTimeoutMs: timeout, onChanged: (event) => { for (const listener of listeners) listener(event); } });
  const client = createTasksClient({ invoke: (operation, input) => core.request(operation, input),
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  return { core, client };
}

test('SQLite and Mock follow the same task contract for edits, conflicts, dates, pages and completion', async (t) => {
  const store = new TaskStore({ databasePath: path.join(directory(t), 'tasks.sqlite'), now: () => now });
  try {
    const actual = storeClient(store);
    const mock = createMockTasksClient({ now: () => now });
    const steps: ((client: TasksClient) => Promise<Result<unknown>>)[] = [
      (c) => c.list(), (c) => c.get({ id: id() }),
      (c) => c.create({ id: id(), title: '  合同测试  ', planned: { kind: 'date', date: '2026-10-21' }, due: { kind: 'date', date: '2026-10-19' } }),
      (c) => c.create({ id: id(), title: '不会覆盖' }),
      (c) => c.create({ id: id(2), title: '具体时刻', due: { kind: 'datetime', instant: now, timeZone: 'Asia/Taipei' } }),
      (c) => c.list({ limit: 1 }),
      (c) => c.list({ cursor: { filter: 'open', createdAt: now, id: id(2) }, limit: 1 }),
      (c) => c.update({ id: id(), expectedRevision: 1, changes: { due: null } }),
      (c) => c.update({ id: id(), expectedRevision: 1, changes: { title: '过期草稿' } }),
      (c) => c.update({ id: id(), expectedRevision: 2, changes: { title: '合同测试' } }),
      (c) => c.setCompleted({ id: id(), expectedRevision: 2, completed: true }),
      (c) => c.setCompleted({ id: id(), expectedRevision: 3, completed: true }),
      (c) => c.list({ status: 'completed' }),
      (c) => c.setCompleted({ id: id(), expectedRevision: 3, completed: false }),
      (c) => c.list({ status: 'all' }),
      (c) => c.create({ id: id(3), title: '拒绝未知字段', priority: 'high' } as never),
    ];
    for (const step of steps) {
      const left = await step(actual); const right = await step(mock);
      const normalize = (result: Result<unknown>) => result.ok ? result : { ...result, error: { ...result.error, message: '' } };
      assert.deepEqual(normalize(left), normalize(right));
    }
  } finally { store.close(); }
});

test('migration is repeatable and failed pending migrations roll back SQL, history and user_version together', (t) => {
  const db = new Database(path.join(directory(t), 'migration.sqlite'));
  try {
    migrateTaskDatabase(db); migrateTaskDatabase(db);
    assert.equal(db.pragma('user_version', { simple: true }), taskMigrations.length);
    assert.equal((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n, taskMigrations.length);
    assert.throws(() => migrateTaskDatabase(db, [...taskMigrations, 'CREATE TABLE should_rollback (id INTEGER); INSERT INTO absent_table VALUES (1);']));
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'should_rollback'").get(), undefined);
    assert.equal(db.pragma('user_version', { simple: true }), taskMigrations.length);
    assert.equal((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n, taskMigrations.length);
  } finally { db.close(); }
});

test('future versions, changed migration contents and foreign databases are rejected without reset', (t) => {
  const db = new Database(path.join(directory(t), 'future.sqlite'));
  try {
    migrateTaskDatabase(db);
    assert.throws(() => migrateTaskDatabase(db, [`${taskMigrations[0]}\n-- changed`, ...taskMigrations.slice(1)]), /CHECKSUM/);
    db.pragma('user_version = 999');
    assert.throws(() => migrateTaskDatabase(db), /VERSION_TOO_NEW/);
    assert.equal(db.pragma('user_version', { simple: true }), 999);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'tasks'").get());
    db.pragma('user_version = 1');
    db.exec('DELETE FROM schema_migrations');
    assert.throws(() => migrateTaskDatabase(db), /HISTORY_MISMATCH/);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'tasks'").get());
  } finally { db.close(); }
  const foreign = new Database(':memory:');
  try {
    foreign.exec('CREATE TABLE keep_me (id INTEGER)');
    assert.throws(() => migrateTaskDatabase(foreign), /NOT_MANAGED/);
    assert.ok(foreign.prepare("SELECT name FROM sqlite_schema WHERE name = 'keep_me'").get());
    assert.equal(foreign.prepare("SELECT name FROM sqlite_schema WHERE name = 'schema_migrations'").get(), undefined);
  } finally { foreign.close(); }
});

test('failed database writes roll back the row and emit no event; no-ops also emit nothing', (t) => {
  const filename = path.join(directory(t), 'rollback.sqlite');
  const events: TaskChangedEvent[] = [];
  const store = new TaskStore({ databasePath: filename, now: () => now, onChanged: (event) => events.push(event) });
  const inspector = new Database(filename);
  try {
    take(store.create({ id: id(), title: '原值' }));
    take(store.update({ id: id(), expectedRevision: 1, changes: { title: '原值' } }));
    inspector.exec("CREATE TRIGGER reject_edits BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
    const failed = store.update({ id: id(), expectedRevision: 1, changes: { title: '必须回滚' } });
    assert.equal(code(failed), 'STORAGE_UNAVAILABLE');
    assert.equal(take(store.get({ id: id() })).title, '原值');
    assert.deepEqual(events.map((event) => event.reason), ['created']);
  } finally { inspector.close(); store.close(); }
});

test('a competing write lock rejects before commit; notification failure cannot undo a committed write', (t) => {
  const filename = path.join(directory(t), 'locked.sqlite');
  const store = new TaskStore({ databasePath: filename, now: () => now, onChanged: () => { throw new Error('injected subscriber failure'); } });
  const competitor = new Database(filename);
  try {
    competitor.exec('BEGIN IMMEDIATE');
    assert.equal(code(store.create({ id: id(), title: '锁定期间' })), 'STORAGE_UNAVAILABLE');
    competitor.exec('ROLLBACK');
    assert.equal(code(store.get({ id: id() })), 'NOT_FOUND');
    assert.equal(take(store.create({ id: id(), title: '提交成功' })).title, '提交成功');
    assert.equal(take(store.get({ id: id() })).title, '提交成功');
  } finally { if (competitor.inTransaction) competitor.exec('ROLLBACK'); competitor.close(); store.close(); }
});

test('real Worker commits tasks, publishes changes and persists through a separate Worker restart', async (t) => {
  const filename = path.join(directory(t), 'persistent.sqlite');
  const first = connect(filename);
  const events: TaskChangedEvent[] = [];
  const off = first.client.subscribe((event) => events.push(event));
  try {
    assert.ok(take(await first.core.info()).threadId > 0);
    take(await first.client.create({ id: id(), title: '跨重启保存' }));
    const saves = await Promise.all(['窗口一', '窗口二'].map((title) => first.client.update({ id: id(), expectedRevision: 1, changes: { title } })));
    assert.equal(saves.filter((result) => result.ok).length, 1);
    assert.equal(saves.filter((result) => !result.ok && result.error.code === 'CONFLICT').length, 1);
    take(await first.client.setCompleted({ id: id(), expectedRevision: 2, completed: true }));
    assert.deepEqual(events.map((event) => event.revision), [1, 2, 3]);
  } finally { off(); assert.equal(await first.core.close(), true); }
  const second = connect(filename);
  try {
    const task = take(await second.client.get({ id: id() }));
    assert.equal(task.status, 'completed'); assert.equal(task.revision, 3);
    assert.equal(code(await second.client.create({ id: id(), title: '重复创建' })), 'ALREADY_EXISTS');
    assert.equal(take(await second.client.setCompleted({ id: id(), expectedRevision: 3, completed: false })).status, 'open');
  } finally { await second.core.close(); }
});

for (const mode of ['timeout', 'crash', 'malformed']) {
  test(`${mode}: a committed write with a lost reply is OUTCOME_UNKNOWN and recoverable by original task ID`, async (t) => {
    const filename = path.join(directory(t), `${mode}.sqlite`);
    const first = connect(filename, true, 30);
    try {
      take(await first.core.info());
      const result = await first.client.create({ id: id(), title: '已保存但响应丢失' });
      assert.equal(code(result), 'OUTCOME_UNKNOWN');
      if (!result.ok) assert.equal(result.error.writeOutcome, 'unknown');
      if (mode === 'timeout') assert.equal(take(await first.client.get({ id: id() })).title, '已保存但响应丢失');
    } finally { await first.core.close(); }
    const reopened = connect(filename);
    try {
      assert.equal(take(await reopened.client.get({ id: id() })).revision, 1);
      assert.equal(code(await reopened.client.create({ id: id(), title: '重试' })), 'ALREADY_EXISTS');
      assert.equal(take(await reopened.client.list({ status: 'all' })).items.length, 1);
    } finally { await reopened.core.close(); }
  });
}

test('migration startup failure does not dispatch requests or change existing data', async (t) => {
  const filename = path.join(directory(t), 'future.sqlite');
  const db = new Database(filename);
  migrateTaskDatabase(db); db.pragma('user_version = 999'); db.close();
  const { core, client } = connect(filename);
  try {
    assert.equal(code(await core.info()), 'CORE_UNAVAILABLE');
    assert.equal(code(await client.create({ id: id(), title: '不应写入' })), 'CORE_UNAVAILABLE');
  } finally { await core.close(); }
  const inspect = new Database(filename);
  try {
    assert.equal(inspect.pragma('user_version', { simple: true }), 999);
    assert.equal((inspect.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n, 0);
  } finally { inspect.close(); }
});

test('normal shutdown drains an already dispatched write and rejects new writes', async (t) => {
  const filename = path.join(directory(t), 'shutdown.sqlite');
  const { core, client } = connect(filename);
  take(await core.info());
  const pending = client.create({ id: id(), title: '退出前的提交' });
  await Promise.resolve(); // Let TaskCore dispatch after its resolved readiness promise.
  const closed = core.close();
  assert.equal(code(await client.create({ id: id(2), title: '退出中的新请求' })), 'CORE_UNAVAILABLE');
  assert.equal(take(await pending).title, '退出前的提交');
  assert.equal(await closed, true);
  const reopened = connect(filename);
  try {
    assert.equal(take(await reopened.client.list({ status: 'all' })).items.length, 1);
    assert.equal(take(await reopened.client.get({ id: id() })).revision, 1);
  } finally { await reopened.core.close(); }
});

test('client rejects invalid input before transport and validates returned values', async () => {
  let calls = 0;
  const client = createTasksClient({ invoke: async () => { calls++; return { ok: true, value: { wrong: true } }; }, onChanged: () => () => {} });
  assert.equal(code(await client.create({ id: id(), title: ' ' })), 'VALIDATION_ERROR');
  assert.equal(calls, 0);
  assert.equal(code(await client.create({ id: id(), title: '有效输入' })), 'OUTCOME_UNKNOWN');
  assert.equal(code(await client.list()), 'CORE_UNAVAILABLE');
});
