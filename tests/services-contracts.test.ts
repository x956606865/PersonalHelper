import assert from 'node:assert/strict';
import test from 'node:test';
import { serviceRuntimeChangedSchema, serviceRuntimeSchema, SERVICE_LIMITS } from '../src/contracts/services';
import { interruptedServices, parseServicesReply, servicesEventSchema, validateServicesInput } from '../src/contracts/services-wire';
import { taskErrorSchema } from '../src/contracts/result';

const id = (n: number) => `5e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-10-21T02:00:00.000Z';
const create = {
  id: id(1), projectId: id(2), name: ' API ', startCommand: 'npm run dev', stopCommand: null,
  directorySelectionId: id(3), ports: [3000, 9229], actions: [{ id: id(4), name: '构建', command: 'npm run build' }],
};

test('service definitions validate A5 limits and never accept a directory path or ad-hoc command from the UI', () => {
  assert.equal(validateServicesInput('services.create', create).ok, true);
  for (const changes of [
    { directory: '/tmp/project' }, { name: '   ' }, { name: 'x'.repeat(SERVICE_LIMITS.name + 1) },
    { startCommand: ' \n' }, { startCommand: 'a\0b' }, { startCommand: 'x'.repeat(SERVICE_LIMITS.command + 1) },
    { ports: [0] }, { ports: [65536] }, { ports: [80, 80] }, { ports: [1.5] },
    { ports: Array.from({ length: SERVICE_LIMITS.ports + 1 }, (_, i) => 1000 + i) },
    { actions: [create.actions[0], create.actions[0]] },
    { actions: Array.from({ length: SERVICE_LIMITS.actions + 1 }, (_, i) => ({ id: id(100 + i), name: 'a', command: 'b' })) },
  ]) assert.equal(validateServicesInput('services.create', { ...create, ...changes }).ok, false, JSON.stringify(changes));
  assert.equal(validateServicesInput('services.update', { id: id(1), expectedRevision: 1, changes: {} }).ok, false);
  assert.equal(validateServicesInput('services.update', { id: id(1), expectedRevision: 1, changes: { stopCommand: null } }).ok, true);
  assert.equal(validateServicesInput('services.start', { serviceId: id(1), command: 'rm -rf /' }).ok, false);
  assert.equal(validateServicesInput('services.runAction', { serviceId: id(1), actionId: id(4) }).ok, true);
  assert.equal(validateServicesInput('services.reorder', { projectId: id(2),
    services: [{ id: id(1), expectedRevision: 1 }, { id: id(1), expectedRevision: 1 }] }).ok, false);
});

test('runtime states carry only the fields their state allows', () => {
  const runtime = { serviceId: id(1), projectId: id(2), run: { state: 'idle' }, actions: [], orphans: [], ports: [], background: null };
  assert.equal(serviceRuntimeSchema.safeParse(runtime).success, true);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'running', runId: id(5), pid: 42, startedAt: at } }).success, true);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'idle', pid: 42 } }).success, false);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'exited', runId: id(5), startedAt: at, endedAt: at,
    exitCode: 3, signal: null } }).success, true);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'start_failed', runId: id(5), endedAt: at,
    reason: 'identity_permission', message: '私钥权限 0644 过宽' } }).success, true);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'start_failed', runId: id(5), endedAt: at,
    reason: 'ssh_file_missing', message: '私钥不存在' } }).success, true);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, run: { state: 'start_failed', runId: id(5), endedAt: at,
    reason: 'unknown_reason', message: 'bad' } }).success, false);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, actions: [{ actionId: id(4), run: { state: 'idle' } }] }).success, false);
  assert.equal(serviceRuntimeSchema.safeParse({ ...runtime, ports: [{ port: 3000, state: 'open', checkedAt: null }] }).success, false);
  assert.equal(servicesEventSchema.safeParse({ type: 'services.changed', projectId: id(2), serviceId: null, reason: 'reordered' }).success, true);
  assert.equal(serviceRuntimeChangedSchema.safeParse({ type: 'services.runtime', runtime, command: 'npm run dev' }).success, false);
});

test('replies must belong to the originating request and interrupted writes are never reported as not committed', () => {
  const runtime = { serviceId: id(1), projectId: id(2), run: { state: 'running', runId: id(5), pid: 42, startedAt: at },
    actions: [], orphans: [], ports: [], background: null };
  assert.ok(parseServicesReply('services.start', { ok: true, value: runtime }, { serviceId: id(1) }));
  assert.equal(parseServicesReply('services.start', { ok: true, value: { ...runtime, serviceId: id(9) } }, { serviceId: id(1) }), undefined);
  const busy = { code: 'SERVICE_BUSY', writeOutcome: 'not_committed', message: 'busy', serviceId: id(1), reason: 'orphaned' };
  assert.equal(taskErrorSchema.safeParse(busy).success, true);
  assert.ok(parseServicesReply('services.start', { ok: false, error: busy }, { serviceId: id(1) }));
  assert.equal(parseServicesReply('services.start', { ok: false, error: { ...busy, serviceId: id(9) } }, { serviceId: id(1) }), undefined);
  const definition = { id: id(1), projectId: id(2), name: 'API', kind: 'foreground' as const, statusCommand: null, environment: { variables: [], path: [] }, startCommand: 'npm run dev', stopCommand: null,
    directory: '/tmp/project', ports: [], actions: [], position: 0, revision: 1 };
  assert.ok(parseServicesReply('services.create', { ok: true, value: definition }, create));
  assert.equal(parseServicesReply('services.create', { ok: true, value: { ...definition, revision: 2 } }, create), undefined);
  assert.equal(parseServicesReply('services.reorder', { ok: true, value: [definition] },
    { projectId: id(2), services: [{ id: id(1), expectedRevision: 1 }, { id: id(3), expectedRevision: 1 }] }), undefined);
  assert.equal(interruptedServices('services.start').ok, false);
  const start = interruptedServices('services.start');
  assert.equal(!start.ok && start.error.writeOutcome, 'unknown');
  const list = interruptedServices('services.list');
  assert.equal(!list.ok && list.error.code, 'CORE_UNAVAILABLE');
});
