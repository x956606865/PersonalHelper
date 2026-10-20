import type { z } from 'zod';
import * as env from '../contracts/env';
import type { EnvChanged, EnvClient, EnvConfig, EnvPreferences, EnvSnapshot, EnvTarget } from '../contracts/env';
import { envInputSchemas } from '../contracts/env-wire';
import { newTaskId, success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';

/** Synthetic files only: these paths never reach the host filesystem. Equal location keys model aliases. */
export type MockEnvFile = { displayPath: string; locationKey?: string } & (
  | { state: 'present'; text: string; identity?: string; mode?: number }
  | { state: 'missing' }
  | { state: 'unavailable'; reason: Extract<EnvSnapshot, { state: 'unavailable' }>['reason'] }
);
export interface MockEnvOptions {
  getProject: (id: string) => Result<unknown>;
  files?: readonly MockEnvFile[];
  /** Null models cancellation. No queued selection also models cancellation. */
  selections?: readonly (string | null)[];
}
type EnvErrorCode = Extract<TaskError, { targetId?: string }>['code'];
const fail = <T>(code: EnvErrorCode | 'CORE_UNAVAILABLE' | 'SELECTION_EXPIRED', message: string, targetId?: string): Result<T> =>
  ({ ok: false, error: { code, message, writeOutcome: 'not_committed', ...(targetId ? { targetId } : {}) } });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One workspace owns state; each client owns its native-selection capabilities. */
export function createMockEnvWorkspace(options: MockEnvOptions) {
  const paths = new Map<string, string>(), files = new Map<string, MockEnvFile>();
  const targets = new Map<string, { target: EnvTarget; locationKey: string; accepted: EnvSnapshot }>();
  const originals = new Map<string, Uint8Array>();
  const configs = new Map<string, EnvConfig>();
  const selections = [...options.selections ?? []];
  const listeners = new Set<(event: EnvChanged) => void>();
  let preferences: EnvPreferences = { laterWins: false, revision: 1 };
  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(work: () => T | Promise<T>): Promise<T> {
    const pending = tail.then(work);
    tail = pending.then(() => undefined, () => undefined);
    return pending;
  }
  function putFile(file: MockEnvFile): void {
    const key = file.locationKey ?? paths.get(file.displayPath) ?? file.displayPath;
    paths.set(file.displayPath, key);
    files.set(key, structuredClone(file));
  }
  for (const file of options.files ?? []) putFile(file);
  function emit(event: EnvChanged): void {
    for (const listener of [...listeners]) {
      try { listener(structuredClone(event)); } catch {}
    }
  }
  function notify(target: EnvTarget, reason: EnvChanged['reason']): void {
    target.revision++;
    emit({ type: 'env.changed', targetId: target.id, revision: target.revision, reason });
  }
  async function snapshot(key: string): Promise<{ snapshot: EnvSnapshot; text: string | null }> {
    const file = files.get(key);
    if (!file || file.state === 'missing') return { snapshot: { state: 'missing' }, text: null };
    if (file.state === 'unavailable') return { snapshot: { state: 'unavailable', reason: file.reason }, text: null };
    if (!env.envTextSchema.safeParse(file.text).success) return { snapshot: { state: 'unavailable', reason: 'encoding' }, text: null };
    const bytes = new TextEncoder().encode(file.text);
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    return { snapshot: { state: 'present', digest, bytes: bytes.length, identity: file.identity ?? key, mode: file.mode ?? 0o600 }, text: file.text };
  }
  function run<I, O>(schema: z.ZodType<I>, input: unknown, work: (input: I) => Result<O> | Promise<Result<O>>): Promise<Result<O>> {
    return enqueue(async () => {
      const parsed = validate(schema, input);
      return structuredClone(parsed.ok ? await work(parsed.value) : parsed);
    });
  }
  const find = (id: string) => targets.get(id);
  const notFound = <T>(targetId?: string) => fail<T>('ENV_NOT_FOUND', '目标或配置不存在。', targetId);
  const conflict = <T>(targetId?: string) => fail<T>('ENV_CONFLICT', '内容已改变，请重新读取。', targetId);
  const unavailable = <T>() => fail<T>('CORE_UNAVAILABLE', '此 Mock 阶段尚未实现应用、恢复或导入操作。');
  async function observeRecord(record: NonNullable<ReturnType<typeof find>>) {
    const current = await snapshot(record.locationKey);
    if (!same(record.target.observed, current.snapshot)) {
      record.target.observed = current.snapshot;
      record.target.observationRevision++;
      record.target.externalChange = !same(record.accepted, current.snapshot);
      notify(record.target, 'observation');
    }
    return { target: record.target, text: current.text };
  }
  function createClient(): EnvClient {
    const tokens = new Map<string, { locationKey: string; displayPath: string }>();
    return {
      chooseTarget: input => run(env.chooseEnvTargetSchema, input, value => {
        const path = selections.shift();
        if (path == null) return success({ canceled: true, selectionId: null, displayPath: null });
        const key = paths.get(path);
        if (!key) return fail('ENV_PATH_UNSUPPORTED', '模拟选择位置未配置。');
        if (value.mode === 'existing' && files.get(key)?.state === 'missing')
          return fail('ENV_NOT_FOUND', '所选文件不存在。');
        const selectionId = newTaskId();
        tokens.set(selectionId, { locationKey: key, displayPath: path });
        return success({ canceled: false, selectionId, displayPath: path });
      }),
      registerTarget: input => run(env.registerEnvTargetSchema, input, async value => {
        const selection = tokens.get(value.selectionId);
        if (!selection) return fail('SELECTION_EXPIRED', '选择已使用或属于其他客户端。');
        tokens.delete(value.selectionId);
        const key = selection.locationKey;
        const project = options.getProject(value.projectId); if (!project.ok) return project;
        const sameId = find(value.id);
        if (sameId && (sameId.locationKey !== key || sameId.target.projectId !== value.projectId))
          return fail('ENV_ALREADY_EXISTS', '登记 ID 已用于另一个位置。');
        const prior = [...targets.values()].find(record => record.locationKey === key);
        if (prior) return success(prior.target);
        if (configs.has(value.id)) return fail('ENV_ALREADY_EXISTS', '初始配置 ID 已存在。');
        const initial = await snapshot(key);
        if (initial.snapshot.state === 'unavailable')
          return fail(initial.snapshot.reason === 'encoding' ? 'ENV_ENCODING' : 'ENV_ORIGINAL_UNAVAILABLE', '无法读取首次原始内容。', value.id);
        const original: EnvTarget['original'] = initial.snapshot.state === 'present'
          ? { state: 'present', digest: initial.snapshot.digest, bytes: initial.snapshot.bytes } : { state: 'absent-at-registration' };
        const target: EnvTarget = { id: value.id, projectId: value.projectId, displayPath: selection.displayPath,
          revision: 1, initialization: 'ready', original, observationRevision: 1, observed: initial.snapshot,
          externalChange: false, ignoredObservationRevision: null, observationDegraded: false };
        targets.set(value.id, { target, locationKey: key, accepted: structuredClone(initial.snapshot) });
        if (initial.text !== null) originals.set(value.id, new TextEncoder().encode(initial.text));
        configs.set(value.id, { id: value.id, targetId: value.id, name: '初始配置', text: initial.text ?? '', revision: 1 });
        emit({ type: 'env.changed', targetId: value.id, revision: 1, reason: 'registered' });
        notify(target, 'registered');
        return success(target);
      }),
      listTargets: input => run(env.listEnvTargetsSchema, input, value => {
        const project = options.getProject(value.projectId); if (!project.ok) return project;
        return success([...targets.values()].map(record => record.target).filter(target => target.projectId === value.projectId)
          .sort((a, b) => a.id.localeCompare(b.id)));
      }),
      getTarget: input => run(env.envTargetLookupSchema, input, async value => {
        const record = find(value.targetId);
        return record ? success((await observeRecord(record)).target) : notFound(value.targetId);
      }),
      listConfigs: input => run(env.envTargetLookupSchema, input, value => find(value.targetId)
        ? success([...configs.values()].filter(config => config.targetId === value.targetId).sort((a, b) => a.id.localeCompare(b.id)))
        : notFound(value.targetId)),
      createConfig: input => run(env.createEnvConfigSchema, input, value => {
        const record = find(value.targetId); if (!record) return notFound(value.targetId);
        const next = { ...value, revision: 1 }, prior = configs.get(value.id);
        if (prior) return same(prior, next) ? success(prior) : fail('ENV_ALREADY_EXISTS', '配置 ID 已存在。', value.targetId);
        if ([...configs.values()].some(config => config.targetId === value.targetId && config.name === value.name))
          return fail('ENV_ALREADY_EXISTS', '此目标已有同名配置。', value.targetId);
        configs.set(value.id, next); notify(record.target, 'config');
        return success(next);
      }),
      updateConfig: input => run(env.updateEnvConfigSchema, input, value => {
        const prior = configs.get(value.id); if (!prior) return notFound();
        if (prior.revision !== value.expectedRevision) return conflict(prior.targetId);
        const next = { ...prior, ...value.changes };
        if (same(prior, next)) return success(prior);
        if ([...configs.values()].some(config => config.id !== value.id && config.targetId === prior.targetId && config.name === next.name))
          return fail('ENV_ALREADY_EXISTS', '此目标已有同名配置。', prior.targetId);
        next.revision++; configs.set(value.id, next); notify(find(prior.targetId)!.target, 'config');
        return success(next);
      }),
      deleteConfig: input => run(env.deleteEnvConfigSchema, input, value => {
        const prior = configs.get(value.id); if (!prior) return notFound();
        if (prior.revision !== value.expectedRevision) return conflict(prior.targetId);
        configs.delete(value.id); notify(find(prior.targetId)!.target, 'config');
        return success({ id: prior.id, targetId: prior.targetId });
      }),
      getPreferences: () => enqueue(() => success(structuredClone(preferences))),
      setPreferences: input => run(env.setEnvPreferencesSchema, input, value => {
        if (preferences.revision !== value.expectedRevision) return conflict();
        if (preferences.laterWins === value.laterWins) return success(preferences);
        preferences = { laterWins: value.laterWins, revision: preferences.revision + 1 };
        emit({ type: 'env.changed', targetId: null, revision: preferences.revision, reason: 'preferences' });
        return success(preferences);
      }),
      observe: input => run(env.envTargetLookupSchema, input, async value => {
        const record = find(value.targetId); if (!record) return notFound(value.targetId);
        return success(await observeRecord(record));
      }),
      prepareApply: input => run(env.prepareEnvApplySchema, input, () => unavailable()),
      prepareRestore: input => run(env.prepareEnvRestoreSchema, input, () => unavailable()),
      commit: input => run(env.commitEnvSchema, input, () => unavailable()),
      importObserved: input => run(env.importObservedEnvSchema, input, () => unavailable()),
      ignoreObserved: input => run(env.ignoreObservedEnvSchema, input, () => unavailable()),
      getOperation: input => run(envInputSchemas['env.getOperation'], input, () => unavailable()),
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
  }
  return {
    createClient,
    queueSelection: (displayPath: string | null): void => { selections.push(displayPath); },
    setFile: (file: MockEnvFile): Promise<void> => enqueue(() => putFile(file)),
    readOriginal: (targetId: string): Uint8Array | null => originals.get(targetId)?.slice() ?? null,
  };
}
