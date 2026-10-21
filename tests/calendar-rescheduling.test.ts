import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareCalendarReschedule, type CalendarRescheduleInput } from '../src/contracts/calendar-rescheduling';
import { calendarEventIdentity } from '../src/contracts/calendar-event-recurrence';
import type { CalendarEvent, CalendarEventSummary, CalendarEventTime } from '../src/contracts/calendar-events';
import type { CalendarEntry, CalendarSnapshot, ScheduleTask } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-20T00:00:00.000Z';
const coverage = { missingYears: [], dateRangeExceeded: false };
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const day = (date: string) => ({ kind: 'date' as const, date });
const timed = (instant: string) => ({ kind: 'datetime' as const, instant, timeZone: 'Asia/Tokyo' });
function taskEntry(planned: ScheduleTask['planned'], due: ScheduleTask['due'], date: string, roles: ('planned' | 'due')[] = ['planned']): CalendarEntry {
  return { kind: 'task', key: `task:${id(1)}:${date}`, date, project: null, roles,
    task: { id: id(1), title: 'Task', projectId: null, planned, due, status: 'open', completedAt: null,
      recurrence: null, canUndoRecurrence: false, source: null, revision: 7, createdAt: now, updatedAt: now } };
}
function eventEntry(time: CalendarEventTime, date: string, recurrence: CalendarEventSummary['recurrence'] = null): CalendarEntry {
  const event = { id: id(2), title: 'Travel', projectId: null, time, recurrence, revision: 8, createdAt: now, updatedAt: now };
  return { kind: 'event', key: `event:${calendarEventIdentity(event)}:${date}`, date, project: null, event };
}
function input(entry: CalendarEntry, targetDate: string, timeZone = 'UTC'): CalendarRescheduleInput {
  const snapshot: CalendarSnapshot = { startDate: entry.date, endDate: entry.date, timeZone,
    types: ['task', 'event', 'milestone'], project: { kind: 'all' }, includeArchived: false,
    entries: [entry], recurrenceCoverage: coverage, holidays: null };
  return { snapshot, entryKey: entry.key, grabbedDate: entry.date, targetDate, timeZone };
}
function ready(value: CalendarRescheduleInput) {
  const result = take(prepareCalendarReschedule(value));
  assert.equal(result.kind, 'ready'); if (result.kind !== 'ready') throw new Error('Expected ready'); return result;
}
const allDay = (startDate: string, endDate = startDate): CalendarEventTime => ({ kind: 'all-day', startDate, endDate });
const recurrence = { rule: { schedule: { unit: 'day' as const, interval: 1 }, end: { kind: 'never' as const } },
  occurrence: { segmentId: 1, originalDate: '2026-10-20' }, detached: false, coverage };

test('AE1 dragging the middle day shifts both inclusive endpoints without changing input', () => {
  const value = input(eventEntry(allDay('2026-10-20', '2026-10-22'), '2026-10-21'), '2026-10-24');
  const before = structuredClone(value), draft = ready(value);
  assert.equal(draft.source, 'event');
  assert.deepEqual(draft.update, { id: id(2), expectedRevision: 8, changes: { time: allDay('2026-10-23', '2026-10-25') } });
  assert.deepEqual(draft.preview, { before: allDay('2026-10-20', '2026-10-22'), after: allDay('2026-10-23', '2026-10-25'), scope: 'single', basis: 'entry' });
  assert.deepEqual(value, before);
});

test('AE2 merged roles require an explicit choice and preserve mixed date precision in one patch', () => {
  const value = input(taskEntry(day('2026-10-20'), timed('2026-10-20T18:30:17.123Z'), '2026-10-20', ['planned', 'due']), '2026-10-22');
  assert.deepEqual(take(prepareCalendarReschedule(value)), { kind: 'needs-choice', choice: 'task-role', options: ['planned', 'due', 'both'] });
  const both = ready({ ...value, taskRole: 'both' });
  assert.deepEqual(both.update, { id: id(1), expectedRevision: 7, changes: { planned: day('2026-10-22'), due: timed('2026-10-22T18:30:17.123Z') } });
  assert.deepEqual(ready({ ...value, taskRole: 'due' }).update.changes, { due: timed('2026-10-22T18:30:17.123Z') });
  const single = input(taskEntry(day('2026-10-20'), day('2026-10-23'), '2026-10-20'), '2026-10-25');
  assert.deepEqual(ready(single).update.changes, { planned: day('2026-10-25') });
  assert.equal(prepareCalendarReschedule({ ...single, taskRole: 'both' }).ok, false);
});

test('same-cell no-op precedes scope choices and preserves overlapping instants', () => {
  const value = input(eventEntry({ kind: 'timed', startInstant: '2026-11-01T06:30:17.123Z', endInstant: '2026-11-01T07:00:18.456Z', timeZone: 'Asia/Tokyo' }, '2026-11-01', recurrence), '2026-11-01', 'America/New_York');
  assert.deepEqual(take(prepareCalendarReschedule(value)), { kind: 'noop' });
});

test('AE3 gaps require time editing; recovery keeps target date and actual event duration', () => {
  const value = input(eventEntry({ kind: 'timed', startInstant: '2026-03-07T07:30:17.123Z', endInstant: '2026-03-07T09:30:18.456Z', timeZone: 'Asia/Tokyo' }, '2026-03-07'), '2026-03-08', 'America/New_York');
  assert.deepEqual(take(prepareCalendarReschedule(value)), { kind: 'needs-time', fields: [{ field: 'start', localDateTime: '2026-03-08T02:30:17.123', resolution: { kind: 'nonexistent' } }] });
  assert.deepEqual(ready({ ...value, timeOverrides: { start: '03:30:17.123' } }).update.changes,
    { time: { kind: 'timed', startInstant: '2026-03-08T07:30:17.123Z', endInstant: '2026-03-08T09:30:18.456Z', timeZone: 'Asia/Tokyo' } });
  const crossing = input(eventEntry({ kind: 'timed', startInstant: '2026-03-07T06:30:00.001Z', endInstant: '2026-03-07T08:30:00.002Z', timeZone: 'UTC' }, '2026-03-07'), '2026-03-08', 'America/New_York');
  assert.deepEqual(ready(crossing).update.changes, { time: { kind: 'timed', startInstant: '2026-03-08T06:30:00.001Z', endInstant: '2026-03-08T08:30:00.002Z', timeZone: 'UTC' } });
});

test('both overlapping datetime fields require independent choices', () => {
  const value = { ...input(taskEntry(timed('2026-10-31T05:15:17.123Z'), timed('2026-10-31T05:45:18.456Z'), '2026-10-31', ['planned', 'due']), '2026-11-01', 'America/New_York'), taskRole: 'both' as const };
  const unresolved = take(prepareCalendarReschedule(value));
  assert.equal(unresolved.kind, 'needs-time');
  if (unresolved.kind !== 'needs-time') throw new Error('Expected time choices');
  assert.deepEqual(unresolved.fields.map((field) => [field.field, field.resolution.kind]), [['planned', 'ambiguous'], ['due', 'ambiguous']]);
  const partial = take(prepareCalendarReschedule({ ...value, timeChoices: { planned: 'earlier' } }));
  assert.equal(partial.kind, 'needs-time');
  if (partial.kind === 'needs-time') assert.deepEqual(partial.fields.map((field) => field.field), ['due']);
  assert.deepEqual(ready({ ...value, timeChoices: { planned: 'earlier', due: 'later' } }).update.changes,
    { planned: timed('2026-11-01T05:15:17.123Z'), due: timed('2026-11-01T06:45:18.456Z') });
});

test('reverse month/leap movement and civil/UTC endpoint overflow return structured results', () => {
  assert.deepEqual(ready(input(eventEntry(allDay('2024-03-01', '2024-03-03'), '2024-03-02'), '2024-03-01')).update.changes,
    { time: allDay('2024-02-29', '2024-03-02') });
  const boundary = input(taskEntry(timed('0001-01-01T20:00:00.000Z'), null, '0001-01-02'), '0001-01-01', 'Asia/Tokyo');
  assert.equal(prepareCalendarReschedule(boundary).ok, false);
  for (const value of [
    input(eventEntry(allDay('0001-01-01', '0001-01-02'), '0001-01-02'), '0001-01-01'),
    input(eventEntry(allDay('9999-12-30', '9999-12-31'), '9999-12-30'), '9999-12-31'),
    input(eventEntry({ kind: 'timed', startInstant: '9999-12-30T23:00:00.000Z', endInstant: '9999-12-31T01:00:00.000Z', timeZone: 'UTC' }, '9999-12-30'), '9999-12-31'),
  ]) {
    assert.doesNotThrow(() => prepareCalendarReschedule(value));
    assert.equal(prepareCalendarReschedule(value).ok, false);
  }
});

test('membership, role, displayed date, zone and unsupported source validation produce no draft', () => {
  const value = input(taskEntry(day('2026-10-20'), day('2026-10-22'), '2026-10-20'), '2026-10-21');
  for (const extra of [{ entryKey: 'absent' }, { grabbedDate: '2026-10-22' }, { timeZone: 'Asia/Tokyo' }, { targetDate: '0000-01-01' }])
    assert.equal(prepareCalendarReschedule({ ...value, ...extra }).ok, false);
  const wrongRole = input(taskEntry(day('2026-10-20'), day('2026-10-22'), '2026-10-20', ['due']), '2026-10-21');
  assert.equal(prepareCalendarReschedule(wrongRole).ok, false);
  assert.equal(prepareCalendarReschedule(input(eventEntry(allDay('2026-10-20'), '2026-10-21'), '2026-10-22')).ok, false);
  const midnightEnd = eventEntry({ kind: 'timed', startInstant: '2026-10-20T23:00:00.000Z', endInstant: '2026-10-21T00:00:00.000Z', timeZone: 'UTC' }, '2026-10-21');
  assert.equal(prepareCalendarReschedule(input(midnightEnd, '2026-10-22')).ok, false);
  const project = { id: id(3), name: 'P', category: 'other' as const, status: 'active' as const, archivedAt: null, revision: 1, createdAt: now, updatedAt: now };
  const milestone: CalendarEntry = { kind: 'milestone', key: `milestone:${id(4)}:2026-10-20`, date: '2026-10-20', project,
    milestone: { id: id(4), projectId: id(3), title: 'M', targetDate: '2026-10-20', status: 'open', achievedAt: null, revision: 1, createdAt: now, updatedAt: now } };
  assert.equal(prepareCalendarReschedule(input(milestone, '2026-10-21')).ok, false);
});

test('AE5 all moves the verified root template by delta, preserving occurrence selector for this/future', () => {
  const entry = eventEntry(allDay('2026-10-25'), '2026-10-25', recurrence);
  assert.equal(entry.kind, 'event'); if (entry.kind !== 'event') throw new Error('event');
  const value = input(entry, '2026-10-27');
  assert.equal(take(prepareCalendarReschedule(value)).kind, 'needs-choice');
  assert.deepEqual(take(prepareCalendarReschedule({ ...value, eventScope: 'all' })), { kind: 'needs-root', eventId: id(2), expectedRevision: 8 });
  const root: CalendarEvent = { ...entry.event, time: allDay('2026-10-01'), markdown: 'root', images: [], recurrence: { ...recurrence, occurrence: null } };
  const draft = ready({ ...value, eventScope: 'all', rootEvent: root });
  assert.deepEqual(draft.update, { id: id(2), expectedRevision: 8, target: { scope: 'all' }, changes: { time: allDay('2026-10-03') } });
  assert.ok(draft.warnings.length > 0);
  assert.deepEqual(draft.preview, { before: allDay('2026-10-01'), after: allDay('2026-10-03'), scope: 'all', basis: 'root' });
  for (const rootEvent of [{ ...root, id: id(9) }, { ...root, revision: 9 }, { ...root, recurrence }])
    assert.equal(prepareCalendarReschedule({ ...value, eventScope: 'all', rootEvent }).ok, false);
  for (const eventScope of ['this', 'future'] as const) {
    assert.deepEqual(ready({ ...value, eventScope }).update, { id: id(2), expectedRevision: 8,
      target: { scope: eventScope, occurrence: recurrence.occurrence }, changes: { time: allDay('2026-10-27') } });
  }
  const detached = input(eventEntry(allDay('2026-10-25'), '2026-10-25', { ...recurrence, rule: null, detached: true }), '2026-10-27');
  assert.equal(prepareCalendarReschedule({ ...detached, eventScope: 'future' }).ok, false);
  assert.equal(ready({ ...detached, eventScope: 'all', rootEvent: { ...root, recurrence: { ...root.recurrence!, rule: null } } }).kind, 'ready');
});

test('rule repair is explicit and core validation remains authoritative across differing display zones', () => {
  const entry = eventEntry({ kind: 'timed', startInstant: '2026-10-19T23:30:17.123Z', endInstant: '2026-10-20T00:30:17.123Z', timeZone: 'UTC' }, '2026-10-20',
    { ...recurrence, rule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 10 } } });
  const value = { ...input(entry, '2026-10-21', 'Asia/Tokyo'), eventScope: 'future' as const };
  const unchanged = ready(value);
  assert.equal(Object.hasOwn(unchanged.update.changes, 'recurrenceRule'), false);
  assert.ok(unchanged.warnings.length > 0);
  const rule = { schedule: { unit: 'week' as const, interval: 1, weekdays: [2] }, end: { kind: 'count' as const, count: 3 } };
  assert.deepEqual(ready({ ...value, recurrenceRule: rule }).update.changes,
    { time: { kind: 'timed', startInstant: '2026-10-20T23:30:17.123Z', endInstant: '2026-10-21T00:30:17.123Z', timeZone: 'UTC' }, recurrenceRule: rule });
  assert.equal(prepareCalendarReschedule({ ...value, eventScope: 'this', recurrenceRule: rule }).ok, false);
});

test('recurring completed task needs scope and patches only dates, retaining captured revision', () => {
  const entry = taskEntry(day('2026-10-20'), null, '2026-10-20');
  if (entry.kind !== 'task') throw new Error('task');
  entry.task = { ...entry.task, status: 'completed', completedAt: now,
    recurrence: { rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 4 } },
      anchorDate: '2026-10-17', anchorTime: null, companion: null, scheduledDate: '2026-10-20', completedCount: 4, ended: true } };
  const value = input(entry, '2026-10-22');
  assert.deepEqual(take(prepareCalendarReschedule(value)), { kind: 'needs-choice', choice: 'task-scope', options: ['current', 'series'] });
  for (const taskScope of ['current', 'series'] as const)
    assert.deepEqual(ready({ ...value, taskScope }).update, { id: id(1), expectedRevision: 7, recurrenceScope: taskScope, changes: { planned: day('2026-10-22') } });
});


test('timed event overlap requires explicit start choice and derives end without a second choice', () => {
  const value = input(eventEntry({ kind: 'timed', startInstant: '2026-10-31T05:15:17.123Z', endInstant: '2026-10-31T05:45:18.456Z', timeZone: 'Asia/Tokyo' }, '2026-10-31'), '2026-11-01', 'America/New_York');
  const pending = take(prepareCalendarReschedule(value));
  assert.equal(pending.kind, 'needs-time');
  if (pending.kind !== 'needs-time') throw new Error('Expected start choice');
  assert.equal(pending.fields.length, 1);
  assert.equal(pending.fields[0]!.field, 'start');
  assert.equal(pending.fields[0]!.resolution.kind, 'ambiguous');
  const draft = ready({ ...value, timeChoices: { start: 'later' } });
  assert.deepEqual(draft.update.changes, { time: { kind: 'timed', startInstant: '2026-11-01T06:15:17.123Z', endInstant: '2026-11-01T06:45:18.456Z', timeZone: 'Asia/Tokyo' } });
});

test('date-only UTC endpoints, impossible clocks and skipped civil display days are rejected safely', () => {
  const value = input(taskEntry(timed('9999-12-30T23:30:00.000Z'), null, '9999-12-30'), '9999-12-31', 'America/New_York');
  assert.equal(prepareCalendarReschedule(value).ok, true);
  assert.equal(prepareCalendarReschedule({ ...value, timeOverrides: { planned: '23:30:00.000' } }).ok, false);
  for (const clock of ['25:00:00.000', '01:30', '02:30:17.1234'])
    assert.equal(prepareCalendarReschedule({ ...value, timeOverrides: { planned: clock } }).ok, false);
  const gap = input(eventEntry({ kind: 'timed', startInstant: '2011-12-29T23:00:00.000Z', endInstant: '2011-12-31T23:00:00.000Z', timeZone: 'UTC' }, '2011-12-30'), '2011-12-31', 'Pacific/Apia');
  assert.equal(prepareCalendarReschedule(gap).ok, false);
});

test('explicitly displayed archived project tasks remain editable with no unrelated patch fields', () => {
  const entry = taskEntry(day('2026-10-20'), null, '2026-10-20');
  if (entry.kind !== 'task') throw new Error('Expected task');
  entry.project = { id: id(3), name: 'Archive', category: 'other', status: 'archived', archivedAt: now, revision: 1, createdAt: now, updatedAt: now };
  entry.task.projectId = id(3);
  const value = input(entry, '2026-10-21'); value.snapshot.includeArchived = true;
  const before = structuredClone(value), draft = ready(value);
  assert.deepEqual(draft.preview, { before: { planned: day('2026-10-20') }, after: { planned: day('2026-10-21') }, scope: 'single', basis: 'entry' });
  assert.deepEqual(draft.update, { id: id(1), expectedRevision: 7, changes: { planned: day('2026-10-21') } });
  assert.deepEqual(value, before);
});


test('ordinary event rescheduling cannot introduce or alter recurrence', () => {
  const value = input(eventEntry(allDay('2026-10-20'), '2026-10-20'), '2026-10-21');
  for (const recurrenceRule of [recurrence.rule, null])
    assert.equal(prepareCalendarReschedule({ ...value, recurrenceRule }).ok, false);
});

test('display membership matches disjoint civil dates after a midnight rollback', () => {
  const time: CalendarEventTime = { kind: 'timed', startInstant: '1987-10-25T03:30:00.000Z', endInstant: '1987-10-25T03:40:00.000Z', timeZone: 'UTC' };
  const actual = input(eventEntry(time, '1987-10-24'), '1987-10-26', 'America/Goose_Bay');
  assert.equal(ready(actual).kind, 'ready');
  const falseDay = input(eventEntry(time, '1987-10-25'), '1987-10-26', 'America/Goose_Bay');
  assert.equal(prepareCalendarReschedule(falseDay).ok, false);
});
