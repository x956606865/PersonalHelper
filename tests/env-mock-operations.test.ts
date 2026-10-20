import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockEnvWorkspace } from '../src/mocks/env';
import type { MockEnvFile } from '../src/mocks/env';
import { envOperationSchema, envPreparationSchema } from '../src/contracts/env';
import type { EnvChanged, EnvConfig } from '../src/contracts/env';
import { success } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => { assert.equal(result.ok, false); return !result.ok ? result.error.code : ''; };
const path = '/mock/operations/.env';
const original = '\uFEFF# synthetic original\r\nA=first\r\n';
async function setup(file: MockEnvFile = { displayPath: path, state: 'present', text: original, identity: 'first-inode', mode: 0o640 }) {
  const workspace = createMockEnvWorkspace({ getProject: () => success({ id: id(1) }), files: [file], selections: [path] });
  const client = workspace.createClient();
  const selection = take(await client.chooseTarget({ mode: file.state === 'missing' ? 'new' : 'existing' }));
  const target = take(await client.registerTarget({ id: id(2), projectId: id(1), selectionId: selection.selectionId! }));
  const config = async (n: number, text: string) => take(await client.createConfig({ id: id(n), targetId: target.id, name: `synthetic ${n}`, text }));
  const prepare = async (items: EnvConfig[], extra = {}) => client.prepareApply({
    targetId: target.id, configs: items.map(c => ({ id: c.id, revision: c.revision })),
    preferenceRevision: take(await client.getPreferences()).revision, choices: [], ...extra,
  });
  const observe = async () => take(await client.observe({ targetId: target.id }));
  return { workspace, client, target, config, prepare, observe };
}

test('preview and abandonment preserve the file; single unsupported text applies exactly and restore retains first bytes', async () => {
  const f = await setup(), events: EnvChanged[] = [];
  f.client.subscribe(event => events.push(event));
  const config = await f.config(3, '# literal syntax\r\nunsupported: $(synthetic)\r\n');
  const before = await f.observe();
  const preview = take(await f.prepare([config]));
  assert.ok(envPreparationSchema.safeParse(preview).success);
  assert.equal(preview.ready, true);
  assert.equal(preview.text, config.text);
  assert.deepEqual(await f.observe(), before);
  const applied = take(await f.client.commit({ operationId: id(10), preparationId: preview.id }));
  assert.ok(envOperationSchema.safeParse(applied).success);
  assert.deepEqual({ outcome: applied.outcome, changed: applied.changed, current: applied.current },
    { outcome: 'committed', changed: true, current: 'matchesIntended' });
  const after = await f.observe();
  assert.equal(after.text, config.text);
  assert.equal(after.target.externalChange, false);
  assert.equal(after.target.observed.state === 'present' && after.target.observed.mode, 0o640);
  assert.notDeepEqual(after.target.observed, before.target.observed);
  const restore = take(await f.client.prepareRestore({ targetId: f.target.id }));
  assert.equal(restore.text, original);
  take(await f.client.commit({ operationId: id(11), preparationId: restore.id }));
  assert.equal((await f.observe()).text, original);
  assert.deepEqual(f.workspace.readOriginal(f.target.id), new TextEncoder().encode(original));
  assert.equal(events.filter(event => event.reason === 'applied').length, 1);
  assert.equal(events.filter(event => event.reason === 'restored').length, 1);
  assert.deepEqual(events.map(event => event.reason), ['config', 'applied', 'restored']);
  assert.ok(events.every(event => !JSON.stringify(event).includes('synthetic')));
});

test('ordered merge defaults to manual conflicts and applies selected sources or global laterWins', async () => {
  const f = await setup();
  const a = await f.config(3, 'A=left\nONLY_LEFT=one\n'), b = await f.config(4, 'A=right\nONLY_RIGHT=two\n');
  const unresolved = take(await f.prepare([a, b]));
  assert.equal(unresolved.ready, false);
  assert.equal(unresolved.text, null);
  assert.equal(code(await f.client.commit({ operationId: id(10), preparationId: unresolved.id })), 'ENV_PREPARATION_STALE');
  const conflict = unresolved.conflicts[0]!;
  assert.equal(conflict.key, 'A');
  const manual = take(await f.prepare([a, b], { choices: [{ key: 'A', ...conflict.sources[0]! }] }));
  assert.equal(manual.text, 'A=left\nONLY_LEFT=one\nONLY_RIGHT=two\n');
  take(await f.client.setPreferences({ expectedRevision: 1, laterWins: true }));
  const forward = take(await f.prepare([a, b]));
  assert.equal(forward.text, 'ONLY_LEFT=one\nA=right\nONLY_RIGHT=two\n');
  const reverse = take(await f.prepare([b, a]));
  assert.equal(reverse.text, 'ONLY_RIGHT=two\nA=left\nONLY_LEFT=one\n');
  take(await f.client.commit({ operationId: id(11), preparationId: reverse.id }));
  assert.equal((await f.observe()).text, reverse.text);
});

test('configuration and preference changes invalidate preparations, including restore', async () => {
  const f = await setup(), config = await f.config(3, 'A=next\n');
  const prepared = take(await f.prepare([config]));
  const updated = take(await f.client.updateConfig({ id: config.id, expectedRevision: 1, changes: { text: 'A=newer\n' } }));
  assert.equal(code(await f.client.commit({ operationId: id(10), preparationId: prepared.id })), 'ENV_PREPARATION_STALE');
  assert.equal(code(await f.prepare([config])), 'ENV_CONFLICT');
  const ready = take(await f.prepare([updated]));
  take(await f.client.setPreferences({ expectedRevision: 1, laterWins: true }));
  assert.equal(code(await f.client.commit({ operationId: id(11), preparationId: ready.id })), 'ENV_PREPARATION_STALE');
  assert.equal(code(await f.prepare([updated], { preferenceRevision: 1 })), 'ENV_CONFLICT');
  const restore = take(await f.client.prepareRestore({ targetId: f.target.id }));
  take(await f.client.setPreferences({ expectedRevision: 2, laterWins: false }));
  assert.equal(code(await f.client.commit({ operationId: id(12), preparationId: restore.id })), 'ENV_PREPARATION_STALE');
  assert.equal((await f.observe()).text, original);
});

test('fresh observation is required and external overwrite acknowledgement binds one exact observation', async () => {
  const f = await setup(), config = await f.config(3, 'A=next\n');
  const before = take(await f.prepare([config]));
  await f.workspace.setFile({ displayPath: path, state: 'present', text: 'A=external\n' });
  assert.equal(code(await f.client.commit({ operationId: id(10), preparationId: before.id })), 'ENV_PREPARATION_STALE');
  const blocked = take(await f.prepare([config]));
  assert.equal(blocked.ready, false);
  assert.equal(blocked.requiresOverwrite, true);
  assert.equal(code(await f.prepare([config], { overwriteObservationRevision: 1 })), 'ENV_OBSERVATION_STALE');
  const acknowledged = take(await f.prepare([config], { overwriteObservationRevision: blocked.observationRevision }));
  assert.equal(acknowledged.ready, true);
  await f.workspace.setFile({ displayPath: path, state: 'present', text: 'A=external\n', identity: 'replaced-inode' });
  assert.equal(code(await f.client.commit({ operationId: id(11), preparationId: acknowledged.id })), 'ENV_PREPARATION_STALE');
  const latest = await f.observe();
  const ready = take(await f.prepare([config], { overwriteObservationRevision: latest.target.observationRevision }));
  take(await f.client.commit({ operationId: id(12), preparationId: ready.id }));
  assert.equal((await f.observe()).target.externalChange, false);
  assert.deepEqual(f.workspace.readOriginal(f.target.id), new TextEncoder().encode(original));
});

test('latest preparation wins across clients and a preparation is consumed only once', async () => {
  const f = await setup(), config = await f.config(3, 'A=next\n');
  const first = take(await f.prepare([config]));
  const second = take(await f.workspace.createClient().prepareRestore({ targetId: f.target.id }));
  assert.equal(code(await f.client.commit({ operationId: id(10), preparationId: first.id })), 'ENV_PREPARATION_STALE');
  take(await f.client.commit({ operationId: id(11), preparationId: second.id }));
  assert.equal(code(await f.client.commit({ operationId: id(12), preparationId: second.id })), 'ENV_PREPARATION_STALE');
});

test('zero bytes and missing targets apply, restore first emptiness, and preserve original absence', async () => {
  const empty = await setup({ displayPath: path, state: 'present', text: '' });
  const config = await empty.config(3, 'A=temporary');
  const prepared = take(await empty.prepare([config]));
  take(await empty.client.commit({ operationId: id(10), preparationId: prepared.id }));
  const restore = take(await empty.client.prepareRestore({ targetId: empty.target.id }));
  assert.equal(restore.ready, true);
  assert.equal(restore.text, '');
  take(await empty.client.commit({ operationId: id(11), preparationId: restore.id }));
  assert.equal((await empty.observe()).text, '');
  const absent = await setup({ displayPath: path, state: 'missing' });
  assert.equal(code(await absent.client.prepareRestore({ targetId: absent.target.id })), 'ENV_ORIGINAL_UNAVAILABLE');
  const blank = await absent.config(3, '');
  const apply = take(await absent.prepare([blank]));
  assert.equal(apply.ready, true);
  take(await absent.client.commit({ operationId: id(10), preparationId: apply.id }));
  const created = await absent.observe();
  assert.equal(created.text, '');
  assert.equal(created.target.observed.state === 'present' && created.target.observed.mode, 0o600);
  assert.equal(code(await absent.client.prepareRestore({ targetId: absent.target.id })), 'ENV_ORIGINAL_UNAVAILABLE');
  assert.equal(absent.workspace.readOriginal(absent.target.id), null);
});

test('no-op preserves file identity; replay and operation query report current state without reapplying', async () => {
  const f = await setup(), initial = take(await f.client.listConfigs({ targetId: f.target.id }))[0]!;
  const before = await f.observe(), prepared = take(await f.prepare([initial]));
  const request = { operationId: id(10), preparationId: prepared.id };
  const operation = take(await f.client.commit(request));
  assert.equal(operation.changed, false);
  assert.deepEqual((await f.observe()).target.observed, before.target.observed);
  assert.deepEqual(take(await f.client.commit(request)), operation);
  assert.equal(code(await f.client.commit({ ...request, preparationId: id(99) })), 'ENV_OPERATION_MISMATCH');
  const events: EnvChanged[] = [];
  f.client.subscribe(event => events.push(event));
  await f.workspace.setFile({ displayPath: path, state: 'present', text: 'A=external' });
  const queried = take(await f.client.getOperation({ operationId: operation.id }));
  assert.equal(queried.outcome, 'committed');
  assert.equal(queried.current, 'different');
  assert.deepEqual(events.map(event => event.reason), ['observation']);
  assert.equal(take(await f.client.commit(request)).current, 'different');
  assert.equal((await f.observe()).text, 'A=external');
  await f.workspace.setFile({ displayPath: path, state: 'missing' });
  assert.equal(take(await f.client.getOperation({ operationId: operation.id })).current, 'missing');
  await f.workspace.setFile({ displayPath: path, state: 'unavailable', reason: 'permission' });
  assert.equal(take(await f.client.getOperation({ operationId: operation.id })).current, 'unavailable');
  assert.equal(code(await f.client.getOperation({ operationId: id(99) })), 'ENV_NOT_FOUND');
});

test('operation query matches intended bytes before before-bytes and unavailable files cannot prepare', async () => {
  const f = await setup(), config = await f.config(3, 'A=next');
  const prepared = take(await f.prepare([config]));
  const operation = take(await f.client.commit({ operationId: id(10), preparationId: prepared.id }));
  await f.workspace.setFile({ displayPath: path, state: 'present', text: original, identity: 'external-restore' });
  assert.equal(take(await f.client.getOperation({ operationId: operation.id })).current, 'matchesBefore');
  await f.workspace.setFile({ displayPath: path, state: 'present', text: config.text, identity: 'external-apply' });
  assert.equal(take(await f.client.getOperation({ operationId: operation.id })).current, 'matchesIntended');
  await f.workspace.setFile({ displayPath: path, state: 'unavailable', reason: 'io' });
  assert.equal(code(await f.prepare([config])), 'FILE_UNAVAILABLE');
  assert.equal(code(await f.client.prepareRestore({ targetId: f.target.id })), 'FILE_UNAVAILABLE');
});
