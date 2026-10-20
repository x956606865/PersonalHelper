import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { EnvFiles } from '../src/core/env-files';
import { EnvCoordinator } from '../src/core/env-coordinator';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(r: Result<T>): T => { assert.ok(r.ok, JSON.stringify(r)); return r.value; };
test('concurrent registration and zero configs keep one original; missing target never appears during registration', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reipanel-env-init-')), data = path.join(dir, 'data');
  const store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') }), files = new EnvFiles(data);
  const core = new EnvCoordinator(store.env, files); await core.initialize();
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  take(store.createProject({ id: id(1), name: 'P1' })); take(store.createProject({ id: id(2), name: 'P2' }));
  const sourcePath = path.join(dir, '.env'), original = '\uFEFF# keep\r\nA=1\r\n';
  await writeFile(sourcePath, original);
  const results = await Promise.all([core.registerFile({ id: id(3), projectId: id(1), sourcePath }),
    core.registerFile({ id: id(4), projectId: id(2), sourcePath })]);
  assert.equal(take(results[0]!).id, take(results[1]!).id);
  const target = take(results[0]!);
  assert.equal(target.original.state, 'present');
  const configs = take(await core.listConfigs({ targetId: target.id }));
  await core.deleteConfig({ id: configs[0]!.id, expectedRevision: 1 });
  await writeFile(sourcePath, 'NEW=2');
  take(await core.registerFile({ id: id(5), projectId: id(2), sourcePath }));
  assert.equal(take(await core.listConfigs({ targetId: target.id })).length, 0);
  assert.equal(await readFile(path.join(data, 'env-originals', target.id, 'original'), 'utf8'), original);
  const missing = path.join(dir, 'missing.env');
  const absent = take(await core.registerFile({ id: id(6), projectId: id(1), sourcePath: missing }));
  assert.equal(absent.original.state, 'absent-at-registration');
  await assert.rejects(lstat(missing), { code: 'ENOENT' });
});
for (const point of ['before-original-publish', 'after-original-publish'] as const)
test(`restart at ${point} completes from the saved backup even when target changed`, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reipanel-env-init-recovery-')), data = path.join(dir, 'data');
  await mkdir(data);
  const databasePath = path.join(data, 'tasks.sqlite'), sourcePath = path.join(dir, '.env');
  await writeFile(sourcePath, 'FIRST=1');
  let store = new TaskStore({ databasePath });
  take(store.createProject({ id: id(1), name: 'Project' }));
  let failed = false;
  let core = new EnvCoordinator(store.env, new EnvFiles(data, { fault: actual => {
    if (actual === point && !failed) { failed = true; throw new Error('injected'); }
  } }));
  await core.initialize();
  const result = await core.registerFile({ id: id(2), projectId: id(1), sourcePath });
  assert.equal(result.ok, false);
  await core.close(); store.close();
  await writeFile(sourcePath, 'LATER=2');
  store = new TaskStore({ databasePath }); core = new EnvCoordinator(store.env, new EnvFiles(data));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  await core.initialize();
  const target = take(await core.getTarget({ targetId: id(2) }));
  assert.equal(target.initialization, 'ready'); assert.equal(target.externalChange, true);
  assert.equal(take(await core.listConfigs({ targetId: id(2) }))[0]?.text, 'FIRST=1');
  assert.equal(await readFile(path.join(data, 'env-originals', id(2), 'original'), 'utf8'), 'FIRST=1');
  assert.equal(await readFile(sourcePath, 'utf8'), 'LATER=2');
});

test('replacement after the initial stable read preserves captured bytes across restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reipanel-env-init-replaced-')), data = path.join(dir, 'data');
  const databasePath = path.join(data, 'tasks.sqlite'), sourcePath = path.join(dir, '.env');
  const original = '\uFEFF# First\r\nVALUE=original\r\n';
  await writeFile(sourcePath, original);
  let store = new TaskStore({ databasePath }), replaced = false;
  take(store.createProject({ id: id(1), name: 'Project' }));
  let core = new EnvCoordinator(store.env, new EnvFiles(data, { fault: async point => {
    if (point === 'after-initial-read' && !replaced) {
      replaced = true;
      await writeFile(path.join(dir, 'editor-save'), 'LATER=2');
      await rename(path.join(dir, 'editor-save'), sourcePath);
    }
  } }));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  await core.initialize();
  const registered = take(await core.registerFile({ id: id(2), projectId: id(1), sourcePath }));
  assert.equal(replaced, true); assert.equal(registered.initialization, 'ready'); assert.equal(registered.externalChange, true);
  await core.close(); store.close();
  store = new TaskStore({ databasePath }); core = new EnvCoordinator(store.env, new EnvFiles(data)); await core.initialize();
  assert.equal(take(await core.getTarget({ targetId: id(2) })).initialization, 'ready');
  assert.equal(take(await core.listConfigs({ targetId: id(2) }))[0]?.text, original);
  assert.deepEqual(await readFile(path.join(data, 'env-originals', id(2), 'original')), Buffer.from(original));
  assert.equal(await readFile(sourcePath, 'utf8'), 'LATER=2');
});
