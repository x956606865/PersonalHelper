import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import type { Result } from '../src/contracts/result';
import type { EnvChanged } from '../src/contracts/env';

const id = (n: number) => `e2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(r: Result<T>): T => { assert.ok(r.ok, JSON.stringify(r)); return r.value; };
test('env records preserve originals through zero configs, archive and reopening; revisions serialize edits', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-env-store-'));
  const databasePath = path.join(dir, 'tasks.sqlite');
  const events: EnvChanged[] = [];
  let store = new TaskStore({ databasePath, onResourceChanged: event => { if (event.type === 'env.changed') events.push(event); } });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  take(store.createProject({ id: id(1), name: 'Project' }));
  const reservation = { id: id(2), projectId: id(1), canonicalPath: '/synthetic/.env', locationKey: '1:2:.env',
    parentPath: '/synthetic', parentIdentity: '1:2' };
  const reserved = take(store.env.reserveTarget(reservation));
  assert.equal(reserved.initialization, 'pending');
  const snapshot = { state: 'missing' as const };
  take(store.env.setInitialSnapshot(id(2), snapshot));
  take(store.env.finishInitialization(id(2), { state: 'absent-at-registration' }, '', snapshot));
  let configs = take(store.env.listConfigs({ targetId: id(2) }));
  assert.equal(configs.length, 1);
  take(store.env.deleteConfig({ id: configs[0]!.id, expectedRevision: 1 }));
  assert.equal(take(store.env.listConfigs({ targetId: id(2) })).length, 0);
  assert.equal(take(store.env.reserveTarget(reservation)).original.state, 'absent-at-registration');
  assert.equal(store.env.finishInitialization(id(2), { state: 'present', digest: 'a'.repeat(64), bytes: 3 }, 'A=1',
    { state: 'present', digest: 'a'.repeat(64), bytes: 3, identity: '1:3', mode: 0o600 }).ok, false);
  const created = take(store.env.createConfig({ id: id(3), targetId: id(2), name: '  one  ', text: 'A=1' }));
  assert.equal(created.name, 'one');
  assert.equal(store.env.createConfig({ id: id(4), targetId: id(2), name: 'one', text: '' }).ok, false);
  assert.equal(take(store.env.updateConfig({ id: id(3), expectedRevision: 1, changes: { text: 'A=2' } })).revision, 2);
  assert.equal(store.env.updateConfig({ id: id(3), expectedRevision: 1, changes: { text: 'A=3' } }).ok, false);
  assert.equal(take(store.env.setPreferences({ expectedRevision: 1, laterWins: true })).revision, 2);
  assert.equal(store.env.setPreferences({ expectedRevision: 1, laterWins: false }).ok, false);
  take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  store.close(); store = new TaskStore({ databasePath });
  assert.equal(take(store.env.getTarget({ targetId: id(2) })).original.state, 'absent-at-registration');
  configs = take(store.env.listConfigs({ targetId: id(2) }));
  assert.equal(configs[0]?.text, 'A=2');
  assert.equal(take(store.env.getPreferences()).laterWins, true);
  assert.ok(events.every(e => !JSON.stringify(e).includes('A=')));
});

test('operation IDs are durable, payload-bound, and transactional failures do not publish events', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-env-receipts-'));
  const databasePath = path.join(dir, 'tasks.sqlite'), events: unknown[] = [];
  let store = new TaskStore({ databasePath, onResourceChanged: e => events.push(e) });
  const db = new Database(databasePath);
  t.after(() => { db.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  take(store.createProject({ id: id(1), name: 'Project' }));
  take(store.env.reserveTarget({ id: id(2), projectId: id(1), canonicalPath: '/synthetic/.env', locationKey: '1:2:.env',
    parentPath: '/synthetic', parentIdentity: '1:2' }));
  take(store.env.setInitialSnapshot(id(2), { state: 'missing' }));
  take(store.env.finishInitialization(id(2), { state: 'absent-at-registration' }, '', { state: 'missing' }));
  const operation = { id: id(5), targetId: id(2), preparationId: id(6), kind: 'apply' as const,
    requestDigest: 'a'.repeat(64), before: { state: 'missing' as const }, intendedDigest: 'b'.repeat(64) };
  const saved = take(store.env.beginOperation(operation));
  assert.equal(saved.outcome, 'pending');
  assert.deepEqual(take(store.env.beginOperation(operation)), saved);
  assert.equal(store.env.beginOperation({ ...operation, requestDigest: 'c'.repeat(64) }).ok, false);
  const count = events.length;
  db.exec("CREATE TRIGGER fail_env_config AFTER INSERT ON env_configs BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.equal(store.env.createConfig({ id: id(9), targetId: id(2), name: 'failing', text: '' }).ok, false);
  assert.equal(events.length, count);
  assert.equal(take(store.env.listConfigs({ targetId: id(2) })).length, 1);
  store.close(); store = new TaskStore({ databasePath });
  assert.deepEqual(take(store.env.getOperationRecord(id(5))), saved);
});
