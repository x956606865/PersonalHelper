import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ServiceRunner } from '../src/main/service-runner';
import { processGroupAlive, readStartMarker, signalProcessGroup } from '../src/main/service-shell';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5e600000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const timings = { termMs: 1000, killMs: 600, stopCommandMs: 1500, pollMs: 40 };

/** Starts a service in a separate host process, then kills that host the way a crash would. */
async function crashHost(databasePath: string, home: string, serviceId: string): Promise<number> {
  const host = spawn(process.execPath, [path.join(__dirname, 'service-orphan-host.cjs'), databasePath, home, serviceId],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = await new Promise<number>((resolve, reject) => {
    let output = '';
    host.stdout.on('data', chunk => {
      output += chunk;
      const ready = /ready (\d+)/.exec(output);
      if (ready) resolve(Number(ready[1]));
      else if (output.includes('failed')) reject(new Error(output));
    });
    host.once('exit', code => reject(new Error(`host exited early with ${code}`)));
  });
  host.kill('SIGKILL');
  await new Promise(resolve => host.once('exit', resolve));
  return pid;
}
const sleeper = () => spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });

test('a crashed session leaves orphans that are verified, block starts, and can be stopped or released', async (t) => {
  const root = path.resolve('.cache/service-orphans'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const home = path.join(directory, 'home'), project = path.join(directory, 'project');
  mkdirSync(home); mkdirSync(project);
  const databasePath = path.join(directory, 'tasks.sqlite');
  const store = new TaskStore({ databasePath, timeZone: () => 'UTC' });
  const cleanup: number[] = [];
  t.after(() => {
    for (const run of take(store.services.listRuns({}))) cleanup.push(run.pgid);
    for (const pgid of cleanup) signalProcessGroup(pgid, 'SIGKILL');
    store.close();
    rmSync(directory, { force: true, recursive: true });
  });
  take(store.createProject({ id: id(1), name: '项目' }));
  const create = (n: number, startCommand: string, stopCommand: string | null = null) => take(store.services.create({ id: id(n), projectId: id(1),
    name: `svc ${n}`, startCommand, stopCommand, directory: project, ports: [], actions: [] }));
  create(10, 'echo up; sleep 300', 'touch stop-ran');
  create(11, 'echo up; sleep 300');
  create(12, 'sleep 300');
  create(13, 'sleep 300');

  const orphanPid = await crashHost(databasePath, home, id(10));
  const releasedPid = await crashHost(databasePath, home, id(11));
  cleanup.push(orphanPid, releasedPid);
  assert.ok(processGroupAlive(orphanPid) && processGroupAlive(releasedPid), 'services died with their host');

  // A live group whose start time does not match the record: the PID now belongs to someone else.
  const stranger = sleeper(); cleanup.push(stranger.pid!);
  await new Promise(resolve => stranger.once('spawn', resolve));
  take(store.services.recordRun({ runId: id(20), serviceId: id(12), actionId: null, sessionId: id(90), pid: stranger.pid!, pgid: stranger.pid!,
    startMarker: 'Mon Jan  1 00:00:00 2001', stopCommand: null, startedAt: '2001-01-01T00:00:00.000Z' }));
  // A record whose process has already ended.
  const ended = sleeper(); await new Promise(resolve => ended.once('spawn', resolve));
  const endedMarker = await readStartMarker(ended.pid!);
  ended.kill('SIGKILL'); await new Promise(resolve => ended.once('exit', resolve));
  take(store.services.recordRun({ runId: id(21), serviceId: id(13), actionId: null, sessionId: id(90), pid: ended.pid!, pgid: ended.pid!,
    startMarker: endedMarker ?? 'unknown', stopCommand: null, startedAt: '2001-01-01T00:00:00.000Z' }));

  const announced: string[] = [];
  const runner = new ServiceRunner({
    sessionId: randomUUID(), timings,
    prepareRun: async input => store.services.prepareRun(input),
    recordRun: async run => store.services.recordRun(run),
    deleteRun: async runId => store.services.deleteRun({ runId }),
    listRuns: async () => store.services.listRuns({}),
    getService: async serviceId => store.services.get({ serviceId }),
    shell: () => '/bin/zsh', environment: () => ({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }),
    now: () => new Date().toISOString(), newId: randomUUID, onRuntime: serviceId => announced.push(serviceId), onLog: () => {},
  });
  await runner.initialize();
  assert.deepEqual(runner.orphanRuns().map(item => item.serviceId).sort(), [id(10), id(11)]);
  assert.deepEqual(take(store.services.listRuns({})).map(run => run.serviceId).sort(), [id(10), id(11)]);
  assert.ok(processGroupAlive(stranger.pid!), 'a reused PID must never be signalled');

  const blocked = await runner.start(id(10));
  assert.ok(!blocked.ok && blocked.error.code === 'SERVICE_BUSY' && blocked.error.reason === 'orphaned');
  const orphan = runner.runtime(id(10), id(1)).orphans[0]!;
  assert.equal(orphan.pid, orphanPid);

  const stopped = take(await runner.stopOrphan(id(10), orphan.runId));
  assert.deepEqual(stopped.orphans, []);
  assert.equal(processGroupAlive(orphanPid), false);
  assert.ok(existsSync(path.join(project, 'stop-ran')), 'the stop command recorded with the run was not executed');
  assert.ok(announced.includes(id(10)));
  const restarted = take(await runner.start(id(10)));
  assert.equal(restarted.run.state, 'running');
  take(await runner.stop(id(10)));

  const released = runner.runtime(id(11), id(1)).orphans[0]!;
  assert.deepEqual(take(await runner.releaseOrphan(id(11), released.runId)).orphans, []);
  assert.ok(processGroupAlive(releasedPid), 'releasing must not signal the process');
  assert.deepEqual(take(store.services.listRuns({})), []);
  const missing = await runner.stopOrphan(id(11), released.runId);
  assert.ok(!missing.ok && missing.error.code === 'SERVICE_ORPHAN_NOT_FOUND');
});
