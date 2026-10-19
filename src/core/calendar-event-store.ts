import { isDeepStrictEqual } from 'node:util';
import { Temporal } from '@js-temporal/polyfill';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import { calendarEventSchema, calendarEventSummarySchema, calendarImageSchema, calendarImageLookupSchema,
  createCalendarEventSchema, getCalendarEventSchema, updateCalendarEventSchema, deleteCalendarEventSchema,
  listCalendarEventsSchema, importCalendarImageSchema } from '../contracts/calendar-events';
import type { CalendarEvent, CalendarEventSummary, CalendarEventTime, CalendarEventPage, CalendarImage } from '../contracts/calendar-events';
import type { CalendarOccurrenceRef, CalendarRecurrenceTarget } from '../contracts/calendar-event-recurrence';
import type { UpdateCalendarEventChanges } from '../contracts/calendar-events';
import type { HolidayRepository } from './holiday-data';
import { currentTimeZone } from './task-recurrence';
import { calendarSeriesStateSchema, calendarRecurrenceHolidayYears, calendarAggregateProjectIds,
  createCalendarAggregate, readCalendarAggregate, readCalendarTarget, updateCalendarAggregate,
  deleteCalendarAggregate, importCalendarAggregateImage } from './calendar-event-recurrence';
import type { CalendarAggregate, CalendarRecurrenceContext } from './calendar-event-recurrence';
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
  constructor(private readonly ports: ResourcePorts,
    private readonly options: { timeZone?: () => string; holidays?: HolidayRepository } = {}) {}

  private context(aggregate: CalendarAggregate, occurrence?: CalendarOccurrenceRef,
    changes?: UpdateCalendarEventChanges): Result<CalendarRecurrenceContext> {
    const timeZone = (this.options.timeZone ?? currentTimeZone)();
    const dateOf = (time: CalendarEventTime) => time.kind === 'all-day' ? time.startDate
      : Temporal.Instant.from(time.startInstant).toZonedDateTimeISO(timeZone).toPlainDate().toString();
    const dates = [dateOf(aggregate.root.time), ...(occurrence ? [occurrence.originalDate] : []),
      ...(changes?.time ? [dateOf(changes.time)] : []),
      ...(aggregate.state?.segments.flatMap((segment) => [segment.anchorDate, segment.fromDate]) ?? []),
      ...(aggregate.state?.exceptions.flatMap((item) => [item.origin.originalDate, ...(item.binding ? [item.binding.originalDate] : [])]) ?? [])].sort();
    const start = dates[0]!, end = dates.at(-1)!;
    const years = new Set(calendarRecurrenceHolidayYears(aggregate.state, start, end));
    // New workday seeds and exception rebinding may depend on years outside the old segments.
    const prospectiveRules = changes?.recurrenceRule !== undefined ? [changes.recurrenceRule]
      : changes?.time ? aggregate.state?.segments.map((segment) => segment.rule) ?? [] : [];
    for (const prospectiveRule of prospectiveRules) if (prospectiveRule?.schedule.unit === 'workday') {
      const prospective = createCalendarAggregate({ ...aggregate.root, time: changes?.time ?? aggregate.root.time },
        prospectiveRule, { timeZone, holidays: [] });
      if (!prospective.ok) return prospective;
      for (const year of calendarRecurrenceHolidayYears(prospective.value.state, start, end)) years.add(year);
    }
    const records = this.options.holidays?.readYears([...years].sort((a, b) => a - b)) ?? success([]);
    return records.ok ? success({ timeZone, holidays: records.value }) : records;
  }

  private aggregate(id: string, revision?: number): Result<CalendarAggregate> {
    const row = this.ports.db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as EventRow | undefined;
    if (!row) return reject({ code: 'CALENDAR_EVENT_NOT_FOUND', eventId: id, writeOutcome: 'not_committed', message: '日程不存在。' });
    if (revision !== undefined && row.revision !== revision) return reject({ code: 'CALENDAR_EVENT_CONFLICT', eventId: id,
      expectedRevision: revision, currentRevision: row.revision, writeOutcome: 'not_committed', message: '日程已发生变化，请重新读取。' });
    const saved = this.ports.db.prepare('SELECT state_json FROM calendar_event_recurrences WHERE event_id = ?').get(id) as { state_json: string } | undefined;
    const state = saved ? calendarSeriesStateSchema.parse(JSON.parse(saved.state_json)) : null;
    const images = this.images(id), rootIds = state?.segments[0]?.template.imageIds ?? [];
    const root = calendarEventSchema.parse({ ...fromSummary(row), markdown: row.markdown,
      images: state ? rootIds.map((imageId) => {
        const image = images.find((item) => item.id === imageId);
        if (!image) throw new Error('Missing calendar image reference.');
        return image;
      }) : images });
    return success({ root, state, images });
  }

  series(): Result<CalendarAggregate[]> {
    return this.ports.read(() => {
      const rows = this.ports.db.prepare('SELECT event_id FROM calendar_event_recurrences ORDER BY event_id').all() as { event_id: string }[];
      const items: CalendarAggregate[] = [];
      for (const row of rows) {
        const aggregate = this.aggregate(row.event_id); if (!aggregate.ok) return aggregate;
        const context = this.context(aggregate.value); if (!context.ok) return context;
        const root = readCalendarAggregate(aggregate.value, undefined, context.value); if (!root.ok) return root;
        items.push({ ...aggregate.value, root: root.value });
      }
      return success(items);
    });
  }

  private saveState(aggregate: CalendarAggregate): void {
    const id = aggregate.root.id;
    this.ports.db.prepare('DELETE FROM calendar_event_recurrence_projects WHERE event_id = ?').run(id);
    if (aggregate.state) {
      this.ports.db.prepare(`INSERT INTO calendar_event_recurrences(event_id, state_json) VALUES(?, ?)
        ON CONFLICT(event_id) DO UPDATE SET state_json = excluded.state_json`).run(id, JSON.stringify(aggregate.state));
      const insert = this.ports.db.prepare('INSERT INTO calendar_event_recurrence_projects(event_id, project_id) VALUES(?, ?)');
      for (const projectId of calendarAggregateProjectIds(aggregate)) insert.run(id, projectId);
    } else this.ports.db.prepare('DELETE FROM calendar_event_recurrences WHERE event_id = ?').run(id);
  }

  private validateProjects(aggregate: CalendarAggregate): Result<void> {
    for (const projectId of calendarAggregateProjectIds(aggregate)) {
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
    }
    return success(undefined);
  }

  private saveTransition(before: CalendarAggregate, after: CalendarAggregate, events: CoreChangeEvent[], reason: 'updated' | 'image'): Result<CalendarEvent> {
    const { id, title, projectId, markdown, time } = after.root;
    this.ports.db.prepare(`UPDATE calendar_events SET title = @title, project_id = @projectId, markdown = @markdown,
      time_kind = @timeKind, start_date = @startDate, end_date = @endDate, start_instant = @startInstant,
      end_instant = @endInstant, time_zone = @timeZone WHERE id = @id`).run({ id, title, projectId, markdown, ...timeColumns(time) });
    this.saveState(after);
    this.removeImages(id, before.images.filter((image) => !after.images.some((retained) => retained.id === image.id)).map((image) => image.id));
    this.touch({ ...before.root, projectId }, events, reason);
    return this.find(id);
  }

  private images(eventId: string): CalendarImage[] {
    const rows = this.ports.db.prepare(`SELECT a.* FROM assets a JOIN calendar_event_images i ON i.asset_id = a.id
      WHERE i.event_id = ? AND a.state = 'ready' ORDER BY a.created_at, a.id`).all(eventId) as AssetRow[];
    return rows.map((row) => calendarImageSchema.parse(fromAsset(row)));
  }
  private find(id: string, revision?: number, occurrence?: CalendarOccurrenceRef): Result<CalendarEvent> {
    const aggregate = this.aggregate(id, revision); if (!aggregate.ok) return aggregate;
    const context = this.context(aggregate.value, occurrence); if (!context.ok) return context;
    return readCalendarAggregate(aggregate.value, occurrence, context.value);
  }
  get(input: unknown): Result<CalendarEvent> {
    const parsed = validate(getCalendarEventSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value.id, undefined, parsed.value.occurrence));
  }
  create(input: unknown): Result<CalendarEvent> {
    const parsed = validate(createCalendarEventSchema, input); if (!parsed.ok) return parsed;
    const { id, projectId, title, time, markdown } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      if (this.ports.db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(id)) return reject({
        code: 'CALENDAR_EVENT_ALREADY_EXISTS', eventId: id, writeOutcome: 'not_committed', message: '日程 ID 已存在，请读取现有日程。' });
      if (projectId !== null) { const project = this.ports.findProject(projectId); if (!project.ok) return project; }
      const timestamp = this.ports.now();
      const root = calendarEventSchema.parse({ id, projectId, title, time, markdown, images: [], revision: 1, createdAt: timestamp, updatedAt: timestamp });
      const context = this.context({ root, state: null, images: [] }, undefined, { recurrenceRule: parsed.value.recurrenceRule });
      if (!context.ok) return context;
      const aggregate = createCalendarAggregate(root, parsed.value.recurrenceRule, context.value); if (!aggregate.ok) return aggregate;
      markWrite();
      this.ports.db.prepare(`INSERT INTO calendar_events (id, project_id, title, markdown, time_kind,
        start_date, end_date, start_instant, end_instant, time_zone, created_at, updated_at)
        VALUES (@id, @projectId, @title, @markdown, @timeKind, @startDate, @endDate, @startInstant, @endInstant,
          @timeZone, @timestamp, @timestamp)`).run({ id, projectId, title, markdown, ...timeColumns(time), timestamp });
      this.saveState(aggregate.value);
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
      const items: CalendarEventSummary[] = [];
      for (const row of rows.slice(0, limit)) {
        const event = this.find(row.id); if (!event.ok) return event;
        const { markdown: _markdown, images: _images, ...summary } = event.value; items.push(summary);
      }
      const last = items.at(-1);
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
    const { id, expectedRevision, changes, target } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.aggregate(id, expectedRevision); if (!current.ok) return current;
      const context = this.context(current.value, target?.scope === 'all' ? undefined : target?.occurrence, changes); if (!context.ok) return context;
      const root = readCalendarAggregate(current.value, undefined, context.value); if (!root.ok) return root;
      current.value.root = root.value;
      const changed = updateCalendarAggregate(current.value, target, changes, context.value); if (!changed.ok) return changed;
      const projects = this.validateProjects(changed.value); if (!projects.ok) return projects;
      if (isDeepStrictEqual(current.value, changed.value)) return success(root.value);
      markWrite();
      return this.saveTransition(current.value, changed.value, events, 'updated');
    });
  }
  delete(input: unknown): Result<{ id: string; projectId: string | null }> {
    const parsed = validate(deleteCalendarEventSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision, target } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.aggregate(id, expectedRevision); if (!current.ok) return current;
      const context = this.context(current.value, target?.scope === 'all' ? undefined : target?.occurrence); if (!context.ok) return context;
      const changed = deleteCalendarAggregate(current.value, target, context.value); if (!changed.ok) return changed;
      requireNextRevision(expectedRevision); markWrite();
      if (changed.value) {
        const saved = this.saveTransition(current.value, changed.value, events, 'updated'); if (!saved.ok) return saved;
      } else {
        this.removeImages(id, current.value.images.map((image) => image.id));
        const deleted = this.ports.db.prepare('DELETE FROM calendar_events WHERE id = ? AND revision = ?').run(id, expectedRevision);
        if (deleted.changes !== 1) throw new Error('Calendar event deletion revision guard failed.');
        events.push({ type: 'calendar-event.changed', eventId: id, projectId: current.value.root.projectId,
          revision: expectedRevision + 1, reason: target && target.scope !== 'all' ? 'updated' : 'deleted' });
      }
      return success({ id, projectId: current.value.root.projectId });
    });
  }
  private checkImportInside(eventId: string, revision: number, imageId: string, target?: CalendarRecurrenceTarget,
    allowStaged = false): Result<CalendarEvent> {
    const current = this.aggregate(eventId, revision); if (!current.ok) return current;
    const context = this.context(current.value, target?.scope === 'all' ? undefined : target?.occurrence); if (!context.ok) return context;
    const selected = readCalendarTarget(current.value, target, context.value); if (!selected.ok) return selected;
    const existing = this.ports.db.prepare('SELECT state FROM assets WHERE id = ?').get(imageId) as { state: string } | undefined;
    if (existing && !(allowStaged && existing.state === 'staging')) return reject({ code: 'CALENDAR_IMAGE_ALREADY_EXISTS',
      eventId, imageId, writeOutcome: 'not_committed', message: '图片 ID 已存在，请重新读取日程确认结果。' });
    if (current.value.images.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'CALENDAR_IMAGE_LIMIT', eventId,
      writeOutcome: 'not_committed', message: '每个日程最多 50 张图片。' });
    return readCalendarAggregate(current.value, undefined, context.value);
  }
  checkImport(eventId: string, revision: number, imageId: string, target?: CalendarRecurrenceTarget): Result<CalendarEvent> {
    const parsed = validate(importGuardSchema, { eventId, expectedRevision: revision, imageId, target }); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.checkImportInside(parsed.value.eventId, parsed.value.expectedRevision, parsed.value.imageId, parsed.value.target));
  }
  stage(eventId: string, revision: number, candidate: CalendarImage, target?: CalendarRecurrenceTarget): Result<CalendarImage> {
    const parsed = validate(stageSchema, { eventId, expectedRevision: revision, candidate, target }); if (!parsed.ok) return parsed;
    const value = parsed.value, asset = value.candidate;
    return this.ports.transaction((markWrite) => {
      const checked = this.checkImportInside(value.eventId, value.expectedRevision, asset.id, value.target); if (!checked.ok) return checked;
      markWrite();
      this.ports.db.prepare(`INSERT INTO assets (id, original_name, byte_length, media_type, sha256, created_at, state)
        VALUES (?, ?, ?, ?, ?, ?, 'staging')`).run(asset.id, asset.originalName, asset.byteLength, asset.mediaType, asset.sha256, asset.createdAt);
      return success(asset);
    });
  }
  publish(eventId: string, revision: number, imageId: string, target?: CalendarRecurrenceTarget): Result<CalendarEvent> {
    const parsed = validate(importGuardSchema, { eventId, expectedRevision: revision, imageId, target }); if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const checked = this.checkImportInside(value.eventId, value.expectedRevision, value.imageId, value.target, true); if (!checked.ok) return checked;
      const current = this.aggregate(value.eventId, value.expectedRevision); if (!current.ok) return current;
      const context = this.context(current.value, value.target?.scope === 'all' ? undefined : value.target?.occurrence); if (!context.ok) return context;
      const row = this.ports.db.prepare("SELECT * FROM assets WHERE id = ? AND state = 'staging'").get(value.imageId) as AssetRow | undefined;
      if (!row) throw new Error('Missing staged calendar image.');
      const changed = importCalendarAggregateImage(current.value, value.target, calendarImageSchema.parse(fromAsset(row)), context.value);
      if (!changed.ok) return changed;
      markWrite();
      if (this.ports.db.prepare("UPDATE assets SET state = 'ready' WHERE id = ? AND state = 'staging'").run(value.imageId).changes !== 1)
        throw new Error('Missing staged calendar image.');
      this.ports.db.prepare('INSERT INTO calendar_event_images (event_id, asset_id) VALUES (?, ?)').run(value.eventId, value.imageId);
      return this.saveTransition(current.value, changed.value, events, 'image');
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
