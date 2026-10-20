import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile, readdir, unlink, mkdtemp, rm, rename, symlink } from 'node:fs/promises';
import Database from 'better-sqlite3';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EnvFiles } from '../src/core/env-files';
import { EnvCoordinator } from '../src/core/env-coordinator';
import { TaskStore } from '../src/core/task-store';
import type { EnvFilePoint } from '../src/core/env-files';
import { envFixture, id, take } from './env-test-support';

for (const point of ['before-target-stage', 'target-stage-created', 'target-stage-written', 'target-stage-synced',
  'before-target-rename', 'after-target-rename', 'before-target-directory-sync', 'after-target-directory-sync'] as EnvFilePoint[])
test(`publication fault ${point} reports the actual stage and never replays after restart`, async t => {
  const f = await envFixture(t, { fault: actual => { if (actual === point) throw new Error('injected'); } });
  const before = await readFile(f.sourcePath, 'utf8'), prepared = await f.prepare();
  const result = await f.core.commit({ operationId: id(10), preparationId: prepared.id });
  const published = ['after-target-rename', 'before-target-directory-sync', 'after-target-directory-sync'].includes(point);
  assert.equal(!result.ok && result.error.writeOutcome, published ? 'unknown' : 'not_committed');
  if (!result.ok && result.error.code === 'OUTCOME_UNKNOWN') assert.equal(result.error.operationId, id(10));
  assert.equal(await readFile(f.sourcePath, 'utf8'), published ? 'X=chosen\n' : before);
  const operation = take(await f.core.getOperation({ operationId: id(10) }));
  assert.equal(operation.outcome, published ? 'unknown' : 'not_committed');
  await writeFile(f.sourcePath, 'THIRD=external');
  await f.restart();
  assert.equal(await readFile(f.sourcePath, 'utf8'), 'THIRD=external');
  const queried = take(await f.core.getOperation({ operationId: id(10) }));
  assert.equal(queried.outcome, operation.outcome); assert.equal(queried.current, 'different');
  take(await f.core.commit({ operationId: id(10), preparationId: prepared.id }));
  assert.equal(await readFile(f.sourcePath, 'utf8'), 'THIRD=external');
  assert.equal((await readdir(f.dir)).some(name => name.startsWith('.reipanel-env-')), false);
});

test('database finalize failure after rename stays unknown even if intended bytes match', async t => {
  let db: Database.Database | undefined;
  const f = await envFixture(t, { fault: point => {
    if (point === 'after-target-rename') db!.exec(`CREATE TRIGGER reject_finish BEFORE UPDATE ON env_operations
      WHEN NEW.outcome='committed' BEGIN SELECT RAISE(ABORT,'injected'); END`);
  } });
  db = new Database(f.databasePath); t.after(() => db?.close());
  const prepared = await f.prepare();
  const result = await f.core.commit({ operationId: id(10), preparationId: prepared.id });
  assert.equal(!result.ok && result.error.writeOutcome, 'unknown');
  assert.equal(await readFile(f.sourcePath, 'utf8'), 'X=chosen\n');
  db.exec('DROP TRIGGER reject_finish');
  await f.restart();
  const queried = take(await f.core.getOperation({ operationId: id(10) }));
  assert.equal(queried.outcome, 'unknown'); assert.equal(queried.current, 'matchesIntended');
  await unlink(f.sourcePath);
  assert.equal(take(await f.core.getOperation({ operationId: id(10) })).current, 'missing');
});

async function crashAt(directory: string, point: string): Promise<void> {
  const child = spawn(process.execPath, [path.join(__dirname, 'env-crash-writer.cjs'), directory, point],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 86, output);
}

for (const point of ['after-initial-read', 'original-stage-written'])
test(`terminated initialization before sealing at ${point} may retry without replacing the user file`, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'env-initialization-terminated-')), data = path.join(dir, 'data');
  const sourcePath = path.join(dir, '.env'), originalPath = path.join(data, 'env-originals', id(2), 'original');
  await crashAt(dir, point);
  assert.equal(await readFile(sourcePath, 'utf8'), 'FIRST=1');
  await assert.rejects(readFile(originalPath), { code: 'ENOENT' });
  let store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') });
  assert.equal(take(store.env.getTarget({ targetId: id(2) })).initialization, 'pending');
  await writeFile(sourcePath, 'LATER=2');
  let core = new EnvCoordinator(store.env, new EnvFiles(data));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  await core.initialize();
  assert.equal(take(await core.getTarget({ targetId: id(2) })).initialization, 'ready');
  assert.equal(take(await core.listConfigs({ targetId: id(2) }))[0]?.text, 'LATER=2');
  assert.equal(await readFile(originalPath, 'utf8'), 'LATER=2');
  assert.equal(await readFile(sourcePath, 'utf8'), 'LATER=2');
  await core.close(); store.close();
  await writeFile(sourcePath, 'THIRD=3');
  store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') });
  core = new EnvCoordinator(store.env, new EnvFiles(data)); await core.initialize();
  assert.equal(take(await core.getTarget({ targetId: id(2) })).externalChange, true);
  assert.equal(await readFile(originalPath, 'utf8'), 'LATER=2');
  assert.equal(await readFile(sourcePath, 'utf8'), 'THIRD=3');
});

for (const state of ['before', 'intended', 'third', 'missing', 'unavailable'] as const)
test(`a terminated publisher remains historically unknown when current file is ${state}`, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'env-terminated-')), data = path.join(dir, 'data');
  await crashAt(dir, 'after-target-rename');
  const source = path.join(dir, '.env');
  if (state === 'before') await writeFile(source, 'FIRST=1');
  if (state === 'third') await writeFile(source, 'THIRD=3');
  if (state === 'missing' || state === 'unavailable') await unlink(source);
  if (state === 'unavailable') await symlink(path.join(dir, 'no-such-file'), source);
  const store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') });
  const core = new EnvCoordinator(store.env, new EnvFiles(data));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  await core.initialize();
  const operation = take(await core.getOperation({ operationId: id(10) }));
  assert.equal(operation.outcome, 'unknown');
  assert.equal(operation.current, { before: 'matchesBefore', intended: 'matchesIntended', third: 'different',
    missing: 'missing', unavailable: 'unavailable' }[state]);
  const preparationId = await readFile(path.join(dir, 'preparation-id'), 'utf8');
  assert.deepEqual(take(await core.commit({ operationId: id(10), preparationId })), operation);
  if (state === 'before' || state === 'intended' || state === 'third')
    assert.equal(await readFile(source, 'utf8'), { before: 'FIRST=1', intended: 'INTENDED=2', third: 'THIRD=3' }[state]);
});

for (const substituted of [false, true])
test(`startup cleans only the journaled temporary identity (substituted=${substituted})`, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'env-temporary-')), data = path.join(dir, 'data');
  await crashAt(dir, 'target-stage-synced');
  const name = (await readdir(dir)).find(value => value.startsWith('.reipanel-env-'))!;
  assert.ok(name);
  const temporary = path.join(dir, name);
  if (substituted) {
    await writeFile(path.join(dir, 'replacement'), 'UNRELATED=keep');
    await rename(path.join(dir, 'replacement'), temporary);
  }
  const store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') });
  const core = new EnvCoordinator(store.env, new EnvFiles(data));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  await core.initialize();
  assert.equal(await readFile(path.join(dir, '.env'), 'utf8'), 'FIRST=1');
  if (substituted) {
    assert.equal(await readFile(temporary, 'utf8'), 'UNRELATED=keep');
    assert.equal((await core.getOperation({ operationId: id(10) })).ok, false);
  } else {
    await assert.rejects(readFile(temporary), { code: 'ENOENT' });
    assert.equal(take(await core.getOperation({ operationId: id(10) })).outcome, 'not_committed');
  }
});

test('a staged file modified before rename cannot publish bytes different from the preview', async t => {
  let directory = '';
  const f = await envFixture(t, { fault: async point => {
    if (point === 'before-target-rename') {
      const temporary = (await readdir(directory)).find(name => name.startsWith('.reipanel-env-'))!;
      await writeFile(path.join(directory, temporary), 'CHANGED=unexpected');
    }
  } });
  directory = f.dir;
  const original = await readFile(f.sourcePath), prepared = await f.prepare();
  const result = await f.core.commit({ operationId: id(10), preparationId: prepared.id });
  assert.equal(!result.ok && result.error.writeOutcome, 'not_committed');
  assert.deepEqual(await readFile(f.sourcePath), original);
});
