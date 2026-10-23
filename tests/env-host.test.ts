import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvHost } from '../src/main/env-host';
import { ENV_METADATA_NOTICE } from '../src/contracts/env';
import type { EnvSelection } from '../src/contracts/env';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(r: Result<T>): T => { assert.ok(r.ok); return r.value; };
test('native selection capabilities are single-use and bound to live windows; raw paths cannot cross the public API', async () => {
  const calls: { operation: string; input: unknown }[] = [], alive = new Set([1, 2]);
  const host = new EnvHost({
    isWindowAlive: windowId => alive.has(windowId),
    chooseTarget: async () => '/synthetic/.env',
    request: async (operation, input) => { calls.push({ operation, input }); return { ok: false,
      error: { code: 'PROJECT_NOT_FOUND', projectId: id(1), writeOutcome: 'not_committed', message: 'missing' } }; },
  });
  const chosen = take(await host.request(1, 'env.chooseTarget', { mode: 'existing' })) as EnvSelection;
  assert.equal(chosen.displayPath, '/synthetic/.env');
  const input = { id: id(2), projectId: id(1), selectionId: chosen.selectionId };
  assert.equal((await host.request(2, 'env.registerTarget', input)).ok, false);
  assert.equal(calls.length, 0);
  await host.request(1, 'env.registerTarget', input);
  assert.deepEqual(calls, [{ operation: 'env.registerFile', input: { id: id(2), projectId: id(1), sourcePath: '/synthetic/.env' } }]);
  const reused = await host.request(1, 'env.registerTarget', input);
  assert.ok(!reused.ok && reused.error.code === 'SELECTION_EXPIRED');
  assert.equal((await host.request(1, 'env.registerTarget', { ...input, sourcePath: '/other' })).ok, false);
  assert.equal(calls.length, 1);
  const second = take(await host.request(1, 'env.chooseTarget', { mode: 'new' })) as EnvSelection;
  host.releaseWindow(1);
  assert.equal((await host.request(1, 'env.registerTarget', { ...input, selectionId: second.selectionId })).ok, false);
  alive.delete(2);
  assert.equal((await host.request(2, 'env.chooseTarget', { mode: 'existing' })).ok, false);
  await host.close();
  assert.equal((await host.request(1, 'env.chooseTarget', { mode: 'existing' })).ok, false);
});
test('cancel and closed-during-dialog requests never create usable selections', async () => {
  let resolve!: (value: string | null) => void;
  const host = new EnvHost({ isWindowAlive: () => true, request: async () => { throw new Error('unused'); },
    chooseTarget: () => new Promise(r => { resolve = r; }) });
  const pending = host.request(1, 'env.chooseTarget', { mode: 'new' });
  await host.close(); resolve('/synthetic/.env');
  const result = take(await pending) as EnvSelection;
  assert.deepEqual(result, { canceled: true, selectionId: null, displayPath: null });
});
test('ENV-R20: a committed apply reports the configs it merged, in order; an uncommitted one reports nothing', async () => {
  const written: { targetId: string; kind: string; configs: { id: string; revision: number }[] }[] = [];
  let outcome: 'committed' | 'not_committed' = 'committed';
  const host = new EnvHost({
    isWindowAlive: () => true, chooseTarget: async () => null,
    written: async (targetId, value) => { written.push({ targetId, ...value }); },
    request: async (operation, input) => {
      const req = input as Record<string, string>;
      if (operation === 'env.prepareApply') return { ok: true, value: { id: id(20), targetId: req.targetId, kind: 'apply', text: 'A=1\n',
        conflicts: [], diagnostics: [], ready: true, observationRevision: 1, snapshot: { state: 'missing' }, requiresOverwrite: false,
        metadataNotice: ENV_METADATA_NOTICE } };
      return { ok: true, value: { id: req.operationId, targetId: id(10), preparationId: req.preparationId, kind: 'apply', outcome,
        changed: outcome === 'committed' ? true : null, current: outcome === 'committed' ? 'matchesIntended' : 'matchesBefore' } };
    },
  });
  const configs = [{ id: id(12), revision: 3 }, { id: id(11), revision: 1 }];
  const prepare = () => host.request(1, 'env.prepareApply', { targetId: id(10), configs, preferenceRevision: 1, choices: [] });
  take(await prepare());
  take(await host.request(1, 'env.commit', { operationId: id(30), preparationId: id(20) }));
  assert.deepEqual(written, [{ targetId: id(10), kind: 'apply', configs }]);

  outcome = 'not_committed';
  take(await prepare());
  take(await host.request(1, 'env.commit', { operationId: id(31), preparationId: id(20) }));
  assert.equal(written.length, 1);
});
