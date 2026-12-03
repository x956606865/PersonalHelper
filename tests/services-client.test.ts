import assert from 'node:assert/strict';
import test from 'node:test';
import { createServicesClient } from '../src/client/services-client';
import { createMockServicesWorkspace } from '../src/mocks/services';
import type { ServiceLogBatch } from '../src/contracts/services';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5e500000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const entry = (seq: number, text: string) => ({ seq, stream: 'stdout' as const, text, lineTruncated: false });

test('log batches that overtake the subscribe reply are replayed once, filtered by subscription, run and sequence', async () => {
  const logListeners = new Set<(batch: unknown) => void>();
  const calls: string[] = [];
  const runId = id(5), subscriptionId = id(6);
  const client = createServicesClient({
    onChanged: () => () => {},
    onLog: listener => { logListeners.add(listener); return () => { logListeners.delete(listener); }; },
    invoke: async (operation) => {
      calls.push(operation);
      if (operation === 'services.unsubscribeLog') return { ok: true, value: { subscriptionId } };
      // Main sends batches before the reply arrives: one already in the snapshot, one new, one for another subscription.
      for (const listener of logListeners) {
        listener({ type: 'services.log', subscriptionId, runId, reset: false, entries: [entry(2, 'in snapshot'), entry(3, 'new')] });
        listener({ type: 'services.log', subscriptionId: id(7), runId, reset: false, entries: [entry(4, 'other window')] });
      }
      return { ok: true, value: { subscriptionId, target: { serviceId: id(1), actionId: null },
        snapshot: { runId, truncated: false, entries: [entry(1, 'a'), entry(2, 'in snapshot')] } } };
    },
  });
  const batches: ServiceLogBatch[] = [];
  const opened = take(await client.openLog({ serviceId: id(1), actionId: null }, batch => batches.push(batch)));
  assert.deepEqual(opened.snapshot?.entries.map(item => item.text), ['a', 'in snapshot']);
  assert.deepEqual(batches.map(batch => batch.entries.map(item => item.text)), [['new']]);
  for (const listener of logListeners) {
    listener({ type: 'services.log', subscriptionId, runId: id(8), reset: false, entries: [entry(9, 'stale run')] });
    listener({ type: 'services.log', subscriptionId, runId: id(8), reset: true, entries: [] });
    listener({ type: 'services.log', subscriptionId, runId: id(8), reset: false, entries: [entry(1, 'restarted')] });
    listener({ type: 'services.log', subscriptionId, runId, reset: false, entries: [entry(4, 'old run late')] });
    listener({ notALog: true });
  }
  assert.deepEqual(batches.slice(1).map(batch => [batch.reset, batch.entries.map(item => item.text)]), [[true, []], [false, ['restarted']]]);
  await opened.close();
  assert.equal(logListeners.size, 0);
  assert.deepEqual(calls, ['services.subscribeLog', 'services.unsubscribeLog']);
});

test('malformed or mismatched replies become unknown for process operations and unavailable for reads', async () => {
  const client = createServicesClient({ onChanged: () => () => {}, onLog: () => () => {},
    invoke: async operation => operation === 'services.start' ? { ok: true, value: { serviceId: id(9) } } : Promise.reject(new Error('gone')) });
  const started = await client.start({ serviceId: id(1) });
  assert.ok(!started.ok && started.error.code === 'OUTCOME_UNKNOWN');
  const listed = await client.list({ projectId: id(1) });
  assert.ok(!listed.ok && listed.error.code === 'CORE_UNAVAILABLE');
  const invalid = await client.start({ serviceId: 'not-a-uuid' });
  assert.ok(!invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
});

test('Mock models archive, action concurrency and per-run synthetic logs without spawning anything', async () => {
  let status: 'active' | 'archived' = 'active';
  const mock = createMockServicesWorkspace({ getProject: () => ({ ok: true, value: { status } }), directories: ['/mock/project'], actionMs: 20 });
  const api = mock.createClient();
  const selection = take(await api.chooseDirectory()).selectionId!;
  take(await api.create({ id: id(1), projectId: id(2), name: 'API', startCommand: 'npm run dev', stopCommand: 'npm run stop',
    directorySelectionId: selection, ports: [3000], actions: [{ id: id(3), name: 'build', command: 'npm run build' }, { id: id(4), name: 'lint', command: 'npm run lint' }] }));
  const batches: ServiceLogBatch[] = [];
  take(await api.openLog({ serviceId: id(1), actionId: null }, batch => batches.push(batch)));
  const running = take(await api.start({ serviceId: id(1) }));
  assert.deepEqual([running.run.state, running.ports[0]?.state], ['running', 'listening']);
  take(await api.runAction({ serviceId: id(1), actionId: id(3) }));
  const busy = await api.runAction({ serviceId: id(1), actionId: id(4) });
  assert.ok(!busy.ok && busy.error.code === 'SERVICE_BUSY');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(take(await api.getRuntime({ projectId: id(2) }))[0]?.actions[0]?.run.state, 'exited');
  const stopped = take(await api.stop({ serviceId: id(1) }));
  assert.deepEqual([stopped.run.state, stopped.ports[0]?.state], ['stopped', 'not_listening']);
  assert.deepEqual(batches.flatMap(batch => batch.entries.map(item => item.text)), ['[mock] $ npm run dev', '[mock] $ npm run stop', '[mock] stopped']);
  status = 'archived';
  const archived = await api.start({ serviceId: id(1) });
  assert.ok(!archived.ok && archived.error.code === 'SERVICE_PROJECT_ARCHIVED');
});

test('Mock orphans block starts and deletion until stopped or released', async () => {
  const service = { id: id(1), projectId: id(2), name: 'API', autoStart: false, kind: 'foreground' as const, statusCommand: null, environment: { variables: [], path: [] }, startCommand: 'npm run dev', stopCommand: null, directory: '/mock/project',
    ports: [], actions: [], position: 0, revision: 1 };
  const mock = createMockServicesWorkspace({ getProject: () => ({ ok: true, value: { status: 'active' } }), initialServices: [service],
    orphans: [{ serviceId: id(1), runId: id(3), actionId: null, pid: 4242, startedAt: '2026-10-21T01:00:00.000Z' }] });
  const api = mock.createClient();
  assert.deepEqual(take(await api.getRuntime({ projectId: id(2) }))[0]?.orphans.map(item => item.runId), [id(3)]);
  const blocked = await api.start({ serviceId: id(1) });
  assert.ok(!blocked.ok && blocked.error.code === 'SERVICE_BUSY' && blocked.error.reason === 'orphaned');
  const deleting = await api.delete({ id: id(1), expectedRevision: 1 });
  assert.ok(!deleting.ok && deleting.error.code === 'SERVICE_BUSY');
  assert.deepEqual(take(await api.stopOrphan({ serviceId: id(1), runId: id(3) })).orphans, []);
  const again = await api.releaseOrphan({ serviceId: id(1), runId: id(3) });
  assert.ok(!again.ok && again.error.code === 'SERVICE_ORPHAN_NOT_FOUND');
  assert.equal(take(await api.start({ serviceId: id(1) })).run.state, 'running');
});
