import assert from 'node:assert/strict';
import test from 'node:test';
import { createServicesClient } from '../src/client/services-client';
import { runServicesExample, startAndConfirm } from '../src/examples/services-client';
import { createMockServicesWorkspace } from '../src/mocks/services';
import type { ServicesClient } from '../src/contracts/services';

const id = (n: number) => '5e700000-0000-4000-8000-' + String(n).padStart(12, '0');

test('the example runs the main path: create, start, restart, stop, action log and orphan handling', async () => {
  const report = await runServicesExample(() => {});
  assert.equal(report.emptyList, 0);
  assert.equal(report.created.directory, '/synthetic/project');
  assert.deepEqual(report.states, ['running', 'running', 'stopped']);
  assert.equal(report.busy, 'SERVICE_BUSY');
  // The view was reset by the restart, so only the second run and its stop command remain.
  assert.deepEqual(report.logLines, ['[mock] $ npm run dev', '[mock] $ npm run stop', '[mock] stopped']);
  assert.deepEqual(report.actionLog, ['[mock] $ npm run build', '[mock] done']);
  assert.equal(report.orphanBlocked, 'SERVICE_BUSY');
  assert.equal(report.orphansAfterStop, 0);
  assert.ok(report.events > 0);
});

test('a lost start reply is settled by re-reading runtime, and start is never sent twice', async () => {
  const workspace = createMockServicesWorkspace({ getProject: () => ({ ok: true, value: { status: 'active' } }),
    initialServices: [{ id: id(1), projectId: id(2), name: 'API', autoStart: false, kind: 'foreground' as const, statusCommand: null, environment: { variables: [], path: [] }, startCommand: 'npm run dev', stopCommand: null,
      directory: '/synthetic', ports: [], actions: [], position: 0, revision: 1 }] });
  const mock = workspace.createClient();
  let starts = 0;
  const client = createServicesClient({ onChanged: () => () => {}, onLog: () => () => {},
    invoke: async (operation, input) => {
      const method = operation.slice('services.'.length) as keyof ServicesClient;
      const reply = await (mock[method] as (value: unknown) => Promise<unknown>)(input);
      if (operation === 'services.start') { starts++; throw new Error('reply lost after the process started'); }
      return reply;
    } });
  const settled = await startAndConfirm(client, id(2), id(1));
  assert.ok(!settled.result.ok && settled.result.error.code === 'OUTCOME_UNKNOWN');
  assert.equal(settled.outcome, 'running');
  assert.equal(starts, 1);
});
