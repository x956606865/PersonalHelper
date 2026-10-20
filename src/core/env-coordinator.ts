import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import * as env from '../contracts/env';
import type { EnvConfig, EnvObserved, EnvPreferences, EnvTarget } from '../contracts/env';
import { EnvFiles, EnvFileError, decodeEnv } from './env-files';
import { EnvStore, envFailure } from './env-store';
import type { EnvOriginal, EnvTargetRecord } from './env-store';
import { registerEnvFileSchema } from '../contracts/env-wire';

function fileFailure<T>(error: unknown): Result<T> {
  return { ok: false, error: { code: error instanceof EnvFileError ? error.code : 'FILE_OPERATION_FAILED',
    writeOutcome: 'not_committed', message: error instanceof EnvFileError ? error.message : 'env 文件操作失败，请刷新后检查状态。' } };
}

/** One queue owns every env mutation and observation; no file await runs in a SQLite transaction. */
export class EnvCoordinator {
  private tail: Promise<unknown> = Promise.resolve();
  private closing = false;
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
      const current = this.store.getRecord(record.id);
      if (!current.ok) throw new Error('ENV_STORAGE_UNAVAILABLE');
      if (current.value.target.initialization === 'ready') {
        if (current.value.originalStaging) await this.files.removeTemporary(current.value.originalStaging).catch(() => {});
        await this.observeRecord(current.value);
      }
    }
  }
  async close(): Promise<void> { this.closing = true; await this.tail; }
  private async observeRecord(record: EnvTargetRecord): Promise<Result<EnvObserved>> {
    const observed = await this.files.read(record);
    const stored = this.store.setObservation(record.id, observed.snapshot);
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
      try { return await this.resumeInitialization(record.value); }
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
  listTargets(input: unknown): Promise<Result<EnvTarget[]>> { return this.run(() => this.store.listTargets(input)); }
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
}
