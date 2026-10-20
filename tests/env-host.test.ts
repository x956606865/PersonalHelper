import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvHost } from '../src/main/env-host';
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
