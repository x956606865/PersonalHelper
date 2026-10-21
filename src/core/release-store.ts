import { z } from 'zod';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { clearReleaseSourceSchema, listReleaseVolumesSchema, maskReleaseSourceUrl, releaseRefreshStatusSchema, releaseSourceSchema,
  releaseVolumeSchema, setReleaseExcludedSchema, setReleaseSourceSchema } from '../contracts/releases';
import type { ReleaseRefreshReport, ReleaseRefreshStatus, ReleaseSource, ReleaseVolume } from '../contracts/releases';
import type { IcsEvent } from './release-ics';
import { decideTasks, deriveVolumes, reconcileEvents } from './release-rules';
import type { ReleaseEventRecord, ReleaseTaskView, ReleaseVolumeRecord } from './release-rules';
import type { CoreChangeEvent, ResourcePorts } from './project-resource-ports';

/** Task writes for generated release tasks. Every method runs inside the caller's transaction (KTD1). */
export interface ReleaseTaskPort {
  view(taskIds: readonly string[]): Map<string, ReleaseTaskView>;
  /** Returns the list to file new tasks under, creating the 作品发售 list only when `create` is true (A5). */
  ensureList(listId: string | null, create: boolean, timestamp: string, events: CoreChangeEvent[]): string | null;
  create(input: { title: string; date: string; volumeId: string; listId: string | null }, timestamp: string, events: CoreChangeEvent[]): string;
  reschedule(taskId: string, date: string, timestamp: string, events: CoreChangeEvent[]): void;
  setCanceled(taskId: string, volumeId: string, canceled: boolean, timestamp: string, events: CoreChangeEvent[]): void;
}

interface SourceRow { url: string | null; first_access_date: string | null; list_id: string | null; list_created: number; last_refresh_json: string | null; revision: number }
interface EventRow { uid: string; volume_key: string; title: string; volume: string | null; release_date: string; included: number;
  digital: number; cancelled: number; last_seen_at: string; missing_count: number; removed: number }
interface VolumeRow { id: string; volume_key: string; title: string; volume: string | null; release_date: string; state: ReleaseVolume['state'];
  edition_confirmed: number; excluded: number; task_id: string | null; task_generated: number; revision: number }

const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const rejected = { writeOutcome: 'not_committed' as const };
const sourceConflict = <T>(expectedRevision: number, currentRevision: number): Result<T> => reject({ ...rejected,
  code: 'RELEASE_SOURCE_CONFLICT', expectedRevision, currentRevision, message: '作品发售来源已发生变化，请重新读取。' });

const toEvent = (row: EventRow): ReleaseEventRecord => ({ uid: row.uid, key: row.volume_key, title: row.title, volume: row.volume,
  date: row.release_date, included: row.included === 1, digital: row.digital === 1, cancelled: row.cancelled === 1,
  lastSeenAt: row.last_seen_at, missingCount: row.missing_count, removed: row.removed === 1 });
const toVolume = (row: VolumeRow): ReleaseVolumeRecord => ({ id: row.id, key: row.volume_key, title: row.title, volume: row.volume,
  releaseDate: row.release_date, state: row.state, editionConfirmed: row.edition_confirmed === 1, excluded: row.excluded === 1,
  taskId: row.task_id, taskGenerated: row.task_generated === 1, revision: row.revision });
const publicVolume = (volume: ReleaseVolumeRecord): ReleaseVolume => releaseVolumeSchema.parse({ id: volume.id, title: volume.title,
  volume: volume.volume, releaseDate: volume.releaseDate, state: volume.state, editionConfirmed: volume.editionConfirmed,
  excluded: volume.excluded, taskId: volume.taskId, taskGenerated: volume.taskGenerated, revision: volume.revision });

/** Non-excluded volumes released within the range, for the schedule aggregation (RSS-R30). */
export function readVisibleReleaseVolumes(db: ResourcePorts['db'], startDate: string, endDate: string): ReleaseVolume[] {
  return (db.prepare(`SELECT * FROM release_volumes WHERE excluded = 0 AND release_date BETWEEN @startDate AND @endDate
    ORDER BY release_date, volume_key`).all({ startDate, endDate }) as VolumeRow[]).map(row => publicVolume(toVolume(row)));
}

/** Release source, events and volumes plus the generated-task bookkeeping. Network I/O stays outside (U3). */
export class ReleaseStore {
  constructor(private readonly ports: ResourcePorts, private readonly tasks: ReleaseTaskPort, private readonly newId: () => string) {}

  private sourceRow(): SourceRow {
    return this.ports.db.prepare('SELECT * FROM release_source WHERE singleton = 1').get() as SourceRow;
  }
  private source(row = this.sourceRow()): ReleaseSource {
    return releaseSourceSchema.parse({ configured: row.url !== null, maskedUrl: row.url === null ? null : maskReleaseSourceUrl(row.url),
      firstAccessDate: row.first_access_date, revision: row.revision,
      lastRefresh: row.last_refresh_json === null ? null : releaseRefreshStatusSchema.parse(JSON.parse(row.last_refresh_json)) });
  }
  private volumes(): ReleaseVolumeRecord[] {
    return (this.ports.db.prepare('SELECT * FROM release_volumes ORDER BY release_date, volume_key').all() as VolumeRow[]).map(toVolume);
  }

  getSource(input: unknown = {}): Result<ReleaseSource> {
    const parsed = validate(z.strictObject({}), input); if (!parsed.ok) return parsed;
    return this.ports.read(() => success(this.source()));
  }

  /** The full address, for the fetcher only. Never returned through IPC. */
  sourceUrl(): string | null {
    const url = this.ports.read(() => success(this.sourceRow().url));
    return url.ok ? url.value : null;
  }

  setSource(input: unknown): Result<ReleaseSource> {
    const parsed = validate(setReleaseSourceSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const row = this.sourceRow();
      if (row.revision !== parsed.value.expectedRevision) return sourceConflict(parsed.value.expectedRevision, row.revision);
      if (row.url === parsed.value.url) return success(this.source(row));
      markWrite();
      this.ports.db.prepare('UPDATE release_source SET url = ?, revision = revision + 1 WHERE singleton = 1').run(parsed.value.url);
      events.push({ type: 'releases.changed', reason: 'source' });
      return success(this.source());
    });
  }

  /** A7: stop refreshing; first-access date, volumes and tasks stay. */
  clearSource(input: unknown): Result<ReleaseSource> {
    const parsed = validate(clearReleaseSourceSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const row = this.sourceRow();
      if (row.revision !== parsed.value.expectedRevision) return sourceConflict(parsed.value.expectedRevision, row.revision);
      if (row.url === null) return success(this.source(row));
      markWrite();
      this.ports.db.prepare('UPDATE release_source SET url = NULL, revision = revision + 1 WHERE singleton = 1').run();
      events.push({ type: 'releases.changed', reason: 'source' });
      return success(this.source());
    });
  }

  /** RSS-R20: a failed refresh keeps every previous result and only records the failure. */
  recordFailure(status: ReleaseRefreshStatus): Result<ReleaseRefreshReport> {
    const checked = releaseRefreshStatusSchema.parse(status);
    return this.ports.transaction((markWrite, events) => {
      markWrite();
      this.ports.db.prepare('UPDATE release_source SET last_refresh_json = ? WHERE singleton = 1').run(JSON.stringify(checked));
      events.push({ type: 'releases.changed', reason: 'refreshed' });
      return success({ status: checked, createdTasks: 0 });
    });
  }

  /**
   * One successful snapshot: reconcile events, derive volumes, fix the first-access date on the first success
   * (RSS-R31) and generate tasks — all in one transaction so a volume can never gain two tasks.
   */
  applySnapshot(snapshot: readonly IcsEvent[], status: ReleaseRefreshStatus, today: string): Result<ReleaseRefreshReport> {
    const checked = releaseRefreshStatusSchema.parse(status);
    return this.ports.transaction((markWrite, events) => {
      markWrite();
      const previous = (this.ports.db.prepare('SELECT * FROM release_events').all() as EventRow[]).map(toEvent);
      const nextEvents = reconcileEvents(previous, snapshot, checked.at);
      const upsertEvent = this.ports.db.prepare(`INSERT INTO release_events (uid, volume_key, title, volume, release_date, included, digital,
        cancelled, last_seen_at, missing_count, removed) VALUES (@uid, @key, @title, @volume, @date, @included, @digital, @cancelled,
        @lastSeenAt, @missingCount, @removed) ON CONFLICT(uid) DO UPDATE SET volume_key = excluded.volume_key, title = excluded.title,
        volume = excluded.volume, release_date = excluded.release_date, included = excluded.included, digital = excluded.digital,
        cancelled = excluded.cancelled, last_seen_at = excluded.last_seen_at, missing_count = excluded.missing_count, removed = excluded.removed`);
      for (const event of nextEvents) upsertEvent.run({ ...event, included: Number(event.included), digital: Number(event.digital),
        cancelled: Number(event.cancelled), removed: Number(event.removed) });
      const before = this.volumes(), beforeRevisions = new Map(before.map(volume => [volume.id, volume.revision]));
      for (const volume of deriveVolumes(nextEvents, before, this.newId))
        if (beforeRevisions.get(volume.id) !== volume.revision) this.writeVolume(volume);
      this.ports.db.prepare(`UPDATE release_source SET last_refresh_json = ?, first_access_date = coalesce(first_access_date, ?)
        WHERE singleton = 1`).run(JSON.stringify(checked), today);
      const createdTasks = this.generate(today, events);
      events.push({ type: 'releases.changed', reason: 'refreshed' });
      return success({ status: checked, createdTasks });
    });
  }

  /** RSS-R32: called on startup and whenever the local date changes, with or without a refresh. */
  applyTasks(today: string): Result<{ createdTasks: number }> {
    return this.ports.transaction((markWrite, events) => {
      const volumes = this.volumes(), source = this.sourceRow();
      const actions = decideTasks(volumes, this.tasks.view(volumes.flatMap(volume => volume.taskId ?? [])), today, source.first_access_date);
      if (!actions.length) return success({ createdTasks: 0 });
      markWrite();
      const createdTasks = this.generate(today, events);
      events.push({ type: 'releases.changed', reason: 'tasks' });
      return success({ createdTasks });
    });
  }

  listVolumes(input: unknown): Result<ReleaseVolume[]> {
    const parsed = validate(listReleaseVolumesSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => success((this.ports.db.prepare(`SELECT * FROM release_volumes WHERE release_date BETWEEN ? AND ?
      ORDER BY release_date, volume_key`).all(parsed.value.startDate, parsed.value.endDate) as VolumeRow[]).map(row => publicVolume(toVolume(row)))));
  }

  /** RSS-R23 / A4: excluding hides the volume; an existing task is left untouched. */
  setExcluded(input: unknown): Result<ReleaseVolume> {
    const parsed = validate(setReleaseExcludedSchema, input); if (!parsed.ok) return parsed;
    const { volumeId, excluded, expectedRevision } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const row = this.ports.db.prepare('SELECT * FROM release_volumes WHERE id = ?').get(volumeId) as VolumeRow | undefined;
      if (!row) return reject({ ...rejected, code: 'RELEASE_VOLUME_NOT_FOUND', volumeId, message: '这一卷已不存在。' });
      if (row.revision !== expectedRevision) return reject({ ...rejected, code: 'RELEASE_VOLUME_CONFLICT', volumeId, expectedRevision,
        currentRevision: row.revision, message: '这一卷的信息已更新，请重新读取。' });
      const volume = toVolume(row);
      if (volume.excluded === excluded) return success(publicVolume(volume));
      markWrite();
      const next = { ...volume, excluded, revision: volume.revision + 1 };
      this.writeVolume(next);
      events.push({ type: 'releases.changed', reason: 'volume' });
      return success(publicVolume(next));
    });
  }

  private writeVolume(volume: ReleaseVolumeRecord): void {
    this.ports.db.prepare(`INSERT INTO release_volumes (id, volume_key, title, volume, release_date, state, edition_confirmed, excluded,
      task_id, task_generated, revision) VALUES (@id, @key, @title, @volume, @releaseDate, @state, @editionConfirmed, @excluded, @taskId,
      @taskGenerated, @revision) ON CONFLICT(id) DO UPDATE SET title = excluded.title, volume = excluded.volume,
      release_date = excluded.release_date, state = excluded.state, edition_confirmed = excluded.edition_confirmed,
      excluded = excluded.excluded, task_id = excluded.task_id, task_generated = excluded.task_generated, revision = excluded.revision`)
      .run({ ...volume, editionConfirmed: Number(volume.editionConfirmed), excluded: Number(volume.excluded), taskGenerated: Number(volume.taskGenerated) });
  }

  /** Applies task decisions inside the current transaction; returns how many tasks were created. */
  private generate(today: string, events: CoreChangeEvent[]): number {
    const volumes = this.volumes(), source = this.sourceRow(), timestamp = this.ports.now();
    const actions = decideTasks(volumes, this.tasks.view(volumes.flatMap(volume => volume.taskId ?? [])), today, source.first_access_date);
    const byId = new Map(volumes.map(volume => [volume.id, volume]));
    let created = 0, listId = source.list_id;
    for (const action of actions) {
      if (action.type === 'reschedule') { this.tasks.reschedule(action.taskId, action.date, timestamp, events); continue; }
      if (action.type === 'setCanceled') { this.tasks.setCanceled(action.taskId, action.volumeId, action.canceled, timestamp, events); continue; }
      if (created === 0) {
        listId = this.tasks.ensureList(source.list_id, source.list_created === 0, timestamp, events);
        if (source.list_created === 0) this.ports.db.prepare('UPDATE release_source SET list_id = ?, list_created = 1 WHERE singleton = 1').run(listId);
      }
      const taskId = this.tasks.create({ title: action.title, date: action.date, volumeId: action.volumeId, listId }, timestamp, events);
      const volume = byId.get(action.volumeId)!;
      this.writeVolume({ ...volume, taskId, taskGenerated: true, revision: volume.revision + 1 });
      created++;
    }
    return created;
  }
}
