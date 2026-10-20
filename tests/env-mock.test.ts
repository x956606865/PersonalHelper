import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createMockEnvWorkspace } from '../src/mocks/env';
import type { MockEnvFile } from '../src/mocks/env';
import { sampleEnvFiles } from '../src/mocks/env-fixtures';
import { envChangedSchema, envTargetSchema } from '../src/contracts/env';
import type { EnvChanged, EnvClient } from '../src/contracts/env';
import { success } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>): string => { assert.equal(result.ok, false); return !result.ok ? result.error.code : ''; };
const existing: MockEnvFile = { displayPath: '/mock/project/.env', state: 'present', text: '\uFEFF# demo\r\nA=one\r\n', locationKey: 'project-env' };
const missing: MockEnvFile = { displayPath: '/mock/project/new.env', state: 'missing' };
const getProject = (projectId: string): Result<unknown> => projectId === id(1) || projectId === id(2)
  ? success({ id: projectId, status: projectId === id(2) ? 'archived' : 'active' })
  : { ok: false, error: { code: 'PROJECT_NOT_FOUND', projectId, writeOutcome: 'not_committed', message: 'Missing project.' } };
async function register(client: EnvClient, targetId = id(3), projectId = id(1), mode: 'existing' | 'new' = 'existing') {
  const selected = take(await client.chooseTarget({ mode }));
  assert.ok(selected.selectionId);
  return take(await client.registerTarget({ id: targetId, projectId, selectionId: selected.selectionId }));
}

test('explicit selection, immutable first bytes, aliases and simultaneous clients share one registration', async () => {
  const alias: MockEnvFile = { ...existing, displayPath: '/mock/project/.ENV' };
  const workspace = createMockEnvWorkspace({ getProject, files: [existing, alias], selections: [existing.displayPath, alias.displayPath] });
  const first = workspace.createClient(), second = workspace.createClient(), events: EnvChanged[] = [];
  first.subscribe(event => events.push(event));
  const [target, duplicate] = await Promise.all([register(first), register(second, id(4), id(2))]);
  assert.deepEqual(duplicate, target);
  assert.equal(target.id, id(3));
  assert.equal(target.displayPath, existing.displayPath);
  assert.equal(target.revision, 2);
  assert.equal(target.initialization, 'ready');
  assert.deepEqual(target.original, { state: 'present', bytes: new TextEncoder().encode(existing.text).length,
    digest: createHash('sha256').update(existing.text).digest('hex') });
  assert.ok(envTargetSchema.safeParse(target).success);
  assert.equal(take(await first.listConfigs({ targetId: target.id }))[0]?.text, existing.text);
  assert.equal(take(await first.listConfigs({ targetId: target.id }))[0]?.id, target.id);
  assert.deepEqual(take(await second.listTargets({ projectId: id(2) })), []);
  const original = workspace.readOriginal(target.id);
  assert.deepEqual(original, new TextEncoder().encode(existing.text));
  original![0] = 0;
  assert.deepEqual(workspace.readOriginal(target.id), new TextEncoder().encode(existing.text));
  target.original = { state: 'absent-at-registration' };
  assert.equal(take(await first.getTarget({ targetId: target.id })).original.state, 'present');
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.ok(envChangedSchema.safeParse(event).success);
    assert.deepEqual(Object.keys(event).sort(), ['reason', 'revision', 'targetId', 'type']);
  }
});

test('cancelled, consumed and foreign selections fail; stable IDs recover through lookup or reselection', async () => {
  const workspace = createMockEnvWorkspace({ getProject, files: [existing, missing], selections: [null, existing.displayPath] });
  const first = workspace.createClient(), second = workspace.createClient();
  assert.deepEqual(take(await first.chooseTarget({ mode: 'existing' })), { canceled: true, selectionId: null, displayPath: null });
  const selection = take(await first.chooseTarget({ mode: 'existing' }));
  const request = { id: id(3), projectId: id(1), selectionId: selection.selectionId! };
  assert.equal(code(await second.registerTarget(request)), 'SELECTION_EXPIRED');
  const target = take(await first.registerTarget(request));
  assert.equal(code(await first.registerTarget(request)), 'SELECTION_EXPIRED');
  assert.deepEqual(take(await first.getTarget({ targetId: target.id })), target);
  assert.equal(code(await first.registerTarget({ ...request, id: id(4) })), 'SELECTION_EXPIRED');
  workspace.queueSelection(existing.displayPath);
  assert.deepEqual(await register(first), target);
  workspace.queueSelection(missing.displayPath);
  const next = take(await first.chooseTarget({ mode: 'new' }));
  assert.equal(code(await first.registerTarget({ ...request, selectionId: next.selectionId! })), 'ENV_ALREADY_EXISTS');
});

test('missing targets and archived projects retain first absence after all configurations are deleted', async () => {
  const workspace = createMockEnvWorkspace({ getProject, files: [missing], selections: [missing.displayPath] });
  const client = workspace.createClient();
  const target = await register(client, id(3), id(2), 'new');
  assert.equal(target.original.state, 'absent-at-registration');
  assert.equal(take(await client.observe({ targetId: target.id })).text, null);
  assert.equal(take(await client.listConfigs({ targetId: target.id }))[0]?.text, '');
  take(await client.deleteConfig({ id: target.id, expectedRevision: 1 }));
  await workspace.setFile({ ...missing, state: 'present', text: 'A=later' });
  workspace.queueSelection(missing.displayPath);
  assert.equal((await register(client, id(4), id(1))).id, target.id);
  assert.deepEqual(take(await client.listConfigs({ targetId: target.id })), []);
  assert.equal(take(await client.getTarget({ targetId: target.id })).original.state, 'absent-at-registration');
  assert.equal(workspace.readOriginal(target.id), null);
  assert.equal(code(await client.listTargets({ projectId: id(99) })), 'PROJECT_NOT_FOUND');
});

test('config CRUD trims unique target-scoped names, preserves raw syntax and rejects stale edits', async () => {
  const workspace = createMockEnvWorkspace({ getProject, files: [existing, missing], selections: [existing.displayPath, missing.displayPath] });
  const first = workspace.createClient(), second = workspace.createClient();
  await register(first);
  await register(second, id(4), id(1), 'new');
  const request = { id: id(5), targetId: id(3), name: '  staging  ', text: 'unsupported: $(literal)\r\n' };
  const config = take(await first.createConfig(request));
  assert.equal(config.name, 'staging');
  assert.deepEqual(take(await second.createConfig(request)), config);
  assert.equal(code(await first.createConfig({ ...request, id: id(6) })), 'ENV_ALREADY_EXISTS');
  take(await first.createConfig({ ...request, id: id(6), targetId: id(4) }));
  take(await first.createConfig({ ...request, id: id(7), name: 'Staging' }));
  assert.equal(code(await first.createConfig({ ...request, id: id(8), name: ' ' })), 'VALIDATION_ERROR');
  assert.equal(code(await first.createConfig({ ...request, id: id(8), text: 'A=\0' })), 'VALIDATION_ERROR');
  assert.equal(code(await first.updateConfig({ id: id(5), expectedRevision: 1, changes: { name: 'Staging' } })), 'ENV_ALREADY_EXISTS');
  assert.equal(take(await first.updateConfig({ id: id(5), expectedRevision: 1, changes: { text: config.text } })).revision, 1);
  assert.equal(take(await first.updateConfig({ id: id(5), expectedRevision: 1, changes: { text: 'A=edited' } })).revision, 2);
  assert.equal(code(await second.updateConfig({ id: id(5), expectedRevision: 1, changes: { text: 'A=stale' } })), 'ENV_CONFLICT');
  assert.equal(code(await second.deleteConfig({ id: id(5), expectedRevision: 1 })), 'ENV_CONFLICT');
  take(await first.deleteConfig({ id: id(5), expectedRevision: 2 }));
  assert.equal(code(await first.deleteConfig({ id: id(5), expectedRevision: 2 })), 'ENV_NOT_FOUND');
  assert.equal(take(await first.observe({ targetId: id(3) })).text, existing.text);
});

test('preferences and observations are shared, revisions advance only on changes, events contain no text', async () => {
  const workspace = createMockEnvWorkspace({ getProject, files: [existing], selections: [existing.displayPath] });
  const first = workspace.createClient(), second = workspace.createClient(), events: EnvChanged[] = [];
  await register(first);
  const unsubscribe = second.subscribe(event => events.push(event));
  assert.deepEqual(take(await first.getPreferences()), { laterWins: false, revision: 1 });
  assert.deepEqual(take(await first.setPreferences({ expectedRevision: 1, laterWins: false })), { laterWins: false, revision: 1 });
  take(await first.setPreferences({ expectedRevision: 1, laterWins: true }));
  assert.equal(code(await second.setPreferences({ expectedRevision: 1, laterWins: false })), 'ENV_CONFLICT');
  assert.equal(take(await second.getPreferences()).laterWins, true);
  await workspace.setFile({ ...existing, text: 'A=external' });
  const observed = take(await second.observe({ targetId: id(3) }));
  assert.equal(observed.text, 'A=external');
  assert.equal(observed.target.observationRevision, 2);
  assert.equal(observed.target.externalChange, true);
  assert.equal(take(await second.observe({ targetId: id(3) })).target.observationRevision, 2);
  assert.deepEqual(workspace.readOriginal(id(3)), new TextEncoder().encode(existing.text));
  await workspace.setFile({ displayPath: existing.displayPath, locationKey: existing.locationKey, state: 'unavailable', reason: 'permission' });
  const unavailable = take(await first.observe({ targetId: id(3) }));
  assert.deepEqual(unavailable.target.observed, { state: 'unavailable', reason: 'permission' });
  assert.equal(unavailable.text, null);
  assert.deepEqual(events.map(event => event.reason), ['preferences', 'observation', 'observation']);
  assert.ok(events.every(event => !JSON.stringify(event).includes('A=')));
  unsubscribe();
  take(await first.setPreferences({ expectedRevision: 2, laterWins: false }));
  assert.equal(events.length, 3);
});

test('invalid original encoding is explicit and operation lookups report the relevant missing state', async () => {
  const invalid = { ...existing, text: 'A=\0' };
  const workspace = createMockEnvWorkspace({ getProject, files: [invalid], selections: [invalid.displayPath] });
  const client = workspace.createClient();
  const selection = take(await client.chooseTarget({ mode: 'existing' }));
  assert.equal(code(await client.registerTarget({ id: id(3), projectId: id(1), selectionId: selection.selectionId! })), 'ENV_ENCODING');
  assert.deepEqual(take(await client.listTargets({ projectId: id(1) })), []);
  const missingResults = await Promise.all([
    client.prepareApply({ targetId: id(3), configs: [{ id: id(3), revision: 1 }], preferenceRevision: 1, choices: [] }),
    client.prepareRestore({ targetId: id(3) }), client.commit({ operationId: id(4), preparationId: id(5) }),
    client.importObserved({ targetId: id(3), observationRevision: 1, configId: id(6) }),
    client.ignoreObserved({ targetId: id(3), observationRevision: 1 }), client.getOperation({ operationId: id(4) }),
  ]);
  assert.deepEqual(missingResults.map(code), ['ENV_NOT_FOUND', 'ENV_NOT_FOUND', 'ENV_PREPARATION_STALE',
    'CORE_UNAVAILABLE', 'CORE_UNAVAILABLE', 'ENV_NOT_FOUND']);
  assert.ok(sampleEnvFiles().every(file => file.displayPath.startsWith('/mock/')));
});
