import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { EnvHost } from '../src/main/env-host';
import { createEnvClient } from '../src/client/env-client';
import type { Result } from '../src/contracts/result';
import type { EnvChanged } from '../src/contracts/env';

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(r: Result<T>): T => { assert.ok(r.ok, JSON.stringify(r)); return r.value; };
test('real Worker, host and client register, edit, notify two windows and retain the original after restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reipanel-env-ipc-')), data = path.join(dir, 'data');
  const databasePath = path.join(data, 'tasks.sqlite'), sourcePath = path.join(dir, '.env');
  await writeFile(sourcePath, '\uFEFF# first\r\nA=1\r\n');
  const listeners = new Set<(value: unknown) => void>(), events: EnvChanged[] = [];
  const openCore = () => new TaskCore({ databasePath, workerPath: path.join(__dirname, 'tasks-worker.cjs'), onChanged: () => {},
    onResourceChanged: event => { for (const listener of listeners) listener(event); } });
  let core = openCore();
  const host = new EnvHost({ request: (operation, input) => core.request(operation, input),
    chooseTarget: async () => sourcePath, isWindowAlive: () => true });
  const client = (windowId: number) => createEnvClient({ invoke: (operation, input) => host.request(windowId, operation, input),
    onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const a = client(1), b = client(2), off = b.subscribe(event => events.push(event));
  t.after(async () => { off(); await host.close(); await core.close(); await rm(dir, { recursive: true, force: true }); });
  assert.equal(take(await core.info()).schemaVersion, 15);
  take(await core.request('projects.create', { id: id(1), name: 'Env project' }));
  const chosen = take(await a.chooseTarget({ mode: 'existing' }));
  const target = take(await a.registerTarget({ id: id(2), projectId: id(1), selectionId: chosen.selectionId! }));
  const original = target.original;
  assert.equal(target.initialization, 'ready');
  const config = take(await a.listConfigs({ targetId: target.id }))[0]!;
  take(await a.updateConfig({ id: config.id, expectedRevision: config.revision, changes: { text: 'A=2' } }));
  assert.equal(take(await b.listConfigs({ targetId: target.id }))[0]?.text, 'A=2');
  assert.equal((await b.updateConfig({ id: config.id, expectedRevision: 1, changes: { text: 'A=3' } })).ok, false);
  take(await a.setPreferences({ expectedRevision: 1, laterWins: true }));
  assert.equal(take(await b.getPreferences()).laterWins, true);
  assert.ok(events.some(event => event.reason === 'config') && events.some(event => event.reason === 'preferences'));
  assert.ok(events.every(event => !JSON.stringify(event).includes('A=')));
  assert.equal(await readFile(sourcePath, 'utf8'), '\uFEFF# first\r\nA=1\r\n');
  assert.equal(await core.close(), true); core = openCore(); take(await core.info());
  assert.deepEqual(take(await b.getTarget({ targetId: target.id })).original, original);
  assert.equal(take(await b.listConfigs({ targetId: target.id }))[0]?.text, 'A=2');
  assert.equal(await readFile(path.join(data, 'env-originals', target.id, 'original'), 'utf8'), '\uFEFF# first\r\nA=1\r\n');
});
