import { randomUUID } from 'node:crypto';
import { TaskStore } from '../../src/core/task-store';
import { ServiceRunner } from '../../src/main/service-runner';

// Stands in for a reiPanel session that starts one service and is then killed with SIGKILL by the test.
// It reports ready only after the service printed "up": a service still writing when its host dies gets
// SIGPIPE and exits by itself, which is real behavior but not the orphan this test needs.
async function main() {
  let up!: () => void;
  const printed = new Promise<void>(resolve => { up = resolve; });
  const [databasePath, home, serviceId] = process.argv.slice(2) as [string, string, string];
  const store = new TaskStore({ databasePath, timeZone: () => 'UTC' });
  const runner = new ServiceRunner({
    sessionId: randomUUID(),
    prepareRun: async input => store.services.prepareRun(input),
    recordRun: async run => store.services.recordRun(run),
    deleteRun: async runId => store.services.deleteRun({ runId }),
    listRuns: async () => store.services.listRuns({}),
    getService: async id => store.services.get({ serviceId: id }),
    shell: () => '/bin/zsh', environment: () => ({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }),
    now: () => new Date().toISOString(), newId: randomUUID, onRuntime: () => {},
    onLog: (_target, _runId, entries) => { if (entries.some(entry => entry.text === 'up')) up(); },
  });
  const started = await runner.start(serviceId);
  if (!started.ok || started.value.run.state !== 'running') { console.log(`failed ${JSON.stringify(started)}`); process.exit(1); }
  await printed;
  console.log(`ready ${started.value.run.pid}`);
  setInterval(() => {}, 60_000);
}
void main();
