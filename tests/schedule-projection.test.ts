import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarQuerySchema, todayQuerySchema, calendarSnapshotSchema, todaySnapshotSchema } from '../src/contracts/schedule';
import type { ScheduleTask, ScheduleMilestone } from '../src/contracts/schedule';
import type { CalendarEventSummary, CalendarEventTime } from '../src/contracts/calendar-events';
import type { Project } from '../src/contracts/organization';
import type { TaskDate } from '../src/contracts/task-dates';
import type { Task } from '../src/contracts/tasks';
import type { Milestone } from '../src/contracts/milestones';
import { projectCalendar, projectToday, scheduleUtcBounds, toScheduleTask, toScheduleMilestone } from '../src/core/schedule-projection';
import type { ScheduleSources } from '../src/core/schedule-projection';

const id = (n: number) => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', now = `${date}T01:00:00.000Z`, zone = 'Asia/Shanghai';
const day = (date: string): TaskDate => ({ kind: 'date', date });
const timed = (instant: string): TaskDate => ({ kind: 'datetime', instant, timeZone: 'UTC' });
const task = (n: number, changes: Partial<ScheduleTask> = {}): ScheduleTask => ({ id: id(n), title: `任务 ${n}`,
  projectId: null, planned: null, due: null, recurrence: null, canUndoRecurrence: false, source: null, status: 'open', completedAt: null,
  revision: 1, createdAt: now, updatedAt: now, ...changes } as ScheduleTask);
const milestone = (n: number, changes: Partial<ScheduleMilestone> = {}): ScheduleMilestone => ({ id: id(n), title: `目标 ${n}`,
  projectId: id(100), targetDate: date, status: 'open', achievedAt: null, revision: 1, createdAt: now, updatedAt: now,
  ...changes } as ScheduleMilestone);
const project = (archived = false): Project => ({ id: id(100), name: '项目', category: 'other', revision: 1, createdAt: now,
  updatedAt: now, ...(archived ? { status: 'archived', archivedAt: now } : { status: 'active', archivedAt: null }) });
const event = (n: number, time: CalendarEventTime, projectId: string | null = null): CalendarEventSummary => ({
  id: id(n), title: `日程 ${n}`, projectId, time, recurrence: null, revision: 1, createdAt: now, updatedAt: now });
const allDay = (startDate = date, endDate = startDate): CalendarEventTime => ({ kind: 'all-day', startDate, endDate });
const interval = (startInstant: string, endInstant: string): CalendarEventTime => ({ kind: 'timed', startInstant, endInstant, timeZone: 'UTC' });
const sources = (changes: Partial<ScheduleSources> = {}): ScheduleSources => ({ tasks: [], events: [], milestones: [], projects: [project()], ...changes });
const calendar = (source: ScheduleSources, changes = {}) => projectCalendar(source,
  calendarQuerySchema.parse({ startDate: date, endDate: date, timeZone: zone, ...changes }));
const today = (source: ScheduleSources, changes = {}) => projectToday(source, todayQuerySchema.parse({ date, timeZone: zone, ...changes }));
const keys = (result: ReturnType<typeof calendar>) => result.entries.map((entry) => entry.key);
const taskIds = (items: ReturnType<typeof today>['todayTasks']) => items.map((item) => item.task.id);

test('AE1: viewer-local planned and due merge with original fields and roles, and split when the viewer zone changes', () => {
  const original = task(1, { planned: timed(now), due: day(date) });
  const shanghai = calendar(sources({ tasks: [original] }));
  assert.deepEqual(shanghai.entries, [{ kind: 'task', key: `task:${id(1)}:${date}`, date,
    project: null, task: original, roles: ['planned', 'due'] }]);
  const losAngeles = calendar(sources({ tasks: [original] }), { startDate: '2026-10-18', timeZone: 'America/Los_Angeles' });
  assert.deepEqual(losAngeles.entries.map((entry) => entry.kind === 'task' && [entry.date, entry.roles]),
    [['2026-10-18', ['planned']], ['2026-10-19', ['due']]]);
});

test('AE2: timed intervals ending at local midnight omit the next day, all-day ranges include it', () => {
  const source = sources({ events: [event(1, interval('2026-10-19T15:00:00.000Z', '2026-10-19T16:00:00.000Z')),
    event(2, allDay(date, '2026-10-20'))] });
  assert.deepEqual(keys(calendar(source, { endDate: '2026-10-20' })),
    [`event:${id(2)}:2026-10-19`, `event:${id(1)}:2026-10-19`, `event:${id(2)}:2026-10-20`]);
  assert.equal(today(source).events.length, 2);
});

test('AE3: today wins over old dates and an earlier time today remains in todayTasks', () => {
  const source = sources({ tasks: [task(1, { planned: day('2026-10-18'), due: day(date) }),
    task(2, { due: timed(now) }), task(3, { due: day('2026-10-17') }), task(4), task(5, { planned: day('2026-10-20') })] });
  const result = today(source);
  assert.deepEqual(taskIds(result.todayTasks), [id(1), id(2)]);
  assert.deepEqual(taskIds(result.overdueTasks), [id(3)]);
  assert.deepEqual(result.completedTasks, []);
});

test('AE4: ordinary completion from any entry includes undated/future tasks only on its viewer-local day; undo regroups', () => {
  const undated = task(1, { status: 'completed', completedAt: now });
  const source = sources({ tasks: [undated, task(2, { planned: day('2026-12-31'), status: 'completed', completedAt: '2026-10-19T02:00:00.000Z' }),
    task(3, { due: day(date), status: 'completed', completedAt: '2026-10-18T01:00:00.000Z' })] });
  assert.deepEqual(taskIds(today(source).completedTasks), [id(2), id(1)]);
  assert.deepEqual(today(source, { date: '2026-10-20' }).completedTasks, []);
  assert.deepEqual(taskIds(today(source, { date: '2026-10-18', timeZone: 'America/Los_Angeles' }).completedTasks), [id(2), id(1)]);
  assert.deepEqual(today(sources({ tasks: [{ ...undated, status: 'open', completedAt: null }] })).todayTasks, []);
  assert.deepEqual(keys(calendar(source)), [`task:${id(3)}:${date}`]);
});

test('AE5: today target always remains, past targets keep open or achieved-today, null/future targets stay absent', () => {
  const source = sources({ milestones: [milestone(1, { status: 'achieved', achievedAt: '2026-10-18T01:00:00.000Z' }),
    milestone(2, { targetDate: '2026-10-18', status: 'achieved', achievedAt: now }),
    milestone(3, { targetDate: '2026-10-17' }), milestone(4, { targetDate: null, status: 'achieved', achievedAt: now }),
    milestone(5, { targetDate: '2026-10-20', status: 'achieved', achievedAt: now }),
    milestone(6, { targetDate: '2026-10-18', status: 'achieved', achievedAt: '2026-10-18T01:00:00.000Z' })] });
  assert.deepEqual(today(source).milestones.map((item) => item.milestone.id), [id(3), id(2), id(1)]);
  assert.deepEqual(today(source, { date: '2026-10-20' }).milestones.map((item) => item.milestone.id), [id(3), id(5)]);
  assert.deepEqual(keys(calendar(source)), [`milestone:${id(1)}:${date}`]);
  const reopened = { ...source.milestones[1]!, status: 'open' as const, achievedAt: null };
  assert.deepEqual(today(sources({ milestones: [reopened] }), { date: '2026-10-20' }).milestones.map((item) => item.milestone.id), [id(2)]);
});

test('AE6: archive overrides every Today section, calendar toggle and project/type filters operate on all sources', () => {
  const source = sources({ projects: [project(true)], events: [event(1, allDay(), id(100))], milestones: [milestone(2)],
    tasks: [task(3, { projectId: id(100), due: day(date) }), task(4, { projectId: id(100), due: day('2026-10-18') }),
      task(5, { projectId: id(100), status: 'completed', completedAt: now }), task(6, { due: day(date) })] });
  const result = today(source);
  assert.deepEqual([result.events, result.overdueTasks, result.completedTasks, result.milestones], [[], [], [], []]);
  assert.deepEqual(taskIds(result.todayTasks), [id(6)]);
  assert.deepEqual(keys(calendar(source)), [`task:${id(6)}:${date}`]);
  assert.equal(calendar(source, { includeArchived: true }).entries.length, 4);
  assert.deepEqual(keys(calendar(source, { includeArchived: true, project: { kind: 'unassigned' } })), [`task:${id(6)}:${date}`]);
  assert.equal(calendar(source, { includeArchived: true, project: { kind: 'project', projectId: id(100) } }).entries.length, 3);
  assert.deepEqual(keys(calendar(source, { includeArchived: true, types: ['milestone'] })), [`milestone:${id(2)}:${date}`]);
  assert.deepEqual(calendar(source, { includeArchived: true, types: [] }).entries, []);
  assert.equal(today({ ...source, projects: [project()] }).events.length, 1);
});

test('current recurrence alone is projected, including final completed row in Calendar but never Today completedTasks', () => {
  const recurrence = { rule: { mode: 'fixed' as const, anchor: 'planned' as const, schedule: { unit: 'day' as const, interval: 1 },
    end: { kind: 'count' as const, count: 2 } }, anchorDate: '2026-10-18', anchorTime: null, companion: null,
    scheduledDate: date, completedCount: 1, ended: false };
  const source = sources({ tasks: [task(1, { planned: day(date), recurrence, canUndoRecurrence: true }),
    task(2, { planned: day(date), recurrence: { ...recurrence, completedCount: 2, ended: true },
      canUndoRecurrence: true, status: 'completed', completedAt: now })] });
  assert.deepEqual(keys(calendar(source, { startDate: '2026-10-18', endDate: '2026-10-21' })),
    [`task:${id(1)}:${date}`, `task:${id(2)}:${date}`]);
  assert.deepEqual(taskIds(today(source).todayTasks), [id(1)]);
  assert.deepEqual(today(source).completedTasks, []);
});

test('DST day boundaries use 23/25 actual hours and repeated clock times sort by actual instant', () => {
  assert.deepEqual(scheduleUtcBounds({ startDate: '2026-03-08', endDate: '2026-03-08', timeZone: 'America/New_York' }),
    { startInstant: '2026-03-08T05:00:00.000Z', endInstant: '2026-03-09T04:00:00.000Z', empty: false });
  assert.deepEqual(scheduleUtcBounds({ startDate: '2026-11-01', endDate: '2026-11-01', timeZone: 'America/New_York' }),
    { startInstant: '2026-11-01T04:00:00.000Z', endInstant: '2026-11-02T05:00:00.000Z', empty: false });
  for (const [date, start, end] of [['2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
    ['2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z']]) {
    assert.deepEqual(calendar(sources({ events: [event(1, interval(start!, end!))] }), {
      startDate: date, endDate: date, timeZone: 'America/New_York' }).entries.map((entry) => entry.date), [date]);
  }
  const source = sources({ tasks: [task(2, { due: timed('2026-11-01T06:15:00.000Z') }), task(1, { due: timed('2026-11-01T05:45:00.000Z') })] });
  assert.deepEqual(taskIds(today(source, { date: '2026-11-01', timeZone: 'America/New_York' }).todayTasks), [id(1), id(2)]);
});

test('skipped civil day carries only date-only content and has an empty UTC window', () => {
  const source = sources({ tasks: [task(1, { due: day('2011-12-30') }), task(2, { due: timed('2011-12-30T10:00:00.000Z') })],
    events: [event(3, allDay('2011-12-29', '2011-12-31')), event(4, interval('2011-12-29T10:00:00.000Z', '2011-12-31T10:00:00.000Z'))] });
  assert.deepEqual(scheduleUtcBounds({ startDate: '2011-12-30', endDate: '2011-12-30', timeZone: 'Pacific/Apia' }),
    { startInstant: '2011-12-30T10:00:00.000Z', endInstant: '2011-12-30T10:00:00.000Z', empty: true });
  assert.deepEqual(keys(calendar(source, { startDate: '2011-12-30', endDate: '2011-12-30', timeZone: 'Pacific/Apia' })),
    [`event:${id(3)}:2011-12-30`, `task:${id(1)}:2011-12-30`]);
});

test('midnight rollback assigns disjoint parts of a civil date once and excludes the intervening date', () => {
  const timeZone = 'America/Goose_Bay', startDate = '1987-10-24', endDate = '1987-10-25';
  const source = sources({ events: [event(1, interval('1987-10-25T03:30:00.000Z', '1987-10-25T03:40:00.000Z')),
    event(2, interval('1987-10-25T03:00:00.000Z', '1987-10-25T03:01:00.000Z')),
    event(3, interval('1987-10-25T02:59:00.000Z', '1987-10-25T04:01:00.000Z'))] });
  assert.deepEqual(scheduleUtcBounds({ startDate, endDate: startDate, timeZone }),
    { startInstant: '1987-10-24T03:00:00.000Z', endInstant: '1987-10-25T04:00:00.000Z', empty: false });
  assert.deepEqual(keys(calendar(source, { startDate, endDate, timeZone })),
    [`event:${id(3)}:${startDate}`, `event:${id(1)}:${startDate}`, `event:${id(2)}:${endDate}`, `event:${id(3)}:${endDate}`]);
  assert.deepEqual(today(source, { date: startDate, timeZone }).events.map((entry) => entry.event.id), [id(3), id(1)]);
  assert.deepEqual(today(source, { date: endDate, timeZone }).events.map((entry) => entry.event.id), [id(2), id(3)]);
});

test('year boundaries never emit expanded civil dates or compare expanded years lexically; UTC candidates remain SQL-safe', () => {
  assert.deepEqual(scheduleUtcBounds({ startDate: '0001-01-01', endDate: '0001-01-01', timeZone: 'Etc/GMT-14' }),
    { startInstant: null, endInstant: '0001-01-01T10:00:00.000Z', empty: false });
  assert.deepEqual(scheduleUtcBounds({ startDate: '9999-12-31', endDate: '9999-12-31', timeZone: 'Etc/GMT+12' }),
    { startInstant: '9999-12-31T12:00:00.000Z', endInstant: null, empty: false });
  const early = sources({ tasks: [task(1, { due: timed('0001-01-01T00:00:00.000Z') }), task(2, { due: day('0001-01-01') })],
    events: [event(3, interval('0001-01-01T00:00:00.000Z', '0001-01-02T00:00:00.000Z'))] });
  assert.deepEqual(keys(calendar(early, { startDate: '0001-01-01', endDate: '0001-01-01', timeZone: 'Etc/GMT+12' })),
    [`task:${id(2)}:0001-01-01`, `event:${id(3)}:0001-01-01`]);
  assert.deepEqual(taskIds(today(early, { date: '0001-01-01', timeZone: 'Etc/GMT+12' }).overdueTasks), [id(1)]);
  const late = sources({ tasks: [task(1, { due: timed('9999-12-31T23:00:00.000Z') })],
    events: [event(2, interval('9999-12-31T00:00:00.000Z', '9999-12-31T23:59:59.999Z'))] });
  assert.deepEqual(keys(calendar(late, { startDate: '9999-12-31', endDate: '9999-12-31', timeZone: 'Etc/GMT-14' })), [`event:${id(2)}:9999-12-31`]);
  assert.deepEqual(today(late, { date: '9999-12-31', timeZone: 'Etc/GMT-14' }).overdueTasks, []);
});

test('multi-millennial events expand only the queried days and snapshots return all 250+ matching entries', () => {
  const source = sources({ events: [event(1, allDay('0001-01-01', '9999-12-31')),
    event(2, interval('0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z'))],
    tasks: Array.from({ length: 250 }, (_, index) => task(index + 10, { due: day(date) })) });
  const result = calendar(source);
  assert.equal(result.entries.length, 252);
  assert.equal(calendarSnapshotSchema.safeParse(result).success, true);
  assert.equal(today(source).todayTasks.length, 250);
  assert.equal(todaySnapshotSchema.safeParse(today(source)).success, true);
  assert.equal(calendar(source, { startDate: '2026-01-01', endDate: '2026-03-03' }).entries.length, 124);
  assert.deepEqual(calendar(sources()).entries, []);
});

test('sorting is independent of source order, uses each role earliest visible time and preserves all source data', () => {
  const source = sources({ tasks: [task(9, { due: timed('2026-10-19T02:00:00.000Z'), planned: timed(now) }),
    task(8, { due: day(date) }), task(7, { due: timed(now) })],
    events: [event(6, interval('2026-10-18T12:00:00.000Z', '2026-10-19T12:00:00.000Z')), event(5, allDay())],
    milestones: [milestone(4)] });
  const before = structuredClone(source);
  const shuffled = { ...source, tasks: [...source.tasks].reverse(), events: [...source.events].reverse() };
  assert.deepEqual(keys(calendar(source)), [`event:${id(5)}:${date}`, `task:${id(8)}:${date}`, `milestone:${id(4)}:${date}`,
    `event:${id(6)}:${date}`, `task:${id(7)}:${date}`, `task:${id(9)}:${date}`]);
  assert.deepEqual(calendar(source), calendar(shuffled));
  assert.deepEqual(today(source), today(shuffled));
  assert.deepEqual(source, before);
  const old = sources({ tasks: [task(1, { due: day('2026-10-18'), planned: day('2026-10-15') }),
    task(2, { due: day('2026-10-16') }), task(3, { due: timed('2026-10-15T01:00:00.000Z') })] });
  assert.deepEqual(taskIds(today(old).overdueTasks), [id(1), id(3), id(2)]);
});

test('source adapters remove details without changing original metadata or source objects', () => {
  const originalTask: Task = { ...task(1), subtasks: [], listIds: [id(2)] };
  const originalMilestone: Milestone = { ...milestone(3), taskIds: [id(1)] };
  assert.deepEqual(toScheduleTask(originalTask), task(1));
  assert.deepEqual(toScheduleMilestone(originalMilestone), milestone(3));
  assert.deepEqual(originalTask.listIds, [id(2)]);
  assert.deepEqual(originalMilestone.taskIds, [id(1)]);
});
