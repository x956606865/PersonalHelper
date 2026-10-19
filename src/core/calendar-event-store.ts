import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import { calendarEventSchema, calendarEventSummarySchema, calendarImageSchema, calendarImageLookupSchema,
  createCalendarEventSchema, getCalendarEventSchema, updateCalendarEventSchema, deleteCalendarEventSchema,
  listCalendarEventsSchema, importCalendarImageSchema } from '../contracts/calendar-events';
import type { CalendarEvent, CalendarEventSummary, CalendarEventTime, CalendarEventPage, CalendarImage } from '../contracts/calendar-events';
import type { CalendarEventStorePort } from './calendar-event-ports';
import type { ResourcePorts, CoreChangeEvent } from './project-resource-ports';
import { fromAsset } from './task-notes-store';
import type { AssetRow } from './task-notes-store';

interface EventSummaryRow {
  id: string; project_id: string | null; title: string; time_kind: 'all-day' | 'timed';
  start_date: string | null; end_date: string | null; start_instant: string | null; end_instant: string | null; time_zone: string | null;
  revision: number; created_at: string; updated_at: string;
}
interface EventRow extends EventSummaryRow { markdown: string }
const fromSummary = (row: EventSummaryRow): CalendarEventSummary => calendarEventSummarySchema.parse({
  id: row.id, projectId: row.project_id, title: row.title, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
  time: row.time_kind === 'all-day' ? { kind: 'all-day', startDate: row.start_date, endDate: row.end_date }
    : { kind: 'timed', startInstant: row.start_instant, endInstant: row.end_instant, timeZone: row.time_zone },
});
const timeColumns = (time: CalendarEventTime) => ({ timeKind: time.kind,
  startDate: time.kind === 'all-day' ? time.startDate : null, endDate: time.kind === 'all-day' ? time.endDate : null,
  startInstant: time.kind === 'timed' ? time.startInstant : null, endInstant: time.kind === 'timed' ? time.endInstant : null,
  timeZone: time.kind === 'timed' ? time.timeZone : null });
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const importGuardSchema = importCalendarImageSchema.omit({ selectionId: true });
const stageSchema = importCalendarImageSchema.omit({ imageId: true, selectionId: true }).extend({ candidate: calendarImageSchema });
function requireNextRevision(revision: number): void {
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
}

export class CalendarEventStore implements CalendarEventStorePort {
  constructor(private readonly ports: ResourcePorts) {}

  private images(eventId: string): CalendarImage[] {
    const rows = this.ports.db.prepare(`SELECT a.* FROM assets a JOIN calendar_event_images i ON i.asset_id = a.id
      WHERE i.event_id = ? AND a.state = 'ready' ORDER BY a.created_at, a.id`).all(eventId) as AssetRow[];
    return rows.map((row) => calendarImageSchema.parse(fromAsset(row)));
  }
  private find(id: string, revision?: number): Result<CalendarEvent> {
    const row = this.ports.db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as EventRow | undefined;
    if (!row) return reject({ code: 'CALENDAR_EVENT_NOT_FOUND', eventId: id, writeOutcome: 'not_committed', message: '日程不存在。' });
    if (revision !== undefined && row.revision !== revision) return reject({ code: 'CALENDAR_EVENT_CONFLICT', eventId: id,
      expectedRevision: revision, currentRevision: row.revision, writeOutcome: 'not_committed', message: '日程已发生变化，请重新读取。' });
    return success(calendarEventSchema.parse({ ...fromSummary(row), markdown: row.markdown, images: this.images(id) }));
  }
  get(input: unknown): Result<CalendarEvent> {
    const parsed = validate(getCalendarEventSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value.id));
  }
  create(input: unknown): Result<CalendarEvent> {
    const parsed = validate(createCalendarEventSchema, input); if (!parsed.ok) return parsed;
    const { id, projectId, title, time, markdown } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      if (this.ports.db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(id)) return reject({
        code: 'CALENDAR_EVENT_ALREADY_EXISTS', eventId: id, writeOutcome: 'not_committed', message: '日程 ID 已存在，请读取现有日程。' });
      if (projectId !== null) { const project = this.ports.findProject(projectId); if (!project.ok) return project; }
      const timestamp = this.ports.now(); markWrite();
      this.ports.db.prepare(`INSERT INTO calendar_events (id, project_id, title, markdown, time_kind,
        start_date, end_date, start_instant, end_instant, time_zone, created_at, updated_at)
        VALUES (@id, @projectId, @title, @markdown, @timeKind, @startDate, @endDate, @startInstant, @endInstant,
          @timeZone, @timestamp, @timestamp)`).run({ id, projectId, title, markdown, ...timeColumns(time), timestamp });
      events.push({ type: 'calendar-event.changed', eventId: id, projectId, revision: 1, reason: 'created' });
      return this.find(id);
    });
  }
  list(input: unknown = {}): Result<CalendarEventPage> {
    const parsed = validate(listCalendarEventsSchema, input); if (!parsed.ok) return parsed;
    const { project, includeArchived, cursor, limit } = parsed.value;
    return this.ports.read(() => {
      if (project.kind === 'project') {
        const found = this.ports.findProject(project.projectId); if (!found.ok) return found;
      }
      const conditions: string[] = [];
      if (project.kind === 'project') conditions.push('e.project_id = @projectId');
      if (project.kind === 'unassigned') conditions.push('e.project_id IS NULL');
      if (!includeArchived) conditions.push('(e.project_id IS NULL OR p.archived_at IS NULL)');
      if (cursor) conditions.push('(e.updated_at, e.id) < (@cursorTime, @cursorId)');
      const rows = this.ports.db.prepare(`SELECT e.id, e.project_id, e.title, e.time_kind, e.start_date, e.end_date,
        e.start_instant, e.end_instant, e.time_zone, e.revision, e.created_at, e.updated_at
        FROM calendar_events e LEFT JOIN projects p ON p.id = e.project_id
        ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY e.updated_at DESC, e.id DESC LIMIT @limit`).all({ projectId: project.kind === 'project' ? project.projectId : null,
          cursorTime: cursor?.updatedAt ?? null, cursorId: cursor?.id ?? null, limit: limit + 1 }) as EventSummaryRow[];
      const items = rows.slice(0, limit).map(fromSummary), last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last
        ? { project, includeArchived, updatedAt: last.updatedAt, id: last.id } : null });
    });
  }
  private touch(event: CalendarEvent, events: CoreChangeEvent[], reason: 'updated' | 'image'): void {
    requireNextRevision(event.revision);
    const saved = this.ports.db.prepare('UPDATE calendar_events SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
      .run(this.ports.now(), event.id, event.revision);
    if (saved.changes !== 1) throw new Error('Calendar event revision guard failed.');
    events.push({ type: 'calendar-event.changed', eventId: event.id, projectId: event.projectId, revision: event.revision + 1, reason });
  }
  private missingImage<T>(eventId: string, imageId: string): Result<T> {
    return reject({ code: 'CALENDAR_IMAGE_NOT_FOUND', eventId, imageId, writeOutcome: 'not_committed', message: '此日程没有该图片。' });
  }
  private removeImages(eventId: string, ids: string[]): void {
    for (const imageId of ids) {
      this.ports.db.prepare('DELETE FROM calendar_event_images WHERE event_id = ? AND asset_id = ?').run(eventId, imageId);
      this.ports.db.prepare("UPDATE assets SET state = 'deleting' WHERE id = ?").run(imageId);
    }
  }
  update(input: unknown): Result<CalendarEvent> {
    const parsed = validate(updateCalendarEventSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision, changes } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.find(id, expectedRevision); if (!current.ok) return current;
      const removeIds = changes.removeImageIds ?? [];
      for (const imageId of removeIds) if (!current.value.images.some((image) => image.id === imageId)) return this.missingImage(id, imageId);
      const title = changes.title ?? current.value.title, markdown = changes.markdown ?? current.value.markdown;
      const time = changes.time ?? current.value.time;
      const projectId = changes.projectId === undefined ? current.value.projectId : changes.projectId;
      if (projectId !== null && projectId !== current.value.projectId) {
        const project = this.ports.findProject(projectId); if (!project.ok) return project;
      }
      if (title === current.value.title && markdown === current.value.markdown && projectId === current.value.projectId
        && JSON.stringify(time) === JSON.stringify(current.value.time) && !removeIds.length) return current;
      markWrite();
      this.ports.db.prepare(`UPDATE calendar_events SET title = @title, project_id = @projectId, markdown = @markdown,
        time_kind = @timeKind, start_date = @startDate, end_date = @endDate, start_instant = @startInstant,
        end_instant = @endInstant, time_zone = @timeZone WHERE id = @id`)
        .run({ id, title, projectId, markdown, ...timeColumns(time) });
      this.removeImages(id, removeIds);
      this.touch({ ...current.value, projectId }, events, 'updated');
      return this.find(id);
    });
  }
  delete(input: unknown): Result<{ id: string; projectId: string | null }> {
    const parsed = validate(deleteCalendarEventSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.find(id, expectedRevision); if (!current.ok) return current;
      requireNextRevision(expectedRevision); markWrite();
      this.removeImages(id, current.value.images.map((image) => image.id));
      const deleted = this.ports.db.prepare('DELETE FROM calendar_events WHERE id = ? AND revision = ?').run(id, expectedRevision);
      if (deleted.changes !== 1) throw new Error('Calendar event deletion revision guard failed.');
      events.push({ type: 'calendar-event.changed', eventId: id, projectId: current.value.projectId, revision: expectedRevision + 1, reason: 'deleted' });
      return success({ id, projectId: current.value.projectId });
    });
  }
  private checkImportInside(eventId: string, revision: number, imageId: string, allowStaged = false): Result<CalendarEvent> {
    const current = this.find(eventId, revision); if (!current.ok) return current;
    const existing = this.ports.db.prepare('SELECT state FROM assets WHERE id = ?').get(imageId) as { state: string } | undefined;
    if (existing && !(allowStaged && existing.state === 'staging')) return reject({ code: 'CALENDAR_IMAGE_ALREADY_EXISTS',
      eventId, imageId, writeOutcome: 'not_committed', message: '图片 ID 已存在，请重新读取日程确认结果。' });
    if (current.value.images.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'CALENDAR_IMAGE_LIMIT', eventId,
      writeOutcome: 'not_committed', message: '每个日程最多 50 张图片。' });
    return current;
  }
  checkImport(eventId: string, revision: number, imageId: string): Result<CalendarEvent> {
    const parsed = validate(importGuardSchema, { eventId, expectedRevision: revision, imageId }); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.checkImportInside(parsed.value.eventId, parsed.value.expectedRevision, parsed.value.imageId));
  }
  stage(eventId: string, revision: number, candidate: CalendarImage): Result<CalendarImage> {
    const parsed = validate(stageSchema, { eventId, expectedRevision: revision, candidate }); if (!parsed.ok) return parsed;
    const value = parsed.value, asset = value.candidate;
    return this.ports.transaction((markWrite) => {
      const checked = this.checkImportInside(value.eventId, value.expectedRevision, asset.id); if (!checked.ok) return checked;
      markWrite();
      this.ports.db.prepare(`INSERT INTO assets (id, original_name, byte_length, media_type, sha256, created_at, state)
        VALUES (?, ?, ?, ?, ?, ?, 'staging')`).run(asset.id, asset.originalName, asset.byteLength, asset.mediaType, asset.sha256, asset.createdAt);
      return success(asset);
    });
  }
  publish(eventId: string, revision: number, imageId: string): Result<CalendarEvent> {
    const parsed = validate(importGuardSchema, { eventId, expectedRevision: revision, imageId }); if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const checked = this.checkImportInside(value.eventId, value.expectedRevision, value.imageId, true); if (!checked.ok) return checked;
      markWrite();
      if (this.ports.db.prepare("UPDATE assets SET state = 'ready' WHERE id = ? AND state = 'staging'").run(value.imageId).changes !== 1)
        throw new Error('Missing staged calendar image.');
      this.ports.db.prepare('INSERT INTO calendar_event_images (event_id, asset_id) VALUES (?, ?)').run(value.eventId, value.imageId);
      this.touch(checked.value, events, 'image');
      return this.find(value.eventId);
    });
  }
  resolve(input: unknown): Result<CalendarImage> {
    const parsed = validate(calendarImageLookupSchema, input); if (!parsed.ok) return parsed;
    const { eventId, imageId } = parsed.value;
    return this.ports.read(() => {
      if (!this.ports.db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(eventId)) return reject({
        code: 'CALENDAR_EVENT_NOT_FOUND', eventId, writeOutcome: 'not_committed', message: '日程不存在。' });
      const row = this.ports.db.prepare(`SELECT a.* FROM assets a JOIN calendar_event_images i ON i.asset_id = a.id
        WHERE i.event_id = ? AND i.asset_id = ? AND a.state = 'ready'`).get(eventId, imageId) as AssetRow | undefined;
      return row ? success(calendarImageSchema.parse(fromAsset(row))) : this.missingImage(eventId, imageId);
    });
  }
}
