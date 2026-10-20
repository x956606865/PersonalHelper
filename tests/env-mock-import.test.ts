import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockEnvWorkspace } from '../src/mocks/env';
import { envChangedSchema } from '../src/contracts/env';
import type { EnvChanged } from '../src/contracts/env';
import { success, taskErrorSchema } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e5000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => {
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('Expected failure');
  assert.ok(taskErrorSchema.safeParse(result.error).success, JSON.stringify(result.error));
  return result.error.code;
};
const path = '/mock/import/.env';
const original = '\uFEFF# original\r\nSECRET=first\r\n';
const timestamp = '2026-10-21T04:05:06.000Z';
async function setup() {
  const workspace = createMockEnvWorkspace({
    getProject: () => success({ id: id(1) }),
    files: [{ displayPath: path, state: 'present', text: original }],
    selections: [path], now: () => timestamp,
  });
  const client = workspace.createClient(), other = workspace.createClient();
  const selection = take(await client.chooseTarget({ mode: 'existing' }));
  const target = take(await client.registerTarget({ id: id(2), projectId: id(1), selectionId: selection.selectionId! }));
  const events: EnvChanged[] = [];
  other.subscribe(event => events.push(event));
  const observe = async () => take(await client.observe({ targetId: target.id }));
  const save = (text: string) => workspace.setFile({ displayPath: path, state: 'present', text });
  const request = (observationRevision: number, configId = id(3)) => ({ targetId: target.id, observationRevision, configId });
  return { workspace, client, other, target, events, observe, save, request };
}

test('fresh import creates a configuration, accepts the snapshot, and preserves prior configurations and first original', async () => {
  const f = await setup(), prior = take(await f.client.listConfigs({ targetId: f.target.id }));
  const bytes = f.workspace.readOriginal(f.target.id);
  await f.save('SECRET=external\r\n# literal $(value)\r\n');
  const observed = await f.observe();
  assert.equal(observed.target.externalChange, true);
  f.events.length = 0;
  const imported = take(await f.client.importObserved(f.request(observed.target.observationRevision)));
  assert.deepEqual(imported, {
    id: id(3), targetId: f.target.id, name: `导入 ${timestamp}`,
    text: observed.text, revision: 1,
  });
  const after = await f.observe();
  assert.equal(after.target.externalChange, false);
  assert.equal(after.target.observationRevision, observed.target.observationRevision);
  assert.equal(after.text, observed.text);
  assert.deepEqual(after.target.original, f.target.original);
  assert.deepEqual(f.workspace.readOriginal(f.target.id), bytes);
  assert.deepEqual(take(await f.client.listConfigs({ targetId: f.target.id })), [...prior, imported]);
  assert.deepEqual(f.events.map(event => event.reason), ['imported']);
  for (const event of f.events) assert.ok(envChangedSchema.safeParse(event).success);
  assert.equal(JSON.stringify(f.events).includes('SECRET'), false);
});

test('import rechecks the file and rejects an observation superseded by an unobserved external save', async () => {
  const f = await setup();
  await f.save('SECRET=seen');
  const seen = await f.observe();
  await f.save('SECRET=newer');
  assert.equal(code(await f.client.importObserved(f.request(seen.target.observationRevision))), 'ENV_OBSERVATION_STALE');
  assert.equal(take(await f.client.listConfigs({ targetId: f.target.id })).length, 1);
  const latest = await f.observe();
  assert.ok(latest.target.observationRevision > seen.target.observationRevision);
  assert.equal(take(await f.client.importObserved(f.request(latest.target.observationRevision))).text, 'SECRET=newer');
});

test('import receipts are shared across clients and replay once even after the file changes', async () => {
  const f = await setup();
  await f.save('SECRET=imported');
  const seen = await f.observe(), request = f.request(seen.target.observationRevision);
  f.events.length = 0;
  const [first, duplicate] = await Promise.all([f.client.importObserved(request), f.other.importObserved(request)]);
  assert.deepEqual(take(duplicate), take(first));
  assert.deepEqual(f.events.map(event => event.reason), ['imported']);
  await f.save('SECRET=newer');
  assert.deepEqual(take(await f.other.importObserved(request)), take(first));
  assert.equal(code(await f.client.importObserved({ ...request, observationRevision: request.observationRevision + 1 })), 'ENV_OPERATION_MISMATCH');
  assert.equal(code(await f.client.importObserved({ ...request, targetId: id(99) })), 'ENV_OPERATION_MISMATCH');
  assert.equal((await f.observe()).text, 'SECRET=newer');
  assert.equal(f.events.filter(event => event.reason === 'imported').length, 1);
});

test('deleted imported configurations are not recreated by replay and ordinary IDs cannot be imported', async () => {
  const f = await setup(), observed = await f.observe(), request = f.request(observed.target.observationRevision);
  const imported = take(await f.client.importObserved(request));
  take(await f.client.deleteConfig({ id: imported.id, expectedRevision: imported.revision }));
  assert.equal(code(await f.other.importObserved(request)), 'ENV_NOT_FOUND');
  assert.equal(take(await f.client.listConfigs({ targetId: f.target.id })).length, 1);
  assert.equal(code(await f.client.importObserved(f.request(observed.target.observationRevision, f.target.id))), 'ENV_ALREADY_EXISTS');
});

test('imports allocate unique timestamp names within their target', async () => {
  const f = await setup(), seen = await f.observe();
  take(await f.client.createConfig({ id: id(10), targetId: f.target.id, name: `导入 ${timestamp}`, text: 'existing' }));
  const first = take(await f.client.importObserved(f.request(seen.target.observationRevision)));
  const second = take(await f.other.importObserved(f.request(seen.target.observationRevision, id(4))));
  assert.equal(first.name, `导入 ${timestamp} (2)`);
  assert.equal(second.name, `导入 ${timestamp} (3)`);
});

test('missing and unavailable observations cannot be imported as empty text while a present empty file can', async () => {
  const f = await setup();
  for (const file of [
    { displayPath: path, state: 'missing' as const },
    { displayPath: path, state: 'unavailable' as const, reason: 'permission' as const },
  ]) {
    await f.workspace.setFile(file);
    const seen = await f.observe();
    assert.equal(seen.text, null);
    assert.equal(code(await f.client.importObserved(f.request(seen.target.observationRevision))), 'FILE_UNAVAILABLE');
    assert.equal(take(await f.client.listConfigs({ targetId: f.target.id })).length, 1);
  }
  await f.save('');
  const seen = await f.observe();
  assert.equal(take(await f.client.importObserved(f.request(seen.target.observationRevision))).text, '');
});

test('ignore binds the fresh observation, is idempotent, and never grants overwrite permission', async () => {
  const f = await setup();
  await f.save('SECRET=external');
  const seen = await f.observe(), request = { targetId: f.target.id, observationRevision: seen.target.observationRevision };
  f.events.length = 0;
  const ignored = take(await f.client.ignoreObserved(request));
  assert.equal(ignored.externalChange, true);
  assert.equal(ignored.ignoredObservationRevision, seen.target.observationRevision);
  assert.deepEqual(take(await f.other.ignoreObserved(request)), ignored);
  assert.deepEqual(f.events.map(event => event.reason), ['ignored']);
  const initial = take(await f.client.listConfigs({ targetId: f.target.id }))[0]!;
  const preview = take(await f.client.prepareApply({
    targetId: f.target.id, configs: [{ id: initial.id, revision: initial.revision }], preferenceRevision: 1, choices: [],
  }));
  assert.equal(preview.ready, false);
  assert.equal(preview.requiresOverwrite, true);
  await f.save('SECRET=next');
  assert.equal(code(await f.client.ignoreObserved(request)), 'ENV_OBSERVATION_STALE');
  const next = await f.observe();
  assert.equal(next.target.externalChange, true);
  assert.notEqual(next.target.observationRevision, next.target.ignoredObservationRevision);
  assert.equal(next.text, 'SECRET=next');
  assert.deepEqual(f.workspace.readOriginal(f.target.id), new TextEncoder().encode(original));
  for (const event of f.events) assert.ok(envChangedSchema.safeParse(event).success);
  assert.equal(JSON.stringify(f.events).includes('SECRET'), false);
});

test('project entry and repeated registration refresh observations without replacing initial content', async () => {
  const f = await setup(), prior = take(await f.client.listConfigs({ targetId: f.target.id }));
  await f.save('SECRET=project-entry');
  const listed = take(await f.other.listTargets({ projectId: id(1) }));
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.observationRevision, f.target.observationRevision + 1);
  assert.equal(listed[0]!.externalChange, true);
  await f.workspace.setFile({ displayPath: path, state: 'missing' });
  f.workspace.queueSelection(path);
  const selection = take(await f.other.chooseTarget({ mode: 'new' }));
  const registered = take(await f.other.registerTarget({
    id: f.target.id, projectId: id(1), selectionId: selection.selectionId!,
  }));
  assert.equal(registered.observationRevision, listed[0]!.observationRevision + 1);
  assert.deepEqual(registered.observed, { state: 'missing' });
  assert.deepEqual(registered.original, f.target.original);
  assert.deepEqual(f.workspace.readOriginal(f.target.id), new TextEncoder().encode(original));
  assert.deepEqual(take(await f.client.listConfigs({ targetId: f.target.id })), prior);
  assert.deepEqual(f.events.map(event => event.reason), ['observation', 'observation']);
});
