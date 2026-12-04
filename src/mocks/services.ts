import { tunnelLaunch } from '../contracts/service-tunnel';
import { z } from 'zod';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import * as services from '../contracts/services';
import type { ServiceDefinition, ServiceOrphan, ServiceLogBatch, ServiceLogEntry, ServiceLogTarget, ServiceRunState, ServiceRuntime,
  ServicesChanged, ServiceRuntimeChanged, ServicesClient } from '../contracts/services';

/**
 * Browser-only stand-in: no process is spawned and every log line is synthetic. Running services report
 * their ports as listening so UI states can be exercised; this proves nothing about real processes.
 */
export interface MockServicesOptions {
  getProject: (id: string) => Result<{ status: 'active' | 'archived' }>;
  packageScripts?: Record<string, services.PackageScript[]>;
  /** Directory dialog answers in order; null or an empty queue models cancellation. */
  directories?: readonly (string | null)[];
  /** PROJECT-R32: the project's home directory as main would report it (existing directories only). */
  projectDirectory?: (projectId: string) => string | undefined;
  /** How long a custom action keeps running before exiting with code 0. */
  actionMs?: number;
  /** Definitions present before the first client call, e.g. for orphan scenarios. */
  initialServices?: readonly ServiceDefinition[];
  /** Synthetic leftovers of an earlier session; they block starts until stopped or released. */
  orphans?: readonly (ServiceOrphan & { serviceId: string })[];
  /** Background services whose daemon is already up (SERVICE-R38); starting and stopping toggle it. */
  runningBackground?: readonly string[];
  now?: () => string;
}
interface MockLog { runId: string; entries: ServiceLogEntry[]; nextSeq: number }
interface MockTrack { state: ServiceRunState; log: MockLog | null; timer?: ReturnType<typeof setTimeout> }
type Event = ServicesChanged | ServiceRuntimeChanged;

const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const rejected = { writeOutcome: 'not_committed' as const };
const notFound = <T>(serviceId: string): Result<T> => reject({ ...rejected, code: 'SERVICE_NOT_FOUND', serviceId, message: '服务不存在。' });
const busy = <T>(serviceId: string, reason: 'running' | 'action_running' | 'orphaned', message: string): Result<T> =>
  reject({ ...rejected, code: 'SERVICE_BUSY', serviceId, reason, message });
const live = (track: MockTrack | undefined) => track?.state.state === 'running';

export function createMockServicesWorkspace(options: MockServicesOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const definitions = new Map<string, ServiceDefinition>((options.initialServices ?? []).map(item => [item.id, structuredClone(item)]));
  const orphans = new Map((options.orphans ?? []).map(item => [item.runId, structuredClone(item)]));
  const orphansOf = (serviceId: string) => [...orphans.values()].filter(item => item.serviceId === serviceId);
  const mains = new Map<string, MockTrack>(), actions = new Map<string, Map<string, MockTrack>>();
  const directories = [...options.directories ?? []];
  const listeners = new Set<(event: Event) => void>();
  const logListeners = new Set<{ target: ServiceLogTarget; listener: (batch: ServiceLogBatch) => void; subscriptionId: string }>();
  let pid = 40000;
  const daemons = new Set(options.runningBackground ?? []);
  const lastCommand = new Map<string, NonNullable<ServiceRuntime['background']>['last']>();

  const emit = (event: Event) => { for (const listener of [...listeners]) try { listener(structuredClone(event)); } catch {} };
  const ordered = (projectId: string | null) => [...definitions.values()].filter(item => item.projectId === projectId)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const main = (serviceId: string) => { let track = mains.get(serviceId); if (!track) mains.set(serviceId, track = { state: { state: 'idle' }, log: null }); return track; };
  const actionTracks = (serviceId: string) => { let map = actions.get(serviceId); if (!map) actions.set(serviceId, map = new Map()); return map; };
  function runtime(definition: ServiceDefinition): ServiceRuntime {
    const background = definition.kind === 'background';
    const running = background ? daemons.has(definition.id) : live(mains.get(definition.id));
    return { serviceId: definition.id, projectId: definition.projectId, run: structuredClone(main(definition.id).state),
      actions: [...actionTracks(definition.id)].flatMap(([actionId, { state }]) => state.state === 'idle' ? [] : [{ actionId, run: structuredClone(state) }]),
      orphans: orphansOf(definition.id).map(({ serviceId: _service, ...orphan }) => orphan), ports: definition.ports.map(port => ({ port, state: running ? 'listening' : 'not_listening', checkedAt: now() })),
      background: background ? { phase: 'idle', status: running ? 'running' : 'stopped', checkedAt: now(), last: structuredClone(lastCommand.get(definition.id) ?? null) } : null };
  }
  /** No processes: a background command just logs itself and flips the daemon flag. */
  function backgroundCommand(definition: ServiceDefinition, command: 'start' | 'stop' | 'status'): void {
    const text = command === 'start' ? definition.startCommand : command === 'stop' ? definition.stopCommand! : definition.statusCommand!;
    const target = { serviceId: definition.id, actionId: null };
    log(target, main(definition.id), [['stdout', `$ ${text}`]], command === 'start');
    if (command === 'start') daemons.add(definition.id);
    if (command === 'stop') daemons.delete(definition.id);
    if (command === 'status') log(target, main(definition.id), [['stdout', daemons.has(definition.id) ? '[mock] running' : '[mock] stopped']]);
    lastCommand.set(definition.id, { command, exitCode: command === 'status' && !daemons.has(definition.id) ? 1 : 0, timedOut: false, endedAt: now() });
  }
  const changed = (definition: ServiceDefinition) => emit({ type: 'services.runtime', runtime: runtime(definition) });
  function log(target: ServiceLogTarget, track: MockTrack, lines: [ServiceLogEntry['stream'], string][], reset = false): void {
    if (reset || !track.log) track.log = { runId: crypto.randomUUID(), entries: [], nextSeq: 1 };
    const current = track.log;
    const entries = lines.map(([stream, text]) => ({ seq: current.nextSeq++, stream, text, lineTruncated: false }));
    current.entries.push(...entries);
    for (const item of logListeners) if (item.target.serviceId === target.serviceId && item.target.actionId === target.actionId)
      try { item.listener({ type: 'services.log', subscriptionId: item.subscriptionId, runId: current.runId, reset, entries: structuredClone(entries) }); } catch {}
  }
  function checkAssociation(projectId: string | null, linkedProjectId?: string | null): Result<null> {
    if (!linkedProjectId) return success(null);
    if (projectId) return reject({ ...rejected, code: 'VALIDATION_ERROR', message: '请检查输入内容。',
      issues: [{ field: 'linkedProjectId', message: '只有独立后台服务可以关联项目。' }] });
    const project = options.getProject(linkedProjectId);
    return project.ok ? success(null) : project;
  }
  function startable(definition: ServiceDefinition): Result<null> {
    const owner = definition.projectId ?? definition.linkedProjectId;
    const project = owner ? options.getProject(owner) : null; if (project && !project.ok) return project;
    if (project?.value.status === 'archived') return reject({ ...rejected, code: 'SERVICE_PROJECT_ARCHIVED', serviceId: definition.id,
      message: '项目已归档，不能启动其中的服务。' });
    return orphansOf(definition.id).length ? busy(definition.id, 'orphaned', '上次运行遗留的进程尚未处理，请先停止或不再管理。') : success(null);
  }
  function stopTrack(definition: ServiceDefinition, track: MockTrack, target: ServiceLogTarget, useStopCommand: boolean): void {
    if (track.state.state !== 'running') return;
    clearTimeout(track.timer);
    if (useStopCommand && definition.stopCommand) log(target, track, [['stdout', `[mock] $ ${definition.stopCommand}`]]);
    log(target, track, [['stdout', '[mock] stopped']]);
    track.state = { state: 'stopped', runId: track.state.runId, startedAt: track.state.startedAt, endedAt: now() };
  }
  function startTrack(definition: ServiceDefinition, track: MockTrack, target: ServiceLogTarget, command: string): void {
    log(target, track, [['stdout', `[mock] $ ${command}`]], true);
    track.state = { state: 'running', runId: track.log!.runId, pid: pid++, startedAt: now() };
  }

  function createClient(): ServicesClient {
    const selections = new Map<string, string>();
    const call = async <S extends z.ZodType, T>(schema: S, input: unknown, work: (value: z.output<S>) => Result<T>): Promise<Result<T>> => {
      await Promise.resolve();
      const parsed = validate(schema, input); if (!parsed.ok) return parsed;
      return structuredClone(work(parsed.value as z.output<S>));
    };
    const withService = <S extends z.ZodType>(schema: S, work: (value: z.output<S>, definition: ServiceDefinition) => Result<ServiceRuntime>) =>
      (input: unknown): Promise<Result<ServiceRuntime>> => call(schema, input, (value): Result<ServiceRuntime> => {
        const definition = definitions.get((value as { serviceId: string }).serviceId);
        return definition ? work(value, definition) : notFound((value as { serviceId: string }).serviceId);
      });
    const directoryOf = (selectionId: string): string | null => {
      const directory = selections.get(selectionId) ?? null; selections.delete(selectionId); return directory;
    };
    const expired = <T>(): Result<T> => reject({ ...rejected, code: 'SELECTION_EXPIRED', message: '请在当前窗口重新选择运行目录。' });
    const claimed = (serviceId: string, list: readonly services.ServiceAction[]) => list.some(action =>
      [...definitions.values()].some(other => other.id !== serviceId && other.actions.some(item => item.id === action.id)));
    // Stopping and releasing look the same without real processes: the leftover disappears.
    const resolveOrphan = (runId: string, definition: ServiceDefinition): Result<ServiceRuntime> => {
      if (orphans.get(runId)?.serviceId !== definition.id) return reject({ ...rejected, code: 'SERVICE_ORPHAN_NOT_FOUND',
        serviceId: definition.id, runId, message: '没有这条遗留进程记录。' });
      orphans.delete(runId); changed(definition);
      return success(runtime(definition));
    };
    const invalidActions = <T>(): Result<T> => reject({ ...rejected, code: 'VALIDATION_ERROR', message: '请检查输入内容。',
      issues: [{ field: 'actions', message: '操作 ID 已属于其他服务。' }] });

    return {
      list: input => call(services.listServicesSchema, input, value => {
        if (value.projectId) { const project = options.getProject(value.projectId); if (!project.ok) return project; }
        return success(ordered(value.projectId));
      }),
      listPackageScripts: input => call(services.listPackageScriptsSchema, input, value => {
        const directory = value.directorySelectionId === null ? (value.projectId ? options.projectDirectory?.(value.projectId) : undefined) : selections.get(value.directorySelectionId);
        if (!directory && value.directorySelectionId !== null) return expired<services.PackageScript[]>();
        return success(directory ? options.packageScripts?.[directory] ?? [] : []);
      }),
      chooseDirectory: () => call(services.serviceRefSchema.partial(), {}, (): Result<services.ServiceDirectorySelection> => {
        const directory = directories.shift() ?? null;
        if (!directory) return success({ canceled: true, selectionId: null, displayPath: null });
        selections.clear();
        const selectionId = crypto.randomUUID(); selections.set(selectionId, directory);
        return success({ canceled: false, selectionId, displayPath: directory });
      }),
      create: input => call(services.createServiceSchema, input, value => {
        if (definitions.has(value.id)) return reject({ ...rejected, code: 'SERVICE_ALREADY_EXISTS', serviceId: value.id, message: '服务 ID 已存在。' });
        if (value.projectId) { const project = options.getProject(value.projectId); if (!project.ok) return project; }
        const association = checkAssociation(value.projectId, value.linkedProjectId);
        if (!association.ok) return association;
        if (claimed(value.id, value.actions)) return invalidActions();
        const owner = value.projectId ?? value.linkedProjectId;
        const directory = value.tunnel && value.directorySelectionId === null ? '/mock/home' : value.directorySelectionId === null ? (owner ? options.projectDirectory?.(owner) : undefined) : directoryOf(value.directorySelectionId);
        if (!directory) return value.directorySelectionId === null ? reject({ ...rejected, code: 'VALIDATION_ERROR', message: '请检查输入内容。', issues: [{ field: 'directorySelectionId', message: '项目目录不存在，请选择运行目录。' }] }) : expired();
        const { directorySelectionId: _selection, ...fields } = value;
        const definition: ServiceDefinition = { ...fields, ...(fields.tunnel ? tunnelLaunch(fields.tunnel) : {}), directory, position: ordered(value.projectId).length
          ? Math.max(...ordered(value.projectId).map(item => item.position)) + 1 : 0, revision: 1 };
        definitions.set(definition.id, definition);
        emit({ type: 'services.changed', projectId: definition.projectId, serviceId: definition.id, reason: 'created' });
        return success(definition);
      }),
      update: input => call(services.updateServiceSchema, input, ({ id, expectedRevision, changes }) => {
        const current = definitions.get(id); if (!current) return notFound(id);
        if (current.revision !== expectedRevision) return reject({ ...rejected, code: 'SERVICE_CONFLICT', serviceId: id, expectedRevision,
          currentRevision: current.revision, message: '服务配置已发生变化，请重新读取。' });
        const { directorySelectionId, ...rest } = changes;
        let directory = current.directory;
        if (directorySelectionId !== undefined) { const chosen = directoryOf(directorySelectionId); if (!chosen) return expired(); directory = chosen; }
        const next: ServiceDefinition = { ...current, ...Object.fromEntries(Object.entries(rest).filter(([, item]) => item !== undefined)), directory };
        if (next.tunnel) Object.assign(next, tunnelLaunch(next.tunnel));
        const association = checkAssociation(next.projectId, next.linkedProjectId);
        if (!association.ok) return association;
        if (JSON.stringify(next) === JSON.stringify(current)) return success(current);
        // Same rules as the store: SERVICE-R39 on the merged definition, and no kind switch while a foreground run is live.
        const rules = validate(services.serviceBackgroundRules(z.custom<ServiceDefinition>()), next); if (!rules.ok) return rules;
        if (next.kind !== current.kind && live(mains.get(id))) return busy(id, 'running', '服务正在运行，请先停止后再切换类型。');
        if (claimed(id, next.actions)) return invalidActions();
        const kept = new Set(next.actions.map(action => action.id));
        if ([...actionTracks(id)].some(([actionId, track]) => live(track) && !kept.has(actionId)))
          return busy(id, 'action_running', '自定义操作仍在运行，请先停止后再删除。');
        const saved = { ...next, revision: current.revision + 1 };
        definitions.set(id, saved);
        emit({ type: 'services.changed', projectId: saved.projectId, serviceId: id, reason: 'updated' });
        return success(saved);
      }),
      delete: input => call(services.deleteServiceSchema, input, ({ id, expectedRevision }) => {
        const current = definitions.get(id); if (!current) return notFound(id);
        if (current.revision !== expectedRevision) return reject({ ...rejected, code: 'SERVICE_CONFLICT', serviceId: id, expectedRevision,
          currentRevision: current.revision, message: '服务配置已发生变化，请重新读取。' });
        if (live(mains.get(id)) || orphansOf(id).some(item => item.actionId === null)) return busy(id, 'running', '服务仍在运行，请先停止后再删除。');
        if (orphansOf(id).length) return busy(id, 'action_running', '自定义操作仍有遗留进程，请先停止后再删除。');
        if ([...actionTracks(id).values()].some(live)) return busy(id, 'action_running', '自定义操作仍在运行，请先停止后再删除。');
        definitions.delete(id); mains.delete(id); actions.delete(id);
        emit({ type: 'services.changed', projectId: current.projectId, serviceId: id, reason: 'deleted' });
        return success({ id, projectId: current.projectId });
      }),
      reorder: input => call(services.reorderServicesSchema, input, ({ projectId, services: order }) => {
        if (projectId) { const project = options.getProject(projectId); if (!project.ok) return project; }
        const rows = ordered(projectId);
        if (rows.length !== order.length || order.some(item => definitions.get(item.id)?.projectId !== projectId
          || definitions.get(item.id)?.revision !== item.expectedRevision))
          return reject({ ...rejected, code: 'SERVICE_ORDER_CONFLICT', projectId, message: '服务列表已发生变化，请重新读取后排序。' });
        if (order.every((item, index) => rows[index]!.id === item.id)) return success(rows);
        order.forEach((item, position) => { const current = definitions.get(item.id)!; definitions.set(item.id, { ...current, position, revision: current.revision + 1 }); });
        emit({ type: 'services.changed', projectId, serviceId: null, reason: 'reordered' });
        return success(ordered(projectId));
      }),
      getRuntime: input => call(services.listServicesSchema, input, value => {
        if (value.projectId) { const project = options.getProject(value.projectId); if (!project.ok) return project; }
        return success(ordered(value.projectId).map(runtime));
      }),
      start: withService(services.serviceRefSchema, (_value, definition) => {
        const allowed = startable(definition); if (!allowed.ok) return allowed;
        if (definition.kind === 'background') { backgroundCommand(definition, 'start'); changed(definition); return success(runtime(definition)); }
        if (live(mains.get(definition.id))) return busy(definition.id, 'running', '服务已在运行。');
        startTrack(definition, main(definition.id), { serviceId: definition.id, actionId: null }, definition.startCommand);
        changed(definition); return success(runtime(definition));
      }),
      stop: withService(services.serviceRefSchema, (_value, definition) => {
        if (definition.kind === 'background') { backgroundCommand(definition, 'stop'); changed(definition); return success(runtime(definition)); }
        if (!live(mains.get(definition.id))) return reject({ ...rejected, code: 'SERVICE_NOT_RUNNING', serviceId: definition.id, message: '没有正在运行的进程。' });
        stopTrack(definition, main(definition.id), { serviceId: definition.id, actionId: null }, true);
        changed(definition); return success(runtime(definition));
      }),
      restart: withService(services.serviceRefSchema, (_value, definition) => {
        const allowed = startable(definition); if (!allowed.ok) return allowed;
        if (definition.kind === 'background') {
          backgroundCommand(definition, 'stop'); backgroundCommand(definition, 'start');
          changed(definition); return success(runtime(definition));
        }
        const target = { serviceId: definition.id, actionId: null };
        stopTrack(definition, main(definition.id), target, true);
        startTrack(definition, main(definition.id), target, definition.startCommand);
        changed(definition); return success(runtime(definition));
      }),
      checkStatus: withService(services.serviceRefSchema, (_value, definition) => {
        if (definition.kind !== 'background' || definition.statusCommand === null) return reject({ ...rejected, code: 'VALIDATION_ERROR',
          message: '请检查输入内容。', issues: [{ field: 'statusCommand', message: '这个服务没有配置状态命令。' }] });
        backgroundCommand(definition, 'status'); changed(definition); return success(runtime(definition));
      }),
      runAction: withService(services.serviceActionRefSchema, ({ actionId }, definition) => {
        const allowed = startable(definition); if (!allowed.ok) return allowed;
        const action = definition.actions.find(item => item.id === actionId);
        if (!action) return reject({ ...rejected, code: 'SERVICE_ACTION_NOT_FOUND', serviceId: definition.id, actionId, message: '自定义操作不存在。' });
        const tracks = actionTracks(definition.id);
        if ([...tracks.values()].some(live)) return busy(definition.id, 'action_running', '已有自定义操作正在运行。');
        let track = tracks.get(actionId); if (!track) tracks.set(actionId, track = { state: { state: 'idle' }, log: null });
        const target = { serviceId: definition.id, actionId }, current = track;
        startTrack(definition, current, target, action.command);
        current.timer = setTimeout(() => {
          if (current.state.state !== 'running') return;
          log(target, current, [['stdout', '[mock] done']]);
          current.state = { state: 'exited', runId: current.state.runId, startedAt: current.state.startedAt, endedAt: now(), exitCode: 0, signal: null };
          changed(definition);
        }, options.actionMs ?? 0);
        changed(definition); return success(runtime(definition));
      }),
      abortAction: withService(services.serviceActionRefSchema, ({ actionId }, definition) => {
        const track = actionTracks(definition.id).get(actionId);
        if (!track || !live(track)) return reject({ ...rejected, code: 'SERVICE_NOT_RUNNING', serviceId: definition.id, message: '没有正在运行的进程。' });
        stopTrack(definition, track, { serviceId: definition.id, actionId }, false);
        changed(definition); return success(runtime(definition));
      }),
      stopOrphan: withService(services.serviceOrphanRefSchema, (value, definition) => resolveOrphan(value.runId, definition)),
      releaseOrphan: withService(services.serviceOrphanRefSchema, (value, definition) => resolveOrphan(value.runId, definition)),
      async openLog(input, listener) {
        const parsed = await call(services.serviceLogTargetSchema, input, value => success(value));
        if (!parsed.ok) return parsed;
        const target = parsed.value;
        const track = target.actionId === null ? mains.get(target.serviceId) : actions.get(target.serviceId)?.get(target.actionId);
        const item = { target, listener, subscriptionId: crypto.randomUUID() };
        logListeners.add(item);
        return success({ snapshot: track?.log ? { runId: track.log.runId, entries: structuredClone(track.log.entries), truncated: false } : null,
          close: async () => { logListeners.delete(item); } });
      },
      watchStatus: async input => {
        const parsed = await call(services.watchServiceStatusSchema, input, value => success(value));
        return parsed.ok ? success({ close: async () => {} }) : parsed;
      },
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
  }
  return { createClient, queueDirectory: (directory: string | null) => { directories.push(directory); } };
}
