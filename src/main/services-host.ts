import { homedir } from 'node:os';
import {matchHistory,historyLimit,type HistoryQuery,type HistoryRow} from '../contracts/runtime-history';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readPackageScripts } from './package-scripts';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import * as services from '../contracts/services';
import type { ServiceDefinition, ServiceLogEntry, ServiceLogTarget, ServicePortStatus, ServiceRuntime } from '../contracts/services';
import { interruptedServices, interruptedServicesCore, parseServicesCoreReply, SERVICES_CHANGED_CHANNEL, SERVICES_LOG_CHANNEL,
  validateServicesInput } from '../contracts/services-wire';
import type { ServicesCoreOperation, ServicesWireOperation, ServicesWireValue } from '../contracts/services-wire';
import { quoteShellArgument } from '../contracts/terminal-shell-argument';
import { ServiceRunner } from './service-runner';
import type { ServiceTimings } from './service-runner';
import { checkPort } from './service-ports';

export const SERVICE_STATUS_INTERVAL_MS = 5000;
/** SERVICE-R39: status commands of background services without ports. */
export const SERVICE_STATUS_COMMAND_INTERVAL_MS = 15_000;
export const SERVICE_LOG_BATCH_MS = 50;

export interface ServicesHostPorts {
  request(operation: ServicesCoreOperation, input: unknown): Promise<unknown>;
  chooseDirectory(windowId: number, projectId: string | undefined): Promise<string | null>;
  isWindowAlive(windowId: number): boolean;
  /** SERVICE-R32: port checks pause while every window is hidden. */
  anyWindowVisible(): boolean;
  send(windowId: number, channel: string, payload: unknown): void;
  broadcast(channel: string, payload: unknown): void;
  notifyFailure?(name: string, message: string): void;
  sessionId: string;
  shell(): string | null;
  environment(shell: string): NodeJS.ProcessEnv;
  checkPort?(port: number): Promise<ServicePortStatus['state']>;
  /** PROJECT-R32: the project's home directory when it exists on disk. */
  projectDirectory?(projectId: string): Promise<string | undefined>;
  now?(): string;
  timings?: Partial<ServiceTimings> & { statusIntervalMs?: number; statusCommandIntervalMs?: number; logBatchMs?: number };
}
const retryDelays = [5000, 15000, 30000] as const;
interface ServiceWatch {
  attempts: number[];
  retryAt: number | null;
  startedAt: number;
  incident: boolean;
}

interface LogSubscription {
  windowId: number; target: ServiceLogTarget;
  pending: { runId: string; reset: boolean; entries: ServiceLogEntry[] } | null; timer: NodeJS.Timeout | undefined;
}

const unavailable = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '窗口已关闭或服务核心暂不可用。' } });
const expired = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择运行目录。' } });
const noProjectDirectory = <T>(): Result<T> => ({ ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed',
  message: '请检查输入内容。', issues: [{ field: 'directorySelectionId', message: '项目目录不存在，请选择运行目录。' }] } });
const sameStates = (a: readonly ServicePortStatus[], b: readonly ServicePortStatus[]) =>
  a.length === b.length && a.every((item, index) => item.port === b[index]!.port && item.state === b[index]!.state);

function detectSshPermissionFailure(snapshot: services.ServiceLogSnapshot | null, runId: string): string | null {
  if (!snapshot || snapshot.runId !== runId) return null;
  for (const entry of snapshot.entries) {
    const openMatch = /Permissions (0[0-7]{3}) for '([^']+)' are too open/i.exec(entry.text);
    if (openMatch) {
      return `私钥权限 ${openMatch[1]} 过宽，已停止自动重启。请先执行 chmod 600 ${quoteShellArgument(openMatch[2]!)} 修复权限后再手动启动。`;
    }
  }
  for (const entry of snapshot.entries) {
    const badPerm = /Load key (?:"([^"]+)"|'([^']+)'|(\S+)): bad permissions/i.exec(entry.text);
    if (badPerm) {
      const keyPath = badPerm[1] ?? badPerm[2] ?? badPerm[3] ?? '';
      return `SSH 私钥权限异常${keyPath ? `（${keyPath}）` : ''}，已停止自动重启。请先执行 chmod 600 修复权限后再手动启动。`;
    }
    if (/UNPROTECTED PRIVATE KEY FILE!/i.test(entry.text)) {
      return '检测到 SSH 私钥文件权限过宽，已停止自动重启。请先执行 chmod 600 修复权限后再手动启动。';
    }
  }
  return null;
}

/** IPC boundary for services: window capabilities, definition cache, port checks and log fan-out around one ServiceRunner. */
export class ServicesHost {
  readonly runner: ServiceRunner;
  private closing = false;
  private quitting = false;
  private readonly supervised = new Map<string, ServiceWatch>();
  private readonly recovery = new Map<string, string>();
  private readonly startupMessages = new Map<string, string>();
  private readonly logOrigins=new Map<string,{run:string;cwd:string;title:string}>();
  private recentLog:(HistoryRow & {cwd:string})[]=[];
  private readonly now: () => string;
  private readonly definitions = new Map<string, ServiceDefinition>();
  private readonly statuses = new Map<string, ServicePortStatus[]>();
  private readonly statusChecks = new Map<string, number>();
  private readonly selections = new Map<string, { windowId: number; directory: string }>();
  private readonly subscriptions = new Map<string, LogSubscription>();
  private readonly watches = new Map<string, { windowId: number; projectId: string | null }>();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  constructor(private readonly ports: ServicesHostPorts) {
    this.now = ports.now ?? (() => new Date().toISOString());
    this.runner = new ServiceRunner({
      sessionId: ports.sessionId, timings: ports.timings, shell: ports.shell, environment: ports.environment,
      now: this.now, newId: randomUUID,
      prepareRun: input => this.core('services.prepareRun', input),
      recordRun: run => this.core('services.recordRun', run),
      deleteRun: runId => this.core('services.deleteRun', { runId }),
      listRuns: () => this.core('services.listRuns', {}),
      getService: serviceId => this.core('services.get', { serviceId }),
      onRuntime: (serviceId, projectId) => this.announce(serviceId, projectId),
      onLog: (target, runId, entries, reset,directory) => this.fanOut(target, runId, entries, reset,directory),
    });
  }

  /** Must finish before the first start request so earlier sessions' records are classified (KTD6). */
  initialize(): Promise<void> { return this.runner.initialize(); }

  async startConfiguredServices(): Promise<void> {
    const list = await this.core<ServiceDefinition[]>('services.listAutoStart', {});
    if (!list.ok) throw new Error(list.error.message);
    for (const definition of list.value) {
      if (this.closing) return;
      this.definitions.set(definition.id, definition);
      let message: string;
      try { message = await this.startIfStopped(definition); }
      catch (error) { message = '启动检查失败：' + String(error); }
      this.startupMessages.set(definition.id, message);
      this.announce(definition.id, definition.projectId);
    }
  }

  private async startIfStopped(definition: ServiceDefinition): Promise<string> {
    await this.checkService(definition, true);
    const runtime = this.complete(definition);
    if (runtime.orphans.length) return '上次运行的进程仍在，已跳过启动。';
    if (runtime.run.state !== 'idle' || (runtime.background && runtime.background.phase !== 'idle')) return '本次运行已处理此服务。';
    if (runtime.ports.some(port => port.state === 'listening')) {
      this.supervise(definition);
      return '启动检查发现端口已在监听，已跳过启动。';
    }
    if (runtime.ports.some(port => port.state === 'unknown') || runtime.background?.status === 'unknown') return '无法确认服务状态，已跳过启动。';
    if (runtime.background?.status === 'running') {
      this.supervise(definition);
      return '启动检查发现服务已在运行，已跳过启动。';
    }
    const latest = await this.core<ServiceDefinition>('services.get', { serviceId: definition.id });
    if (!latest.ok) return latest.error.message;
    if (this.closing || !latest.value.autoStart || latest.value.revision !== definition.revision) return '配置已变更或应用正在退出，已跳过启动。';
    const started = await this.startService(definition.id, false);
    if (!started.ok) return started.error.message;
    return started.value.run.state === 'start_failed' ? started.value.run.message : '本次已自动执行启动命令。';
  }

  /** Names and start times for the one startup prompt about orphans (A1). */
  async orphanSummary(): Promise<{ serviceId: string; runId: string; name: string; startedAt: string }[]> {
    const summary = [];
    for (const orphan of this.runner.orphanRuns())
      summary.push({ serviceId: orphan.serviceId, runId: orphan.runId, name: await this.label(orphan.serviceId, orphan.actionId), startedAt: orphan.startedAt });
    return summary;
  }

  /** Everything the quit confirmation must list (SERVICE-R35, A3), read at the moment quitting starts. */
  async ownedSummary(): Promise<{ projectId: string | null; name: string; orphan: boolean }[]> {
    const runs = [...this.runner.liveRuns().map(run => ({ ...run, orphan: false })), ...this.runner.orphanRuns().map(run => ({ ...run, orphan: true }))];
    const summary = [];
    for (const run of runs) summary.push({ projectId: run.projectId, name: await this.label(run.serviceId, run.actionId), orphan: run.orphan });
    return summary;
  }

  private async label(serviceId: string, actionId: string | null): Promise<string> {
    const cached = this.definitions.get(serviceId);
    const service = cached ? { ok: true as const, value: cached } : await this.core<ServiceDefinition>('services.get', { serviceId });
    if (!service.ok) return '未知服务';
    const action = actionId ? service.value.actions.find(item => item.id === actionId) : undefined;
    return action ? `${service.value.name} · ${action.name}` : service.value.name;
  }

  setQuitting(quitting: boolean): void {
    this.quitting = quitting;
    this.runner.setQuitting(quitting);
  }

  close(): void {
    this.supervised.clear();
    this.closing = true;
    clearInterval(this.timer); this.timer = undefined;
    for (const subscription of this.subscriptions.values()) clearTimeout(subscription.timer);
    this.subscriptions.clear(); this.watches.clear(); this.selections.clear();
  }

  releaseWindow(windowId: number): void {
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
    for (const [id, subscription] of this.subscriptions)
      if (subscription.windowId === windowId) { clearTimeout(subscription.timer); this.subscriptions.delete(id); }
    for (const [id, watch] of this.watches) if (watch.windowId === windowId) this.watches.delete(id);
    this.schedule();
  }

  async request(windowId: number, operation: ServicesWireOperation, input: unknown): Promise<Result<ServicesWireValue>> {
    const validated = validateServicesInput(operation, input); if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId)) return unavailable();
    const value = structuredClone(validated.value) as Record<string, unknown>;
    try { return await this.handle(windowId, operation, value); }
    catch (error) { console.error('Service request failed:', error); return interruptedServices(operation); }
  }

  private async handle(windowId: number, operation: ServicesWireOperation, value: Record<string, unknown>): Promise<Result<ServicesWireValue>> {
    switch (operation) {
      case 'services.chooseDirectory': return this.chooseDirectory(windowId, value.projectId as string | undefined);
      case 'services.listPackageScripts': {
        if (value.directorySelectionId === null) {
          const home = value.projectId ? await this.ports.projectDirectory?.(value.projectId as string) : undefined;
          return home ? readPackageScripts(home) : success([]);
        }
        const selected = this.selections.get(value.directorySelectionId as string);
        return selected?.windowId === windowId ? readPackageScripts(selected.directory) : expired();
      }
      case 'services.list': return this.refresh(value.projectId as string | null);
      case 'services.create': {
        const { directorySelectionId, ...rest } = value;
        const homeProject = value.projectId ?? value.linkedProjectId;
        const directory = directorySelectionId === null && value.tunnel ? homedir()
          : directorySelectionId === null ? (homeProject ? await this.ports.projectDirectory?.(homeProject as string) : undefined)
          : this.consume(windowId, directorySelectionId as string);
        if (!directory) return directorySelectionId === null ? noProjectDirectory() : expired();
        return this.remember(await this.core('services.create', { ...rest, directory }));
      }
      case 'services.update': {
        const { directorySelectionId, ...changes } = value.changes as Record<string, unknown>;
        let directory: string | null = null;
        if (directorySelectionId !== undefined) { directory = this.consume(windowId, directorySelectionId as string); if (!directory) return expired(); }
        return this.remember(await this.core('services.update', { ...value, changes: directory ? { ...changes, directory } : changes }));
      }
      case 'services.delete': {
        const deleted = await this.core<{ id: string; projectId: string | null }>('services.delete', value);
        if (deleted.ok) { this.disarm(deleted.value.id); this.definitions.delete(deleted.value.id); this.statuses.delete(deleted.value.id); }
        return deleted;
      }
      case 'services.reorder': {
        const reordered = await this.core<ServiceDefinition[]>('services.reorder', value);
        if (reordered.ok) for (const definition of reordered.value) this.definitions.set(definition.id, definition);
        return reordered;
      }
      case 'services.getRuntime': {
        const listed = await this.refresh(value.projectId as string | null); if (!listed.ok) return listed;
        return success(listed.value.map(definition => this.complete(definition)));
      }
      case 'services.start': return this.startService(value.serviceId as string, false);
      case 'services.restart': return this.startService(value.serviceId as string, true);
      case 'services.stop': {
        const id = value.serviceId as string;
        const watched = this.supervised.has(id);
        this.disarm(id);
        const stopped = await this.runner.stop(id);
        const definition = this.definitions.get(id);
        if (watched && definition && !stopped.ok && stopped.error.code === 'SERVICE_NOT_RUNNING') {
          this.announce(id, definition.projectId);
          return success(this.complete(definition));
        }
        return this.operate(stopped);
      }
      case 'services.checkStatus': return this.operate(await this.runner.checkStatus(value.serviceId as string), false);
      case 'services.runAction': return this.operate(await this.runner.runAction(value.serviceId as string, value.actionId as string));
      case 'services.abortAction': return this.operate(await this.runner.abortAction(value.serviceId as string, value.actionId as string));
      case 'services.stopOrphan': return this.operate(await this.runner.stopOrphan(value.serviceId as string, value.runId as string));
      case 'services.releaseOrphan': return this.operate(await this.runner.releaseOrphan(value.serviceId as string, value.runId as string));
      case 'services.subscribeLog': {
        // Registering and snapshotting in the same tick means no batch can fall between them.
        const target = services.serviceLogTargetSchema.parse(value), subscriptionId = randomUUID();
        this.subscriptions.set(subscriptionId, { windowId, target, pending: null, timer: undefined });
        return success({ subscriptionId, target, snapshot: this.runner.logSnapshot(target) });
      }
      case 'services.unsubscribeLog': {
        const subscriptionId = value.subscriptionId as string, subscription = this.subscriptions.get(subscriptionId);
        if (subscription?.windowId === windowId) { clearTimeout(subscription.timer); this.subscriptions.delete(subscriptionId); }
        return success({ subscriptionId });
      }
      case 'services.watchStatus': {
        const watchId = randomUUID();
        this.watches.set(watchId, { windowId, projectId: value.projectId as string | null });
        this.schedule();
        void this.checkProject(value.projectId as string | null);
        return success({ watchId });
      }
      case 'services.unwatchStatus': {
        const watchId = value.watchId as string;
        if (this.watches.get(watchId)?.windowId === windowId) this.watches.delete(watchId);
        this.schedule();
        return success({ watchId });
      }
    }
  }

  private async core<T>(operation: ServicesCoreOperation, input: unknown): Promise<Result<T>> {
    try {
      return (parseServicesCoreReply(operation, await this.ports.request(operation, structuredClone(input)), input)
        ?? interruptedServicesCore(operation)) as Result<T>;
    } catch { return interruptedServicesCore(operation); }
  }

  private async chooseDirectory(windowId: number, projectId: string | undefined): Promise<Result<services.ServiceDirectorySelection>> {
    let directory: string | null;
    try { directory = await this.ports.chooseDirectory(windowId, projectId); }
    catch { return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '目录选择器不可用。' } }; }
    if (!directory || !path.isAbsolute(directory) || this.closing || !this.ports.isWindowAlive(windowId))
      return success({ canceled: true, selectionId: null, displayPath: null });
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
    const selectionId = randomUUID();
    this.selections.set(selectionId, { windowId, directory });
    return success({ canceled: false, selectionId, displayPath: directory });
  }

  /** Selections are single use and bound to the window that opened the dialog. */
  private consume(windowId: number, selectionId: string): string | null {
    const selection = this.selections.get(selectionId);
    if (!selection || selection.windowId !== windowId) return null;
    this.selections.delete(selectionId);
    return selection.directory;
  }

  private remember(result: Result<ServiceDefinition>): Result<ServiceDefinition> {
    if (result.ok) this.definitions.set(result.value.id, result.value);
    return result;
  }

  private async refresh(projectId: string | null): Promise<Result<ServiceDefinition[]>> {
    const listed = await this.core<ServiceDefinition[]>('services.list', { projectId });
    if (!listed.ok) return listed;
    const ids = new Set(listed.value.map(definition => definition.id));
    for (const [id, definition] of this.definitions)
      if (definition.projectId === projectId && !ids.has(id)) { this.disarm(id); this.definitions.delete(id); this.statuses.delete(id); }
    for (const definition of listed.value) this.definitions.set(definition.id, definition);
    return listed;
  }

  private complete(definition: ServiceDefinition): ServiceRuntime {
    const known = this.statuses.get(definition.id) ?? [];
    const ports = definition.ports.map(port => known.find(item => item.port === port) ?? { port, state: 'unknown' as const, checkedAt: null });
    return { ...this.runner.runtime(definition.id, definition.projectId), ports, startupMessage: this.startupMessages.get(definition.id),
      recoveryMessage: this.recovery.get(definition.id), retryPending: this.supervised.get(definition.id)?.incident || undefined,
      background: definition.kind === 'background' ? this.backgroundStatus(definition, ports) : null };
  }

  /** SERVICE-R39: ports decide when configured (all listening = running, some = partial); otherwise the status command. */
  private backgroundStatus(definition: ServiceDefinition, ports: ServicePortStatus[]): services.ServiceBackgroundState {
    const { phase, last, check } = this.runner.backgroundState(definition.id);
    if (ports.length) {
      const listening = ports.filter(port => port.state === 'listening').length;
      const unchecked = ports.some(port => port.checkedAt === null || port.state === 'unknown');
      const status = listening === ports.length ? 'running' : listening > 0 ? 'partial' : unchecked ? 'unknown' : 'stopped';
      const times = ports.flatMap(port => port.checkedAt === null ? [] : [port.checkedAt]).sort();
      return { phase, last, status, checkedAt: times[0] ?? null };
    }
    return { phase, last, status: check?.running === true ? 'running' : check?.running === false ? 'stopped' : 'unknown', checkedAt: check?.checkedAt ?? null };
  }

  private async operate(result: Result<ServiceRuntime>, recheck = true): Promise<Result<ServiceRuntime>> {
    if (!result.ok) return result;
    let definition = this.definitions.get(result.value.serviceId);
    if (!definition) { await this.refresh(result.value.projectId); definition = this.definitions.get(result.value.serviceId); }
    if (!definition) return result;
    void this.checkService(definition, recheck);
    return success(this.complete(definition));
  }

  private announce(serviceId: string, projectId: string | null, notice?: string): void {
    if (this.closing) return;
    const definition = this.definitions.get(serviceId);
    const runtime = definition ? this.complete(definition) : this.runner.runtime(serviceId, projectId);
    this.ports.broadcast(SERVICES_CHANGED_CHANNEL, { type: 'services.runtime', runtime, ...(notice ? {notice} : {}) });
  }

  logHistory(cwd:string,q:HistoryQuery) {
    const rows:HistoryRow[]=[];
    for(let i=this.recentLog.length-1;i>=0 && rows.length<=historyLimit;i--) {
      const {cwd:directory,...entry}=this.recentLog[i]!;
      if(directory!==cwd) continue;
      const row=matchHistory(entry,q);
      if(row) rows.push(row);
    }
    return rows;
  }

  async observeServices(cwd:string):Promise<HistoryRow[]> {
    const defs=[...this.definitions.values()].filter(d=>d.directory===cwd);
    return Promise.all(defs.slice(0,20).map(async definition=>{
      const ports=await Promise.all(definition.ports.map(async port=>({port,state:await (this.ports.checkPort??checkPort)(port)})));
      const runtime=this.runner.runtime(definition.id,definition.projectId);
      return {source:'live',at:Date.now(),title:definition.name,run:'runId' in runtime.run?runtime.run.runId:definition.id,line:0,
        text:JSON.stringify({kind:definition.kind,run:runtime.run,loopbackTCP:ports})};
    }));
  }

  private fanOut(target: ServiceLogTarget, runId: string, entries: ServiceLogEntry[], reset: boolean,directory?:string): void {
    const key=target.serviceId+':'+(target.actionId??'');
    if(reset && directory) {
      const definition=this.definitions.get(target.serviceId);
      const action=definition?.actions.find(a=>a.id===target.actionId);
      this.logOrigins.set(key,{run:runId,cwd:directory,title:[definition?.name??target.serviceId,action?.name].filter(Boolean).join(' · ')});
    }
    const origin=this.logOrigins.get(key);
    if(origin?.run===runId && entries.length) {
      const at=Date.now();
      for(const entry of entries.slice(-1000)) this.recentLog.push({...origin,at,source:'service',line:entry.seq,
        text:entry.text.length>4096?entry.text.slice(0,4096)+'…':entry.text});
      if(this.recentLog.length>1000) this.recentLog.splice(0,this.recentLog.length-1000);
    }
    for (const [subscriptionId, subscription] of this.subscriptions) {
      if (subscription.target.serviceId !== target.serviceId || subscription.target.actionId !== target.actionId) continue;
      if (reset) subscription.pending = { runId, reset: true, entries: [...entries] };
      else if (!subscription.pending) subscription.pending = { runId, reset: false, entries: [...entries] };
      else if (subscription.pending.runId === runId) subscription.pending.entries.push(...entries);
      else continue;
      subscription.timer ??= setTimeout(() => {
        subscription.timer = undefined;
        const pending = subscription.pending; subscription.pending = null;
        if (pending && this.subscriptions.get(subscriptionId) === subscription && this.ports.isWindowAlive(subscription.windowId))
          this.ports.send(subscription.windowId, SERVICES_LOG_CHANNEL, { type: 'services.log', subscriptionId, ...pending });
      }, this.ports.timings?.logBatchMs ?? SERVICE_LOG_BATCH_MS);
    }
  }

  private supervise(definition: ServiceDefinition): void {
    if (definition.projectId !== null || this.closing) return;
    this.supervised.set(definition.id, {attempts: [], retryAt: null, startedAt: Date.now(), incident: false});
    this.recovery.delete(definition.id);
    this.schedule();
  }

  private disarm(id: string): void {
    this.supervised.delete(id);
    this.recovery.delete(id);
    this.schedule();
  }

  private async startService(id: string, restart: boolean): Promise<Result<ServiceRuntime>> {
    const started = await (restart ? this.runner.restart(id) : this.runner.start(id));
    const result = await this.operate(started);
    if (result.ok) {
      const definition = this.definitions.get(id);
      if (definition) {
        if (result.value.run.state === 'start_failed') this.disarm(id);
        else this.supervise(definition);
        this.announce(id, definition.projectId);
        return success(this.complete(definition));
      }
    }
    return result;
  }

  private report(def: ServiceDefinition, message: string, notify = false): void {
    this.recovery.set(def.id, message);
    this.announce(def.id, def.projectId, notify ? def.name + ' · ' + message : undefined);
    if (notify) this.ports.notifyFailure?.(def.name, message);
  }

  private async superviseTick(def: ServiceDefinition, watch: ServiceWatch, visibleCheck: boolean): Promise<void> {
    if (this.quitting || this.closing || this.supervised.get(def.id) !== watch) return;
    const run = this.runner.runtime(def.id, def.projectId).run;
    const needsProbe = def.kind === 'background' || run.state !== 'running';
    if (needsProbe && !visibleCheck) await this.checkService(def);
    if (this.quitting || this.closing || this.supervised.get(def.id) !== watch || this.definitions.get(def.id)?.revision !== def.revision) return;
    const runtime = this.complete(def);
    if (runtime.orphans.length || (runtime.background && runtime.background.phase !== 'idle')) return;
    const state = runtime.run;
    if (state.state === 'exited' && state.exitCode === 0 && !def.tunnel && !def.ports.length) {
      this.disarm(def.id); // A one-shot script completed normally.
      this.announce(def.id, def.projectId);
      return;
    }
    const healthy = runtime.background ? runtime.background.status === 'running'
      : state.state === 'running' || (state.state === 'idle' && runtime.ports.some(p => p.state === 'listening'));
    if (healthy) {
      if (watch.incident) {
        watch.retryAt = null;
        watch.incident = false;
        this.report(def, '服务已恢复运行。');
      }
      return;
    }
    if (state.state === 'start_failed' && state.reason !== 'spawn_failed') {
      this.supervised.delete(def.id);
      this.schedule();
      this.report(def, `启动前置检查未通过（${state.message}），已停止自动重启。`, true);
      return;
    }
    if (state.state === 'exited' && state.exitCode !== 0) {
      const sshPermError = detectSshPermissionFailure(this.runner.logSnapshot({ serviceId: def.id, actionId: null }), state.runId);
      if (sshPermError) {
        this.supervised.delete(def.id);
        this.schedule();
        this.report(def, sshPermError, true);
        return;
      }
    }
    if (runtime.ports.some(p => p.state !== 'not_listening')) {
      if ((state.state === 'exited' || state.state === 'start_failed') && (!watch.incident || watch.retryAt !== null)) {
        watch.retryAt = null;
        this.report(def, '进程已退出，等待确认配置的端口空闲后重启。', !watch.incident);
        watch.incident = true;
      }
      return;
    }
    if (runtime.background) {
      const bg = runtime.background;
      if (bg.status !== 'stopped' || !bg.checkedAt || Date.parse(bg.checkedAt) < watch.startedAt + SERVICE_STATUS_INTERVAL_MS) return;
    } else if (state.state !== 'exited' && state.state !== 'start_failed' && !(state.state === 'idle' && def.ports.length)) return;

    const now = Date.now();
    watch.attempts = watch.attempts.filter(time => now - time < 300000);
    if (watch.retryAt === null) {
      if (watch.attempts.length >= retryDelays.length) {
        this.supervised.delete(def.id);
        this.schedule();
        this.report(def, '5 分钟内已尝试重启 3 次，已暂停。请查看日志后手动启动。', true);
        return;
      }
      const wait = retryDelays[watch.attempts.length]!;
      watch.retryAt = now + wait;
      const reason = state.state === 'exited' ? (state.signal ?? '退出码 ' + state.exitCode)
        : state.state === 'start_failed' ? state.message : def.ports.length ? '端口未监听' : '状态命令报告未运行';
      this.report(def, '服务已中断（' + reason + '），约 ' + wait / 1000 + ' 秒后尝试第 ' + (watch.attempts.length + 1) + ' 次自动重启。', !watch.incident);
      watch.incident = true;
      return;
    }
    if (now < watch.retryAt) return;
    watch.retryAt = null;
    watch.attempts.push(now);
    watch.startedAt = now;
    this.report(def, '正在尝试第 ' + watch.attempts.length + ' 次自动重启。');
    const result = await this.runner.start(def.id);
    if (this.supervised.get(def.id) !== watch || this.quitting || this.closing) return;
    if (!result.ok && (result.error.code === 'SERVICE_PROJECT_ARCHIVED' || result.error.code === 'SERVICE_NOT_FOUND')) {
      this.disarm(def.id);
      return;
    }
    if (result.ok && result.value.run.state === 'start_failed' && result.value.run.reason !== 'spawn_failed') {
      this.supervised.delete(def.id);
      this.schedule();
      await this.operate(result);
      this.report(def, `启动前置检查未通过（${result.value.run.message}），已停止自动重启。`, true);
      return;
    }
    await this.operate(result);
  }

  private schedule(): void {
    if (this.closing || (!this.watches.size && !this.supervised.size)) { clearInterval(this.timer); this.timer = undefined; return; }
    this.timer ??= setInterval(() => void this.tick(), this.ports.timings?.statusIntervalMs ?? SERVICE_STATUS_INTERVAL_MS);
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.closing || this.quitting) return;
    this.ticking = true;
    try {
      const visible = new Set(this.ports.anyWindowVisible() ? [...this.watches.values()].map(w => w.projectId) : []);
      for (const projectId of visible) await this.checkProject(projectId);
      await Promise.all([...this.supervised].map(async ([id, watch]) => {
        const def = this.definitions.get(id);
        if (def) await this.superviseTick(def, watch, visible.has(def.projectId));
      }));
    } finally { this.ticking = false; }
  }

  private async checkProject(projectId: string | null): Promise<void> {
    const listed = await this.refresh(projectId);
    if (listed.ok) await Promise.all(listed.value.map(definition => this.checkService(definition)));
  }

  private async checkService(definition: ServiceDefinition, force = false): Promise<void> {
    if (this.closing) return;
    if (definition.kind === 'background' && !definition.ports.length) {
      // A status command spawns a shell, so it runs less often than port checks.
      const last = this.statusChecks.get(definition.id) ?? 0;
      if (!force && Date.now() - last < (this.ports.timings?.statusCommandIntervalMs ?? SERVICE_STATUS_COMMAND_INTERVAL_MS)) return;
      this.statusChecks.set(definition.id, Date.now());
      await this.runner.refreshStatus(definition);
      return;
    }
    if (!definition.ports.length) return;
    const check = this.ports.checkPort ?? checkPort;
    const checked: ServicePortStatus[] = await Promise.all(definition.ports.map(async port => ({
      port, state: await check(port).catch(() => 'unknown' as const), checkedAt: this.now() })));
    const previous = this.statuses.get(definition.id) ?? [];
    this.statuses.set(definition.id, checked);
    if (!sameStates(previous, checked)) this.announce(definition.id, definition.projectId);
  }
}
