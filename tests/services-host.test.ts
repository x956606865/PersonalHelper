import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ServicesHost } from '../src/main/services-host';
import { processGroupAlive, signalProcessGroup } from '../src/main/service-shell';
import { createServicesClient } from '../src/client/services-client';
import { createMockServicesWorkspace } from '../src/mocks/services';
import { SERVICES_CHANGED_CHANNEL, SERVICES_LOG_CHANNEL } from '../src/contracts/services-wire';
import type { ServicesCoreOperation } from '../src/contracts/services-wire';
import type { Result } from '../src/contracts/result';
import type { ServiceLogBatch, ServicePortStatus, ServiceRuntime, ServicesClient } from '../src/contracts/services';

const id = (n: number) => '5e400000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? 'ok' : result.error.code;
async function waitFor(check: () => boolean, label: string, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`); await new Promise(r => setTimeout(r, 20)); }
}

function setup(t: TestContext, options: { checkPort?: (port: number) => Promise<ServicePortStatus['state']>; statusIntervalMs?: number } = {}) {
  const root = path.resolve('.cache/services-host'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const project = path.join(directory, 'project'), home = path.join(directory, 'home');
  mkdirSync(project); mkdirSync(home);
  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'UTC' });
  take(store.createProject({ id: id(1), name: '项目' }));
  const alive = new Set([1, 2]);
  let visible = true;
  const sent: { windowId: number; channel: string; payload: unknown }[] = [];
  const dialogs: (string | null)[] = [];
  const host = new ServicesHost({
    request: async (operation: ServicesCoreOperation, input) =>
      (store.services as unknown as Record<string, (value: unknown) => unknown>)[operation.slice('services.'.length)]!(input),
    chooseDirectory: async () => dialogs.shift() ?? null,
    projectDirectory: async () => project,
    isWindowAlive: windowId => alive.has(windowId),
    anyWindowVisible: () => visible,
    send: (windowId, channel, payload) => sent.push({ windowId, channel, payload }),
    broadcast: (channel, payload) => { for (const windowId of alive) sent.push({ windowId, channel, payload }); },
    sessionId: randomUUID(), shell: () => '/bin/zsh',
    environment: () => ({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }),
    checkPort: options.checkPort, timings: { termMs: 800, killMs: 500, pollMs: 30, logBatchMs: 10, statusIntervalMs: options.statusIntervalMs },
  });
  t.after(() => {
    host.close();
    const pgids = take(store.services.listRuns({})).map(run => run.pgid);
    for (const pgid of pgids) signalProcessGroup(pgid, 'SIGKILL');
    store.close();
    rmSync(directory, { force: true, recursive: true });
    for (const pgid of pgids) assert.equal(processGroupAlive(pgid), false);
  });
  // A renderer client per window, wired to this host like the preload bridge.
  const client = (windowId: number): ServicesClient => createServicesClient({
    invoke: (operation, input) => host.request(windowId, operation, input),
    onChanged: listener => { const handler = (item: typeof sent[number]) => item.windowId === windowId && item.channel === SERVICES_CHANGED_CHANNEL && listener(item.payload);
      return subscribe(handler); },
    onLog: listener => { const handler = (item: typeof sent[number]) => item.windowId === windowId && item.channel === SERVICES_LOG_CHANNEL && listener(item.payload);
      return subscribe(handler); },
  });
  const handlers = new Set<(item: typeof sent[number]) => void>();
  const subscribe = (handler: (item: typeof sent[number]) => void) => { handlers.add(handler); return () => { handlers.delete(handler); }; };
  const push = sent.push.bind(sent);
  sent.push = (...items) => { for (const item of items) for (const handler of [...handlers]) handler(item); return push(...items); };
  return { store, host, client, project, dialogs, alive, sent, setVisible: (value: boolean) => { visible = value; } };
}
const definition = (selectionId: string, startCommand = 'echo hi; sleep 300', ports: number[] = []) => ({
  id: id(10), projectId: id(1), name: 'API', startCommand, stopCommand: null, directorySelectionId: selectionId, ports,
  actions: [{ id: id(11), name: 'build', command: 'echo built' }],
});

test('directory selections are window bound and single use; raw paths never cross the public API', async (t) => {
  const { client, project, dialogs } = setup(t);
  const first = client(1), second = client(2);
  dialogs.push(null);
  assert.deepEqual(take(await first.chooseDirectory()), { canceled: true, selectionId: null, displayPath: null });
  dialogs.push('relative/dir');
  assert.equal(take(await first.chooseDirectory()).canceled, true);
  dialogs.push(project);
  const chosen = take(await first.chooseDirectory());
  assert.equal(chosen.displayPath, project);
  assert.equal(code(await second.create(definition(chosen.selectionId!))), 'SELECTION_EXPIRED');
  assert.equal(code(await first.create({ ...definition(chosen.selectionId!), directory: '/etc' } as never)), 'VALIDATION_ERROR');
  const created = take(await first.create(definition(chosen.selectionId!)));
  assert.equal(created.directory, project);
  assert.equal(code(await first.create({ ...definition(chosen.selectionId!), id: id(12), actions: [] })), 'SELECTION_EXPIRED');
});

test('package scripts follow the project or the selected folder without consuming the selection', async t => {
  const { client, project, dialogs } = setup(t);
  const api = client(1);
  const lookup = { projectId: id(1), directorySelectionId: null };
  assert.deepEqual(take(await api.listPackageScripts(lookup)), []);
  writeFileSync(path.join(project, 'package.json'), JSON.stringify({
    packageManager: 'pnpm@10', scripts: { dev: 'vite', 'dev:api': 'node api.js', empty: '', invalid: 123 },
  }));
  assert.deepEqual(take(await api.listPackageScripts(lookup)), [
    { name: 'dev', command: 'pnpm run dev' }, { name: 'dev:api', command: 'pnpm run dev:api' },
  ]);
  const child = path.join(project, 'web'); mkdirSync(child); dialogs.push(child);
  const selectionId = take(await api.chooseDirectory()).selectionId!;
  const selected = { ...lookup, directorySelectionId: selectionId };
  const manifest = path.join(child, 'package.json');
  writeFileSync(manifest, '{');
  assert.equal(code(await api.listPackageScripts(selected)), 'FILE_UNAVAILABLE');
  writeFileSync(path.join(child, 'yarn.lock'), '');
  writeFileSync(manifest, JSON.stringify({ scripts: { 'dev web': 'vite' } }));
  assert.deepEqual(take(await api.listPackageScripts(selected)), [{ name: 'dev web', command: "yarn run 'dev web'" }]);
  assert.equal(code(await client(2).listPackageScripts(selected)), 'SELECTION_EXPIRED');
  assert.equal(take(await api.create(definition(selectionId))).directory, child);
  assert.equal(code(await api.listPackageScripts(selected)), 'SELECTION_EXPIRED');
});

test('runtime merges port checks, pauses while hidden, and log subscriptions resume from the snapshot across restarts', async (t) => {
  const checks: number[] = [];
  let open = false;
  const { client, project, dialogs, sent, setVisible, host } = setup(t, {
    checkPort: async port => { checks.push(port); return open ? 'listening' : 'not_listening'; }, statusIntervalMs: 60 });
  const api = client(1);
  dialogs.push(project);
  const selection = take(await api.chooseDirectory()).selectionId!;
  take(await api.create(definition(selection, 'echo "run $$"; sleep 300', [3000])));
  const before = take(await api.getRuntime({ projectId: id(1) }))[0]!;
  assert.deepEqual(before.ports, [{ port: 3000, state: 'unknown', checkedAt: null }]);

  const runtimes: ServiceRuntime[] = [];
  api.subscribe(event => { if (event.type === 'services.runtime') runtimes.push(event.runtime); });
  const watch = take(await api.watchStatus({ projectId: id(1) }));
  await waitFor(() => checks.length > 0, 'initial port check');
  open = true;
  await waitFor(() => runtimes.some(item => item.ports[0]?.state === 'listening'), 'listening announcement');
  setVisible(false);
  await new Promise(r => setTimeout(r, 30));
  const paused = checks.length;
  await new Promise(r => setTimeout(r, 200));
  assert.equal(checks.length, paused, 'checks continued while every window was hidden');
  setVisible(true);
  await watch.close();

  const batches: ServiceLogBatch[] = [];
  const opened = take(await api.openLog({ serviceId: id(10), actionId: null }, batch => batches.push(batch)));
  assert.equal(opened.snapshot, null);
  take(await api.start({ serviceId: id(10) }));
  await waitFor(() => batches.some(batch => batch.entries.some(entry => entry.text.startsWith('run '))), 'first run output');
  const firstRun = batches.find(batch => batch.reset)!.runId;
  take(await api.restart({ serviceId: id(10) }));
  await waitFor(() => batches.some(batch => batch.reset && batch.runId !== firstRun), 'restart reset');
  await waitFor(() => batches.some(batch => batch.runId !== firstRun && batch.entries.length > 0), 'second run output');
  // A second window joining late gets the current run as its snapshot.
  const late = take(await client(2).openLog({ serviceId: id(10), actionId: null }, () => {}));
  assert.notEqual(late.snapshot?.runId, firstRun);
  assert.equal(late.snapshot?.entries.length, 1);
  await opened.close();
  const count = sent.filter(item => item.channel === SERVICES_LOG_CHANNEL && item.windowId === 1).length;
  take(await api.stop({ serviceId: id(10) }));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(sent.filter(item => item.channel === SERVICES_LOG_CHANNEL && item.windowId === 1).length, count, 'closed subscription still received logs');
  host.releaseWindow(2);
  assert.equal(code(await client(1).stop({ serviceId: id(10) })), 'SERVICE_NOT_RUNNING');
});

test('Mock and real host give the same results for the same definition and process scenario', async (t) => {
  const real = setup(t);
  const projects = new Map([[id(1), { status: 'active' as const }]]);
  const mock = createMockServicesWorkspace({ getProject: projectId => projects.has(projectId) ? { ok: true, value: projects.get(projectId)! }
    : { ok: false, error: { code: 'PROJECT_NOT_FOUND', projectId, writeOutcome: 'not_committed', message: 'missing' } }, directories: [real.project] });
  real.dialogs.push(real.project);
  const scenario = async (api: ServicesClient) => {
    const outcomes: string[] = [];
    const selection = take(await api.chooseDirectory()).selectionId!;
    const created = take(await api.create(definition(selection)));
    outcomes.push(code(await api.update({ id: id(10), expectedRevision: 2, changes: { name: 'x' } })));
    outcomes.push(code(await api.update({ id: id(10), expectedRevision: 1, changes: { name: 'API' } })));
    outcomes.push(code(await api.stop({ serviceId: id(10) })));
    outcomes.push(take(await api.start({ serviceId: id(10) })).run.state);
    outcomes.push(code(await api.start({ serviceId: id(10) })));
    outcomes.push(code(await api.delete({ id: id(10), expectedRevision: created.revision })));
    outcomes.push(code(await api.runAction({ serviceId: id(10), actionId: id(99) })));
    outcomes.push(take(await api.stop({ serviceId: id(10) })).run.state);
    outcomes.push(code(await api.reorder({ projectId: id(1), services: [] })));
    outcomes.push(code(await api.delete({ id: id(10), expectedRevision: created.revision })));
    outcomes.push(code(await api.list({ projectId: id(9) })));
    return outcomes;
  };
  const expected = ['SERVICE_CONFLICT', 'ok', 'SERVICE_NOT_RUNNING', 'running', 'SERVICE_BUSY', 'SERVICE_BUSY',
    'SERVICE_ACTION_NOT_FOUND', 'stopped', 'SERVICE_ORDER_CONFLICT', 'ok', 'PROJECT_NOT_FOUND'];
  assert.deepEqual(await scenario(mock.createClient()), expected);
  assert.deepEqual(await scenario(real.client(1)), expected);
});

test('startup skips archived projects and indeterminate checks without interrupting other services', async t => {
  const { store, client, host, project } = setup(t, { checkPort: async port => port === 5002 ? 'unknown' : 'listening' });
  const api = client(1);
  const archived = take(store.createProject({ id: id(50), name: '历史环境' }));
  const base = { projectId: id(1), directory: project, name: '本地服务', autoStart: true,
    startCommand: 'exit 99', stopCommand: null, ports: [], actions: [] };
  take(store.services.create({ ...base, id: id(51), projectId: archived.id }));
  take(store.setProjectArchived({ id: archived.id, expectedRevision: archived.revision, archived: true }));
  take(store.services.create({ ...base, id: id(52), ports: [5002] }));
  take(store.services.create({ ...base, id: id(53), ports: [5001, 5002] }));
  take(store.services.create({ ...base, id: id(54), kind: 'background', statusCommand: 'exit 127', stopCommand: 'true' }));
  assert.deepEqual(take(store.services.listAutoStart()).map(s => s.id), [id(52), id(53), id(54)]);
  await host.initialize();
  await host.startConfiguredServices();
  const states = take(await api.getRuntime({ projectId: id(1) }));
  assert.deepEqual(states.map(rt => rt.run.state), ['idle', 'idle', 'idle']);
  assert.deepEqual(states.map(rt => rt.startupMessage), [
    '无法确认服务状态，已跳过启动。', '启动检查发现端口已在监听，已跳过启动。', '无法确认服务状态，已跳过启动。',
  ]);
});

test('SSH key permission errors stop immediately and never enter an auto-restart loop', async t => {
  if (process.platform === 'win32') return;
  const { store, client, host, project } = setup(t, {
    checkPort: async () => 'not_listening',
    statusIntervalMs: 40,
  });
  const api = client(1);

  const keyFile = path.join(project, 'blueprint.pem');
  writeFileSync(keyFile, '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n');
  chmodSync(keyFile, 0o644);

  // 1. Structured tunnel with tunnel.identity (0644) and autoStart: true
  take(store.services.create({
    id: id(60), projectId: null, name: '结构化隧道', directory: project, autoStart: true,
    startCommand: 'ssh -NTv', stopCommand: null, ports: [15432], actions: [],
    tunnel: { host: '127.0.0.1', user: 'ec2-user', identity: keyFile, localPort: 15432, targetHost: '127.0.0.1', targetPort: 5432 },
  }));

  // 2. Config/script SSH tunnel without tunnel.identity that prints OpenSSH bad permissions stderr and exits 255
  const countFile = path.join(project, 'config-tunnel-runs.txt');
  const scriptCommand = [
    `echo run >> "${countFile}"`,
    'echo "@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @" >&2',
    `echo "Permissions 0644 for '${keyFile}' are too open." >&2`,
    `echo 'Load key "${keyFile}": bad permissions' >&2`,
    'exit 255',
  ].join('; ');
  take(store.services.create({
    id: id(61), projectId: null, name: '配置型隧道', directory: project, autoStart: true,
    startCommand: scriptCommand, stopCommand: null, ports: [15433], actions: [],
  }));

  await host.initialize();
  await host.startConfiguredServices();

  // Wait for script tunnel to exit and superviseTick to inspect its stderr
  await waitFor(() => {
    return store.services.listRuns({}).ok && take(store.services.listRuns({})).length === 0;
  }, 'initial runs finished');
  await new Promise(r => setTimeout(r, 180));

  const runtimes = take(await api.getRuntime({ projectId: null }));
  const structured = runtimes.find(rt => rt.serviceId === id(60))!;
  const configBased = runtimes.find(rt => rt.serviceId === id(61))!;

  assert.equal(structured.run.state, 'start_failed');
  assert.equal(structured.run.state === 'start_failed' && structured.run.reason, 'identity_permission');
  assert.equal(structured.retryPending, undefined, 'structured tunnel must not schedule auto-restart');

  assert.equal(configBased.run.state, 'exited');
  assert.equal(configBased.retryPending, undefined, 'config tunnel must disarm auto-restart upon OpenSSH permission error');
  assert.match(configBased.recoveryMessage ?? '', /0644/);
  assert.match(configBased.recoveryMessage ?? '', /已停止自动重启/);
  assert.equal(readFileSync(countFile, 'utf8').trim().split('\n').length, 1, 'config tunnel ran only once');
});
