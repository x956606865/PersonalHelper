import { newTaskId, success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import * as env from '../contracts/env';
import type { EnvConfig, EnvObserved, EnvOperation, EnvPreparation, EnvPreferences, EnvTarget } from '../contracts/env';
import { EnvFiles, EnvFileError, decodeEnv, envDigest } from './env-files';
import type { EnvWatch } from './env-files';
import { EnvStore, envFailure, sameEnvSnapshot } from './env-store';
import type { EnvOriginal, EnvTargetRecord, EnvOperationRecord } from './env-store';
import { envInputSchemas, registerEnvFileSchema } from '../contracts/env-wire';
import { mergeEnvConfigs } from './env-merge';
import path from 'node:path';

interface Prepared {
  value: EnvPreparation; targetRevision: number; preferenceRevision: number;
}
class EnvResultError extends Error {
  constructor(readonly result: Extract<Result<never>, { ok: false }>) { super(result.error.code); }
}
function requireResult<T>(result: Result<T>): T {
  if (!result.ok) throw new EnvResultError(result);
  return result.value;
}
function unknownOperation(operationId: string): Result<never> {
  return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', operationId,
    message: '文件操作可能已发布，请按 operationId 查询；不要自动重发。' } };
}

function fileFailure<T>(error: unknown): Result<T> {
  if (error instanceof EnvResultError) return error.result;
  return { ok: false, error: { code: error instanceof EnvFileError ? error.code : 'FILE_OPERATION_FAILED',
    writeOutcome: 'not_committed', message: error instanceof EnvFileError ? error.message : 'env 文件操作失败，请刷新后检查状态。' } };
}

/** One queue owns every env mutation and observation; no file await runs in a SQLite transaction. */
export class EnvCoordinator {
  private tail: Promise<unknown> = Promise.resolve();
  private closing = false;
  private readonly preparations = new Map<string, Prepared>();
  private readonly directories = new Map<string, { targets: Map<string, string>; watcher: EnvWatch | null }>();
  private readonly hintedTargets = new Set<string>();
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private hintRunning = false;
  constructor(private readonly store: EnvStore, private readonly files: EnvFiles) {}
  private run<T>(work: () => Promise<Result<T>> | Result<T>): Promise<Result<T>> {
    if (this.closing) return Promise.resolve({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'env 核心正在关闭。' } });
    const promise = this.tail.then(work).catch(error => fileFailure<T>(error));
    this.tail = promise.then(() => undefined);
    return promise;
  }
  async initialize(): Promise<void> {
    await this.files.initialize();
    const records = this.store.listRecords();
    if (!records.ok) throw new Error('ENV_STORAGE_UNAVAILABLE');
    for (const record of records.value) {
      if (record.target.initialization !== 'ready') {
        try { await this.resumeInitialization(record); }
        catch {
          if (record.originalStaging) this.store.markInitializationFault(record.id);
        }
      }
      const device = await this.files.remountedDevice(record);
      const current = device ? this.store.rebindDevice(record, device) : this.store.getRecord(record.id);
      if (!current.ok) throw new Error('ENV_STORAGE_UNAVAILABLE');
      if (current.value.target.initialization === 'ready') {
        if (current.value.originalStaging) await this.files.removeTemporary(current.value.originalStaging).catch(() => {});
        await this.observeRecord(current.value);
      }
    }
    await this.recoverOperations();
  }
  async close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.hintTimer); this.hintedTargets.clear();
    for (const entry of this.directories.values()) entry.watcher?.close();
    await this.tail;
    this.directories.clear(); this.preparations.clear();
  }
  private hint(targets: Map<string, string>, filename?: string | null): void {
    if (this.closing) return;
    for (const [id, basename] of targets) {
      if (filename == null || filename.normalize('NFC').toLowerCase() === basename.normalize('NFC').toLowerCase())
        this.hintedTargets.add(id);
    }
    if (!this.hintedTargets.size) return;
    if (this.hintTimer || this.hintRunning) return;
    this.hintTimer = setTimeout(() => {
      this.hintTimer = undefined;
      this.hintRunning = true;
      const ids = [...this.hintedTargets]; this.hintedTargets.clear();
      void this.run(async () => {
        for (const id of ids) {
          const record = this.store.getRecord(id); if (!record.ok) return record;
          const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
        }
        return success(undefined);
      }).finally(() => {
        this.hintRunning = false;
        if (this.hintedTargets.size) this.hint(new Map());
      });
    }, 20);
    this.hintTimer.unref();
  }
  private async ensureWatcher(record: EnvTargetRecord): Promise<boolean> {
    const key = `${record.parentIdentity}:${record.parentPath}`;
    const existing = this.directories.get(key);
    if (existing) {
      existing.targets.set(record.id, path.basename(record.canonicalPath));
      return existing.watcher === null || existing.watcher.degraded === true;
    }
    if (this.closing) return true;
    const shared = { targets: new Map([[record.id, path.basename(record.canonicalPath)]]), watcher: null as EnvWatch | null };
    this.directories.set(key, shared);
    try {
      shared.watcher = await this.files.watchDirectory(record, filename => this.hint(shared.targets, filename), () => {
        shared.watcher?.close(); shared.watcher = null;
        if (this.closing) return;
        void this.run(() => {
          for (const id of shared.targets.keys()) {
            const target = this.store.getTarget({ targetId: id }); if (!target.ok) return target;
            const changed = this.store.setObservation(id, target.value.observed, { degraded: true }); if (!changed.ok) return changed;
          }
          return success(undefined);
        });
      });
      if (this.closing) { shared.watcher.close(); shared.watcher = null; return true; }
      return shared.watcher.degraded === true;
    } catch { return true; }
  }
  private async observeRecord(record: EnvTargetRecord): Promise<Result<EnvObserved>> {
    const observed = await this.files.read(record);
    const degraded = record.target.initialization === 'ready' ? await this.ensureWatcher(record) : true;
    const stored = this.store.setObservation(record.id, observed.snapshot, { degraded });
    return stored.ok ? success({ target: stored.value, text: observed.text }) : stored;
  }
  private async resumeInitialization(record: EnvTargetRecord): Promise<Result<EnvTarget>> {
    if (record.target.initialization === 'ready') return success(record.target);
    let original: EnvOriginal, text: string;
    if (await this.files.hasOriginal(record.id) || record.originalStaging) {
      const initial = record.initialSnapshot;
      if (!initial || initial.state !== 'present') throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '首次备份缺少对应快照。');
      original = { state: 'present', digest: initial.digest, bytes: initial.bytes };
      if (!await this.files.hasOriginal(record.id)) await this.files.publishStagedOriginal(record.id, record.originalStaging!, original);
      text = decodeEnv(await this.files.readOriginal(record.id, original));
    } else if (record.initialSnapshot?.state === 'missing') {
      original = { state: 'absent-at-registration' }; text = '';
    } else {
      const source = await this.files.initialRead(record);
      const captured = this.store.setInitialSnapshot(record.id, source.snapshot);
      if (!captured.ok) return captured;
      if (source.snapshot.state === 'missing') { original = { state: 'absent-at-registration' }; text = ''; }
      else {
        if (source.snapshot.state !== 'present' || source.bytes === null || source.text === null)
          throw new EnvFileError('FILE_UNAVAILABLE', '首次文件不可读。');
        original = { state: 'present', digest: source.snapshot.digest, bytes: source.snapshot.bytes }; text = source.text;
        const temp = await this.files.stageOriginal(record.id, source.bytes);
        const sealed = this.store.sealOriginal(record.id, temp);
        if (!sealed.ok) {
          if (sealed.error.writeOutcome === 'not_committed') await this.files.removeTemporary(temp).catch(() => {});
          return sealed;
        }
        await this.files.publishStagedOriginal(record.id, temp, original);
      }
    }
    const current = await this.files.read(record);
    const finished = this.store.finishInitialization(record.id, original, text, current.snapshot);
    if (finished.ok) {
      const latest = this.store.getRecord(record.id);
      if (latest.ok && latest.value.originalStaging) await this.files.removeTemporary(latest.value.originalStaging).catch(() => {});
    }
    return finished;
  }
  registerFile(input: unknown): Promise<Result<EnvTarget>> {
    const parsed = validate(registerEnvFileSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const value = parsed.value;
      const location = await this.files.inspectLocation(value.sourcePath);
      const reserved = this.store.reserveTarget({ id: value.id, projectId: value.projectId, ...location });
      if (!reserved.ok) return reserved;
      const record = this.store.getRecord(reserved.value.id); if (!record.ok) return record;
      try {
        const initialized = await this.resumeInitialization(record.value); if (!initialized.ok) return initialized;
        const latest = this.store.getRecord(initialized.value.id); if (!latest.ok) return latest;
        const observed = await this.observeRecord(latest.value); return observed.ok ? success(observed.value.target) : observed;
      }
      catch (error) {
        const current = this.store.getRecord(reserved.value.id);
        if (current.ok && !current.value.originalStaging && error instanceof EnvFileError) return fileFailure(error);
        if (current.ok && current.value.originalStaging && error instanceof EnvFileError && error.code === 'ENV_ORIGINAL_UNAVAILABLE')
          this.store.markInitializationFault(reserved.value.id);
        return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '初始化记录可能已保存，请按登记 ID 或项目列表核对；不会重新捕获已发布备份。' } };
      }
    });
  }
  getTarget(input: unknown): Promise<Result<EnvTarget>> {
    const parsed = validate(env.envTargetLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const record = this.store.getRecord(parsed.value.targetId); if (!record.ok) return record;
      const observed = await this.observeRecord(record.value); return observed.ok ? success(observed.value.target) : observed;
    });
  }
  listTargets(input: unknown): Promise<Result<EnvTarget[]>> {
    return this.run(async () => {
      const targets = this.store.listTargets(input); if (!targets.ok) return targets;
      const refreshed: EnvTarget[] = [];
      for (const target of targets.value) {
        const record = this.store.getRecord(target.id); if (!record.ok) return record;
        const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
        refreshed.push(observed.value.target);
      }
      return success(refreshed);
    });
  }
  listPresets(input: unknown) { return this.run(() => this.store.listPresets(input)); }
  savePreset(input: unknown) { return this.run(() => this.store.savePreset(input)); }
  deletePreset(input: unknown) { return this.run(() => this.store.deletePreset(input)); }
  listConfigs(input: unknown): Promise<Result<EnvConfig[]>> { return this.run(() => this.store.listConfigs(input)); }
  createConfig(input: unknown): Promise<Result<EnvConfig>> { return this.run(() => this.store.createConfig(input)); }
  updateConfig(input: unknown): Promise<Result<EnvConfig>> { return this.run(() => this.store.updateConfig(input)); }
  deleteConfig(input: unknown): Promise<Result<{ id: string; targetId: string }>> { return this.run(() => this.store.deleteConfig(input)); }
  getPreferences(): Promise<Result<EnvPreferences>> { return this.run(() => this.store.getPreferences()); }
  setPreferences(input: unknown): Promise<Result<EnvPreferences>> { return this.run(() => this.store.setPreferences(input)); }
  observe(input: unknown): Promise<Result<EnvObserved>> {
    const parsed = validate(env.envTargetLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const record = this.store.getRecord(parsed.value.targetId); return record.ok ? this.observeRecord(record.value) : record;
    });
  }
  refresh(): Promise<Result<EnvTarget[]>> {
    return this.run(async () => {
      const records = this.store.listRecords(); if (!records.ok) return records;
      const targets: EnvTarget[] = [];
      for (const record of records.value) {
        const observed = await this.observeRecord(record); if (!observed.ok) return observed;
        targets.push(observed.value.target);
      }
      return success(targets);
    });
  }
  importObserved(input: unknown): Promise<Result<EnvConfig>> {
    const parsed = validate(env.importObservedEnvSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const value = parsed.value;
      const prior = this.store.importRecord(value.configId); if (!prior.ok) return prior;
      if (prior.value) return prior.value.targetId === value.targetId && prior.value.observationRevision === value.observationRevision
        ? this.store.getConfig(value.configId) : envFailure('ENV_OPERATION_MISMATCH', '导入 ID 已绑定另一快照。', value.targetId);
      const record = this.store.getRecord(value.targetId); if (!record.ok) return record;
      const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
      if (observed.value.target.observationRevision !== value.observationRevision)
        return envFailure('ENV_OBSERVATION_STALE', '导入快照已过期，请重新读取。', value.targetId);
      if (observed.value.text === null || observed.value.target.observed.state !== 'present')
        return fileFailure(new EnvFileError('FILE_UNAVAILABLE', '当前文件不能导入为配置。'));
      return this.store.importObserved(value, observed.value.text);
    });
  }
  ignoreObserved(input: unknown): Promise<Result<EnvTarget>> {
    const parsed = validate(env.ignoreObservedEnvSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const record = this.store.getRecord(parsed.value.targetId); if (!record.ok) return record;
      const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
      return this.store.ignoreObserved(parsed.value);
    });
  }
  private async prepareRecord(targetId: string, overwriteRevision?: number): Promise<Result<EnvTargetRecord>> {
    for (const [id, prior] of this.preparations) if (prior.value.targetId === targetId) this.preparations.delete(id);
    const record = this.store.getRecord(targetId); if (!record.ok) return record;
    if (record.value.target.initialization !== 'ready')
      return envFailure('ENV_ORIGINAL_UNAVAILABLE', '目标初始化未完成。', targetId);
    const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
    if (observed.value.target.observed.state === 'unavailable')
      return fileFailure(new EnvFileError('FILE_UNAVAILABLE', '当前目标不可读，请检查位置后刷新。'));
    if (overwriteRevision !== undefined && overwriteRevision !== observed.value.target.observationRevision)
      return envFailure('ENV_OBSERVATION_STALE', '覆盖确认对应的文件状态已过期。', targetId);
    return this.store.getRecord(targetId);
  }
  private savePreparation(record: EnvTargetRecord, preferenceRevision: number, kind: EnvPreparation['kind'],
    text: string | null, overwriteRevision: number | undefined,
    conflicts: EnvPreparation['conflicts'] = [], diagnostics: EnvPreparation['diagnostics'] = []): Result<EnvPreparation> {
    const target = record.target;
    const requiresOverwrite = target.externalChange && overwriteRevision !== target.observationRevision;
    const value: EnvPreparation = { id: newTaskId(), targetId: target.id, kind, text, conflicts, diagnostics,
      ready: text !== null && !requiresOverwrite, requiresOverwrite, observationRevision: target.observationRevision,
      snapshot: target.observed, metadataNotice: env.ENV_METADATA_NOTICE };
    this.preparations.set(value.id, { value, targetRevision: target.revision, preferenceRevision });
    return success(structuredClone(value));
  }
  prepareApply(input: unknown): Promise<Result<EnvPreparation>> {
    const parsed = validate(env.prepareEnvApplySchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const value = parsed.value;
      const record = await this.prepareRecord(value.targetId, value.overwriteObservationRevision); if (!record.ok) return record;
      const preferences = this.store.getPreferences(); if (!preferences.ok) return preferences;
      if (preferences.value.revision !== value.preferenceRevision) return envFailure('ENV_CONFLICT', '全局偏好已改变。');
      const configs: EnvConfig[] = [];
      for (const ref of value.configs) {
        const config = this.store.getConfig(ref.id); if (!config.ok) return config;
        if (config.value.targetId !== value.targetId || config.value.revision !== ref.revision)
          return envFailure('ENV_CONFLICT', '所选配置已改变或属于另一目标。', value.targetId);
        configs.push(config.value);
      }
      const merged = mergeEnvConfigs(configs, !value.explicitConflicts && preferences.value.laterWins, value.choices); if (!merged.ok) return merged;
      return this.savePreparation(record.value, preferences.value.revision, 'apply', merged.value.text,
        value.overwriteObservationRevision, merged.value.conflicts, merged.value.diagnostics);
    });
  }
  private async originalBytes(record: EnvTargetRecord): Promise<Buffer> {
    if (record.target.original.state !== 'present') throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '目标没有有效首次备份。');
    try { return await this.files.readOriginal(record.id, record.target.original); }
    catch { throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '首次备份缺失或摘要不符。'); }
  }
  prepareRestore(input: unknown): Promise<Result<EnvPreparation>> {
    const parsed = validate(env.prepareEnvRestoreSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const value = parsed.value;
      const record = await this.prepareRecord(value.targetId, value.overwriteObservationRevision); if (!record.ok) return record;
      const preferences = this.store.getPreferences(); if (!preferences.ok) return preferences;
      const bytes = await this.originalBytes(record.value);
      return this.savePreparation(record.value, preferences.value.revision, 'restore', decodeEnv(bytes), value.overwriteObservationRevision);
    });
  }
  private async cleanupOperation(operation: EnvOperationRecord, record: EnvTargetRecord): Promise<void> {
    const temp = operation.temp; if (!temp) return;
    const prefix = `.reipanel-env-${operation.id}-`;
    if (path.dirname(temp.path) !== record.parentPath || temp.parentIdentity !== record.parentIdentity
      || !path.basename(temp.path).startsWith(prefix)
      || !/^[a-f0-9-]{36}$/.test(path.basename(temp.path).slice(prefix.length)))
      throw new EnvFileError('FILE_CHANGED', '操作临时记录不匹配，保留文件供核对。');
    await this.files.removeTemporary(temp);
    requireResult(this.store.updateOperation(operation.id, { temp: null }));
  }
  private async recoverOperations(): Promise<void> {
    const pending = requireResult(this.store.listPendingOperations());
    for (let operation of pending) {
      if (operation.outcome === 'pending') {
        operation = requireResult(this.store.updateOperation(operation.id, {
          outcome: operation.phase === 'intent' || operation.phase === 'temporary' ? 'not_committed' : 'unknown', changed: null,
        }));
      }
      const record = requireResult(this.store.getRecord(operation.targetId));
      await this.cleanupOperation(operation, record).catch(() => {});
    }
  }
  private async operationView(operation: EnvOperationRecord): Promise<Result<EnvOperation>> {
    const record = this.store.getRecord(operation.targetId); if (!record.ok) return record;
    await this.cleanupOperation(operation, record.value);
    const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
    const snapshot = observed.value.target.observed;
    let current: EnvOperation['current'];
    if (snapshot.state !== 'present') current = snapshot.state;
    else if (snapshot.digest === operation.intendedDigest) current = 'matchesIntended';
    else if (operation.before.state === 'present' && snapshot.digest === operation.before.digest) current = 'matchesBefore';
    else current = 'different';
    return success({ id: operation.id, targetId: operation.targetId, preparationId: operation.preparationId,
      kind: operation.kind, outcome: operation.outcome, changed: operation.changed, current });
  }
  getOperation(input: unknown): Promise<Result<EnvOperation>> {
    const parsed = validate(envInputSchemas['env.getOperation'], input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const operation = this.store.getOperationRecord(parsed.value.operationId);
      return operation.ok ? this.operationView(operation.value) : operation;
    });
  }
  commit(input: unknown): Promise<Result<EnvOperation>> {
    const parsed = validate(env.commitEnvSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.run(async () => {
      const { operationId, preparationId } = parsed.value;
      const prior = this.store.getOperationRecord(operationId);
      if (prior.ok) return prior.value.preparationId === preparationId ? this.operationView(prior.value)
        : envFailure('ENV_OPERATION_MISMATCH', '操作 ID 已绑定另一准备结果。');
      if (prior.error.code !== 'ENV_NOT_FOUND') return prior;
      const prepared = this.preparations.get(preparationId);
      if (!prepared?.value.ready || prepared.value.text === null)
        return envFailure('ENV_PREPARATION_STALE', '准备结果已失效或尚未完成。');
      const record = this.store.getRecord(prepared.value.targetId); if (!record.ok) return record;
      const observed = await this.observeRecord(record.value); if (!observed.ok) return observed;
      const preferences = this.store.getPreferences(); if (!preferences.ok) return preferences;
      if (observed.value.target.revision !== prepared.targetRevision || preferences.value.revision !== prepared.preferenceRevision
        || !sameEnvSnapshot(observed.value.target.observed, prepared.value.snapshot))
        return envFailure('ENV_PREPARATION_STALE', '配置、偏好或目标已改变，请重新准备。', record.value.id);
      const bytes = prepared.value.kind === 'restore' ? await this.originalBytes(record.value) : Buffer.from(prepared.value.text, 'utf8');
      const intendedDigest = envDigest(bytes);
      const begun = this.store.beginOperation({ id: operationId, targetId: record.value.id, preparationId,
        kind: prepared.value.kind, requestDigest: envDigest(Buffer.from(JSON.stringify(prepared))),
        before: prepared.value.snapshot, intendedDigest });
      this.preparations.delete(preparationId);
      if (!begun.ok) return begun.error.writeOutcome === 'unknown' ? unknownOperation(operationId) : begun;
      let publicationStarted = false;
      try {
        let changed = true;
        if (prepared.value.snapshot.state === 'present' && prepared.value.snapshot.digest === intendedDigest) {
          const current = await this.files.readStrict(record.value);
          if (!sameEnvSnapshot(current.snapshot, prepared.value.snapshot))
            throw new EnvFileError('FILE_CHANGED', '目标在确认无变化前已改变。');
          changed = false;
        } else {
          const mode = prepared.value.snapshot.state === 'present' ? prepared.value.snapshot.mode : 0o600;
          const temp = await this.files.stageTarget(record.value, operationId, bytes, mode,
            temporary => { requireResult(this.store.updateOperation(operationId, { phase: 'temporary', temp: temporary })); });
          await this.files.publishTarget(record.value, temp, prepared.value.snapshot, intendedDigest, () => {
            requireResult(this.store.updateOperation(operationId, { phase: 'publishing' }));
            publicationStarted = true;
          });
          requireResult(this.store.updateOperation(operationId, { phase: 'published' }));
        }
        const current = await this.files.readStrict(record.value);
        const finished = this.store.finishOperation(operationId, changed, current.snapshot);
        if (!finished.ok) {
          if (!changed) publicationStarted = true;
          throw new EnvResultError(finished);
        }
        return success({ id: operationId, targetId: record.value.id, preparationId, kind: prepared.value.kind,
          outcome: 'committed', changed, current: 'matchesIntended' });
      } catch (error) {
        const outcome = publicationStarted ? 'unknown' : 'not_committed';
        const updated = this.store.updateOperation(operationId, { outcome, changed: null });
        if (updated.ok) await this.cleanupOperation(updated.value, record.value).catch(() => {});
        return publicationStarted ? unknownOperation(operationId) : fileFailure(error);
      }
    });
  }
}
