import type { ServiceLogBatch, ServiceLogEntry, ServiceRuntime, ServicesClient } from '../contracts/services';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';
import { createMockWorkspaceClient } from '../mocks/workspace';

/**
 * Starts once and settles the outcome. An interrupted reply (OUTCOME_UNKNOWN) may still have started the
 * process, so the answer comes from re-reading runtime, never from sending start again.
 */
export async function startAndConfirm(client: ServicesClient, projectId: string, serviceId: string):
  Promise<{ outcome: 'running' | 'rejected' | 'unknown'; runtime: ServiceRuntime | null; result: Result<ServiceRuntime> }> {
  const result = await client.start({ serviceId });
  if (result.ok) return { outcome: 'running', runtime: result.value, result };
  if (result.error.writeOutcome !== 'unknown') return { outcome: 'rejected', runtime: null, result };
  const reread = await client.getRuntime({ projectId });
  const runtime = reread.ok ? reread.value.find(item => item.serviceId === serviceId) ?? null : null;
  return { outcome: runtime?.run.state === 'running' ? 'running' : 'unknown', runtime, result };
}

/** Keeps one log view consistent: a snapshot, then batches; `reset` starts the next run from empty. */
export class ServiceLogView {
  runId: string | null = null;
  entries: ServiceLogEntry[] = [];
  truncated = false;
  apply(batch: ServiceLogBatch): void {
    if (batch.reset) { this.runId = batch.runId; this.entries = []; this.truncated = false; }
    if (batch.runId === this.runId) this.entries.push(...batch.entries);
  }
}

export interface ServicesExampleReport {
  emptyList: number;
  created: { id: string; directory: string };
  states: string[];
  logLines: string[];
  actionLog: string[];
  busy: string | null;
  orphanBlocked: string | null;
  orphansAfterStop: number;
  events: number;
}

/** Runs the whole UI-side flow against the shared Mock; swap in `window.reiPanel.services` for the real core. */
export async function runServicesExample(log: (line: string) => void = console.log): Promise<ServicesExampleReport> {
  const workspace = createMockWorkspaceClient({ services: { directories: ['/synthetic/project'], actionMs: 10 } });
  const project = await workspace.projects.create({ id: newTaskId(), name: '示例项目' });
  if (!project.ok) throw new Error(project.error.code);
  const projectId = project.value.id, client = workspace.services;
  const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error.code); return result.value; };

  // 1. Query, including the empty case.
  const empty = take(await client.list({ projectId }));
  log(`services in project: ${empty.length}`);

  // 2. Subscribe before mutating so no change is missed; unsubscribe on teardown.
  let events = 0;
  const unsubscribe = client.subscribe(() => { events++; });

  // 3. Directory comes from the native dialog as a one-time token; the UI never sends a path.
  const selection = take(await client.chooseDirectory());
  if (selection.canceled) throw new Error('dialog canceled');
  const serviceId = newTaskId(), buildId = newTaskId();
  const created = take(await client.create({ id: serviceId, projectId, name: 'API', startCommand: 'npm run dev',
    stopCommand: 'npm run stop', directorySelectionId: selection.selectionId!, ports: [3000],
    actions: [{ id: buildId, name: '构建', command: 'npm run build' }] }));
  log(`created ${created.name} in ${created.directory}`);

  // 4. Watch ports while the page is visible, open the log, start, restart, stop.
  const watch = take(await client.watchStatus({ projectId }));
  const view = new ServiceLogView();
  const opened = take(await client.openLog({ serviceId, actionId: null }, batch => view.apply(batch)));
  if (opened.snapshot) view.apply({ type: 'services.log', subscriptionId: '', runId: opened.snapshot.runId, reset: true, entries: opened.snapshot.entries });
  const states: string[] = [];
  const started = await startAndConfirm(client, projectId, serviceId);
  states.push(started.outcome);
  const second = await client.start({ serviceId });
  const busy = second.ok ? null : second.error.code;
  states.push(take(await client.restart({ serviceId })).run.state);
  states.push(take(await client.stop({ serviceId })).run.state);
  log(`states: ${states.join(' → ')}; log: ${view.entries.map(entry => entry.text).join(' | ')}`);

  // 5. A custom action has its own log, kept until the action runs again.
  const actionView = new ServiceLogView();
  const actionLog = take(await client.openLog({ serviceId, actionId: buildId }, batch => actionView.apply(batch)));
  take(await client.runAction({ serviceId, actionId: buildId }));
  await new Promise(resolve => setTimeout(resolve, 30));
  await actionLog.close(); await opened.close(); await watch.close(); unsubscribe();

  // 6. Orphans from a crashed session block starting until stopped or released.
  const crashed = createMockWorkspaceClient({ initialProjects: [project.value], services: {
    initialServices: [{ ...created, actions: [] }],
    orphans: [{ serviceId, runId: newTaskId(), actionId: null, pid: 4321, startedAt: new Date().toISOString() }] } }).services;
  const blocked = await crashed.start({ serviceId });
  const orphan = take(await crashed.getRuntime({ projectId }))[0]!.orphans[0]!;
  const cleared = take(await crashed.stopOrphan({ serviceId, runId: orphan.runId }));
  log(`orphan blocked start with ${blocked.ok ? 'ok' : blocked.error.code}; remaining after stop: ${cleared.orphans.length}`);

  return { emptyList: empty.length, created: { id: created.id, directory: created.directory }, states,
    logLines: view.entries.map(entry => entry.text), actionLog: actionView.entries.map(entry => entry.text), busy,
    orphanBlocked: blocked.ok ? null : blocked.error.code, orphansAfterStop: cleared.orphans.length, events };
}
