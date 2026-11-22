import type { z } from 'zod';
import * as env from '../contracts/env';
import type { EnvChanged, EnvClient, EnvConfig, EnvOperation, EnvPreparation, EnvPreferences, EnvSnapshot, EnvTarget } from '../contracts/env';
import { envInputSchemas } from '../contracts/env-wire';
import { newTaskId, success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { mergeEnvConfigs } from '../core/env-merge';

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
  now?: () => string;
}
type EnvErrorCode = Extract<TaskError, { targetId?: string }>['code'];
const fail = <T>(code: EnvErrorCode | 'CORE_UNAVAILABLE' | 'SELECTION_EXPIRED' | 'FILE_UNAVAILABLE', message: string, targetId?: string): Result<T> =>
  ({ ok: false, error: { code, message, writeOutcome: 'not_committed', ...(targetId ? { targetId } : {}) } });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One workspace owns state; each client owns its native-selection capabilities. */
export function createMockEnvWorkspace(options: MockEnvOptions) {
  const paths = new Map<string, string>(), files = new Map<string, MockEnvFile>();
  const targets = new Map<string, { target: EnvTarget; locationKey: string; accepted: EnvSnapshot }>();
  const originals = new Map<string, Uint8Array>();
  const configs = new Map<string, EnvConfig>();
  const presets = new Map<string, env.EnvPreset>();
  const imports = new Map<string, { targetId: string; observationRevision: number }>();
  const preparations = new Map<string, { value: EnvPreparation; targetRevision: number; preferenceRevision: number }>();
  const operations = new Map<string, { value: EnvOperation; before: EnvSnapshot; intendedDigest: string }>();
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
  async function digest(bytes: Uint8Array): Promise<string> {
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)))]
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function snapshot(key: string): Promise<{ snapshot: EnvSnapshot; text: string | null }> {
    const file = files.get(key);
    if (!file || file.state === 'missing') return { snapshot: { state: 'missing' }, text: null };
    if (file.state === 'unavailable') return { snapshot: { state: 'unavailable', reason: file.reason }, text: null };
    if (!env.envTextSchema.safeParse(file.text).success) return { snapshot: { state: 'unavailable', reason: 'encoding' }, text: null };
    const bytes = new TextEncoder().encode(file.text);
    return { snapshot: { state: 'present', digest: await digest(bytes), bytes: bytes.length, identity: file.identity ?? key, mode: file.mode ?? 0o600 }, text: file.text };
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
  const stale = <T>(targetId?: string) => fail<T>('ENV_PREPARATION_STALE', '准备已过期，请重新预览。', targetId);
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
  async function prepareRecord(targetId: string, overwriteObservationRevision?: number): Promise<Result<NonNullable<ReturnType<typeof find>>>> {
    preparations.delete(targetId);
    const record = find(targetId); if (!record) return notFound(targetId);
    const { target } = await observeRecord(record);
    if (target.observed.state === 'unavailable') return fail('FILE_UNAVAILABLE', '目标文件当前不可读取。');
    if (overwriteObservationRevision !== undefined && overwriteObservationRevision !== target.observationRevision)
      return fail('ENV_OBSERVATION_STALE', '文件观察已改变，请重新确认覆盖。', target.id);
    return success(record);
  }
  function prepare(record: NonNullable<ReturnType<typeof find>>, kind: EnvPreparation['kind'],
    merge: Pick<EnvPreparation, 'text' | 'conflicts' | 'diagnostics'>, overwriteObservationRevision?: number): Result<EnvPreparation> {
    const target = record.target;
    const requiresOverwrite = target.externalChange && overwriteObservationRevision !== target.observationRevision;
    const value: EnvPreparation = { id: newTaskId(), targetId: target.id, kind, ...merge,
      ready: merge.text !== null && !requiresOverwrite, observationRevision: target.observationRevision,
      snapshot: structuredClone(target.observed), requiresOverwrite, metadataNotice: env.ENV_METADATA_NOTICE };
    preparations.set(target.id, { value, targetRevision: target.revision, preferenceRevision: preferences.revision });
    return success(value);
  }
  async function operationResult(operation: NonNullable<ReturnType<typeof operations.get>>): Promise<Result<EnvOperation>> {
    const record = find(operation.value.targetId)!;
    const { target } = await observeRecord(record);
    const current = target.observed;
    let state: EnvOperation['current'];
    if (current.state !== 'present') state = current.state;
    else if (current.digest === operation.intendedDigest) state = 'matchesIntended';
    else if (operation.before.state === 'present' && current.digest === operation.before.digest) state = 'matchesBefore';
    else state = 'different';
    return success({ ...operation.value, current: state });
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
        if (prior) return success((await observeRecord(prior)).target);
        if (configs.has(value.id) || imports.has(value.id)) return fail('ENV_ALREADY_EXISTS', '初始配置 ID 已存在或保留为导入收据。');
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
      listTargets: input => run(env.listEnvTargetsSchema, input, async value => {
        const project = options.getProject(value.projectId); if (!project.ok) return project;
        const records = [...targets.values()].filter(record => record.target.projectId === value.projectId)
          .sort((a, b) => a.target.id.localeCompare(b.target.id));
        for (const record of records) await observeRecord(record);
        return success(records.map(record => record.target));
      }),
      getTarget: input => run(env.envTargetLookupSchema, input, async value => {
        const record = find(value.targetId);
        return record ? success((await observeRecord(record)).target) : notFound(value.targetId);
      }),
      listPresets: input => run(env.envTargetLookupSchema, input, ({ targetId }) => find(targetId)
        ? success([...presets.values()].filter(p => p.targetId === targetId).sort((a, b) => a.name.localeCompare(b.name))) : notFound(targetId)),
      savePreset: input => run(env.saveEnvPresetSchema, input, ({ expectedRevision, ...fields }) => {
        const target = find(fields.targetId)?.target;
        if (!target || fields.configIds.some(id => configs.get(id)?.targetId !== fields.targetId)) return notFound(fields.targetId);
        const prior = presets.get(fields.id);
        if ((prior?.revision ?? null) !== expectedRevision || (prior && prior.targetId !== target.id)) return conflict(target.id);
        if ([...presets.values()].some(p => p.id !== fields.id && p.targetId === target.id && p.name === fields.name))
          return fail('ENV_ALREADY_EXISTS', '已有同名预设。', target.id);
        const preset = { ...fields, revision: (expectedRevision ?? 0) + 1 };
        presets.set(preset.id, preset);
        emit({ type: 'env.changed', targetId: target.id, revision: target.revision, reason: 'preset' });
        return success(preset);
      }),
      deletePreset: input => run(env.deleteEnvPresetSchema, input, ({ id, targetId, expectedRevision }) => {
        const target = find(targetId)?.target; if (!target) return notFound(targetId);
        const prior = presets.get(id);
        if (!prior || prior.targetId !== targetId || prior.revision !== expectedRevision) return conflict(targetId);
        presets.delete(id);
        emit({ type: 'env.changed', targetId, revision: target.revision, reason: 'preset' });
        return success({ id, targetId });
      }),
      listConfigs: input => run(env.envTargetLookupSchema, input, value => find(value.targetId)
        ? success([...configs.values()].filter(config => config.targetId === value.targetId).sort((a, b) => a.id.localeCompare(b.id)))
        : notFound(value.targetId)),
      createConfig: input => run(env.createEnvConfigSchema, input, value => {
        const record = find(value.targetId); if (!record) return notFound(value.targetId);
        const next = { ...value, revision: 1 }, prior = configs.get(value.id);
        if (prior) return same(prior, next) ? success(prior) : fail('ENV_ALREADY_EXISTS', '配置 ID 已存在。', value.targetId);
        if (imports.has(value.id)) return fail('ENV_ALREADY_EXISTS', '此 ID 已保留为导入收据，不能重新使用。', value.targetId);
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
      prepareApply: input => run(env.prepareEnvApplySchema, input, async value => {
        const record = await prepareRecord(value.targetId, value.overwriteObservationRevision); if (!record.ok) return record;
        if (value.preferenceRevision !== preferences.revision) return conflict(value.targetId);
        const selected: EnvConfig[] = [];
        for (const ref of value.configs) {
          const config = configs.get(ref.id);
          if (!config) return notFound(value.targetId);
          if (config.targetId !== value.targetId || config.revision !== ref.revision) return conflict(value.targetId);
          selected.push(config);
        }
        const merged = mergeEnvConfigs(selected, !value.explicitConflicts && preferences.laterWins, value.choices);
        return merged.ok ? prepare(record.value, 'apply', merged.value, value.overwriteObservationRevision) : merged;
      }),
      prepareRestore: input => run(env.prepareEnvRestoreSchema, input, async value => {
        const record = await prepareRecord(value.targetId, value.overwriteObservationRevision); if (!record.ok) return record;
        const original = record.value.target.original, bytes = originals.get(value.targetId);
        if (original.state !== 'present' || !bytes || bytes.length !== original.bytes || await digest(bytes) !== original.digest)
          return fail('ENV_ORIGINAL_UNAVAILABLE', '首次原始内容不可用。', value.targetId);
        return prepare(record.value, 'restore', { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
          conflicts: [], diagnostics: [] }, value.overwriteObservationRevision);
      }),
      commit: input => run(env.commitEnvSchema, input, async value => {
        const prior = operations.get(value.operationId);
        if (prior) return prior.value.preparationId === value.preparationId ? operationResult(prior)
          : fail('ENV_OPERATION_MISMATCH', '操作 ID 已用于另一个准备。', prior.value.targetId);
        const prepared = [...preparations.values()].find(item => item.value.id === value.preparationId);
        if (!prepared || !prepared.value.ready || prepared.value.text === null) return stale();
        const preparation = prepared.value;
        const record = find(preparation.targetId)!;
        const observed = await observeRecord(record);
        if (record.target.revision !== prepared.targetRevision || preferences.revision !== prepared.preferenceRevision
          || !same(record.target.observed, preparation.snapshot)) return stale(preparation.targetId);
        preparations.delete(preparation.targetId);
        const changed = observed.text !== preparation.text;
        if (changed) {
          putFile({ displayPath: record.target.displayPath, locationKey: record.locationKey, state: 'present',
            text: preparation.text!, identity: newTaskId(), mode: preparation.snapshot.state === 'present' ? preparation.snapshot.mode & 0o777 : 0o600 });
        }
        const current = (await snapshot(record.locationKey)).snapshot;
        if (!same(record.target.observed, current)) record.target.observationRevision++;
        record.target.observed = current;
        record.accepted = structuredClone(current);
        record.target.externalChange = false;
        notify(record.target, preparation.kind === 'apply' ? 'applied' : 'restored');
        const operation = { value: { id: value.operationId, targetId: preparation.targetId, preparationId: preparation.id,
          kind: preparation.kind, outcome: 'committed', changed, current: 'matchesIntended' } satisfies EnvOperation,
          before: preparation.snapshot, intendedDigest: await digest(new TextEncoder().encode(preparation.text!)) };
        operations.set(value.operationId, operation);
        return operationResult(operation);
      }),
      importObserved: input => run(env.importObservedEnvSchema, input, async value => {
        const receipt = imports.get(value.configId);
        if (receipt) {
          if (receipt.targetId !== value.targetId || receipt.observationRevision !== value.observationRevision)
            return fail('ENV_OPERATION_MISMATCH', '配置 ID 已用于另一次导入。', value.targetId);
          const config = configs.get(value.configId);
          return config ? success(config) : notFound(value.targetId);
        }
        if (configs.has(value.configId)) return fail('ENV_ALREADY_EXISTS', '配置 ID 已存在。', value.targetId);
        const record = find(value.targetId); if (!record) return notFound(value.targetId);
        const observed = await observeRecord(record);
        if (observed.target.observationRevision !== value.observationRevision)
          return fail('ENV_OBSERVATION_STALE', '文件观察已改变，请重新确认导入。', value.targetId);
        if (observed.target.observed.state !== 'present' || observed.text === null)
          return fail('FILE_UNAVAILABLE', '目标文件当前不可读取。');
        const base = `导入 ${options.now?.() ?? new Date().toISOString()}`;
        const names = new Set([...configs.values()].filter(config => config.targetId === value.targetId).map(config => config.name));
        let name = base, suffix = 2;
        while (names.has(name)) name = `${base} (${suffix++})`;
        const config: EnvConfig = { id: value.configId, targetId: value.targetId, name, text: observed.text, revision: 1 };
        configs.set(config.id, config);
        imports.set(config.id, { targetId: value.targetId, observationRevision: value.observationRevision });
        record.accepted = structuredClone(record.target.observed);
        record.target.externalChange = false;
        notify(record.target, 'imported');
        return success(config);
      }),
      ignoreObserved: input => run(env.ignoreObservedEnvSchema, input, async value => {
        const record = find(value.targetId); if (!record) return notFound(value.targetId);
        const { target } = await observeRecord(record);
        if (target.observationRevision !== value.observationRevision)
          return fail('ENV_OBSERVATION_STALE', '文件观察已改变，请重新确认忽略。', value.targetId);
        if (target.ignoredObservationRevision !== value.observationRevision) {
          target.ignoredObservationRevision = value.observationRevision;
          notify(target, 'ignored');
        }
        return success(target);
      }),
      getOperation: input => run(envInputSchemas['env.getOperation'], input, value => {
        const operation = operations.get(value.operationId);
        return operation ? operationResult(operation) : notFound();
      }),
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
