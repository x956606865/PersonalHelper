import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ServiceRunner, SERVICE_TIMINGS } from '../src/main/service-runner';
import { processGroupAlive, resolveUserShell, shellEnvironment, signalProcessGroup } from '../src/main/service-shell';
import type { Result } from '../src/contracts/result';
import type { ServiceRunState } from '../src/contracts/services';

const id = (n: number) => '5e300000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };
const timings = { termMs: 1200, killMs: 800, stopCommandMs: 1500, pollMs: 40 };

async function waitFor(check: () => boolean, label: string, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

function setup(t: TestContext) {
  const root = path.resolve('.cache/service-runner'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const home = path.join(directory, 'home'), bin = path.join(home, 'bin'), project = path.join(directory, 'project');
  mkdirSync(bin, { recursive: true }); mkdirSync(project);
  // AE2: the tool is reachable only through PATH changes made in .zshrc.
  writeFileSync(path.join(bin, 'probe-tool'), '#!/bin/sh\necho probe-tool-ok\n'); chmodSync(path.join(bin, 'probe-tool'), 0o755);
  writeFileSync(path.join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'UTC' });
  take(store.createProject({ id: id(1), name: '项目' }));
  const sessionId = randomUUID();
  const runtimes: string[] = [];
  const logs: { actionId: string | null; runId: string; reset: boolean; text: string[] }[] = [];
  let shell: string | null = '/bin/zsh';
  const runner = new ServiceRunner({
    sessionId, timings,
    prepareRun: async input => store.services.prepareRun(input),
    recordRun: async run => store.services.recordRun(run),
    deleteRun: async runId => store.services.deleteRun({ runId }),
    listRuns: async () => store.services.listRuns({}),
    getService: async serviceId => store.services.get({ serviceId }),
    shell: () => shell,
    environment: () => ({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' }),
    now: () => new Date().toISOString(), newId: randomUUID,
    onRuntime: serviceId => runtimes.push(serviceId),
    onLog: (target, runId, entries, reset) => logs.push({ actionId: target.actionId, runId, reset, text: entries.map(entry => entry.text) }),
  });
  t.after(() => {
    // Never leave real processes behind, even when an assertion failed mid-test.
    const pgids = [...take(store.services.listRuns({})).map(run => run.pgid)];
    for (const pgid of pgids) signalProcessGroup(pgid, 'SIGKILL');
    store.close();
    rmSync(directory, { force: true, recursive: true });
    for (const pgid of pgids) assert.equal(processGroupAlive(pgid), false, `process group ${pgid} survived`);
  });
  let next = 10;
  const service = (startCommand: string, extra: { stopCommand?: string; directory?: string; actions?: { name: string; command: string }[];
    kind?: 'foreground' | 'background'; statusCommand?: string; environment?: { variables: { name: string; value: string }[]; path: string[] } } = {}) => {
    const serviceId = id(next++);
    take(store.services.create({ id: serviceId, projectId: id(1), name: 'svc', startCommand, stopCommand: extra.stopCommand ?? null,
      kind: extra.kind, statusCommand: extra.statusCommand ?? null, environment: extra.environment,
      directory: extra.directory ?? project, ports: [], actions: (extra.actions ?? []).map(action => ({ id: id(next++), ...action })) }));
    return take(store.services.list({ projectId: id(1) })).find(item => item.id === serviceId)!;
  };
  const state = (serviceId: string): ServiceRunState => runner.runtime(serviceId, id(1)).run;
  const logText = (serviceId: string, actionId: string | null = null) =>
    runner.logSnapshot({ serviceId, actionId })?.entries.map(entry => `${entry.stream}:${entry.text}`) ?? [];
  return { store, runner, service, state, logText, logs, runtimes, project, directory, setShell: (value: string | null) => { shell = value; } };
}

test('default stop timings match SERVICE-R23 and the shell environment drops Electron switches', () => {
  assert.deepEqual([SERVICE_TIMINGS.termMs, SERVICE_TIMINGS.killMs, SERVICE_TIMINGS.stopCommandMs], [5000, 2000, 5000]);
  const env = shellEnvironment({ ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', HOME: '/Users/me', PATH: '/bin' }, '/bin/zsh');
  assert.deepEqual(env, { HOME: '/Users/me', PATH: '/bin', SHELL: '/bin/zsh' });
  assert.equal(resolveUserShell('/bin/zsh'), '/bin/zsh');
  assert.equal(resolveUserShell('/opt/homebrew/bin/bash'), '/opt/homebrew/bin/bash');
  for (const shell of ['/opt/homebrew/bin/fish', 'zsh', '']) assert.equal(resolveUserShell(shell), null);
});

test('commands run with the login shell environment and report exit codes, output streams and start failures', async (t) => {
  const { runner, service, state, logText, logs, setShell, directory } = setup(t);
  const tool = service('probe-tool; echo "中文输出"; echo oops >&2; printf partial; exit 3');
  const started = take(await runner.start(tool.id));
  assert.equal(started.run.state, 'running');
  await waitFor(() => state(tool.id).state === 'exited', 'exit');
  const exited = state(tool.id);
  assert.deepEqual(exited.state === 'exited' && [exited.exitCode, exited.signal], [3, null]);
  assert.deepEqual(logText(tool.id), ['stdout:probe-tool-ok', 'stdout:中文输出', 'stderr:oops', 'stdout:partial']);
  assert.equal(logs[0]?.reset, true);

  const missing = path.join(directory, 'missing');
  const lost = service('echo never', { directory: missing });
  const failed = take(await runner.start(lost.id)).run;
  assert.deepEqual(failed.state === 'start_failed' && failed.reason, 'directory_missing');
  assert.equal(existsSync(missing), false);

  setShell(null);
  const unsupported = take(await runner.start(tool.id)).run;
  assert.deepEqual(unsupported.state === 'start_failed' && unsupported.reason, 'shell_unsupported');
});

test('stopping reaches grandchildren, waits for the whole group and escalates to SIGKILL', async (t) => {
  const { store, runner, service, state, logText } = setup(t);
  const tree = service("sh -c 'sleep 300 & sleep 301 & wait'");
  const running = take(await runner.start(tree.id)).run;
  assert.equal(running.state, 'running');
  const pid = running.state === 'running' ? running.pid : 0;
  assert.deepEqual(take(store.services.listRuns({})).map(run => [run.pgid, run.actionId]), [[pid, null]]);
  assert.equal(error(await runner.start(tree.id)).code, 'SERVICE_BUSY');
  assert.equal(take(await runner.stop(tree.id)).run.state, 'stopped');
  assert.equal(processGroupAlive(pid), false);
  assert.deepEqual(take(store.services.listRuns({})), []);

  // The shell leader exits at once; its orphaned grandchild keeps the run alive until stopped.
  const detached = service("sh -c 'sleep 300 &'; echo leader-done");
  const leader = take(await runner.start(detached.id)).run;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(state(detached.id).state, 'running');
  assert.equal(take(await runner.stop(detached.id)).run.state, 'stopped');
  assert.equal(processGroupAlive(leader.state === 'running' ? leader.pid : 0), false);

  const stubborn = service("trap '' TERM; echo ready; while true; do sleep 0.1; done");
  take(await runner.start(stubborn.id));
  // Signals sent before the trap is installed would end the shell early.
  await waitFor(() => logText(stubborn.id).includes('stdout:ready'), 'trap installed');
  const begin = Date.now();
  const stopping = runner.stop(stubborn.id);
  await waitFor(() => state(stubborn.id).state === 'stopping', 'stopping state');
  assert.equal(take(await stopping).run.state, 'stopped');
  assert.ok(Date.now() - begin >= timings.termMs, 'SIGKILL was sent before the SIGTERM grace period');
  assert.equal(error(await runner.stop(stubborn.id)).code, 'SERVICE_NOT_RUNNING');
});

test('stop commands, restarts and custom actions keep separate runs and logs', async (t) => {
  const { runner, service, state, logText, logs } = setup(t);
  const api = service('echo "run $$"; sleep 300', { stopCommand: 'echo stopping-now',
    actions: [{ name: 'build', command: 'echo built; exit 0' }, { name: 'watch', command: 'sleep 300' }] });
  const [build, watch] = api.actions;
  const first = take(await runner.start(api.id)).run;
  await waitFor(() => logText(api.id).length === 1, 'first output');
  const restarted = take(await runner.restart(api.id)).run;
  assert.ok(first.state === 'running' && restarted.state === 'running' && first.runId !== restarted.runId);
  await waitFor(() => logText(api.id).length === 1, 'restart output');
  const resets = logs.filter(entry => entry.actionId === null && entry.reset).map(entry => entry.runId);
  assert.equal(new Set(resets).size, 2);
  // The new run's log starts empty: neither the old output nor the old stop command's output is present.
  assert.equal(logText(api.id).some(line => line === 'stdout:stopping-now'), false);

  take(await runner.runAction(api.id, build!.id));
  await waitFor(() => runner.runtime(api.id, api.projectId).actions.some(item => item.run.state === 'exited'), 'action exit');
  assert.deepEqual(logText(api.id, build!.id), ['stdout:built']);
  take(await runner.runAction(api.id, watch!.id));
  const second = error(await runner.runAction(api.id, build!.id));
  assert.deepEqual([second.code, 'reason' in second && second.reason], ['SERVICE_BUSY', 'action_running']);
  assert.equal(take(await runner.abortAction(api.id, watch!.id)).actions.find(item => item.actionId === watch!.id)?.run.state, 'stopped');
  assert.equal(state(api.id).state, 'running');

  assert.equal(take(await runner.stop(api.id)).run.state, 'stopped');
  assert.ok(logText(api.id).includes('stdout:stopping-now'));
  assert.deepEqual(runner.liveRuns(), []);
  runner.setQuitting(true);
  const quitting = error(await runner.start(api.id));
  assert.deepEqual([quitting.code, 'reason' in quitting && quitting.reason], ['SERVICE_BUSY', 'quitting']);
});

test('stopAll stops services, actions and stubborn groups within one deadline and refuses later starts', async (t) => {
  const { runner, service, state, logText } = setup(t);
  const plain = service('sleep 300', { stopCommand: 'echo stop-command-ran', actions: [{ name: 'watch', command: 'sleep 300' }] });
  const stubborn = service("trap '' TERM; echo ready; while true; do sleep 0.1; done");
  take(await runner.start(plain.id));
  take(await runner.runAction(plain.id, plain.actions[0]!.id));
  take(await runner.start(stubborn.id));
  await waitFor(() => logText(stubborn.id).includes('stdout:ready'), 'trap installed');
  const pids = runner.liveRuns().length;
  assert.equal(pids, 3);
  const groups = [state(plain.id), state(stubborn.id)].map(run => run.state === 'running' ? run.pid : 0);
  const begin = Date.now();
  // The deadline is shorter than SIGTERM's grace period, so the stubborn group is SIGKILLed at the deadline.
  await runner.stopAll(timings.termMs / 2);
  assert.ok(Date.now() - begin < timings.termMs + 1500, 'stopAll overran its deadline');
  for (const pgid of groups) assert.equal(processGroupAlive(pgid), false);
  assert.deepEqual(runner.liveRuns(), []);
  assert.ok(logText(plain.id).includes('stdout:stop-command-ran'));
  const refused = error(await runner.start(plain.id));
  assert.ok(refused.code === 'SERVICE_BUSY' && 'reason' in refused && refused.reason === 'quitting');
});

test('background services hand off to a daemon that is never recorded or signalled, and commands get the service environment', async (t) => {
  const { store, runner, service, state, logText, project } = setup(t);
  // SERVICE-R41: variables and PATH entries (relative to the service directory) reach every command.
  mkdirSync(path.join(project, 'tools'));
  writeFileSync(path.join(project, 'tools', 'local-tool'), '#!/bin/sh\necho local-tool-ok\n'); chmodSync(path.join(project, 'tools', 'local-tool'), 0o755);
  const marker = `reipanel-bg-${randomUUID()}`;
  // The bracket keeps pgrep/pkill from matching the shell that runs them, whose command line contains the pattern.
  const pattern = `[${marker[0]}]${marker.slice(1)}`;
  const daemon = service(`sh -c 'exec -a ${marker} sleep 300' >/dev/null 2>&1 & echo "started $GREETING"; local-tool`, {
    kind: 'background', stopCommand: `pkill -f '${pattern}'`, statusCommand: `pgrep -f '${pattern}' >/dev/null`,
    environment: { variables: [{ name: 'GREETING', value: 'hello' }], path: ['./tools'] } });
  t.after(() => { try { execFileSync('pkill', ['-f', pattern]); } catch { /* already gone */ } });

  take(await runner.start(daemon.id));
  assert.equal(state(daemon.id).state, 'idle', 'a background service never has an owned run');
  assert.deepEqual(runner.backgroundState(daemon.id).last && [runner.backgroundState(daemon.id).last!.command, runner.backgroundState(daemon.id).last!.exitCode], ['start', 0]);
  assert.ok(logText(daemon.id).includes('stdout:started hello'));
  assert.ok(logText(daemon.id).includes('stdout:local-tool-ok'));
  assert.deepEqual(take(store.services.listRuns({})), [], 'SERVICE-R38: nothing is recorded, so no orphan after a crash');
  assert.deepEqual(runner.liveRuns(), [], 'SERVICE-R40: quitting does not ask about or stop it');

  take(await runner.checkStatus(daemon.id));
  assert.equal(runner.backgroundState(daemon.id).check?.running, true);
  take(await runner.stop(daemon.id));
  take(await runner.checkStatus(daemon.id));
  assert.equal(runner.backgroundState(daemon.id).check?.running, false, 'the stop command ended the daemon');
});

test('SSH tunnel precheck blocks missing files and overly open private key permissions before spawning ssh', async (t) => {
  if (process.platform === 'win32') return;
  const { store, runner, state, logText, project, bin } = { ...setup(t), bin: '' };
  void bin;
  const markerFile = path.join(project, 'ssh-spawned');
  const fakeBin = path.join(project, 'fake-bin');
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, 'ssh'), `#!/bin/sh\ntouch "${markerFile}"\nexec sleep 60\n`);
  chmodSync(path.join(fakeBin, 'ssh'), 0o755);

  const keyFile = path.join(project, 'blueprint.pem');
  const missingKeyId = id(80);
  take(store.services.create({
    id: missingKeyId, projectId: null, name: '缺失私钥隧道', directory: project,
    startCommand: 'ssh -NTv', stopCommand: null, ports: [15432], actions: [],
    environment: { variables: [], path: [fakeBin] },
    tunnel: { host: '127.0.0.1', user: 'ec2-user', identity: keyFile, localPort: 15432, targetHost: '127.0.0.1', targetPort: 5432 },
  }));

  const missingRun = take(await runner.start(missingKeyId)).run;
  assert.equal(missingRun.state, 'start_failed');
  assert.equal(missingRun.state === 'start_failed' && missingRun.reason, 'ssh_file_missing');
  assert.equal(existsSync(markerFile), false, 'ssh must not spawn when identity file is missing');
  assert.ok(logText(missingKeyId).some(line => line.includes('stderr:ERROR:') && line.includes(keyFile)));

  writeFileSync(keyFile, '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n');
  chmodSync(keyFile, 0o644);
  const openRun = take(await runner.start(missingKeyId)).run;
  assert.equal(openRun.state, 'start_failed');
  assert.equal(openRun.state === 'start_failed' && openRun.reason, 'identity_permission');
  assert.match(openRun.state === 'start_failed' ? openRun.message : '', /0644/);
  assert.match(openRun.state === 'start_failed' ? openRun.message : '', /chmod 600/);
  assert.equal(existsSync(markerFile), false, 'ssh must not spawn when identity file has 0644 permissions');
  assert.ok(logText(missingKeyId).some(line => line.includes('0644') && line.includes('chmod 600')));

  chmodSync(keyFile, 0o600);
  const validRun = take(await runner.start(missingKeyId)).run;
  assert.equal(validRun.state, 'running');
  await waitFor(() => existsSync(markerFile), 'fake ssh spawned after chmod 600');
  assert.equal(take(await runner.stop(missingKeyId)).run.state, 'stopped');
  assert.equal(state(missingKeyId).state, 'stopped');
});
