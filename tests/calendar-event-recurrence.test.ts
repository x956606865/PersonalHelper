import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEventSchema } from '../src/contracts/calendar-events';
import { createCalendarAggregate, expandCalendarAggregate, deleteCalendarAggregate,
  updateCalendarAggregate, readCalendarAggregate, importCalendarAggregateImage } from '../src/core/calendar-event-recurrence';
import type { CalendarRecurrenceContext } from '../src/core/calendar-event-recurrence';
import type { Result } from '../src/contracts/result';
import type { CalendarEventTime } from '../src/contracts/calendar-events';
import type { CalendarRecurrenceRule } from '../src/contracts/calendar-event-recurrence';
import { calendarRecurrenceRuleSchema, calendarRecurrenceTargetSchema } from '../src/contracts/calendar-event-recurrence';
import { makeHolidayYear, parseHolidayDataset } from '../src/core/holiday-data';

const unwrap = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const context: CalendarRecurrenceContext = { timeZone: 'Asia/Taipei', holidays: [] };
const root = calendarEventSchema.parse({ id: '82000000-0000-4000-8000-000000000001', projectId: null,
  title: 'Monthly review', markdown: '', images: [], revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  time: { kind: 'all-day', startDate: '2026-01-31', endDate: '2026-01-31' } });
const query = { startDate: '2026-01-01', endDate: '2026-08-01', timeZone: 'Asia/Taipei' };

test('monthly 31 skips invalid dates and cancellation consumes its original count', () => {
  const aggregate = unwrap(createCalendarAggregate(root, { schedule: { unit: 'month', interval: 1 },
    end: { kind: 'count', count: 3 } }, context));
  const first = expandCalendarAggregate(aggregate, query, context);
  assert.deepEqual(first.events.map((event) => event.time.kind === 'all-day' && event.time.startDate),
    ['2026-01-31', '2026-03-31', '2026-05-31']);
  const removed = unwrap(deleteCalendarAggregate(aggregate,
    { scope: 'this', occurrence: first.events[1]!.recurrence!.occurrence! }, context));
  assert.ok(removed);
  assert.deepEqual(expandCalendarAggregate(removed, query, context).events.map((event) =>
    event.time.kind === 'all-day' && event.time.startDate), ['2026-01-31', '2026-05-31']);
});

test('moving one occurrence preserves its identity and all-title changes respect its explicit title', () => {
  let aggregate = unwrap(createCalendarAggregate(root, { schedule: { unit: 'month', interval: 1 },
    end: { kind: 'count', count: 3 } }, context));
  const occurrence = expandCalendarAggregate(aggregate, query, context).events[1]!.recurrence!.occurrence!;
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence }, { title: 'Special',
    time: { kind: 'all-day', startDate: '2026-11-02', endDate: '2026-11-02' } }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { title: 'New series title' }, context));
  const event = unwrap(readCalendarAggregate(aggregate, occurrence, context));
  assert.equal(event.title, 'Special'); assert.deepEqual(event.recurrence!.occurrence, occurrence);
  const november = expandCalendarAggregate(aggregate,
    { ...query, startDate: '2026-11-01', endDate: '2026-11-30' }, context);
  assert.deepEqual(november.events.map((item) => item.recurrence!.occurrence), [occurrence]);
});

const day = (date: string, endDate = date): CalendarEventTime => ({ kind: 'all-day', startDate: date, endDate });
const build = (time: CalendarEventTime, schedule: CalendarRecurrenceRule['schedule'], end: CalendarRecurrenceRule['end'] = { kind: 'never' }, ctx = context) =>
  unwrap(createCalendarAggregate({ ...root, time }, { schedule, end }, ctx));
const dates = (aggregate: ReturnType<typeof build>, startDate: string, endDate: string, ctx = context) =>
  expandCalendarAggregate(aggregate, { ...query, startDate, endDate }, ctx).events.map((event) =>
    event.time.kind === 'all-day' ? event.time.startDate : event.time.startInstant);
const ref = (date: string, segmentId = 1) => ({ segmentId, originalDate: date });
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;

test('rules validate unique selectors, strict scope payloads, intervals and endings', () => {
  assert.deepEqual(calendarRecurrenceRuleSchema.parse({ schedule: { unit: 'week', interval: 2, weekdays: [5, 1, 3] }, end: { kind: 'never' } }).schedule,
    { unit: 'week', interval: 2, weekdays: [1, 3, 5] });
  for (const schedule of [{ unit: 'week', interval: 1, weekdays: [1, 1] }, { unit: 'month', interval: 1, on: { kind: 'month-days', days: [0] } },
    { unit: 'day', interval: 0 }, { unit: 'year', interval: 10_001 }])
    assert.equal(calendarRecurrenceRuleSchema.safeParse({ schedule, end: { kind: 'never' } }).success, false);
  assert.equal(calendarRecurrenceTargetSchema.safeParse({ scope: 'all', occurrence: ref('2026-01-31') }).success, false);
  assert.equal(code(createCalendarAggregate(root, { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'never' } }, context)), 'VALIDATION_ERROR');
});

test('monthly selectors, fifth/last weekdays, leap years and inclusive until preserve civil rules', () => {
  assert.deepEqual(dates(build(day('2026-01-01'), { unit: 'month', interval: 1, on: { kind: 'month-days', days: [1, 15, 31] } },
    { kind: 'count', count: 7 }), '2026-01-01', '2026-04-01'),
  ['2026-01-01', '2026-01-15', '2026-01-31', '2026-02-01', '2026-02-15', '2026-03-01', '2026-03-15']);
  assert.deepEqual(dates(build(day('2026-01-30'), { unit: 'month', interval: 1, on: { kind: 'nth-weekday', ordinal: 5, weekday: 5 } },
    { kind: 'count', count: 3 }), '2026-01-01', '2026-12-31'), ['2026-01-30', '2026-05-29', '2026-07-31']);
  assert.deepEqual(dates(build(day('2026-01-30'), { unit: 'month', interval: 1, on: { kind: 'nth-weekday', ordinal: -1, weekday: 5 } },
    { kind: 'until', date: '2026-03-27' }), '2026-01-01', '2026-04-30'), ['2026-01-30', '2026-02-27', '2026-03-27']);
  assert.deepEqual(dates(build(day('2024-02-29'), { unit: 'year', interval: 1 }, { kind: 'count', count: 3 }),
    '2024-01-01', '2035-12-31'), ['2024-02-29', '2028-02-29', '2032-02-29']);
});

test('future content edits keep fortnight phase and original count; all content patches every segment', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'week', interval: 2, weekdays: [1, 3, 5] }, { kind: 'count', count: 6 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21') }, { title: 'Future', markdown: 'Keep' }, context));
  assert.deepEqual(dates(aggregate, '2026-10-19', '2026-11-20'), ['2026-10-19', '2026-10-21', '2026-10-23', '2026-11-02', '2026-11-04', '2026-11-06']);
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { title: 'Everywhere' }, context));
  const events = expandCalendarAggregate(aggregate, { ...query, startDate: '2026-10-19', endDate: '2026-11-20' }, context).events;
  assert.ok(events.every((event) => event.title === 'Everywhere'));
  assert.equal(events[0]!.markdown, ''); assert.equal(events[1]!.markdown, 'Keep');
});

test('future date resets inherit remaining count and explicit count starts anew', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 5 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21') }, { time: day('2026-11-01') }, context));
  assert.deepEqual(dates(aggregate, '2026-10-19', '2026-11-20'), ['2026-10-19', '2026-10-20', '2026-11-01', '2026-11-02', '2026-11-03']);
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-11-02', 2) }, {
    recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 4 } } }, context));
  assert.deepEqual(dates(aggregate, '2026-11-01', '2026-11-20'), ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']);
});

for (const moved of [true, false]) test(`future explicit time moves the selected ${moved ? 'moved' : 'metadata-only'} exception once and preserves other overrides`, () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 5 });
  const occurrence = ref('2026-10-20');
  const image = { id: '82000000-0000-4000-8000-000000000002', originalName: 'selected.png', mediaType: 'image/png' as const,
    byteLength: 1, sha256: 'a'.repeat(64), createdAt: root.createdAt };
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence }, {
    title: 'Selected title', projectId: '82000000-0000-4000-8000-000000000003', markdown: 'Selected body',
    ...(moved ? { time: day('2026-10-25') } : {}),
  }, context));
  aggregate = unwrap(importCalendarAggregateImage(aggregate, { scope: 'this', occurrence }, image, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-19') }, { time: day('2026-11-10') }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-21') }, { time: day('2026-10-01') }, context));
  aggregate = unwrap(deleteCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-22') }, context))!;
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence }, { time: day('2026-10-27') }, context));
  const selected = unwrap(readCalendarAggregate(aggregate, occurrence, context));
  assert.deepEqual(selected.time, day('2026-10-27'));
  assert.deepEqual(selected.recurrence!.occurrence, occurrence);
  assert.equal(selected.recurrence!.detached, false);
  assert.equal(selected.title, 'Selected title');
  assert.equal(selected.projectId, '82000000-0000-4000-8000-000000000003');
  assert.equal(selected.markdown, 'Selected body');
  assert.deepEqual(selected.images, [image]);
  const expanded = expandCalendarAggregate(aggregate, { ...query, startDate: '2026-10-01', endDate: '2026-11-30' }, context);
  assert.equal(expanded.events.filter(event => JSON.stringify(event.recurrence!.occurrence) === JSON.stringify(occurrence)).length, 1);
  assert.deepEqual(dates(aggregate, '2026-10-27', '2026-10-27'), ['2026-10-27']);
  assert.deepEqual(unwrap(readCalendarAggregate(aggregate, ref('2026-10-19'), context)).time, day('2026-11-10'));
  assert.deepEqual(unwrap(readCalendarAggregate(aggregate, ref('2026-10-21'), context)).time, day('2026-10-01'));
  assert.equal(code(readCalendarAggregate(aggregate, ref('2026-10-22'), context)), 'CALENDAR_OCCURRENCE_NOT_FOUND');
  assert.equal(code(readCalendarAggregate(aggregate, ref('2026-10-27', 2), context)), 'CALENDAR_OCCURRENCE_NOT_FOUND');
  // A later template reset detaches the selected exception and must retain its updated snapshot.
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { time: day('2026-11-20') }, context));
  const detached = unwrap(readCalendarAggregate(aggregate, occurrence, context));
  assert.equal(detached.recurrence!.detached, true);
  assert.deepEqual(detached.time, selected.time);
  assert.deepEqual(detached.images, selected.images);
});

test('future deletion follows nominal membership even when instances cross the boundary', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 5 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-19') }, { time: day('2026-11-10') }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-23') }, { time: day('2026-10-01') }, context));
  const remaining = unwrap(deleteCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21') }, context));
  assert.ok(remaining);
  assert.deepEqual(dates(remaining, '2026-10-01', '2026-11-30'), ['2026-11-10', '2026-10-20']);
  assert.equal(code(readCalendarAggregate(remaining, ref('2026-10-23'), context)), 'CALENDAR_OCCURRENCE_NOT_FOUND');
});

test('structural all edits retain modified orphans, never revive tombstones, and off keeps one plus exceptions', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 5 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20') }, { title: 'Keep me' }, context));
  aggregate = unwrap(deleteCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-21') }, context))!;
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, {
    recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 2 } } }, context));
  assert.deepEqual(dates(aggregate, '2026-10-01', '2026-11-30'), ['2026-10-19', '2026-10-20', '2026-10-26']);
  const detached = unwrap(readCalendarAggregate(aggregate, ref('2026-10-20'), context));
  assert.equal(detached.recurrence!.detached, true);
  assert.equal(code(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-20') }, { title: 'No' }, context)), 'CALENDAR_RECURRENCE_SCOPE');
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { recurrenceRule: null }, context));
  assert.deepEqual(dates(aggregate, '2026-10-01', '2026-11-30'), ['2026-10-19', '2026-10-20']);
});

test('turning off future recurrence at a moved exception keeps that selected occurrence exactly once', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 4 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20') }, { time: day('2026-11-10') }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-20') }, { recurrenceRule: null }, context));
  assert.deepEqual(dates(aggregate, '2026-10-01', '2026-11-30'), ['2026-10-19', '2026-11-10']);
  assert.equal(unwrap(readCalendarAggregate(aggregate, ref('2026-10-20'), context)).recurrence!.detached, false);
});

test('shared image pool survives one-scope removal, and all removal reaches overridden image sets', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 4 });
  const image = { id: '82000000-0000-4000-8000-000000000002', originalName: 'reference.png', mediaType: 'image/png' as const,
    byteLength: 1, sha256: 'a'.repeat(64), createdAt: root.createdAt };
  aggregate = unwrap(importCalendarAggregateImage(aggregate, { scope: 'all' }, image, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20') }, { removeImageIds: [image.id] }, context));
  assert.equal(aggregate.images.length, 1);
  assert.equal(unwrap(readCalendarAggregate(aggregate, ref('2026-10-20'), context)).images.length, 0);
  assert.equal(unwrap(readCalendarAggregate(aggregate, ref('2026-10-21'), context)).images.length, 1);
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { removeImageIds: [image.id] }, context));
  assert.equal(aggregate.images.length, 0);
  assert.ok(expandCalendarAggregate(aggregate, { ...query, startDate: '2026-10-19', endDate: '2026-10-30' }, context).events.every((event) => event.images.length === 0));
});

const year = (value: number, overrides: { date: string; name: string; isOffDay: boolean }[] = []) => makeHolidayYear(parseHolidayDataset({
  year: value, papers: ['https://www.gov.cn/test'], days: overrides.length ? overrides : [{ date: `${value}-01-01`, name: 'New Year', isOffDay: true }],
}, value), 'bundled', 'a'.repeat(64), root.createdAt);

test('workday rules include makeup days, exclude holidays and expose unknown prefixes', () => {
  const ctx = { ...context, holidays: [year(2026, [{ date: '2026-10-24', name: 'Makeup', isOffDay: false },
    { date: '2026-10-20', name: 'Holiday', isOffDay: true }])] };
  assert.deepEqual(dates(build(day('2026-10-19'), { unit: 'workday', interval: 1 }, { kind: 'count', count: 5 }, ctx),
    '2026-10-19', '2026-10-30', ctx), ['2026-10-19', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24']);
  const unknown = build(day('2025-01-02'), { unit: 'workday', interval: 2 }, { kind: 'never' }, ctx);
  const result = expandCalendarAggregate(unknown, { ...query, startDate: '2026-10-19', endDate: '2026-10-30' }, ctx);
  assert.deepEqual(result.coverage.missingYears, [2025]); assert.equal(result.events.length, 0);
  assert.equal(code(readCalendarAggregate(unknown, ref('2026-10-19'), ctx)), 'CALENDAR_RECURRENCE_COVERAGE');
});

test('workday cache corrections retain explicit snapshots and revalidate virtual identities', () => {
  const before = { ...context, holidays: [year(2026)] };
  let aggregate = build(day('2026-10-23'), { unit: 'workday', interval: 2 }, { kind: 'count', count: 4 }, before);
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-27') }, { title: 'Keep corrected' }, before));
  aggregate = unwrap(deleteCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-29') }, before))!;
  const after = { ...context, holidays: [year(2026, [{ date: '2026-10-24', name: 'Makeup', isOffDay: false }])] };
  assert.equal(unwrap(readCalendarAggregate(aggregate, ref('2026-10-27'), after)).recurrence!.detached, true);
  assert.equal(code(readCalendarAggregate(aggregate, ref('2026-11-02'), after)), 'CALENDAR_OCCURRENCE_NOT_FOUND');
  assert.deepEqual(dates(aggregate, '2026-10-23', '2026-11-05', after), ['2026-10-23', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-30']);
});

test('generated DST gaps and folds preserve elapsed duration and current Mac context', () => {
  const timed = (startInstant: string, endInstant: string, timeZone: string): CalendarEventTime => ({ kind: 'timed', startInstant, endInstant, timeZone });
  const ny = { ...context, timeZone: 'America/New_York' };
  const gap = build(timed('2026-03-07T07:30:00.000Z', '2026-03-07T08:30:00.000Z', ny.timeZone), { unit: 'day', interval: 1 }, { kind: 'count', count: 3 }, ny);
  const second = unwrap(readCalendarAggregate(gap, ref('2026-03-08'), ny));
  assert.deepEqual(second.time, timed('2026-03-08T07:30:00.000Z', '2026-03-08T08:30:00.000Z', ny.timeZone));
  const fold = build(timed('2026-10-31T05:30:00.000Z', '2026-10-31T06:30:00.000Z', ny.timeZone), { unit: 'day', interval: 1 }, { kind: 'count', count: 3 }, ny);
  assert.deepEqual(unwrap(readCalendarAggregate(fold, ref('2026-11-01'), ny)).time,
    timed('2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z', ny.timeZone));
  const changed = unwrap(readCalendarAggregate(gap, ref('2026-03-09'), context));
  assert.deepEqual(changed.time, timed('2026-03-08T18:30:00.000Z', '2026-03-08T19:30:00.000Z', context.timeZone));
  assert.deepEqual(unwrap(readCalendarAggregate(gap, ref('2026-03-07'), context)).time, gap.root.time);
});

test('far-year queries seek bounded candidates and overflowing occurrence ends report coverage', () => {
  const aggregate = build(day('0001-01-01'), { unit: 'day', interval: 1 });
  assert.deepEqual(dates(aggregate, '9999-12-30', '9999-12-31'), ['9999-12-30', '9999-12-31']);
  const spanning = build(day('9999-12-29', '9999-12-31'), { unit: 'day', interval: 1 });
  const result = expandCalendarAggregate(spanning, { ...query, startDate: '9999-12-31', endDate: '9999-12-31' }, context);
  assert.equal(result.coverage.dateRangeExceeded, true); assert.equal(result.events.length, 1);
  assert.equal(code(readCalendarAggregate(spanning, ref('9999-12-30'), context)), 'CALENDAR_RECURRENCE_DATE_RANGE');
});

test('a no-op future content request does not create a segment or mutate snapshots', () => {
  const aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 });
  assert.deepEqual(unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21') },
    { title: root.title }, context)), aggregate);
});

test('structural edits reject two exceptions rebinding to one slot without changing the input', () => {
  let aggregate = build(day('2026-10-19'), { unit: 'day', interval: 1 }, { kind: 'count', count: 4 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20') }, { title: 'First' }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21') }, { time: day('2026-10-20') }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20', 2) }, { title: 'Second' }, context));
  const before = structuredClone(aggregate);
  const conflict = updateCalendarAggregate(aggregate, { scope: 'all' }, { recurrenceRule: {
    schedule: { unit: 'week', interval: 1, weekdays: [1, 2] }, end: { kind: 'count', count: 4 } } }, context);
  assert.equal(code(conflict), 'CALENDAR_RECURRENCE_CONFLICT');
  assert.deepEqual(aggregate, before);
});

test('Lord Howe half-hour gaps and Apia skipped dates keep separate original identities', () => {
  const lordHowe: CalendarRecurrenceContext = { ...context, timeZone: 'Australia/Lord_Howe' };
  const halfHour = build({ kind: 'timed', timeZone: lordHowe.timeZone,
    startInstant: '2026-10-02T15:45:00.000Z', endInstant: '2026-10-02T16:45:00.000Z' },
  { unit: 'day', interval: 1 }, { kind: 'count', count: 3 }, lordHowe);
  const value = unwrap(readCalendarAggregate(halfHour, ref('2026-10-04'), lordHowe));
  assert.equal(value.time.kind === 'timed' && value.time.startInstant, '2026-10-03T15:45:00.000Z');
  const apia = { ...context, timeZone: 'Pacific/Apia' };
  const skipped = build({ kind: 'timed', timeZone: apia.timeZone, startInstant: '2011-12-29T19:00:00.000Z',
    endInstant: '2011-12-29T20:00:00.000Z' }, { unit: 'day', interval: 1 }, { kind: 'count', count: 3 }, apia);
  const gap = unwrap(readCalendarAggregate(skipped, ref('2011-12-30'), apia));
  const next = unwrap(readCalendarAggregate(skipped, ref('2011-12-31'), apia));
  assert.deepEqual(gap.time, next.time); assert.notDeepEqual(gap.recurrence!.occurrence, next.recurrence!.occurrence);
});

test('a counted workday series already ended before missing coverage stays complete', () => {
  const ctx = { ...context, holidays: [year(2026)] };
  const aggregate = build(day('2026-10-19'), { unit: 'workday', interval: 1 }, { kind: 'count', count: 3 }, ctx);
  const result = expandCalendarAggregate(aggregate, { ...query, startDate: '2027-10-01', endDate: '2027-10-31' }, ctx);
  assert.deepEqual(result, { events: [], coverage: { missingYears: [], dateRangeExceeded: false } });
});

test('deleted future tails remain bounded after structural all and earlier future edits', () => {
  for (const end of [{ kind: 'never' }, { kind: 'count', count: 30 }] as const) {
    const initial = build(day('2026-10-19'), { unit: 'day', interval: 1 }, end);
    const truncated = unwrap(deleteCalendarAggregate(initial, { scope: 'future', occurrence: ref('2026-10-25') }, context))!;
    assert.equal(code(updateCalendarAggregate(truncated, { scope: 'all' }, { time: day('2026-10-26') }, context)), 'VALIDATION_ERROR');
    for (const scope of ['all', 'future'] as const) {
      const changed = unwrap(updateCalendarAggregate(truncated, scope === 'all' ? { scope } : { scope, occurrence: ref('2026-10-21') },
        { time: day(scope === 'all' ? '2026-10-20' : '2026-10-22') }, context));
      assert.deepEqual(dates(changed, '2026-10-25', '2026-11-30'), [], `${end.kind}/${scope}`);
      assert.ok(dates(changed, '2026-10-19', '2026-10-24').length > 0);
      assert.equal(unwrap(readCalendarAggregate(changed, undefined, context)).recurrence?.truncatedBefore, '2026-10-25');
    }
  }
});


test('future deletion keeps its bound when only a detached exception survives', () => {
  let aggregate = build(day('2026-10-20'), { unit: 'day', interval: 1 });
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'this', occurrence: ref('2026-10-20') }, { title: 'Retained' }, context));
  aggregate = unwrap(updateCalendarAggregate(aggregate, { scope: 'all' }, { time: day('2026-10-21') }, context));
  aggregate = unwrap(deleteCalendarAggregate(aggregate, { scope: 'future', occurrence: ref('2026-10-21', 2) }, context))!;
  assert.equal(aggregate.state!.segments.length, 0);
  assert.equal(unwrap(readCalendarAggregate(aggregate, undefined, context)).recurrence?.truncatedBefore, '2026-10-21');
  assert.equal(code(updateCalendarAggregate(aggregate, { scope: 'all' }, { time: day('2026-10-22') }, context)), 'VALIDATION_ERROR');
  assert.equal(unwrap(readCalendarAggregate(aggregate, ref('2026-10-20'), context)).title, 'Retained');
});
