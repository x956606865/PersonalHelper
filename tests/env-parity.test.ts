import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { TaskCore } from '../src/main/task-core';
import { EnvHost } from '../src/main/env-host';
import { EnvFiles } from '../src/core/env-files';
import { EnvCoordinator } from '../src/core/env-coordinator';
import { createEnvClient } from '../src/client/env-client';
import { createMockEnvWorkspace } from '../src/mocks/env';
import type { EnvClient, EnvChanged } from '../src/contracts/env';
import type { EnvCoreOperation } from '../src/contracts/env-wire';
import { success } from '../src/contracts/result';
import { id, take } from './env-test-support';

async function make(t: TestContext, backend: 'Mock' | 'Core' | 'Worker'): Promise<{
  a: EnvClient; b: EnvClient; changeFile(text: string): Promise<void>; archive(): Promise<void>; events: EnvChanged[];
}> {
  const original = '\uFEFF# original\r\nX=1\r\nY=old\r\n';
  const events: EnvChanged[] = [];
  if (backend === 'Mock') {
    const workspace = createMockEnvWorkspace({ getProject: () => success({}), selections: ['/mock/.env'],
      files: [{ displayPath: '/mock/.env', state: 'present', text: original }] });
    const a = workspace.createClient(), b = workspace.createClient();
    b.subscribe(event => events.push(event));
    return { a, b, events, archive: async () => {}, changeFile: text => workspace.setFile({ displayPath: '/mock/.env', state: 'present', text }) };
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'env-parity-')), data = path.join(dir, 'data'), source = path.join(dir, '.env');
  await writeFile(source, original);
  const listeners = new Set<(event: unknown) => void>();
  const onChanged = (listener: (event: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const emit = (event: unknown) => { for (const listener of listeners) listener(event); };
  let request: (operation: EnvCoreOperation, input: unknown) => Promise<unknown>;
  let close: () => Promise<void>, archive: () => Promise<void>;
  if (backend === 'Core') {
    const store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite'), onResourceChanged: emit });
    const core = new EnvCoordinator(store.env, new EnvFiles(data)); await core.initialize();
    take(store.createProject({ id: id(1), name: 'Project' }));
    request = async (operation, input) => {
      const name = operation.slice(4) as keyof EnvCoordinator;
      const method = core[name];
      assert.equal(typeof method, 'function');
      return (method as (input: unknown) => Promise<unknown>).call(core, input);
    };
    close = async () => { await core.close(); store.close(); };
    archive = async () => { take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true })); };
  } else {
    const core = new TaskCore({ databasePath: path.join(data, 'tasks.sqlite'),
      workerPath: path.join(__dirname, 'tasks-worker.cjs'), onChanged: () => {}, onResourceChanged: emit });
    take(await core.info()); take(await core.request('projects.create', { id: id(1), name: 'Project' }));
    request = (operation, input) => core.request(operation, input);
    close = async () => { await core.close(); };
    archive = async () => { take(await core.request('projects.setArchived', { id: id(1), expectedRevision: 1, archived: true })); };
  }
  const host = new EnvHost({ request, chooseTarget: async () => source, isWindowAlive: () => true });
  t.after(async () => { await host.close(); await close(); await rm(dir, { recursive: true, force: true }); });
  const client = (windowId: number) => createEnvClient({ invoke: (operation, input) => host.request(windowId, operation, input), onChanged });
  const a = client(1), b = client(2); b.subscribe(event => events.push(event));
  return { a, b, events, archive, changeFile: text => writeFile(source, text) };
}
for (const backend of ['Mock', 'Core', 'Worker'] as const) {
  test(`${backend}: same public client supports ordered apply, stale drafts, two windows, restore and idempotent receipt`, async t => {
    const { a, b, events, changeFile, archive } = await make(t, backend);
    const selection = take(await a.chooseTarget({ mode: 'existing' }));
    const target = take(await a.registerTarget({ id: id(2), projectId: id(1), selectionId: selection.selectionId! }));
    const original = take(await a.observe({ targetId: target.id })).text;
    const ca = take(await a.createConfig({ id: id(3), targetId: target.id, name: 'A', text: 'X=2\nA=1' }));
    const cb = take(await b.createConfig({ id: id(4), targetId: target.id, name: 'B', text: 'X=3\nB=1' }));
    const request = { targetId: target.id, configs: [ca, cb].map(c => ({ id: c.id, revision: c.revision })),
      preferenceRevision: 1, choices: [] };
    const conflict = take(await a.prepareApply(request));
    assert.equal(conflict.ready, false);
    assert.equal(take(await a.observe({ targetId: target.id })).text, original);
    const ready = take(await a.prepareApply({ ...request, choices: [{ key: 'X', ...conflict.conflicts[0]!.sources[1]! }] }));
    assert.equal(ready.text, 'A=1\nX=3\nB=1');
    await archive();
    const applied = take(await a.commit({ operationId: id(10), preparationId: ready.id }));
    assert.equal(applied.outcome, 'committed'); assert.equal(applied.changed, true);
    assert.equal(take(await b.observe({ targetId: target.id })).text, ready.text);
    assert.deepEqual(take(await b.commit({ operationId: id(10), preparationId: ready.id })), applied);
    const prep = take(await a.prepareRestore({ targetId: target.id }));
    take(await b.setPreferences({ expectedRevision: 1, laterWins: true }));
    const stale = await a.commit({ operationId: id(11), preparationId: prep.id });
    assert.equal(!stale.ok && stale.error.code, 'ENV_PREPARATION_STALE');
    await changeFile('EXTERNAL=1');
    const unapproved = take(await a.prepareRestore({ targetId: target.id }));
    assert.equal(unapproved.ready, false); assert.equal(unapproved.requiresOverwrite, true);
    const restore = take(await b.prepareRestore({ targetId: target.id, overwriteObservationRevision: unapproved.observationRevision }));
    take(await b.commit({ operationId: id(12), preparationId: restore.id }));
    assert.equal(take(await a.observe({ targetId: target.id })).text, original);
    assert.deepEqual(take(await a.getTarget({ targetId: target.id })).original, target.original);
    const operation = take(await a.getOperation({ operationId: id(10) }));
    assert.equal(operation.outcome, 'committed'); assert.equal(operation.current, 'matchesBefore');
    assert.equal(events.filter(e => e.reason === 'applied').length, 1);
    assert.equal(events.filter(e => e.reason === 'restored').length, 1);
    await changeFile('IMPORT=1');
    const external = take(await a.observe({ targetId: target.id }));
    const ignore = { targetId: target.id, observationRevision: external.target.observationRevision };
    const ignored = take(await a.ignoreObserved(ignore));
    assert.deepEqual(take(await b.ignoreObserved(ignore)), ignored);
    assert.equal(take(await a.prepareRestore({ targetId: target.id })).requiresOverwrite, true);
    const imported = take(await b.importObserved({ ...ignore, configId: id(20) }));
    assert.equal(imported.text, 'IMPORT=1');
    assert.equal(take(await a.getTarget({ targetId: target.id })).externalChange, false);
    await changeFile('IMPORT=2');
    assert.deepEqual(take(await a.importObserved({ ...ignore, configId: id(20) })), imported);
    const newer = take(await a.listTargets({ projectId: id(1) }))[0]!;
    assert.equal(newer.externalChange, true);
    take(await b.deleteConfig({ id: imported.id, expectedRevision: 1 }));
    const replay = await a.importObserved({ ...ignore, configId: id(20) });
    assert.equal(!replay.ok && replay.error.code, 'ENV_NOT_FOUND');
    const reused = await a.createConfig({ id: id(20), targetId: target.id, name: 'replacement', text: '' });
    assert.equal(!reused.ok && reused.error.code, 'ENV_ALREADY_EXISTS');
    assert.ok(events.every(e => !JSON.stringify(e).includes('X=')));
  });
}
