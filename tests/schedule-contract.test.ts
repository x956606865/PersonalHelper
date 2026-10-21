import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarQuerySchema, todayQuerySchema, calendarSnapshotSchema, todaySnapshotSchema,
  scheduleTaskSchema, scheduleMilestoneSchema, scheduleChangedEventSchema } from '../src/contracts/schedule';
import { validateScheduleInput, parseScheduleReply, validateScheduleCoreInput, parseScheduleCoreReply,
  scheduleOperationSchema, scheduleCoreOperationSchema, scheduleChannels } from '../src/contracts/schedule-wire';
import { projectHolidays } from '../src/core/holiday-projection';

const id = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', now = `${date}T01:00:00.000Z`;
const request = { startDate: date, endDate: date, timeZone: 'Asia/Shanghai' };
const task = { id: id(1), title: '任务', projectId: null, planned: { kind: 'date' as const, date }, due: null,
  status: 'open' as const, completedAt: null, recurrence: null, canUndoRecurrence: false, source: null,
  revision: 1, createdAt: now, updatedAt: now };
const entry = { kind: 'task' as const, key: `task:${id(1)}:${date}`, date, project: null, task, roles: ['planned' as const] };
const holidays = projectHolidays({ startDate: date, endDate: date }, []);
const recurrenceCoverage = { missingYears: [], dateRangeExceeded: false };
const calendar = { ...request, recurrenceCoverage, types: ['event', 'task', 'milestone'], project: { kind: 'all' }, includeArchived: false, entries: [entry], holidays: null };
const today = { date, recurrenceCoverage, timeZone: 'Asia/Shanghai', taskOrder: { revision: 0 }, events: [], todayTasks: [{ task, project: null }], overdueTasks: [], completedTasks: [], milestones: [], holidays, releases: [] };

test('calendar requests normalize defaults, allow exactly 62 civil days, and distinguish omitted and empty types', () => {
  assert.deepEqual(calendarQuerySchema.parse(request), { ...request, types: ['event', 'task', 'milestone', 'holiday', 'release'],
    project: { kind: 'all' }, includeArchived: false });
  assert.deepEqual(calendarQuerySchema.parse({ ...request, types: [] }).types, []);
  assert.equal(calendarQuerySchema.safeParse({ ...request, startDate: '2026-01-01', endDate: '2026-03-03' }).success, true);
  assert.equal(calendarQuerySchema.safeParse({ ...request, startDate: '2026-01-01', endDate: '2026-03-04' }).success, false);
  for (const extra of [{ endDate: '2026-10-18' }, { startDate: '2026-02-29' }, { startDate: '0000-01-01' },
    { timeZone: '+08:00' }, { timeZone: 'No/Such_Zone' }, { types: ['task', 'task'] }, { types: ['document'] },
    { limit: 20 }, { cursor: null }, { project: { kind: 'list', listId: id(1) } }])
    assert.equal(calendarQuerySchema.safeParse({ ...request, ...extra }).success, false, JSON.stringify(extra));
  assert.equal(todayQuerySchema.safeParse({ date, timeZone: 'UTC', includeArchived: true }).success, false);
  assert.equal(todayQuerySchema.safeParse({ timeZone: 'UTC' }).success, false);
  assert.equal(todayQuerySchema.safeParse({ date, timeZone: 'UTC' }).success, true);
});

test('metadata summaries reject details and inconsistent completion/undo state', () => {
  assert.deepEqual(scheduleTaskSchema.parse(task), task);
  for (const extra of [{ subtasks: [] }, { listIds: [] }, { markdown: '' }, { canUndoRecurrence: true },
    { completedAt: now }, { status: 'completed' }])
    assert.equal(scheduleTaskSchema.safeParse({ ...task, ...extra }).success, false);
  const milestone = { id: id(2), projectId: id(3), title: '目标', targetDate: date,
    status: 'open', achievedAt: null, revision: 1, createdAt: now, updatedAt: now };
  assert.equal(scheduleMilestoneSchema.safeParse(milestone).success, true);
  assert.equal(scheduleMilestoneSchema.safeParse({ ...milestone, taskIds: [] }).success, false);
});

test('snapshot schemas reject mismatched identities, duplicate entries/sections, invalid keys and unknown fields', () => {
  assert.equal(calendarSnapshotSchema.safeParse(calendar).success, true);
  assert.equal(todaySnapshotSchema.safeParse(today).success, true);
  for (const changed of [{ ...entry, key: 'unstable' }, { ...entry, roles: [] },
    { ...entry, roles: ['planned', 'planned'] }, { ...entry, task: { ...task, projectId: id(3) } },
    { ...entry, date: '2026-10-20', key: `task:${id(1)}:2026-10-20` }, { ...entry, unknown: 1 }])
    assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, entries: [changed] }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, entries: [entry, entry] }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, types: [], entries: [entry] }).success, false);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, overdueTasks: today.todayTasks }).success, false);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, completedTasks: today.todayTasks }).success, false);
  const archived = { id: id(3), name: '归档', category: 'other', status: 'archived', archivedAt: now,
    revision: 1, createdAt: now, updatedAt: now };
  const archivedEntry = { ...entry, project: archived, task: { ...task, projectId: id(3) } };
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, entries: [archivedEntry] }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, includeArchived: true, entries: [archivedEntry] }).success, true);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, todayTasks: [{ task: archivedEntry.task, project: archived }] }).success, false);
});

test('schedule wire exposes only two reads and includes holiday invalidations', () => {
  assert.deepEqual(scheduleOperationSchema.options, ['calendar', 'today']);
  assert.deepEqual(scheduleCoreOperationSchema.options, ['schedule.calendar', 'schedule.today']);
  assert.equal(scheduleChannels.calendar, 'schedule:calendar');
  assert.equal(scheduleChannels.today, 'schedule:today');
  assert.equal(validateScheduleInput('calendar', request).ok, true);
  assert.equal(validateScheduleCoreInput('schedule.today', { date, timeZone: 'UTC' }).ok, true);
  assert.equal(validateScheduleInput('today', { date, timeZone: 'UTC', now }).ok, false);
  assert.deepEqual(parseScheduleReply('calendar', { ok: true, value: calendar }), { ok: true, value: calendar });
  assert.deepEqual(parseScheduleCoreReply('schedule.today', { ok: true, value: today }), { ok: true, value: today });
  assert.equal(parseScheduleReply('today', { ok: true, value: calendar }), undefined);
  assert.equal(parseScheduleReply('calendar', { ok: true, value: { ...calendar, nextCursor: null } }), undefined);
  for (const event of [
    { type: 'task.changed', taskId: id(1), revision: 1, reason: 'completed' },
    { type: 'project.changed', projectId: id(3), revision: 1, reason: 'archived' },
    { type: 'calendar-event.changed', eventId: id(2), projectId: null, revision: 1, reason: 'updated' },
    { type: 'milestone.changed', milestoneId: id(2), projectId: id(3), revision: 1, reason: 'achieved' },
    { type: 'holidays.changed', year: 2026, reason: 'updated' },
  ]) assert.equal(scheduleChangedEventSchema.safeParse(event).success, true);
  assert.equal(scheduleChangedEventSchema.safeParse({ type: 'schedule.changed' }).success, false);
});

test('series Schedule entries require an occurrence and distinguish same-root identities', () => {
  const event = { id: id(9), title: 'Repeated', projectId: null, time: { kind: 'all-day', startDate: date, endDate: date },
    revision: 1, createdAt: now, updatedAt: now,
    recurrence: { rule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } },
      occurrence: { segmentId: 1, originalDate: date }, detached: false, coverage: recurrenceCoverage } };
  const one = { kind: 'event', key: `event:${event.id}:1:${date}:${date}`, date, project: null, event };
  const two = { ...one, key: `event:${event.id}:1:2026-10-18:${date}`,
    event: { ...event, recurrence: { ...event.recurrence, occurrence: { segmentId: 1, originalDate: '2026-10-18' } } } };
  assert.equal(todaySnapshotSchema.safeParse({ ...today, events: [one, two] }).success, true);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, events: [one, one] }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, entries: [one, two] }).success, true);
  const root = { ...one, key: `event:${event.id}:${date}`, event: { ...event, recurrence: { ...event.recurrence, occurrence: null } } };
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, entries: [root] }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, recurrenceCoverage: undefined }).success, false);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, recurrenceCoverage: { missingYears: [2026, 2025], dateRangeExceeded: false } }).success, false);
});
