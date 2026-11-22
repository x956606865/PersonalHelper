import { z } from 'zod';
import * as env from '../contracts/env';
import type { EnvChanged, EnvConfig, EnvOperation, EnvPreferences, EnvSnapshot, EnvTarget } from '../contracts/env';
import { revisionSchema, success, taskIdSchema, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import type { CoreChangeEvent, ResourcePorts } from './project-resource-ports';

type EnvErrorCode = Extract<TaskError, { targetId?: string }>['code'];
export const envFailure = <T>(code: EnvErrorCode, message: string, targetId?: string): Result<T> =>
  ({ ok: false, error: { code, writeOutcome: 'not_committed', message, ...(targetId ? { targetId } : {}) } });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const sameEnvSnapshot = (a: EnvSnapshot, b: EnvSnapshot): boolean => same(a, b);
export type EnvOriginal = Exclude<EnvTarget['original'], { state: 'pending' }>;
export interface EnvTargetLocation { id: string; projectId: string; canonicalPath: string; locationKey: string; parentPath: string; parentIdentity: string }
export interface EnvTargetRecord extends EnvTargetLocation {
  target: EnvTarget; accepted: EnvSnapshot; initialSnapshot: EnvSnapshot | null; originalStaging: EnvTemporary | null;
}
interface TargetRow {
  id: string; project_id: string; canonical_path: string; location_key: string; parent_path: string; parent_identity: string;
  initialization: EnvTarget['initialization']; revision: number; observation_revision: number;
  observed_json: string; accepted_json: string; initial_snapshot_json: string | null;
  original_staging_json: string | null;
  original_state: EnvOriginal['state'] | null; original_digest: string | null; original_bytes: number | null;
  ignored_observation_revision: number | null; observation_degraded: number;
}
interface ConfigRow { id: string; target_id: string; name: string; text: string; revision: number }
const tempSchema = z.strictObject({ path: z.string(), identity: z.string(), parentIdentity: z.string() });
export type EnvTemporary = z.infer<typeof tempSchema>;
const operationRecordSchema = z.strictObject({
  id: taskIdSchema, targetId: taskIdSchema, preparationId: taskIdSchema, kind: z.enum(['apply', 'restore']),
  requestDigest: env.envDigestSchema, before: env.envSnapshotSchema, intendedDigest: env.envDigestSchema,
  phase: z.enum(['intent', 'temporary', 'publishing', 'published', 'finished']),
  outcome: z.enum(['pending', 'committed', 'not_committed', 'unknown']), changed: z.boolean().nullable(), temp: tempSchema.nullable(),
});
export type EnvOperationRecord = z.infer<typeof operationRecordSchema>;
export type NewEnvOperation = Pick<EnvOperationRecord, 'id' | 'targetId' | 'preparationId' | 'kind' | 'requestDigest' | 'before' | 'intendedDigest'>;
interface OperationRow {
  id: string; target_id: string; preparation_id: string; kind: 'apply' | 'restore'; request_digest: string;
  before_json: string; intended_digest: string; phase: EnvOperationRecord['phase']; outcome: EnvOperation['outcome'];
  changed: number | null; temp_json: string | null;
}

const targetSelect = `SELECT t.*,o.state AS original_state,o.digest AS original_digest,o.bytes AS original_bytes
  FROM env_targets t LEFT JOIN env_originals o ON o.target_id=t.id`;

/** Synchronous metadata only. EnvCoordinator is the sole runtime caller and owns all file I/O ordering. */
export class EnvStore {
  constructor(private readonly ports: ResourcePorts, private readonly assertPrivateStorage: () => void) {}
  private write<T>(work: (mark: () => void, events: CoreChangeEvent[]) => Result<T>): Result<T> {
    return this.ports.transaction((mark, events) => { this.assertPrivateStorage(); return work(mark, events); });
  }
  private record(row: TargetRow): EnvTargetRecord {
    const original = row.original_state === 'present'
      ? { state: row.original_state, digest: row.original_digest, bytes: row.original_bytes } : { state: row.original_state ?? 'pending' };
    const observed = env.envSnapshotSchema.parse(JSON.parse(row.observed_json));
    const accepted = env.envSnapshotSchema.parse(JSON.parse(row.accepted_json));
    const target = env.envTargetSchema.parse({
      id: row.id, projectId: row.project_id, displayPath: row.canonical_path, revision: row.revision,
      initialization: row.initialization, original, observationRevision: row.observation_revision, observed,
      externalChange: !sameEnvSnapshot(observed, accepted), ignoredObservationRevision: row.ignored_observation_revision,
      observationDegraded: Boolean(row.observation_degraded),
    });
    return { id: row.id, projectId: row.project_id, canonicalPath: row.canonical_path, locationKey: row.location_key,
      parentPath: row.parent_path, parentIdentity: row.parent_identity, target, accepted,
      originalStaging: row.original_staging_json ? tempSchema.parse(JSON.parse(row.original_staging_json)) : null,
      initialSnapshot: row.initial_snapshot_json ? env.envSnapshotSchema.parse(JSON.parse(row.initial_snapshot_json)) : null };
  }
  private find(id: string): Result<EnvTargetRecord> {
    const row = this.ports.db.prepare(`${targetSelect} WHERE t.id=?`).get(id) as TargetRow | undefined;
    return row ? success(this.record(row)) : envFailure('ENV_NOT_FOUND', '目标不存在。', id);
  }
  private ready(id: string): Result<EnvTargetRecord> {
    const result = this.find(id);
    return result.ok && result.value.target.initialization !== 'ready'
      ? envFailure('ENV_ORIGINAL_UNAVAILABLE', '目标初始化尚未完成或原始备份不可用。', id) : result;
  }
  private config(row: ConfigRow): EnvConfig {
    return env.envConfigSchema.parse({ id: row.id, targetId: row.target_id, name: row.name, text: row.text, revision: row.revision });
  }
  private findConfig(id: string): Result<EnvConfig> {
    const row = this.ports.db.prepare('SELECT * FROM env_configs WHERE id=?').get(id) as ConfigRow | undefined;
    return row ? success(this.config(row)) : envFailure('ENV_NOT_FOUND', '配置不存在。');
  }
  private notify(id: string, reason: EnvChanged['reason'], events: CoreChangeEvent[]): void {
    const row = this.ports.db.prepare('UPDATE env_targets SET revision=revision+1 WHERE id=? RETURNING revision').get(id) as { revision: number };
    events.push({ type: 'env.changed', targetId: id, revision: revisionSchema.parse(row.revision), reason });
  }
  getRecord(id: string): Result<EnvTargetRecord> { return this.ports.read(() => this.find(id)); }
  listRecords(): Result<EnvTargetRecord[]> {
    return this.ports.read(() => success((this.ports.db.prepare(`${targetSelect} ORDER BY t.id`).all() as TargetRow[]).map(row => this.record(row))));
  }
  getTarget(input: unknown): Result<EnvTarget> {
    const parsed = validate(env.envTargetLookupSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => { const r = this.find(parsed.value.targetId); return r.ok ? success(r.value.target) : r; });
  }
  listTargets(input: unknown): Result<EnvTarget[]> {
    const parsed = validate(env.listEnvTargetsSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      const owner = this.ports.findProject(parsed.value.projectId); if (!owner.ok) return owner;
      return success((this.ports.db.prepare(`${targetSelect} WHERE t.project_id=? ORDER BY t.id`)
        .all(parsed.value.projectId) as TargetRow[]).map(row => this.record(row).target));
    });
  }
  reserveTarget(input: EnvTargetLocation): Result<EnvTarget> {
    return this.write((mark, events) => {
      const project = this.ports.findProject(input.projectId); if (!project.ok) return project;
      const existing = this.ports.db.prepare(`${targetSelect} WHERE t.id=? OR t.location_key=? ORDER BY t.id`)
        .all(input.id, input.locationKey) as TargetRow[];
      const sameId = existing.find(r => r.id === input.id);
      if (sameId && (sameId.project_id !== input.projectId || sameId.location_key !== input.locationKey))
        return envFailure('ENV_ALREADY_EXISTS', '登记 ID 已用于另一个位置。');
      if (existing[0]) return success(this.record(existing[0]).target);
      if (this.ports.db.prepare('SELECT 1 FROM env_configs WHERE id=? UNION ALL SELECT 1 FROM env_imports WHERE config_id=?')
        .get(input.id, input.id)) return envFailure('ENV_ALREADY_EXISTS', '登记 ID 已用于配置或导入记录。');
      taskIdSchema.parse(input.id);
      mark();
      const unknown = JSON.stringify({ state: 'unavailable', reason: 'io' });
      this.ports.db.prepare(`INSERT INTO env_targets(id,project_id,canonical_path,location_key,parent_path,parent_identity,
        initialization,revision,observation_revision,observed_json,accepted_json) VALUES(?,?,?,?,?,?,'pending',1,1,?,?)`)
        .run(input.id, input.projectId, input.canonicalPath, input.locationKey, input.parentPath, input.parentIdentity, unknown, unknown);
      events.push({ type: 'env.changed', targetId: input.id, revision: 1, reason: 'registered' });
      const inserted = this.find(input.id); return inserted.ok ? success(inserted.value.target) : inserted;
    });
  }
  rebindDevice(record: EnvTargetRecord, device: string): Result<EnvTargetRecord> {
    const oldPrefix = record.parentIdentity.split(':')[0] + ':';
    const rebind = (identity: string) => identity.startsWith(oldPrefix) ? device + ':' + identity.slice(oldPrefix.length) : identity;
    const snapshot = (s: EnvSnapshot) => JSON.stringify(s.state === 'present' ? { ...s, identity: rebind(s.identity) } : s);
    return this.write((mark, events) => {
      const locationKey = rebind(record.locationKey);
      if (this.ports.db.prepare('SELECT 1 FROM env_targets WHERE location_key=? AND id<>?').get(locationKey, record.id))
        return success(record);
      const staged = record.originalStaging!;
      mark();
      this.ports.db.prepare(`UPDATE env_targets SET parent_identity=?,location_key=?,accepted_json=?,observed_json=?,
        original_staging_json=? WHERE id=?`).run(rebind(record.parentIdentity), locationKey, snapshot(record.accepted),
        snapshot(record.target.observed), JSON.stringify({ ...staged, identity: rebind(staged.identity),
          parentIdentity: rebind(staged.parentIdentity) }), record.id);
      this.notify(record.id, 'observation', events);
      return this.find(record.id);
    });
  }
  setInitialSnapshot(id: string, snapshot: EnvSnapshot): Result<EnvTarget> {
    return this.write(mark => {
      const found = this.find(id); if (!found.ok) return found;
      if (found.value.target.initialization !== 'pending' || found.value.target.original.state !== 'pending' || found.value.originalStaging)
        return envFailure('ENV_CONFLICT', '首次初始化已结束。', id);
      if (snapshot.state === 'unavailable') return envFailure('ENV_ORIGINAL_UNAVAILABLE', '无法读取首次快照。', id);
      env.envSnapshotSchema.parse(snapshot); mark();
      this.ports.db.prepare('UPDATE env_targets SET initial_snapshot_json=? WHERE id=?').run(JSON.stringify(snapshot), id);
      return success(found.value.target);
    });
  }
  sealOriginal(id: string, temporary: EnvTemporary): Result<EnvTargetRecord> {
    return this.write(mark => {
      const found = this.find(id); if (!found.ok) return found;
      if (!found.value.initialSnapshot || found.value.target.original.state !== 'pending' || found.value.originalStaging)
        return envFailure('ENV_CONFLICT', '首次快照已绑定或尚未读取。', id);
      tempSchema.parse(temporary); mark();
      this.ports.db.prepare('UPDATE env_targets SET original_staging_json=? WHERE id=?').run(JSON.stringify(temporary), id);
      return this.find(id);
    });
  }
  markInitializationFault(id: string): Result<EnvTarget> {
    return this.write((mark, events) => {
      const found = this.find(id); if (!found.ok) return found;
      mark(); this.ports.db.prepare("UPDATE env_targets SET initialization='fault' WHERE id=?").run(id);
      this.notify(id, 'registered', events);
      const changed = this.find(id); return changed.ok ? success(changed.value.target) : changed;
    });
  }
  finishInitialization(id: string, original: EnvOriginal, text: string, snapshot: EnvSnapshot): Result<EnvTarget> {
    return this.write((mark, events) => {
      const found = this.find(id); if (!found.ok) return found;
      if (found.value.target.initialization === 'ready') return same(found.value.target.original, original)
        ? success(found.value.target) : envFailure('ENV_CONFLICT', '不能更改首次原始记录。', id);
      const initial = found.value.initialSnapshot;
      if (!initial || (original.state === 'present' ? initial.state !== 'present'
        || original.digest !== initial.digest || original.bytes !== initial.bytes : initial.state !== 'missing'))
        return envFailure('ENV_ORIGINAL_UNAVAILABLE', '首次快照与备份不一致。', id);
      env.envTextSchema.parse(text); env.envOriginalSchema.parse(original); env.envSnapshotSchema.parse(snapshot);
      mark();
      this.ports.db.prepare('INSERT INTO env_originals(target_id,state,digest,bytes) VALUES(?,?,?,?)')
        .run(id, original.state, original.state === 'present' ? original.digest : null, original.state === 'present' ? original.bytes : null);
      this.ports.db.prepare("INSERT INTO env_configs(id,target_id,name,text,revision) VALUES(?,?,'初始配置',?,1)").run(id, id, text);
      this.ports.db.prepare("UPDATE env_targets SET initialization='ready',observed_json=?,accepted_json=? WHERE id=?")
        .run(JSON.stringify(snapshot), JSON.stringify(initial), id);
      this.notify(id, 'registered', events);
      const ready = this.find(id); return ready.ok ? success(ready.value.target) : ready;
    });
  }
  listPresets(input: unknown): Result<env.EnvPreset[]> {
    const parsed = validate(env.envTargetLookupSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      const target = this.find(parsed.value.targetId); if (!target.ok) return target;
      const rows = this.ports.db.prepare('SELECT id,target_id,name,config_ids,sources,revision FROM env_presets WHERE target_id=? ORDER BY name')
        .all(target.value.id) as { id: string; target_id: string; name: string; config_ids: string; sources: string; revision: number }[];
      return success(rows.map(r => env.envPresetSchema.parse({ id: r.id, targetId: r.target_id, name: r.name,
        configIds: JSON.parse(r.config_ids), sources: JSON.parse(r.sources), revision: r.revision })));
    });
  }
  savePreset(input: unknown): Result<env.EnvPreset> {
    const parsed = validate(env.saveEnvPresetSchema, input); if (!parsed.ok) return parsed;
    const { expectedRevision, ...fields } = parsed.value;
    const { id, targetId, name, configIds, sources } = fields;
    return this.write((mark, events) => {
      const owner = this.find(targetId); if (!owner.ok) return owner;
      for (const configId of configIds) {
        const config = this.findConfig(configId);
        if (!config.ok || config.value.targetId !== targetId) return envFailure('ENV_NOT_FOUND', '预设引用的配置不存在。', targetId);
      }
      const prior = this.ports.db.prepare('SELECT target_id,revision FROM env_presets WHERE id=?').get(id) as
        { target_id: string; revision: number } | undefined;
      if ((prior?.revision ?? null) !== expectedRevision || (prior && prior.target_id !== targetId))
        return envFailure('ENV_CONFLICT', '预设已改变，请刷新后重试。', targetId);
      if (this.ports.db.prepare('SELECT 1 FROM env_presets WHERE target_id=? AND name=? AND id<>?').get(targetId, name, id))
        return envFailure('ENV_ALREADY_EXISTS', '已有同名预设。', targetId);
      const revision = (expectedRevision ?? 0) + 1;
      mark(); this.ports.db.prepare(`INSERT INTO env_presets(id,target_id,name,config_ids,sources,revision) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,config_ids=excluded.config_ids,sources=excluded.sources,revision=excluded.revision`)
        .run(id, targetId, name, JSON.stringify(configIds), JSON.stringify(sources), revision);
      events.push({ type: 'env.changed', targetId, revision: owner.value.target.revision, reason: 'preset' });
      return success({ ...fields, revision });
    });
  }
  deletePreset(input: unknown): Result<{ id: string; targetId: string }> {
    const parsed = validate(env.deleteEnvPresetSchema, input); if (!parsed.ok) return parsed;
    const { id, targetId, expectedRevision } = parsed.value;
    return this.write((mark, events) => {
      const target = this.find(targetId); if (!target.ok) return target;
      const prior = this.ports.db.prepare('SELECT revision FROM env_presets WHERE id=? AND target_id=?').get(id, targetId) as { revision: number } | undefined;
      if (!prior || prior.revision !== expectedRevision) return envFailure('ENV_CONFLICT', '预设已改变，请刷新后重试。', targetId);
      mark(); this.ports.db.prepare('DELETE FROM env_presets WHERE id=?').run(id);
      events.push({ type: 'env.changed', targetId, revision: target.value.target.revision, reason: 'preset' });
      return success({ id, targetId });
    });
  }
  listConfigs(input: unknown): Result<EnvConfig[]> {
    const parsed = validate(env.envTargetLookupSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      const found = this.find(parsed.value.targetId); if (!found.ok) return found;
      return success((this.ports.db.prepare('SELECT * FROM env_configs WHERE target_id=? ORDER BY id')
        .all(parsed.value.targetId) as ConfigRow[]).map(r => this.config(r)));
    });
  }
  getConfig(id: string): Result<EnvConfig> { return this.ports.read(() => this.findConfig(id)); }
  createConfig(input: unknown): Result<EnvConfig> {
    const parsed = validate(env.createEnvConfigSchema, input); if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.write((mark, events) => {
      const target = this.ready(value.targetId); if (!target.ok) return target;
      const prior = this.findConfig(value.id);
      if (prior.ok) return same(prior.value, { ...value, revision: 1 }) ? prior : envFailure('ENV_ALREADY_EXISTS', '配置 ID 已存在。', value.targetId);
      const imported = this.importRecord(value.id); if (!imported.ok) return imported;
      if (imported.value) return envFailure('ENV_ALREADY_EXISTS', '此 ID 已保留为导入收据，不能重新使用。', value.targetId);
      if (this.ports.db.prepare('SELECT 1 FROM env_configs WHERE target_id=? AND name=?').get(value.targetId, value.name))
        return envFailure('ENV_ALREADY_EXISTS', '此目标已有同名配置。', value.targetId);
      mark();
      this.ports.db.prepare('INSERT INTO env_configs(id,target_id,name,text,revision) VALUES(?,?,?,?,1)')
        .run(value.id, value.targetId, value.name, value.text);
      this.notify(value.targetId, 'config', events);
      return this.findConfig(value.id);
    });
  }
  updateConfig(input: unknown): Result<EnvConfig> {
    const parsed = validate(env.updateEnvConfigSchema, input); if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.write((mark, events) => {
      const found = this.findConfig(value.id); if (!found.ok) return found;
      if (found.value.revision !== value.expectedRevision) return envFailure('ENV_CONFLICT', '配置已改变，请重新读取。', found.value.targetId);
      const next = { ...found.value, ...value.changes };
      if (same(next, found.value)) return found;
      if (this.ports.db.prepare('SELECT 1 FROM env_configs WHERE target_id=? AND name=? AND id<>?')
        .get(next.targetId, next.name, next.id)) return envFailure('ENV_ALREADY_EXISTS', '此目标已有同名配置。', next.targetId);
      mark();
      this.ports.db.prepare('UPDATE env_configs SET name=?,text=?,revision=revision+1 WHERE id=?').run(next.name, next.text, next.id);
      this.notify(next.targetId, 'config', events);
      return this.findConfig(next.id);
    });
  }
  deleteConfig(input: unknown): Result<{ id: string; targetId: string }> {
    const parsed = validate(env.deleteEnvConfigSchema, input); if (!parsed.ok) return parsed;
    return this.write((mark, events) => {
      const found = this.findConfig(parsed.value.id); if (!found.ok) return found;
      if (found.value.revision !== parsed.value.expectedRevision) return envFailure('ENV_CONFLICT', '配置已改变。', found.value.targetId);
      mark(); this.ports.db.prepare('DELETE FROM env_configs WHERE id=?').run(found.value.id);
      this.notify(found.value.targetId, 'config', events);
      return success({ id: found.value.id, targetId: found.value.targetId });
    });
  }
  getPreferences(): Result<EnvPreferences> {
    return this.ports.read(() => {
      const row = this.ports.db.prepare('SELECT later_wins,revision FROM env_preferences WHERE singleton=1').get() as { later_wins: number; revision: number };
      return success(env.envPreferencesSchema.parse({ laterWins: Boolean(row.later_wins), revision: row.revision }));
    });
  }
  setPreferences(input: unknown): Result<EnvPreferences> {
    const parsed = validate(env.setEnvPreferencesSchema, input); if (!parsed.ok) return parsed;
    return this.write((mark, events) => {
      const prior = this.getPreferences(); if (!prior.ok) return prior;
      if (prior.value.revision !== parsed.value.expectedRevision) return envFailure('ENV_CONFLICT', '全局偏好已改变。');
      if (prior.value.laterWins === parsed.value.laterWins) return prior;
      const next = env.envPreferencesSchema.parse({ laterWins: parsed.value.laterWins, revision: prior.value.revision + 1 });
      mark(); this.ports.db.prepare('UPDATE env_preferences SET later_wins=?,revision=? WHERE singleton=1').run(Number(next.laterWins), next.revision);
      events.push({ type: 'env.changed', targetId: null, revision: next.revision, reason: 'preferences' });
      return success(next);
    });
  }
  setObservation(id: string, snapshot: EnvSnapshot, options: { accepted?: boolean; degraded?: boolean; reason?: EnvChanged['reason'] } = {}): Result<EnvTarget> {
    return this.write((mark, events) => {
      const found = this.find(id); if (!found.ok) return found;
      env.envSnapshotSchema.parse(snapshot);
      const changed = !sameEnvSnapshot(found.value.target.observed, snapshot);
      const degraded = options.degraded ?? found.value.target.observationDegraded;
      if (!changed && (!options.accepted || sameEnvSnapshot(found.value.accepted, snapshot)) && degraded === found.value.target.observationDegraded)
        return success(found.value.target);
      mark();
      this.ports.db.prepare(`UPDATE env_targets SET observed_json=?,observation_revision=observation_revision+?,
        accepted_json=?,observation_degraded=? WHERE id=?`)
        .run(JSON.stringify(snapshot), Number(changed), JSON.stringify(options.accepted ? snapshot : found.value.accepted), Number(degraded), id);
      this.notify(id, options.reason ?? 'observation', events);
      const updated = this.find(id); return updated.ok ? success(updated.value.target) : updated;
    });
  }
  ignoreObserved(input: unknown): Result<EnvTarget> {
    const parsed = validate(env.ignoreObservedEnvSchema, input); if (!parsed.ok) return parsed;
    return this.write((mark, events) => {
      const found = this.find(parsed.value.targetId); if (!found.ok) return found;
      if (found.value.target.observationRevision !== parsed.value.observationRevision) return envFailure('ENV_OBSERVATION_STALE', '外部文件状态已改变。', parsed.value.targetId);
      if (found.value.target.ignoredObservationRevision === parsed.value.observationRevision) return success(found.value.target);
      mark(); this.ports.db.prepare('UPDATE env_targets SET ignored_observation_revision=? WHERE id=?')
        .run(parsed.value.observationRevision, parsed.value.targetId);
      this.notify(parsed.value.targetId, 'ignored', events);
      const updated = this.find(parsed.value.targetId); return updated.ok ? success(updated.value.target) : updated;
    });
  }
  importRecord(configId: string): Result<{ targetId: string; observationRevision: number } | null> {
    return this.ports.read(() => {
      const row = this.ports.db.prepare('SELECT target_id,observation_revision FROM env_imports WHERE config_id=?').get(configId) as { target_id: string; observation_revision: number } | undefined;
      return success(row ? { targetId: row.target_id, observationRevision: row.observation_revision } : null);
    });
  }
  importObserved(input: z.infer<typeof env.importObservedEnvSchema>, text: string): Result<EnvConfig> {
    return this.write((mark, events) => {
      const prior = this.importRecord(input.configId); if (!prior.ok) return prior;
      if (prior.value) return prior.value.targetId === input.targetId && prior.value.observationRevision === input.observationRevision
        ? this.findConfig(input.configId) : envFailure('ENV_OPERATION_MISMATCH', '导入 ID 已绑定另一快照。', input.targetId);
      const found = this.ready(input.targetId); if (!found.ok) return found;
      if (found.value.target.observationRevision !== input.observationRevision) return envFailure('ENV_OBSERVATION_STALE', '外部快照已改变。', input.targetId);
      if (found.value.target.observed.state !== 'present') return envFailure('ENV_ENCODING', '当前文件无法作为配置导入。', input.targetId);
      if (this.findConfig(input.configId).ok) return envFailure('ENV_ALREADY_EXISTS', '配置 ID 已存在。', input.targetId);
      env.envTextSchema.parse(text); taskIdSchema.parse(input.configId);
      const base = `导入 ${this.ports.now()}`; let name = base, suffix = 2;
      while (this.ports.db.prepare('SELECT 1 FROM env_configs WHERE target_id=? AND name=?').get(input.targetId, name)) name = `${base} (${suffix++})`;
      mark();
      this.ports.db.prepare('INSERT INTO env_configs(id,target_id,name,text,revision) VALUES(?,?,?,?,1)').run(input.configId, input.targetId, name, text);
      this.ports.db.prepare('INSERT INTO env_imports(config_id,target_id,observation_revision) VALUES(?,?,?)')
        .run(input.configId, input.targetId, input.observationRevision);
      this.ports.db.prepare('UPDATE env_targets SET accepted_json=observed_json WHERE id=?').run(input.targetId);
      this.notify(input.targetId, 'imported', events);
      return this.findConfig(input.configId);
    });
  }
  private operation(row: OperationRow): EnvOperationRecord {
    return operationRecordSchema.parse({ id: row.id, targetId: row.target_id, preparationId: row.preparation_id,
      kind: row.kind, requestDigest: row.request_digest, before: JSON.parse(row.before_json), intendedDigest: row.intended_digest,
      phase: row.phase, outcome: row.outcome, changed: row.changed === null ? null : Boolean(row.changed),
      temp: row.temp_json ? JSON.parse(row.temp_json) : null });
  }
  getOperationRecord(id: string): Result<EnvOperationRecord> {
    return this.ports.read(() => {
      const row = this.ports.db.prepare('SELECT * FROM env_operations WHERE id=?').get(id) as OperationRow | undefined;
      return row ? success(this.operation(row)) : envFailure('ENV_NOT_FOUND', '操作记录不存在。');
    });
  }
  listPendingOperations(): Result<EnvOperationRecord[]> {
    return this.ports.read(() => success((this.ports.db.prepare("SELECT * FROM env_operations WHERE outcome IN ('pending','unknown') OR temp_json IS NOT NULL")
      .all() as OperationRow[]).map(r => this.operation(r))));
  }
  beginOperation(input: NewEnvOperation): Result<EnvOperationRecord> {
    return this.write(mark => {
      const prior = this.getOperationRecord(input.id);
      if (prior.ok) return prior.value.requestDigest === input.requestDigest && prior.value.targetId === input.targetId
        && prior.value.preparationId === input.preparationId && prior.value.kind === input.kind
        && sameEnvSnapshot(prior.value.before, input.before) && prior.value.intendedDigest === input.intendedDigest
        ? prior : envFailure('ENV_OPERATION_MISMATCH', '操作 ID 已绑定另一请求。', input.targetId);
      const found = this.ready(input.targetId); if (!found.ok) return found;
      const next = operationRecordSchema.parse({ ...input, phase: 'intent', outcome: 'pending', changed: null, temp: null });
      mark();
      this.ports.db.prepare(`INSERT INTO env_operations(id,target_id,preparation_id,kind,request_digest,before_json,intended_digest,phase,outcome)
        VALUES(?,?,?,?,?,?,?,'intent','pending')`)
        .run(next.id, next.targetId, next.preparationId, next.kind, next.requestDigest, JSON.stringify(next.before), next.intendedDigest);
      return success(next);
    });
  }
  updateOperation(id: string, patch: Partial<Pick<EnvOperationRecord, 'phase' | 'outcome' | 'changed' | 'temp'>>): Result<EnvOperationRecord> {
    return this.write(mark => {
      const prior = this.getOperationRecord(id); if (!prior.ok) return prior;
      const next = operationRecordSchema.parse({ ...prior.value, ...patch }); mark();
      this.ports.db.prepare('UPDATE env_operations SET phase=?,outcome=?,changed=?,temp_json=? WHERE id=?')
        .run(next.phase, next.outcome, next.changed === null ? null : Number(next.changed), next.temp ? JSON.stringify(next.temp) : null, id);
      return success(next);
    });
  }
  finishOperation(id: string, changed: boolean, snapshot: EnvSnapshot): Result<EnvOperationRecord> {
    return this.write((mark, events) => {
      const prior = this.getOperationRecord(id); if (!prior.ok) return prior;
      if (snapshot.state !== 'present' || snapshot.digest !== prior.value.intendedDigest) return envFailure('ENV_CONFLICT', '写后文件与预期不同。', prior.value.targetId);
      const target = this.find(prior.value.targetId); if (!target.ok) return target;
      mark();
      this.ports.db.prepare("UPDATE env_operations SET phase='finished',outcome='committed',changed=?,temp_json=NULL WHERE id=?").run(Number(changed), id);
      this.ports.db.prepare(`UPDATE env_targets SET observed_json=?,accepted_json=?,observation_revision=observation_revision+? WHERE id=?`)
        .run(JSON.stringify(snapshot), JSON.stringify(snapshot), Number(!sameEnvSnapshot(snapshot, target.value.target.observed)), target.value.id);
      this.notify(target.value.id, prior.value.kind === 'apply' ? 'applied' : 'restored', events);
      return this.getOperationRecord(id);
    });
  }
}
