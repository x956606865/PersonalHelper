import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEventTimeSchema, calendarEventTimeForDisplay, createCalendarEventSchema,
  updateCalendarEventSchema, listCalendarEventsSchema, calendarImageSchema } from '../src/contracts/calendar-events';
import { resolveLocalTaskTime } from '../src/contracts/task-dates';

const id = (n: number) => `81000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const allDay = { kind: 'all-day' as const, startDate: '2026-10-19', endDate: '2026-10-21' };
const timed = { kind: 'timed' as const, startInstant: '2026-10-19T15:00:00.000Z',
  endInstant: '2026-10-20T01:00:00.000Z', timeZone: 'Asia/Taipei' };

test('calendar time requires inclusive valid civil dates or an ordered pair of actual instants', () => {
  assert.deepEqual(calendarEventTimeSchema.parse(allDay), allDay);
  assert.equal(calendarEventTimeSchema.safeParse({ ...allDay, endDate: allDay.startDate }).success, true);
  assert.equal(calendarEventTimeSchema.safeParse({ ...allDay, endDate: '2026-10-18' }).success, false);
  assert.equal(calendarEventTimeSchema.safeParse({ ...allDay, startDate: '2026-02-29' }).success, false);
  assert.equal(calendarEventTimeSchema.safeParse({ ...timed, endInstant: timed.startInstant }).success, false);
  assert.equal(calendarEventTimeSchema.safeParse({ ...timed, timeZone: '+08:00' }).success, false);
  assert.deepEqual(calendarEventTimeForDisplay({ time: allDay, timeZone: 'America/Los_Angeles' }), { ok: true,
    value: { start: { date: '2026-10-19', time: null, offset: null }, end: { date: '2026-10-21', time: null, offset: null } } });
  const taipei = calendarEventTimeForDisplay({ time: timed, timeZone: 'Asia/Taipei' });
  const utc = calendarEventTimeForDisplay({ time: timed, timeZone: 'UTC' });
  assert.ok(taipei.ok && utc.ok);
  assert.equal(taipei.value.start.time, '23:00'); assert.equal(taipei.value.end.date, '2026-10-20');
  assert.equal(utc.value.start.time, '15:00'); assert.equal(timed.startInstant, '2026-10-19T15:00:00.000Z');
  assert.deepEqual(resolveLocalTaskTime({ localDateTime: '2026-03-08T02:30', timeZone: 'America/New_York' }),
    { ok: true, value: { kind: 'nonexistent' } });
  const repeated = resolveLocalTaskTime({ localDateTime: '2026-11-01T01:30', timeZone: 'America/New_York' });
  assert.ok(repeated.ok && repeated.value.kind === 'ambiguous');
  assert.notEqual(repeated.value.choices[0].instant, repeated.value.choices[1].instant);
});

test('calendar CRUD accepts a project and Markdown, excludes completion/reminders and binds list cursors', () => {
  const created = createCalendarEventSchema.parse({ id: id(1), title: '  会议  ', time: timed });
  assert.equal(created.title, '会议'); assert.equal(created.projectId, null); assert.equal(created.markdown, '');
  for (const extra of [{ completed: true }, { reminder: 10 }, { recurrence: {} }])
    assert.equal(createCalendarEventSchema.safeParse({ ...created, ...extra }).success, false);
  assert.equal(updateCalendarEventSchema.safeParse({ id: id(1), expectedRevision: 1, changes: {} }).success, false);
  const cursor = { project: { kind: 'project', projectId: id(2) }, includeArchived: false,
    updatedAt: '2026-10-19T01:00:00.000Z', id: id(1) };
  assert.equal(listCalendarEventsSchema.safeParse({ project: cursor.project, cursor }).success, true);
  assert.equal(listCalendarEventsSchema.safeParse({ cursor }).success, false);
  assert.equal(listCalendarEventsSchema.safeParse({ project: cursor.project, includeArchived: true, cursor }).success, false);
  const image = { id: id(3), originalName: '图片.png', byteLength: 70, mediaType: 'image/png',
    sha256: 'a'.repeat(64), createdAt: '2026-10-19T01:00:00.000Z' };
  assert.equal(calendarImageSchema.safeParse(image).success, true);
  assert.equal(calendarImageSchema.safeParse({ ...image, mediaType: 'application/octet-stream' }).success, false);
});

test('calendar recurrence requests distinguish root/all from selected occurrence scopes', () => {
  const recurrenceRule = { schedule: { unit: 'day', interval: 2 }, end: { kind: 'count', count: 5 } };
  assert.equal(createCalendarEventSchema.safeParse({ id: id(1), title: 'Series', time: allDay, recurrenceRule }).success, true);
  const occurrence = { segmentId: 1, originalDate: '2026-10-19' };
  assert.equal(updateCalendarEventSchema.safeParse({ id: id(1), expectedRevision: 1,
    target: { scope: 'this', occurrence }, changes: { title: 'One' } }).success, true);
  assert.equal(updateCalendarEventSchema.safeParse({ id: id(1), expectedRevision: 1,
    target: { scope: 'this', occurrence }, changes: { recurrenceRule } }).success, false);
  assert.equal(updateCalendarEventSchema.safeParse({ id: id(1), expectedRevision: 1,
    target: { scope: 'all', occurrence }, changes: { title: 'Invalid root context' } }).success, false);
});
