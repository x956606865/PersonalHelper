import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { calendarEventSchema, calendarEventTimeSchema } from '../contracts/calendar-events';
import type { CalendarEvent, CalendarImage, UpdateCalendarEventChanges } from '../contracts/calendar-events';
import { calendarOccurrenceRefSchema, calendarOccurrenceKey, calendarRecurrenceRuleSchema } from '../contracts/calendar-event-recurrence';
import type { CalendarOccurrenceRef, CalendarRecurrenceCoverage, CalendarRecurrenceRule, CalendarRecurrenceTarget } from '../contracts/calendar-event-recurrence';
import { civilDateSchema, instantSchema, timeZoneSchema } from '../contracts/task-dates';
import { markdownSchema, NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import { organizationNameSchema } from '../contracts/organization';
import { success, taskIdSchema, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { HolidayYearRecord } from './holiday-data';
import { createHolidayClassifier } from './holiday-projection';
import { calendarSlots, searchDate, supportedDate } from './calendar-event-recurrence-dates';

const imageIds = z.array(taskIdSchema).max(NOTE_MAX_ATTACHMENTS).refine((ids) => new Set(ids).size === ids.length);
const contentSchema = z.strictObject({ title: organizationNameSchema, projectId: taskIdSchema.nullable(),
  markdown: markdownSchema, time: calendarEventTimeSchema, imageIds });
type Content = z.infer<typeof contentSchema>;
const patchSchema = contentSchema.partial();
type Patch = z.infer<typeof patchSchema>;
const localTime = z.string().refine((value) => {
  try { return Temporal.PlainTime.from(value).toString({ fractionalSecondDigits: 3 }) === value; } catch { return false; }
});
const segmentSchema = z.strictObject({ id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  fromDate: civilDateSchema, untilDate: civilDateSchema.nullable(), anchorDate: civilDateSchema,
  anchorTime: localTime.nullable(), duration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  template: contentSchema, rule: calendarRecurrenceRuleSchema.nullable(),
}).refine((segment) => segment.fromDate >= segment.anchorDate && (segment.untilDate === null || segment.untilDate > segment.fromDate)
  && (segment.template.time.kind === 'all-day' ? segment.anchorTime === null : segment.anchorTime !== null && segment.duration > 0));
export type CalendarRecurrenceSegment = z.infer<typeof segmentSchema>;
const exceptionSchema = z.discriminatedUnion('canceled', [
  z.strictObject({ origin: calendarOccurrenceRefSchema, binding: calendarOccurrenceRefSchema.nullable(), canceled: z.literal(true) }),
  z.strictObject({ origin: calendarOccurrenceRefSchema, binding: calendarOccurrenceRefSchema.nullable(), canceled: z.literal(false),
    patch: patchSchema, snapshot: contentSchema }),
]);
type Exception = z.infer<typeof exceptionSchema>;
export const calendarSeriesStateSchema = z.strictObject({ version: z.literal(1),
  nextSegmentId: z.number().int().min(2).max(Number.MAX_SAFE_INTEGER), segments: z.array(segmentSchema), exceptions: z.array(exceptionSchema),
}).refine((state) => {
  const ids = state.segments.map((segment) => segment.id), origins = state.exceptions.map((item) => calendarOccurrenceKey(item.origin));
  const bindings = state.exceptions.flatMap((item) => item.binding ? [calendarOccurrenceKey(item.binding)] : []);
  return new Set(ids).size === ids.length && ids.every((id) => id < state.nextSegmentId)
    && state.exceptions.every((item) => item.origin.segmentId < state.nextSegmentId
      && (item.binding === null || ids.includes(item.binding.segmentId)))
    && new Set(origins).size === origins.length && new Set(bindings).size === bindings.length;
}, '系列段和例外身份必须唯一且可解析。');
export type CalendarSeriesState = z.infer<typeof calendarSeriesStateSchema>;
export interface CalendarAggregate { root: CalendarEvent; state: CalendarSeriesState | null; images: CalendarImage[] }
export interface CalendarRecurrenceContext { timeZone: string; holidays: readonly HolidayYearRecord[] }
export interface CalendarExpansionRange { startDate: string; endDate: string; timeZone: string }
export interface CalendarExpansion { events: CalendarEvent[]; coverage: CalendarRecurrenceCoverage }
const complete = (): CalendarRecurrenceCoverage => ({ missingYears: [], dateRangeExceeded: false });
const invalid = (field: string, message: string): Result<never> => ({ ok: false, error: {
  code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }],
} });
const error = (eventId: string, code: 'CALENDAR_OCCURRENCE_NOT_FOUND' | 'CALENDAR_RECURRENCE_SCOPE' | 'CALENDAR_RECURRENCE_DATE_RANGE'): Result<never> => ({
  ok: false, error: { code, eventId, writeOutcome: 'not_committed', message: code === 'CALENDAR_OCCURRENCE_NOT_FOUND'
    ? '此实例已不在当前排期中，请重新查询。' : code === 'CALENDAR_RECURRENCE_SCOPE'
      ? '请为系列选择有效的修改范围；独立例外没有后续序列。' : '日程超出支持日期范围（0001—9999）。' },
});
const coverageError = (eventId: string, missingYears: number[]): Result<never> => ({ ok: false, error: {
  code: 'CALENDAR_RECURRENCE_COVERAGE', eventId, missingYears, writeOutcome: 'not_committed', message: '缺少确定此实例所需的节假日年度，请先刷新数据。',
} });
const sameRef = (a: CalendarOccurrenceRef | null, b: CalendarOccurrenceRef) => a !== null && calendarOccurrenceKey(a) === calendarOccurrenceKey(b);
const content = (event: CalendarEvent): Content => ({ title: event.title, projectId: event.projectId, markdown: event.markdown,
  time: structuredClone(event.time), imageIds: event.images.map((image) => image.id) });
const cleanPatch = (changes: UpdateCalendarEventChanges): Patch => Object.fromEntries(Object.entries(changes)
  .filter(([key, value]) => value !== undefined && key !== 'recurrenceRule' && key !== 'removeImageIds'));

function makeSegment(id: number, template: Content, rule: CalendarRecurrenceRule | null, context: CalendarRecurrenceContext): CalendarRecurrenceSegment {
  const time = template.time;
  const local = time.kind === 'timed' ? Temporal.Instant.from(time.startInstant).toZonedDateTimeISO(context.timeZone) : null;
  const anchorDate = local ? supportedDate(local.toPlainDate()) : (time as Extract<typeof time, { kind: 'all-day' }>).startDate;
  return { id, fromDate: anchorDate, untilDate: null, anchorDate,
    anchorTime: local?.toPlainTime().toString({ fractionalSecondDigits: 3 }) ?? null,
    duration: time.kind === 'timed' ? Temporal.Instant.from(time.endInstant).epochMilliseconds - Temporal.Instant.from(time.startInstant).epochMilliseconds
      : Temporal.PlainDate.from(time.startDate).until(time.endDate).days, template: structuredClone(template), rule: structuredClone(rule) };
}
function segmentSlot(segment: CalendarRecurrenceSegment, date: string, context: CalendarRecurrenceContext) {
  if (date < segment.fromDate || (segment.untilDate !== null && date >= segment.untilDate)) return { slots: [], missingYears: [] };
  return calendarSlots(segment.anchorDate, segment.rule, date, date, createHolidayClassifier(context.holidays));
}
function materialize(segment: CalendarRecurrenceSegment, date: string, zone: string): Content {
  if (date === segment.anchorDate) return structuredClone(segment.template);
  const day = Temporal.PlainDate.from(date);
  const time = segment.template.time.kind === 'all-day' ? { kind: 'all-day' as const, startDate: date,
    endDate: supportedDate(day.add({ days: segment.duration })) } : (() => {
    const start = day.toPlainDateTime(segment.anchorTime!).toZonedDateTime(zone, { disambiguation: 'compatible' }).toInstant();
    return { kind: 'timed' as const, startInstant: instantSchema.parse(start.toString({ fractionalSecondDigits: 3 })),
      endInstant: instantSchema.parse(start.add({ milliseconds: segment.duration }).toString({ fractionalSecondDigits: 3 })), timeZone: zone };
  })();
  return { ...structuredClone(segment.template), time };
}
function toEvent(aggregate: CalendarAggregate, value: Content, occurrence: CalendarOccurrenceRef | null,
  rule: CalendarRecurrenceRule | null, detached: boolean, coverage = complete()): CalendarEvent {
  const pool = new Map(aggregate.images.map((image) => [image.id, image]));
  const images = value.imageIds.map((id) => {
    const image = pool.get(id); if (!image) throw new Error(`Missing calendar image reference ${id}.`); return structuredClone(image);
  });
  const { imageIds: _ids, ...fields } = value;
  return { ...aggregate.root, ...fields, images, recurrence: aggregate.state ? { rule, occurrence, detached, coverage } : null };
}
function resolveException(aggregate: CalendarAggregate, exception: Extract<Exception, { canceled: false }>, context: CalendarRecurrenceContext): CalendarEvent {
  const segment = aggregate.state!.segments.find((item) => item.id === exception.binding?.segmentId);
  const resolved = segment && exception.binding ? segmentSlot(segment, exception.binding.originalDate, context) : null;
  const active = !!resolved?.slots.length;
  const value = active ? { ...materialize(segment!, exception.binding!.originalDate, context.timeZone), ...exception.patch }
    : exception.snapshot;
  return toEvent(aggregate, value, exception.origin, active ? segment!.rule : null, !active,
    { missingYears: resolved?.missingYears ?? [], dateRangeExceeded: false });
}

/** Root metadata is canonical; detail reads of a moved exception always use its immutable original reference. */
export function readCalendarAggregate(aggregate: CalendarAggregate, occurrence: CalendarOccurrenceRef | undefined,
  context: CalendarRecurrenceContext): Result<CalendarEvent> {
  try {
    if (!occurrence) {
      const segment = aggregate.state?.segments[0];
      const coverage = segment ? { missingYears: segmentSlot(segment, segment.fromDate, context).missingYears, dateRangeExceeded: false } : complete();
      return success({ ...structuredClone(aggregate.root), recurrence: aggregate.state
        ? { rule: segment?.rule ?? null, occurrence: null, detached: false, coverage } : null });
    }
    const state = aggregate.state;
    if (!state) return error(aggregate.root.id, 'CALENDAR_OCCURRENCE_NOT_FOUND');
    const exception = state.exceptions.find((item) => sameRef(item.origin, occurrence));
    if (exception) return exception.canceled ? error(aggregate.root.id, 'CALENDAR_OCCURRENCE_NOT_FOUND')
      : success(resolveException(aggregate, exception, context));
    // A rebound location is not a second public identity for the same exception.
    if (state.exceptions.some((item) => sameRef(item.binding, occurrence))) return error(aggregate.root.id, 'CALENDAR_OCCURRENCE_NOT_FOUND');
    const segment = state.segments.find((item) => item.id === occurrence.segmentId);
    if (!segment) return error(aggregate.root.id, 'CALENDAR_OCCURRENCE_NOT_FOUND');
    const slot = segmentSlot(segment, occurrence.originalDate, context);
    if (!slot.slots.length) return slot.missingYears.length ? coverageError(aggregate.root.id, slot.missingYears)
      : error(aggregate.root.id, 'CALENDAR_OCCURRENCE_NOT_FOUND');
    return success(toEvent(aggregate, materialize(segment, occurrence.originalDate, context.timeZone), occurrence, segment.rule, false));
  } catch { return error(aggregate.root.id, 'CALENDAR_RECURRENCE_DATE_RANGE'); }
}

function overlaps(value: Content, range: CalendarExpansionRange): boolean {
  if (value.time.kind === 'all-day') return value.time.startDate <= range.endDate && value.time.endDate >= range.startDate;
  // Exact disjoint civil-day overlap is applied by schedule-projection; this enclosing bound is only a candidate filter.
  const start = Temporal.PlainDate.from(range.startDate).toZonedDateTime('UTC').toInstant().subtract({ hours: 24 });
  const end = Temporal.PlainDate.from(range.endDate).add({ days: 1 }).toZonedDateTime('UTC').toInstant().add({ hours: 24 });
  return Temporal.Instant.compare(Temporal.Instant.from(value.time.startInstant), end) < 0
    && Temporal.Instant.compare(Temporal.Instant.from(value.time.endInstant), start) > 0;
}
export function expandCalendarAggregate(aggregate: CalendarAggregate, range: CalendarExpansionRange,
  context: CalendarRecurrenceContext): CalendarExpansion {
  const coverage = complete(), events: CalendarEvent[] = [], missing = new Set<number>();
  if (!aggregate.state) return { events: overlaps(content(aggregate.root), range) ? [structuredClone(aggregate.root)] : [], coverage };
  const state = aggregate.state, emitted = new Set<string>();
  const bindings = new Map(state.exceptions.flatMap((item) => item.binding ? [[calendarOccurrenceKey(item.binding), item] as const] : []));
  const add = (event: CalendarEvent) => {
    const key = calendarOccurrenceKey(event.recurrence!.occurrence!);
    if (!emitted.has(key) && overlaps(content(event), range)) { events.push(event); emitted.add(key); }
  };
  const classify = createHolidayClassifier(context.holidays);
  for (const segment of state.segments) {
    try {
      // A generated local time can move by a full day across a gap. Both display and recurrence offsets are <24h.
      const pad = segment.template.time.kind === 'timed' ? 3 : 0;
      const span = segment.template.time.kind === 'timed' ? Math.ceil(segment.duration / 86_400_000) : segment.duration;
      const from = searchDate(Temporal.PlainDate.from(range.startDate).subtract({ days: span + pad }));
      const until = searchDate(Temporal.PlainDate.from(range.endDate).add({ days: pad }));
      const start = from > segment.fromDate ? from : segment.fromDate;
      const end = segment.untilDate && segment.untilDate <= until
        ? searchDate(Temporal.PlainDate.from(segment.untilDate).subtract({ days: 1 })) : until;
      const slots = calendarSlots(segment.anchorDate, segment.rule, start, end, classify);
      slots.missingYears.forEach((year) => missing.add(year));
      // Saved seed instants remain fixed when the Mac changes zone, so inspect them independently of nominal dates.
      const seed = segmentSlot(segment, segment.anchorDate, context);
      if (seed.slots.length && !slots.slots.some((slot) => slot.date === segment.anchorDate)) slots.slots.push(seed.slots[0]!);
      for (const slot of slots.slots) {
        const ref = { segmentId: segment.id, originalDate: slot.date };
        if (bindings.has(calendarOccurrenceKey(ref))) continue;
        try { add(toEvent(aggregate, materialize(segment, slot.date, context.timeZone), ref, segment.rule, false)); }
        catch { coverage.dateRangeExceeded = true; }
      }
    } catch { coverage.dateRangeExceeded = true; }
  }
  for (const exception of state.exceptions) if (!exception.canceled) {
    try {
      const event = resolveException(aggregate, exception, context);
      event.recurrence!.coverage.missingYears.forEach((year) => missing.add(year));
      add(event);
    } catch { coverage.dateRangeExceeded = true; }
  }
  coverage.missingYears = [...missing].sort((a, b) => a - b);
  events.sort((a, b) => {
    const ar = a.recurrence!.occurrence!, br = b.recurrence!.occurrence!;
    return ar.originalDate.localeCompare(br.originalDate) || ar.segmentId - br.segmentId;
  });
  return { events, coverage };
}

/** Load only cached years; workday phase/count may depend on years before the visible window. */
export function calendarRecurrenceHolidayYears(state: CalendarSeriesState | null, startDate: string, endDate: string): number[] {
  const years = new Set<number>();
  for (const segment of state?.segments ?? []) {
    if (segment.rule?.schedule.unit !== 'workday') continue;
    const prefix = segment.rule.schedule.interval > 1 || segment.rule.end.kind === 'count';
    const pad = segment.template.time.kind === 'timed' ? 3 : 0;
    const span = segment.template.time.kind === 'timed' ? Math.ceil(segment.duration / 86_400_000) : segment.duration;
    const searchStart = searchDate(Temporal.PlainDate.from(startDate).subtract({ days: span + pad }));
    const from = prefix ? segment.anchorDate : searchStart > segment.fromDate ? searchStart : segment.fromDate;
    let end = searchDate(Temporal.PlainDate.from(endDate).add({ days: pad }));
    if (segment.untilDate && segment.untilDate <= end) end = searchDate(Temporal.PlainDate.from(segment.untilDate).subtract({ days: 1 }));
    if (segment.rule.end.kind === 'until' && segment.rule.end.date < end) end = segment.rule.end.date;
    if (from > end) continue;
    for (let year = Number(from.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) years.add(year);
    if (end.slice(5, 7) === '12' && Number(end.slice(0, 4)) < 9999) years.add(Number(end.slice(0, 4)) + 1);
  }
  return [...years].sort((a, b) => a - b);
}

function validateSeed(segment: CalendarRecurrenceSegment, context: CalendarRecurrenceContext): Result<void> {
  const slot = segmentSlot(segment, segment.anchorDate, context);
  return slot.slots.length || slot.missingYears.length ? success(undefined)
    : invalid('recurrenceRule', '首次日期必须匹配重复规则和结束条件。');
}
export function createCalendarAggregate(event: CalendarEvent, rule: CalendarRecurrenceRule | null,
  context: CalendarRecurrenceContext): Result<CalendarAggregate> {
  const parsed = validate(calendarRecurrenceRuleSchema.nullable(), rule); if (!parsed.ok) return parsed;
  try {
    timeZoneSchema.parse(context.timeZone);
    const aggregate: CalendarAggregate = { root: calendarEventSchema.parse(event), images: structuredClone(event.images), state: null };
    if (parsed.value !== null) {
      const segment = makeSegment(1, content(event), parsed.value, context), valid = validateSeed(segment, context);
      if (!valid.ok) return valid;
      aggregate.state = { version: 1, nextSegmentId: 2, segments: [segment], exceptions: [] };
      const root = readCalendarAggregate(aggregate, undefined, context); if (!root.ok) return root;
      aggregate.root = root.value;
    }
    return success(aggregate);
  } catch { return error(event.id, 'CALENDAR_RECURRENCE_DATE_RANGE'); }
}

export function calendarAggregateProjectIds(aggregate: CalendarAggregate): string[] {
  const values = aggregate.state ? [...aggregate.state.segments.map((segment) => segment.template.projectId),
    ...aggregate.state.exceptions.flatMap((item) => item.canceled ? [] : [item.snapshot.projectId, item.patch.projectId])]
    : [aggregate.root.projectId];
  return [...new Set([aggregate.root.projectId, ...values].filter((id): id is string => typeof id === 'string'))].sort();
}
export function calendarAggregateImageIds(aggregate: CalendarAggregate): Set<string> {
  return new Set(aggregate.state ? [...aggregate.state.segments.flatMap((segment) => segment.template.imageIds),
    ...aggregate.state.exceptions.flatMap((item) => item.canceled ? [] : [...item.snapshot.imageIds, ...(item.patch.imageIds ?? [])])]
    : aggregate.root.images.map((image) => image.id));
}

interface Selected { event: CalendarEvent; binding: CalendarOccurrenceRef | null; segmentIndex: number }
function selected(aggregate: CalendarAggregate, target: CalendarRecurrenceTarget | undefined,
  context: CalendarRecurrenceContext): Result<Selected> {
  if (!aggregate.state) return !target || target.scope === 'all'
    ? success({ event: aggregate.root, binding: null, segmentIndex: -1 }) : error(aggregate.root.id, 'CALENDAR_RECURRENCE_SCOPE');
  if (!target) return error(aggregate.root.id, 'CALENDAR_RECURRENCE_SCOPE');
  if (target.scope === 'all') return success({ event: aggregate.root, binding: null, segmentIndex: -1 });
  const event = readCalendarAggregate(aggregate, target.occurrence, context); if (!event.ok) return event;
  const exception = aggregate.state.exceptions.find((item) => sameRef(item.origin, target.occurrence));
  const binding = exception ? exception.binding : target.occurrence;
  const segmentIndex = aggregate.state.segments.findIndex((segment) => segment.id === binding?.segmentId);
  if (target.scope === 'future') {
    const missing = event.value.recurrence!.coverage.missingYears;
    if (missing.length) return coverageError(aggregate.root.id, missing);
    if (!binding || segmentIndex < 0 || event.value.recurrence!.detached) return error(aggregate.root.id, 'CALENDAR_RECURRENCE_SCOPE');
  }
  return success({ event: event.value, binding, segmentIndex });
}
/** Validate an import's target before copying, and again at publication under the same root revision. */
export function readCalendarTarget(aggregate: CalendarAggregate, target: CalendarRecurrenceTarget | undefined,
  context: CalendarRecurrenceContext): Result<CalendarEvent> {
  const result = selected(aggregate, target, context);
  return result.ok ? success(structuredClone(result.value.event)) : result;
}
function allocateSegment(state: CalendarSeriesState): number {
  if (state.nextSegmentId >= Number.MAX_SAFE_INTEGER) throw new RangeError('Calendar segment identity exhausted.');
  return state.nextSegmentId++;
}
function finish(aggregate: CalendarAggregate, context: CalendarRecurrenceContext): Result<CalendarAggregate> {
  if (aggregate.state) {
    // Bound snapshots track their effective content; only detached snapshots retain an old template's references.
    freezeExceptions(aggregate, context);
    calendarSeriesStateSchema.parse(aggregate.state);
    const first = aggregate.state.segments[0];
    if (first) aggregate.root = toEvent(aggregate, first.template, null, first.rule, false);
    else aggregate.root = { ...aggregate.root, images: [], recurrence: { rule: null, occurrence: null, detached: false, coverage: complete() } };
    const refs = calendarAggregateImageIds(aggregate);
    aggregate.images = aggregate.images.filter((image) => refs.has(image.id));
    const root = readCalendarAggregate(aggregate, undefined, context); if (!root.ok) return root;
    aggregate.root = root.value;
  } else aggregate.images = structuredClone(aggregate.root.images);
  return success(aggregate);
}
function metadataPatch(exception: Extract<Exception, { canceled: false }>, patch: Patch): void {
  const inherited = Object.fromEntries(Object.entries(patch).filter(([key]) => !(key in exception.patch)));
  exception.snapshot = { ...exception.snapshot, ...inherited };
}
function freezeExceptions(aggregate: CalendarAggregate, context: CalendarRecurrenceContext): void {
  for (const item of aggregate.state!.exceptions) if (!item.canceled) item.snapshot = content(resolveException(aggregate, item, context));
}
function affectedByFuture(state: CalendarSeriesState, item: Exception, index: number, date: string): boolean {
  const ref = item.binding ?? item.origin;
  const position = state.segments.findIndex((segment) => segment.id === ref.segmentId);
  // Detached exceptions preserve their original date when their old segment no longer exists.
  return position < 0 ? ref.originalDate >= date : position > index || (position === index && ref.originalDate >= date);
}
function rebind(aggregate: CalendarAggregate, items: Exception[], segment: CalendarRecurrenceSegment,
  context: CalendarRecurrenceContext): Result<void> {
  const occupied = new Map<string, CalendarOccurrenceRef>();
  for (const item of items) {
    const date = (item.binding ?? item.origin).originalDate;
    const slot = segmentSlot(segment, date, context);
    if (slot.missingYears.length) return coverageError(aggregate.root.id, slot.missingYears);
    item.binding = slot.slots.length ? { segmentId: segment.id, originalDate: date } : null;
    if (!item.binding) continue;
    const key = calendarOccurrenceKey(item.binding), previous = occupied.get(key);
    if (previous) return { ok: false, error: { code: 'CALENDAR_RECURRENCE_CONFLICT', eventId: aggregate.root.id,
      writeOutcome: 'not_committed', occurrenceKeys: [calendarOccurrenceKey(previous), calendarOccurrenceKey(item.origin)],
      message: '多个单次例外将落到同一原定位置，请先分别处理这些实例。' } };
    occupied.set(key, item.origin);
  }
  return success(undefined);
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One pure aggregate transition; persistence supplies revision, timestamp, transaction and notifications. */
export function updateCalendarAggregate(source: CalendarAggregate, target: CalendarRecurrenceTarget | undefined,
  changes: UpdateCalendarEventChanges, context: CalendarRecurrenceContext): Result<CalendarAggregate> {
  const choice = selected(source, target, context); if (!choice.ok) return choice;
  const { event, binding, segmentIndex } = choice.value;
  if (target?.scope === 'this' && changes.recurrenceRule !== undefined) return invalid('changes.recurrenceRule', '仅本次不能修改重复规则。');
  const remove = changes.removeImageIds ?? [];
  const selectedImages = target?.scope === 'all' ? source.images : event.images;
  for (const imageId of remove) if (!selectedImages.some((image) => image.id === imageId)) return { ok: false, error: {
    code: 'CALENDAR_IMAGE_NOT_FOUND', eventId: event.id, imageId, writeOutcome: 'not_committed', message: '所选范围没有该图片。',
  } };
  try {
    const aggregate = structuredClone(source), patch = cleanPatch(changes);
    if (!aggregate.state) {
      aggregate.root = { ...aggregate.root, ...patch, images: aggregate.root.images.filter((image) => !remove.includes(image.id)) };
      return createCalendarAggregate(aggregate.root, changes.recurrenceRule ?? null, context);
    }
    const state = aggregate.state;
    if (target!.scope === 'this') {
      const before = state.exceptions.find((item) => sameRef(item.origin, target!.occurrence));
      const nextPatch: Patch = { ...(!before || before.canceled ? {} : before.patch), ...patch,
        ...(remove.length ? { imageIds: event.images.filter((image) => !remove.includes(image.id)).map((image) => image.id) } : {}) };
      const snapshot = { ...content(event), ...nextPatch };
      if (equal(snapshot, content(event))) return success(structuredClone(source));
      const exception: Exception = { origin: target!.occurrence, binding, canceled: false, patch: nextPatch, snapshot };
      state.exceptions = [...state.exceptions.filter((item) => !sameRef(item.origin, target!.occurrence)), exception];
      return finish(aggregate, context);
    }
    const scope = target!.scope;
    const relevantRule = scope === 'all' ? state.segments[0]?.rule ?? null : state.segments[segmentIndex]!.rule;
    const structural = (changes.time !== undefined && !equal(changes.time, event.time))
      || (changes.recurrenceRule !== undefined && (scope === 'future' || state.segments.length !== 1 || !equal(changes.recurrenceRule, relevantRule)));
    const affected = scope === 'all' ? new Set(state.exceptions)
      : new Set(state.exceptions.filter((item) => affectedByFuture(state, item, segmentIndex, binding!.originalDate)));
    if (!structural) {
      delete patch.time;
      const entries = Object.entries(patch) as [keyof Patch, Patch[keyof Patch]][];
      const unchanged = (value: Content) => entries.every(([key, expected]) => equal(value[key], expected));
      if (!remove.length && state.segments.slice(scope === 'all' ? 0 : segmentIndex).every((segment) => unchanged(segment.template))
        && [...affected].every((item) => item.canceled || entries.every(([key, expected]) => key in item.patch || equal(item.snapshot[key], expected))))
        return success(structuredClone(source));
    }
    freezeExceptions(aggregate, context);
    if (structural) {
      let rule = changes.recurrenceRule === undefined ? structuredClone(relevantRule) : changes.recurrenceRule;
      if (scope === 'future' && changes.recurrenceRule === undefined && rule?.end.kind === 'count') {
        const old = state.segments[segmentIndex]!, slot = segmentSlot(old, binding!.originalDate, context);
        if (slot.missingYears.length) return coverageError(event.id, slot.missingYears);
        if (!slot.slots.length) return error(event.id, 'CALENDAR_OCCURRENCE_NOT_FOUND');
        rule = { ...rule, end: { kind: 'count', count: rule.end.count - slot.slots[0]!.ordinal + 1 } };
      }
      const template = { ...content(event), ...patch, imageIds: event.images.filter((image) => !remove.includes(image.id)).map((image) => image.id) };
      const segment = makeSegment(allocateSegment(state), template, rule, context), valid = validateSeed(segment, context);
      if (!valid.ok) return valid;
      if (scope === 'all') state.segments = [segment];
      else {
        const old = state.segments[segmentIndex]!;
        state.segments = [...state.segments.slice(0, segmentIndex),
          ...(old.fromDate < binding!.originalDate ? [{ ...old, untilDate: binding!.originalDate }] : []), segment];
      }
      // Snapshot times survive an orphaning rule edit. Other explicitly supplied metadata still reaches unoverridden fields.
      const { time: _time, ...metadata } = patch;
      for (const item of affected) if (!item.canceled) metadataPatch(item, metadata);
      // The selected occurrence is explicitly the new sequence's first position, even when its date moves.
      if (scope === 'future') {
        const selectedException = [...affected].find((item) => sameRef(item.origin, target!.occurrence));
        if (selectedException) selectedException.binding = { segmentId: segment.id, originalDate: segment.anchorDate };
      }
      const rebound = rebind(aggregate, [...affected], segment, context); if (!rebound.ok) return rebound;
    } else if (scope === 'all') {
      state.segments = state.segments.map((segment) => ({ ...segment, template: { ...segment.template, ...patch } }));
      for (const item of state.exceptions) if (!item.canceled) metadataPatch(item, patch);
    } else {
      const old = state.segments[segmentIndex]!, date = binding!.originalDate;
      if (old.fromDate < date) {
        const next = { ...structuredClone(old), id: allocateSegment(state), fromDate: date, template: { ...old.template, ...patch } };
        old.untilDate = date;
        state.segments.splice(segmentIndex + 1, 0, next);
        for (const item of affected) if (item.binding?.segmentId === old.id) item.binding = { ...item.binding, segmentId: next.id };
        for (let i = segmentIndex + 2; i < state.segments.length; i++) state.segments[i]!.template = { ...state.segments[i]!.template, ...patch };
      } else for (let i = segmentIndex; i < state.segments.length; i++) state.segments[i]!.template = { ...state.segments[i]!.template, ...patch };
      for (const item of affected) if (!item.canceled) metadataPatch(item, patch);
    }
    if (remove.length) {
      const segmentStart = scope === 'all' ? 0 : state.segments.findIndex((segment) => segment.id === state.segments.at(-1)!.id);
      // In a nonstructural split, all segments from the selected boundary are in scope.
      for (let i = 0; i < state.segments.length; i++) {
        const segment = state.segments[i]!;
        const inScope = scope === 'all' || (structural ? i >= segmentStart
          : i > segmentIndex || (i === segmentIndex && segment.fromDate === binding!.originalDate));
        if (inScope) segment.template.imageIds = segment.template.imageIds.filter((id) => !remove.includes(id));
      }
      for (const item of affected) if (!item.canceled) {
        item.snapshot.imageIds = item.snapshot.imageIds.filter((id) => !remove.includes(id));
        if (item.patch.imageIds) item.patch.imageIds = item.patch.imageIds.filter((id) => !remove.includes(id));
      }
    }
    return finish(aggregate, context);
  } catch { return error(event.id, 'CALENDAR_RECURRENCE_DATE_RANGE'); }
}

export function deleteCalendarAggregate(source: CalendarAggregate, target: CalendarRecurrenceTarget | undefined,
  context: CalendarRecurrenceContext): Result<CalendarAggregate | null> {
  const choice = selected(source, target, context); if (!choice.ok) return choice;
  if (!source.state || target!.scope === 'all') return success(null);
  const aggregate = structuredClone(source), state = aggregate.state!;
  const { binding, segmentIndex } = choice.value;
  if (target!.scope === 'this') {
    state.exceptions = [...state.exceptions.filter((item) => !sameRef(item.origin, target!.occurrence)),
      { origin: target!.occurrence, binding, canceled: true }];
  } else {
    const old = state.segments[segmentIndex]!, date = binding!.originalDate;
    state.exceptions = state.exceptions.filter((item) => !affectedByFuture(state, item, segmentIndex, date));
    state.segments = [...state.segments.slice(0, segmentIndex), ...(old.fromDate < date ? [{ ...old, untilDate: date }] : [])];
    if (!state.segments.length && !state.exceptions.some((item) => !item.canceled)) return success(null);
  }
  try { return finish(aggregate, context); } catch { return error(source.root.id, 'CALENDAR_RECURRENCE_DATE_RANGE'); }
}

/** The pool owns each file once; visibility changes follow the same scope as content. */
export function importCalendarAggregateImage(source: CalendarAggregate, target: CalendarRecurrenceTarget | undefined,
  image: CalendarImage, context: CalendarRecurrenceContext): Result<CalendarAggregate> {
  const choice = selected(source, target, context); if (!choice.ok) return choice;
  if (source.images.some((item) => item.id === image.id)) return { ok: false, error: { code: 'CALENDAR_IMAGE_ALREADY_EXISTS',
    eventId: source.root.id, imageId: image.id, writeOutcome: 'not_committed', message: '图片 ID 已存在。' } };
  if (source.images.length >= NOTE_MAX_ATTACHMENTS) return { ok: false, error: { code: 'CALENDAR_IMAGE_LIMIT', eventId: source.root.id,
    writeOutcome: 'not_committed', message: '每个日程系列最多 50 张图片。' } };
  const aggregate = structuredClone(source);
  aggregate.images.push(structuredClone(image));
  if (!aggregate.state) { aggregate.root.images.push(structuredClone(image)); return success(aggregate); }
  const state = aggregate.state, { event, binding, segmentIndex } = choice.value;
  if (target!.scope === 'this') {
    const old = state.exceptions.find((item) => sameRef(item.origin, target!.occurrence));
    const ids = [...event.images.map((item) => item.id), image.id];
    const exception: Exception = { origin: target!.occurrence, binding, canceled: false,
      patch: { ...(old && !old.canceled ? old.patch : {}), imageIds: ids }, snapshot: { ...content(event), imageIds: ids } };
    state.exceptions = [...state.exceptions.filter((item) => !sameRef(item.origin, target!.occurrence)), exception];
  } else {
    const affected = target!.scope === 'all' ? new Set(state.exceptions)
      : new Set(state.exceptions.filter((item) => affectedByFuture(state, item, segmentIndex, binding!.originalDate)));
    let start = 0;
    if (target!.scope === 'future') {
      const old = state.segments[segmentIndex]!;
      start = segmentIndex;
      if (old.fromDate < binding!.originalDate) {
        const next = { ...structuredClone(old), id: allocateSegment(state), fromDate: binding!.originalDate };
        old.untilDate = binding!.originalDate; state.segments.splice(segmentIndex + 1, 0, next); start++;
        for (const item of affected) if (item.binding?.segmentId === old.id) item.binding = { ...item.binding, segmentId: next.id };
      }
    }
    for (const segment of state.segments.slice(start)) segment.template.imageIds.push(image.id);
    for (const item of affected) if (!item.canceled) {
      item.snapshot.imageIds.push(image.id); if (item.patch.imageIds) item.patch.imageIds.push(image.id);
    }
  }
  try { return finish(aggregate, context); } catch { return error(source.root.id, 'CALENDAR_RECURRENCE_DATE_RANGE'); }
}
