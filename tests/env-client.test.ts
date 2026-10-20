import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnvClient } from '../src/client/env-client';
import { ENV_METADATA_NOTICE } from '../src/contracts/env';
import type { EnvChanged, EnvClient, EnvConfig, EnvOperation, EnvPreparation, EnvTarget } from '../src/contracts/env';
import type { EnvWireOperation } from '../src/contracts/env-wire';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const target: EnvTarget = {
  id: id(1), projectId: id(2), displayPath: '/workspace/.env', revision: 1,
  initialization: 'ready', original: { state: 'absent-at-registration' },
  observationRevision: 1, observed: { state: 'missing' }, externalChange: false,
  ignoredObservationRevision: null, observationDegraded: false,
};
const config: EnvConfig = { id: id(3), targetId: target.id, name: 'Local', text: 'TOKEN=private\n', revision: 1 };
const preparation: EnvPreparation = {
  id: id(4), targetId: target.id, kind: 'apply', text: config.text, conflicts: [], diagnostics: [],
  ready: true, observationRevision: 1, snapshot: { state: 'missing' }, requiresOverwrite: false,
  metadataNotice: ENV_METADATA_NOTICE,
};
const operation: EnvOperation = {
  id: id(5), targetId: target.id, preparationId: preparation.id, kind: 'apply',
  outcome: 'committed', changed: true, current: 'matchesIntended',
};
type Case = { operation: EnvWireOperation; input: unknown; value: unknown; mutates?: true };
const cases: Case[] = [
  { operation: 'env.chooseTarget', input: { mode: 'new' }, value: { canceled: false, selectionId: id(6), displayPath: '/workspace/.env' } },
  { operation: 'env.registerTarget', input: { id: target.id, projectId: target.projectId, selectionId: id(6) }, value: target, mutates: true },
  { operation: 'env.listTargets', input: { projectId: target.projectId }, value: [target] },
  { operation: 'env.getTarget', input: { targetId: target.id }, value: target },
  { operation: 'env.listConfigs', input: { targetId: target.id }, value: [config] },
  { operation: 'env.createConfig', input: { id: config.id, targetId: target.id, name: config.name, text: config.text }, value: config, mutates: true },
  { operation: 'env.updateConfig', input: { id: config.id, expectedRevision: 1, changes: { name: 'Updated' } }, value: { ...config, name: 'Updated', revision: 2 }, mutates: true },
  { operation: 'env.deleteConfig', input: { id: config.id, expectedRevision: 1 }, value: { id: config.id, targetId: target.id }, mutates: true },
  { operation: 'env.getPreferences', input: {}, value: { laterWins: false, revision: 1 } },
  { operation: 'env.setPreferences', input: { expectedRevision: 1, laterWins: true }, value: { laterWins: true, revision: 2 }, mutates: true },
  { operation: 'env.prepareApply', input: { targetId: target.id, configs: [{ id: config.id, revision: 1 }], preferenceRevision: 1, choices: [] }, value: preparation },
  { operation: 'env.prepareRestore', input: { targetId: target.id }, value: { ...preparation, kind: 'restore' } },
  { operation: 'env.commit', input: { operationId: operation.id, preparationId: preparation.id }, value: operation, mutates: true },
  { operation: 'env.observe', input: { targetId: target.id }, value: { target, text: null } },
  { operation: 'env.importObserved', input: { targetId: target.id, observationRevision: 1, configId: config.id }, value: config, mutates: true },
  { operation: 'env.ignoreObserved', input: { targetId: target.id, observationRevision: 1 }, value: target, mutates: true },
  { operation: 'env.getOperation', input: { operationId: operation.id }, value: operation },
];
const invokeMethod = (client: EnvClient, name: EnvWireOperation, input: unknown) =>
  (client[name.slice(4) as Exclude<keyof EnvClient, 'subscribe'>] as (input: unknown) => Promise<Result<unknown>>)(input);
const noEvents = () => () => {};

test('all EnvClient methods route through their wire operation and return parsed results', async () => {
  for (const item of cases) {
    const calls: unknown[] = [];
    const client = createEnvClient({
      invoke: async (name, input) => { calls.push([name, input]); return { ok: true, value: item.value }; },
      onChanged: noEvents,
    });
    assert.deepEqual(await invokeMethod(client, item.operation, item.input), { ok: true, value: item.value }, item.operation);
    assert.deepEqual(calls, [[item.operation, item.input]]);
  }
});

test('malformed and extra request fields fail before transport dispatch', async () => {
  let calls = 0;
  const client = createEnvClient({ invoke: async () => { calls++; return null; }, onChanged: noEvents });
  for (const item of cases.filter(item => item.operation !== 'env.getPreferences')) {
    for (const input of [null, { ...(item.input as object), unexpected: 'private' }]) {
      const result = await invokeMethod(client, item.operation, input);
      assert.ok(!result.ok && result.error.code === 'VALIDATION_ERROR', item.operation);
    }
  }
  assert.equal(calls, 0);
});

test('invalid or lost replies classify persistent writes separately from reads and session preparations without retry', async () => {
  for (const item of cases) {
    for (const reply of [null, { ok: true, value: {} }, new Error('lost reply')]) {
      let calls = 0;
      const client = createEnvClient({
        invoke: async () => { calls++; if (reply instanceof Error) throw reply; return reply; }, onChanged: noEvents,
      });
      const result = await invokeMethod(client, item.operation, item.input);
      assert.ok(!result.ok);
      assert.equal(result.error.code, item.mutates ? 'OUTCOME_UNKNOWN' : 'CORE_UNAVAILABLE', item.operation);
      assert.equal(result.error.writeOutcome, item.mutates ? 'unknown' : 'not_committed');
      assert.equal('operationId' in result.error ? result.error.operationId : undefined,
        item.operation === 'env.commit' ? operation.id : undefined);
      assert.equal(calls, 1);
    }
  }
});

test('misassociated target, config and operation replies never count as success', async () => {
  const mismatches = [
    { name: 'env.getTarget', input: { targetId: target.id }, value: { ...target, id: id(9) }, code: 'CORE_UNAVAILABLE' },
    { name: 'env.createConfig', input: cases[5]!.input, value: { ...config, targetId: id(9) }, code: 'OUTCOME_UNKNOWN' },
    { name: 'env.importObserved', input: cases[14]!.input, value: { ...config, id: id(9) }, code: 'OUTCOME_UNKNOWN' },
    { name: 'env.prepareApply', input: cases[10]!.input, value: { ...preparation, targetId: id(9) }, code: 'CORE_UNAVAILABLE' },
    { name: 'env.commit', input: cases[12]!.input, value: { ...operation, id: id(9) }, code: 'OUTCOME_UNKNOWN' },
    { name: 'env.commit', input: cases[12]!.input, value: { ...operation, preparationId: id(9) }, code: 'OUTCOME_UNKNOWN' },
    { name: 'env.getOperation', input: cases[16]!.input, value: { ...operation, id: id(9) }, code: 'CORE_UNAVAILABLE' },
  ] as const;
  for (const item of mismatches) {
    const client = createEnvClient({ invoke: async () => ({ ok: true, value: item.value }), onChanged: noEvents });
    const result = await invokeMethod(client, item.name, item.input);
    assert.ok(!result.ok);
    assert.equal(result.error.code, item.code);
    if (item.name === 'env.commit') assert.ok(result.error.code === 'OUTCOME_UNKNOWN' && result.error.operationId === operation.id);
  }
});

test('caller and transport mutations cannot alter the captured request or response binding', async () => {
  const input = { operationId: operation.id, preparationId: preparation.id };
  let resolve!: (value: unknown) => void;
  let sent: unknown;
  const client = createEnvClient({
    invoke: async (_name, value) => { sent = value; return new Promise(done => { resolve = done; }); },
    onChanged: noEvents,
  });
  const pending = client.commit(input);
  input.operationId = id(9);
  assert.deepEqual(sent, { operationId: operation.id, preparationId: preparation.id });
  (sent as typeof input).operationId = id(9);
  resolve({ ok: true, value: { ...operation, id: id(9) } });
  const result = await pending;
  assert.ok(!result.ok && result.error.code === 'OUTCOME_UNKNOWN' && result.error.operationId === operation.id);

  const edit = { id: config.id, expectedRevision: 1, changes: { text: 'TOKEN=before' } };
  let sentEdit: unknown;
  const editClient = createEnvClient({
    invoke: async (_name, value) => { sentEdit = value; return new Promise(done => { resolve = done; }); },
    onChanged: noEvents,
  });
  const editing = editClient.updateConfig(edit);
  edit.changes.text = 'TOKEN=after';
  assert.equal((sentEdit as typeof edit).changes.text, 'TOKEN=before');
  (sentEdit as typeof edit).changes.text = 'TOKEN=after';
  resolve({ ok: true, value: { ...config, text: 'TOKEN=after', revision: 2 } });
  const edited = await editing;
  assert.ok(!edited.ok && edited.error.code === 'OUTCOME_UNKNOWN');
});

test('unknown commit errors always retain the caller operation ID and ordinary rejections pass through', async () => {
  for (const error of [
    { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'lost' },
    { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'lost', operationId: id(9) },
  ]) {
    const client = createEnvClient({ invoke: async () => ({ ok: false, error }), onChanged: noEvents });
    const result = await client.commit({ operationId: operation.id, preparationId: preparation.id });
    assert.ok(!result.ok && result.error.code === 'OUTCOME_UNKNOWN' && result.error.operationId === operation.id);
  }
  const rejected = { ok: false, error: { code: 'ENV_PREPARATION_STALE', writeOutcome: 'not_committed', message: 'refresh' } };
  const client = createEnvClient({ invoke: async () => rejected, onChanged: noEvents });
  assert.deepEqual(await client.commit({ operationId: operation.id, preparationId: preparation.id }), rejected);
});

test('event validation excludes secret values, listener exceptions are isolated, and unsubscribe detaches', () => {
  const listeners = new Set<(event: unknown) => void>();
  const client = createEnvClient({
    invoke: async () => null,
    onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const received: EnvChanged[] = [];
  const unsubscribeFailing = client.subscribe(() => { throw new Error('listener failed'); });
  const unsubscribe = client.subscribe(event => received.push(event));
  const emit = (event: unknown) => { for (const listener of listeners) listener(event); };
  const event: EnvChanged = { type: 'env.changed', targetId: target.id, revision: 1, reason: 'config' };
  emit(null);
  emit({ ...event, text: config.text });
  emit({ ...event, targetId: 'bad' });
  assert.deepEqual(received, []);
  assert.doesNotThrow(() => emit(event));
  assert.deepEqual(received, [event]);
  unsubscribe();
  emit(event);
  assert.equal(received.length, 1);
  unsubscribeFailing();
  assert.equal(listeners.size, 0);
});
