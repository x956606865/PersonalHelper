import { stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { success } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import type { ServiceLogEntry, ServiceLogSnapshot, ServiceLogTarget, ServiceRunState, ServiceRuntime } from '../contracts/services';
import type { ServiceDefinition } from '../contracts/services';
import type { ServiceRunPlan, ServiceRunRecord } from '../contracts/services-wire';
import { classifyRecordedRun, parseProcessSnapshot } from '../core/service-orphans';
import { ServiceLineAssembler, ServiceLogBuffer } from '../core/service-log-buffer';
import type { ServiceLogLine } from '../core/service-log-buffer';
import { processGroupAlive, readProcessSnapshot, readStartMarker, signalProcessGroup, spawnShellCommand } from './service-shell';
import type { ShellProcess } from './service-shell';

// SERVICE-R23: stop command, then SIGTERM, then SIGKILL after 5 s; stop_failed if the group survives 2 s more.
export const SERVICE_TIMINGS = { stopCommandMs: 5000, termMs: 5000, killMs: 2000, pollMs: 100, partialLineMs: 100 };
export type ServiceTimings = typeof SERVICE_TIMINGS;

export interface ServiceRunnerPorts {
  sessionId: string;
  prepareRun(input: { serviceId: string; actionId: string | null; sessionId: string }): Promise<Result<ServiceRunPlan>>;
  recordRun(run: ServiceRunRecord): Promise<Result<{ runId: string }>>;
  deleteRun(runId: string): Promise<Result<{ runId: string }>>;
  listRuns(): Promise<Result<ServiceRunRecord[]>>;
  getService(serviceId: string): Promise<Result<ServiceDefinition>>;
  /** Null when the account's shell is not zsh or bash (A6). */
  shell(): string | null;
  environment(shell: string): NodeJS.ProcessEnv;
  now(): string;
  newId(): string;
  onRuntime(serviceId: string, projectId: string): void;
  /** `reset` starts a new run for the target: drop entries of the previous runId. */
  onLog(target: ServiceLogTarget, runId: string, entries: ServiceLogEntry[], reset: boolean): void;
  timings?: Partial<ServiceTimings>;
}

/** One spawned process group. The group, not the shell leader, defines when the run is over. */
interface Owned {
  runId: string; pid: number; startedAt: string; directory: string; stopCommand: string | null;
  leaderExit: { code: number | null; signal: string | null } | null;
  ended: Promise<void>;
  recorded: Promise<void>;
}
interface Track {
  target: ServiceLogTarget;
  state: ServiceRunState;
  buffer: ServiceLogBuffer | null;
  owned: Owned | null;
}
interface Slot { serviceId: string; projectId: string; main: Track; actions: Map<string, Track> }
/** A group recorded by an earlier session that still passed the KTD6 identity check at startup. */
interface Orphan { record: ServiceRunRecord; projectId: string; directory: string; stopping: boolean }
type Failure = Extract<ServiceRunState, { state: 'start_failed' }>['reason'];

const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const busy = <T>(serviceId: string, reason: 'running' | 'stopping' | 'action_running' | 'quitting', message: string): Result<T> =>
  reject({ code: 'SERVICE_BUSY', writeOutcome: 'not_committed', serviceId, reason, message });
const orphanNotFound = <T>(serviceId: string, runId: string): Result<T> =>
  reject({ code: 'SERVICE_ORPHAN_NOT_FOUND', writeOutcome: 'not_committed', serviceId, runId, message: '没有这条遗留进程记录。' });
const notRunning = <T>(serviceId: string): Result<T> =>
  reject({ code: 'SERVICE_NOT_RUNNING', writeOutcome: 'not_committed', serviceId, message: '没有正在运行的进程。' });
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const within = (promise: Promise<void>, ms: number) => Promise.race([promise.then(() => true), delay(ms).then(() => false)]);
const live = (track: Track) => track.owned !== null;
const key = (serviceId: string, actionId: string | null) => `${serviceId}:${actionId ?? 'service'}`;
const actionKey = (serviceId: string) => `${serviceId}:action`;
const newTrack = (serviceId: string, actionId: string | null): Track =>
  ({ target: { serviceId, actionId }, state: { state: 'idle' }, buffer: null, owned: null });

export class ServiceRunner {
  private readonly slots = new Map<string, Slot>();
  /** Start/stop in flight per service, and per service for its (single) running action. */
  private readonly busy = new Map<string, Promise<unknown>>();
  private readonly timings: ServiceTimings;
  private quitting = false;
  private readonly orphans = new Map<string, Orphan>();
  constructor(private readonly ports: ServiceRunnerPorts) { this.timings = { ...SERVICE_TIMINGS, ...ports.timings }; }

  /** SERVICE-R37: once quitting is confirmed no new process may start. */
  setQuitting(quitting: boolean): void { this.quitting = quitting; }

  runtime(serviceId: string, projectId: string): ServiceRuntime {
    const slot = this.slots.get(serviceId);
    const orphans = [...this.orphans.values()].filter(orphan => orphan.record.serviceId === serviceId);
    return { serviceId, projectId: slot?.projectId ?? orphans[0]?.projectId ?? projectId, run: slot?.main.state ?? { state: 'idle' },
      actions: slot ? [...slot.actions].flatMap(([actionId, { state: run }]) => run.state === 'idle' ? [] : [{ actionId, run }]) : [],
      orphans: orphans.map(({ record }) => ({ runId: record.runId, actionId: record.actionId, pid: record.pid, startedAt: record.startedAt })),
      ports: [] };
  }

  logSnapshot(target: ServiceLogTarget): ServiceLogSnapshot | null {
    const slot = this.slots.get(target.serviceId);
    const track = target.actionId === null ? slot?.main : slot?.actions.get(target.actionId);
    return track?.buffer?.snapshot() ?? null;
  }

  /** Every process group this session still owns, for quit confirmation. */
  liveRuns(): { serviceId: string; projectId: string; actionId: string | null; runId: string }[] {
    const runs = [];
    for (const slot of this.slots.values()) for (const track of [slot.main, ...slot.actions.values()])
      if (track.owned) runs.push({ serviceId: slot.serviceId, projectId: slot.projectId, actionId: track.target.actionId, runId: track.owned.runId });
    return runs;
  }

  /**
   * SERVICE-R37: stop everything this session owns, in parallel, within one deadline. Starts in flight
   * settle first so the live set is read after quitting began; whatever survives the deadline is
   * SIGKILLed. Orphans were identity-checked at startup and are stopped through the same re-check.
   */
  async stopAll(deadlineMs: number): Promise<void> {
    this.quitting = true;
    const deadline = Date.now() + deadlineMs;
    await within(Promise.allSettled([...this.busy.values()]).then(() => undefined), deadlineMs);
    const tracks = [...this.slots.values()].flatMap(slot => [slot.main, ...slot.actions.values()]).filter(live);
    const work = Promise.allSettled([
      ...tracks.map(track => this.halt(track, track.target.actionId === null)),
      ...[...this.orphans.values()].filter(orphan => !orphan.stopping)
        .map(orphan => this.stopOrphan(orphan.record.serviceId, orphan.record.runId)),
    ]).then(() => undefined);
    if (await within(work, Math.max(0, deadline - Date.now()))) return;
    for (const track of tracks) if (track.owned) signalProcessGroup(track.owned.pid, 'SIGKILL');
    // Give finish() a moment to drop records; any left behind are classified as ended next launch.
    await within(Promise.allSettled(tracks.map(track => track.owned?.ended)).then(() => undefined), 1000);
  }

  /** Orphans awaiting the user's decision; they still count as ours when quitting (A3). */
  orphanRuns(): { serviceId: string; projectId: string; actionId: string | null; runId: string; startedAt: string }[] {
    return [...this.orphans.values()].map(({ record, projectId }) =>
      ({ serviceId: record.serviceId, projectId, actionId: record.actionId, runId: record.runId, startedAt: record.startedAt }));
  }

  /**
   * SERVICE-R28 / KTD6: sort records left by earlier sessions. Ended or PID-reused records are dropped
   * without signalling anything; groups that pass the identity check become orphans. Without a process
   * snapshot nothing can be proven, so records are kept and the services stay blocked.
   */
  async initialize(): Promise<void> {
    const runs = await this.ports.listRuns();
    if (!runs.ok) { console.error('Service run records could not be read:', runs.error.code); return; }
    const previous = runs.value.filter(run => run.sessionId !== this.ports.sessionId);
    if (!previous.length) return;
    const output = await readProcessSnapshot();
    const snapshot = output === null ? null : parseProcessSnapshot(output);
    for (const record of previous) {
      if (snapshot && classifyRecordedRun(record, snapshot) !== 'orphaned') { await this.ports.deleteRun(record.runId); continue; }
      const service = await this.ports.getService(record.serviceId);
      if (!service.ok) { console.error('Orphaned service could not be read:', service.error.code); continue; }
      this.orphans.set(record.runId, { record, projectId: service.value.projectId, directory: service.value.directory, stopping: false });
    }
  }

  /** A2: same order as a normal stop, after re-checking identity right before any signal. */
  async stopOrphan(serviceId: string, runId: string): Promise<Result<ServiceRuntime>> {
    const orphan = this.orphans.get(runId);
    if (!orphan || orphan.record.serviceId !== serviceId) return orphanNotFound(serviceId, runId);
    if (orphan.stopping) return busy(serviceId, 'stopping', '遗留进程正在停止。');
    orphan.stopping = true;
    try {
      const output = await readProcessSnapshot();
      if (output === null) return success(this.runtime(serviceId, orphan.projectId));
      if (classifyRecordedRun(orphan.record, parseProcessSnapshot(output)) === 'orphaned') {
        const { pid, actionId, stopCommand } = orphan.record;
        if (actionId === null && stopCommand !== null) await this.runHelper(stopCommand, orphan.directory, null);
        if (!await this.groupGone(pid, 0)) {
          signalProcessGroup(pid, 'SIGTERM');
          if (!await this.groupGone(pid, this.timings.termMs)) {
            signalProcessGroup(pid, 'SIGKILL');
            // Still alive: keep the orphan listed so the user can retry or stop managing it.
            if (!await this.groupGone(pid, this.timings.killMs)) return success(this.runtime(serviceId, orphan.projectId));
          }
        }
      }
      await this.forget(orphan);
      return success(this.runtime(serviceId, orphan.projectId));
    } finally { orphan.stopping = false; }
  }

  /** "不再管理": drop the record and ownership; the process is left untouched. */
  async releaseOrphan(serviceId: string, runId: string): Promise<Result<ServiceRuntime>> {
    const orphan = this.orphans.get(runId);
    if (!orphan || orphan.record.serviceId !== serviceId) return orphanNotFound(serviceId, runId);
    if (orphan.stopping) return busy(serviceId, 'stopping', '遗留进程正在停止。');
    await this.forget(orphan);
    return success(this.runtime(serviceId, orphan.projectId));
  }

  private async forget(orphan: Orphan): Promise<void> {
    const deleted = await this.ports.deleteRun(orphan.record.runId);
    if (!deleted.ok) { console.error('Orphan record could not be removed:', deleted.error.code); return; }
    this.orphans.delete(orphan.record.runId);
    this.ports.onRuntime(orphan.record.serviceId, orphan.projectId);
  }

  /** Orphans are not our children, so there is no exit event to wait for. */
  private async groupGone(pgid: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    for (;;) {
      if (!processGroupAlive(pgid)) return true;
      if (Date.now() >= deadline) return false;
      await delay(this.timings.pollMs);
    }
  }

  start(serviceId: string): Promise<Result<ServiceRuntime>> {
    if (this.quitting) return Promise.resolve(busy(serviceId, 'quitting', '应用正在退出，不能启动服务。'));
    const slot = this.slots.get(serviceId);
    if (this.busy.has(key(serviceId, null)) || (slot && live(slot.main)))
      return Promise.resolve(busy(serviceId, slot?.main.state.state === 'stopping' ? 'stopping' : 'running', '服务已在运行。'));
    return this.exclusive(key(serviceId, null), () => this.launch(serviceId, null));
  }

  stop(serviceId: string): Promise<Result<ServiceRuntime>> {
    return this.halting(serviceId, null, true);
  }

  /** SERVICE-R24: a built-in stop-then-start; a run that cannot be stopped is never doubled. */
  restart(serviceId: string): Promise<Result<ServiceRuntime>> {
    if (this.quitting) return Promise.resolve(busy(serviceId, 'quitting', '应用正在退出，不能启动服务。'));
    const slot = this.slots.get(serviceId);
    if (this.busy.has(key(serviceId, null)))
      return Promise.resolve(busy(serviceId, slot?.main.state.state === 'stopping' ? 'stopping' : 'running', '服务正在启动或停止。'));
    return this.exclusive(key(serviceId, null), async () => {
      if (slot && live(slot.main)) {
        await this.halt(slot.main, true);
        if (live(slot.main)) return success(this.runtime(serviceId, slot.projectId));
      }
      if (this.quitting) return busy(serviceId, 'quitting', '应用正在退出，不能启动服务。');
      return this.launch(serviceId, null);
    });
  }

  /** SERVICE-R26: one custom action at a time per service, whether or not the service runs. */
  runAction(serviceId: string, actionId: string): Promise<Result<ServiceRuntime>> {
    if (this.quitting) return Promise.resolve(busy(serviceId, 'quitting', '应用正在退出，不能执行操作。'));
    const slot = this.slots.get(serviceId);
    if (this.busy.has(actionKey(serviceId)) || (slot && [...slot.actions.values()].some(live)))
      return Promise.resolve(busy(serviceId, 'action_running', '已有自定义操作正在运行。'));
    return this.exclusive(actionKey(serviceId), () => this.launch(serviceId, actionId));
  }

  /** A7: aborting signals the action's group only; it has no stop command. */
  abortAction(serviceId: string, actionId: string): Promise<Result<ServiceRuntime>> {
    return this.halting(serviceId, actionId, false);
  }

  /** Waits for a start in flight, then stops whatever runs; a concurrent stop just reports its outcome. */
  private async halting(serviceId: string, actionId: string | null, useStopCommand: boolean): Promise<Result<ServiceRuntime>> {
    const lock = actionId === null ? key(serviceId, null) : actionKey(serviceId);
    const pending = this.busy.get(lock);
    if (pending) await pending.catch(() => undefined);
    const slot = this.slots.get(serviceId), track = slot && (actionId === null ? slot.main : slot.actions.get(actionId));
    if (!slot || !track || !live(track)) return pending && slot ? success(this.runtime(serviceId, slot.projectId)) : notRunning(serviceId);
    if (this.busy.has(lock)) return this.busy.get(lock)!.then(() => success(this.runtime(serviceId, slot.projectId)));
    return this.exclusive(lock, async () => {
      await this.halt(track, useStopCommand);
      return success(this.runtime(serviceId, slot.projectId));
    });
  }

  private exclusive<T>(lock: string, work: () => Promise<T>): Promise<T> {
    const run: Promise<T> = work().finally(() => { if (this.busy.get(lock) === run) this.busy.delete(lock); });
    this.busy.set(lock, run);
    return run;
  }

  private track(slot: Slot, actionId: string | null): Track {
    if (actionId === null) return slot.main;
    let track = slot.actions.get(actionId);
    if (!track) slot.actions.set(actionId, track = newTrack(slot.serviceId, actionId));
    return track;
  }

  private async launch(serviceId: string, actionId: string | null): Promise<Result<ServiceRuntime>> {
    const planned = await this.ports.prepareRun({ serviceId, actionId, sessionId: this.ports.sessionId });
    if (!planned.ok) return planned;
    const plan = planned.value;
    // Quit may have been confirmed while the plan was being prepared (KTD8).
    if (this.quitting) return busy(serviceId, 'quitting', '应用正在退出，不能启动服务。');
    let slot = this.slots.get(serviceId);
    if (!slot) {
      slot = { serviceId, projectId: plan.projectId, main: newTrack(serviceId, null), actions: new Map() };
      this.slots.set(serviceId, slot);
    }
    await this.spawn(this.track(slot, actionId), plan);
    return success(this.runtime(serviceId, slot.projectId));
  }

  private changed(track: Track): void {
    const slot = this.slots.get(track.target.serviceId);
    if (slot) this.ports.onRuntime(slot.serviceId, slot.projectId);
  }

  private fail(track: Track, runId: string, reason: Failure, message: string): void {
    track.state = { state: 'start_failed', runId, endedAt: this.ports.now(), reason, message };
    this.changed(track);
  }

  private async spawn(track: Track, plan: ServiceRunPlan): Promise<void> {
    const runId = this.ports.newId();
    track.buffer = new ServiceLogBuffer(runId);
    this.ports.onLog(track.target, runId, [], true);
    const directory = await stat(plan.directory).then(info => info.isDirectory(), () => false);
    if (!directory) return this.fail(track, runId, 'directory_missing', `运行目录不存在：${plan.directory}`);
    const shell = this.ports.shell();
    if (!shell) return this.fail(track, runId, 'shell_unsupported', '只支持 zsh 或 bash 作为登录 shell。');
    const child = spawnShellCommand(shell, plan.command, plan.directory, this.ports.environment(shell));
    const spawned = await new Promise<boolean>(resolve => { child.once('spawn', () => resolve(true)); child.once('error', () => resolve(false)); });
    if (!spawned || child.pid === undefined) return this.fail(track, runId, 'spawn_failed', '无法启动 shell。');
    const startedAt = this.ports.now(), pid = child.pid;
    const owned = this.own(track, child, { runId, pid, startedAt, directory: plan.directory, stopCommand: plan.stopCommand });
    track.state = { state: 'running', runId, pid, startedAt };
    this.changed(track);
    let settle!: () => void;
    owned.recorded = new Promise(resolve => { settle = resolve; });
    try {
      // KTD6: an untracked group could never be recognized after a crash, so refuse to keep one.
      const marker = await readStartMarker(pid);
      if (marker === null) {
        if (processGroupAlive(pid)) await this.abandon(track, owned, '无法读取进程身份，已停止该进程。');
        return;
      }
      const recorded = await this.ports.recordRun({ runId, serviceId: plan.serviceId, actionId: plan.actionId,
        sessionId: this.ports.sessionId, pid, pgid: pid, startMarker: marker, stopCommand: plan.stopCommand, startedAt });
      if (!recorded.ok) await this.abandon(track, owned, '无法保存运行记录，已停止该进程。');
    } finally { settle(); }
  }

  private async abandon(track: Track, owned: Owned, message: string): Promise<void> {
    signalProcessGroup(owned.pid, 'SIGKILL');
    await owned.ended; // finish() removes any record once `recorded` settles.
    this.fail(track, owned.runId, 'spawn_failed', message);
  }

  private own(track: Track, child: ShellProcess, fields: Omit<Owned, 'leaderExit' | 'ended' | 'recorded'>): Owned {
    const owned: Owned = { ...fields, leaderExit: null, ended: Promise.resolve(), recorded: Promise.resolve() };
    this.pipe(track, fields.runId, child);
    owned.ended = new Promise<void>(resolve => {
      child.once('exit', (code, signal) => {
        owned.leaderExit = { code, signal };
        // Descendants may outlive the shell; the run ends when the whole group is gone.
        const poll = () => { if (processGroupAlive(owned.pid)) setTimeout(poll, this.timings.pollMs); else resolve(); };
        poll();
      });
    });
    track.owned = owned;
    void owned.ended.then(() => this.finish(track, owned));
    return owned;
  }

  private async finish(track: Track, owned: Owned): Promise<void> {
    await owned.recorded;
    if (track.owned !== owned) return;
    track.owned = null;
    const current = track.state;
    if (current.state === 'running') track.state = { state: 'exited', runId: owned.runId, startedAt: owned.startedAt,
      endedAt: this.ports.now(), exitCode: owned.leaderExit?.code ?? null, signal: owned.leaderExit?.signal ?? null };
    else if (current.state === 'stopping' || current.state === 'stop_failed')
      track.state = { state: 'stopped', runId: owned.runId, startedAt: owned.startedAt, endedAt: this.ports.now() };
    const deleted = await this.ports.deleteRun(owned.runId);
    if (!deleted.ok) console.error('Service run record could not be removed:', deleted.error.code);
    this.changed(track);
  }

  private pipe(track: Track, runId: string, child: ShellProcess): void {
    for (const [stream, readable] of [['stdout', child.stdout], ['stderr', child.stderr]] as const) {
      const decoder = new StringDecoder('utf8'), lines = new ServiceLineAssembler(stream);
      let timer: NodeJS.Timeout | undefined;
      readable.on('data', (chunk: Buffer) => {
        this.emit(track, runId, lines.push(decoder.write(chunk)));
        clearTimeout(timer);
        timer = setTimeout(() => this.emit(track, runId, lines.flush()), this.timings.partialLineMs);
      });
      readable.once('end', () => { clearTimeout(timer); this.emit(track, runId, [...lines.push(decoder.end()), ...lines.flush()]); });
    }
  }

  /** Output that arrives after a newer run started belongs to nobody (AE4). */
  private emit(track: Track, runId: string, lines: ServiceLogLine[]): void {
    if (!lines.length || track.buffer?.runId !== runId) return;
    this.ports.onLog(track.target, runId, track.buffer.append(lines), false);
  }

  /** KTD4: stopped is reported only by finish(), after the leader exited and the group is empty. */
  private async halt(track: Track, useStopCommand: boolean): Promise<void> {
    const owned = track.owned; if (!owned) return;
    const { runId, pid, startedAt } = owned;
    track.state = { state: 'stopping', runId, pid, startedAt };
    this.changed(track);
    await owned.recorded;
    if (useStopCommand && owned.stopCommand !== null && track.owned === owned)
      await this.runHelper(owned.stopCommand, owned.directory, { track, runId: owned.runId });
    if (!await within(owned.ended, 0)) {
      signalProcessGroup(pid, 'SIGTERM');
      if (!await within(owned.ended, this.timings.termMs)) {
        signalProcessGroup(pid, 'SIGKILL');
        if (!await within(owned.ended, this.timings.killMs)) {
          track.state = { state: 'stop_failed', runId, pid, startedAt };
          this.changed(track);
          return;
        }
      }
    }
    // finish() runs on the same `ended` promise; wait for it so callers observe the final state.
    while (track.owned === owned) await delay(this.timings.pollMs / 4);
  }

  /**
   * Runs a stop command as an unrecorded helper; its output joins the run's log when there is one.
   * Its group is killed after it exits or times out, so nothing it leaves behind outlives this call.
   */
  private async runHelper(command: string, directory: string, log: { track: Track; runId: string } | null): Promise<void> {
    const shell = this.ports.shell(); if (!shell) return;
    const child = spawnShellCommand(shell, command, directory, this.ports.environment(shell));
    const spawned = await new Promise<boolean>(resolve => { child.once('spawn', () => resolve(true)); child.once('error', () => resolve(false)); });
    if (!spawned || child.pid === undefined) return;
    const helperPid = child.pid;
    if (log) this.pipe(log.track, log.runId, child);
    else { child.stdout.resume(); child.stderr.resume(); }
    const done = new Promise<void>(resolve => child.once('exit', () => resolve()));
    await within(done, this.timings.stopCommandMs);
    signalProcessGroup(helperPid, 'SIGKILL');
  }
}
