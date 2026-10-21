import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { TaskCore } from '../src/main/task-core';
import { createTasksClient } from '../src/client/tasks-client';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { createScheduleClient } from '../src/client/schedule-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { prepareCalendarReschedule } from '../src/contracts/calendar-rescheduling';
import type { CalendarRescheduleInput } from '../src/contracts/calendar-rescheduling';
import type { TasksClient } from '../src/contracts/tasks';
import type { CalendarEventsClient } from '../src/contracts/calendar-events';
import type { ScheduleClient } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';

const now = '2026-10-19T12:00:00.000Z';
const id = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const day = (date: string) => ({ kind: 'date' as const, date });
const allDay = (startDate: string, endDate = startDate) => ({ kind: 'all-day' as const, startDate, endDate });
const query = { startDate: '2026-10-01', endDate: '2026-11-30', timeZone: 'UTC', types: ['task' as const, 'event' as const] };
type Clients = { tasks: Pick<TasksClient, 'create' | 'get' | 'update' | 'setCompleted'>;
  calendarEvents: Pick<CalendarEventsClient, 'create' | 'get' | 'update'>; schedule: Pick<ScheduleClient, 'calendar' | 'today'>;
  reopen(): Promise<void> };
async function make(t: TestContext, backend: 'Mock' | 'SQLite' | 'Worker'): Promise<Clients> {
  if (backend === 'Mock') return { ...createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' }), reopen: async () => {} };
  const directory = await mkdtemp(path.join(os.tmpdir(), 'reipanel-rescheduling-parity-'));
  const databasePath = path.join(directory, 'data.sqlite');
  if (backend === 'SQLite') {
    const open = () => new TaskStore({ databasePath, now: () => now, timeZone: () => 'UTC' });
    let store = open(); assert.equal(store.schemaVersion, 13);
    t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
    return { tasks: { create: async input => store.create(input), get: async input => store.get(input),
      update: async input => store.update(input), setCompleted: async input => store.setCompleted(input) },
    calendarEvents: { create: async input => store.calendarEvents.create(input), get: async input => store.calendarEvents.get(input),
      update: async input => { const result = store.calendarEvents.update(input);
        return result.ok ? { ok: true, value: { event: result.value, cleanupPending: false } } : result; } },
    schedule: { calendar: async input => store.schedule.calendar(input), today: async input => store.schedule.today(input) },
    reopen: async () => { store.close(); store = open(); assert.equal(store.schemaVersion, 13); } };
  }
  const open = () => new TaskCore({ workerPath: path.join(__dirname, 'schedule-parity-worker.cjs'), databasePath, onChanged: () => {} });
  let core = open(); assert.equal(take(await core.info()).schemaVersion, 13);
  t.after(async () => { await core.close(); await rm(directory, { recursive: true, force: true }); });
  const onChanged = (_listener: (event: unknown) => void) => () => {};
  return { tasks: createTasksClient({ onChanged, invoke: (operation, input) => core.request(operation, input) }),
    calendarEvents: createCalendarEventsClient({ onChanged, invoke: (operation, input) => {
      switch (operation) {
        case 'create': return core.request('calendarEvents.create', input);
        case 'get': return core.request('calendarEvents.get', input);
        case 'update': return core.request('calendarEvents.update', input);
        default: throw new Error('Only metadata operations used.');
      }
    } }), schedule: createScheduleClient({ onChanged, invoke: (operation, input) => core.request(`schedule.${operation}`, input) }),
    reopen: async () => { await core.close(); core = open(); assert.equal(take(await core.info()).schemaVersion, 13); } };
}
async function draft(c: Clients, sourceId: string, grabbedDate: string, targetDate: string,
  choices: Pick<CalendarRescheduleInput, 'taskRole' | 'eventScope'> = {}) {
  const snapshot = take(await c.schedule.calendar(query));
  const entry = snapshot.entries.find(item => item.date === grabbedDate && (item.kind === 'task' ? item.task.id === sourceId : item.kind === 'event' && item.event.id === sourceId));
  assert.ok(entry);
  const result = take(prepareCalendarReschedule({ snapshot, entryKey: entry.key, grabbedDate, targetDate, timeZone: snapshot.timeZone, ...choices }));
  assert.equal(result.kind, 'ready'); if (result.kind !== 'ready') throw new Error('Unprepared'); return result;
}
async function scenario(c: Clients) {
  let task = take(await c.tasks.create({ id: id(1), title: 'Mixed', planned: day('2026-10-20'),
    due: { kind: 'datetime', instant: '2026-10-20T18:30:17.123Z', timeZone: 'Asia/Taipei' } }));
  const merged = await draft(c, task.id, '2026-10-20', '2026-10-22', { taskRole: 'both' });
  assert.equal(merged.source, 'task'); if (merged.source !== 'task') throw new Error('Task draft required');
  task = take(await c.tasks.update(merged.update)); assert.equal(task.revision, 2);
  assert.deepEqual(task.planned, day('2026-10-22'));
  assert.deepEqual(task.due, { kind: 'datetime', instant: '2026-10-22T18:30:17.123Z', timeZone: 'Asia/Taipei' });
  assert.equal(take(await c.schedule.today({ date: '2026-10-22', timeZone: 'UTC' })).todayTasks[0]?.task.id, task.id);
  const split = await draft(c, task.id, '2026-10-22', '2026-10-23', { taskRole: 'planned' });
  if (split.source !== 'task') throw new Error('Task draft required');
  task = take(await c.tasks.update(split.update));
  const rows = take(await c.schedule.calendar(query)).entries.filter(item => item.kind === 'task');
  assert.deepEqual(rows.map(item => [item.date, item.kind === 'task' && item.roles]), [['2026-10-22', ['due']], ['2026-10-23', ['planned']]]);
  const stale = await c.tasks.update(merged.update); assert.equal(stale.ok ? undefined : stale.error.code, 'CONFLICT');
  assert.deepEqual(take(await c.tasks.get({ id: task.id })), task);
  task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));

  const event = take(await c.calendarEvents.create({ id: id(2), title: 'Middle cell', time: allDay('2026-10-19', '2026-10-21') }));
  const middle = await draft(c, event.id, '2026-10-20', '2026-11-01');
  if (middle.source !== 'event') throw new Error('Event draft required');
  const moved = take(await c.calendarEvents.update(middle.update)).event;
  assert.deepEqual(moved.time, allDay('2026-10-31', '2026-11-02'));
  assert.equal(take(await c.schedule.calendar({ ...query, startDate: '2026-10-19', endDate: '2026-10-21' })).entries.length, 0);
  assert.deepEqual(take(await c.calendarEvents.get({ id: event.id })).time, moved.time);
  const timed = take(await c.calendarEvents.create({ id: id(3), title: 'Midnight', time: { kind: 'timed',
    startInstant: '2026-10-19T23:00:17.123Z', endInstant: '2026-10-20T00:00:00.000Z', timeZone: 'Asia/Taipei' } }));
  const midnight = await draft(c, timed.id, '2026-10-19', '2026-10-21');
  if (midnight.source !== 'event') throw new Error('Event draft required');
  take(await c.calendarEvents.update(midnight.update));
  const midnightRows = take(await c.schedule.calendar(query)).entries.filter(item => item.kind === 'event' && item.event.id === timed.id);
  assert.deepEqual(midnightRows.map(item => item.date), ['2026-10-21']);
  assert.deepEqual(midnight.update.changes.time, { kind: 'timed', startInstant: '2026-10-21T23:00:17.123Z', endInstant: '2026-10-22T00:00:00.000Z', timeZone: 'Asia/Taipei' });

  let repeat = take(await c.calendarEvents.create({ id: id(4), title: 'Daily', time: allDay('2026-10-19'),
    recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 4 } } }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  repeat = take(await c.calendarEvents.update({ id: repeat.id, expectedRevision: repeat.revision, target: { scope: 'this', occurrence },
    changes: { time: allDay('2026-10-25'), markdown: 'Retained body', title: 'Retained title' } })).event;
  const future = await draft(c, repeat.id, '2026-10-25', '2026-10-27', { eventScope: 'future' });
  if (future.source !== 'event') throw new Error('Event draft required');
  repeat = take(await c.calendarEvents.update(future.update)).event;
  const selected = take(await c.calendarEvents.get({ id: repeat.id, occurrence }));
  assert.deepEqual(selected.time, allDay('2026-10-27')); assert.deepEqual(selected.recurrence?.occurrence, occurrence);
  assert.equal(selected.markdown, 'Retained body'); assert.equal(selected.title, 'Retained title');
  const repeatedRows = take(await c.schedule.calendar(query)).entries.filter(item => item.kind === 'event' && item.event.id === repeat.id);
  assert.deepEqual(repeatedRows.map(item => item.date), ['2026-10-19', '2026-10-27', '2026-10-28', '2026-10-29']);
  assert.equal(repeatedRows.filter(item => item.kind === 'event' && item.event.recurrence?.occurrence?.originalDate === occurrence.originalDate).length, 1);
  const staleEvent = await c.calendarEvents.update(future.update); assert.equal(staleEvent.ok ? undefined : staleEvent.error.code, 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(take(await c.calendarEvents.get({ id: repeat.id, occurrence })), selected);
  const before = take(await c.schedule.calendar(query));
  const invalid = await c.calendarEvents.update({ id: repeat.id, expectedRevision: repeat.revision, target: { scope: 'future', occurrence },
    changes: { time: allDay('2026-10-28'), recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 2 } } } });
  assert.equal(invalid.ok ? undefined : invalid.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(take(await c.schedule.calendar(query)), before);
  await c.reopen();
  assert.deepEqual(take(await c.schedule.calendar(query)), before);
  assert.deepEqual(take(await c.calendarEvents.get({ id: repeat.id, occurrence })), selected);
  assert.deepEqual(take(await c.tasks.get({ id: task.id })), task);
  return { before, task, selected, midnightRows };
}
test('rescheduling drafts preserve identical source and projection results across Mock, SQLite, Worker and reopen', async t => {
  const reference = await scenario(await make(t, 'Mock'));
  for (const backend of ['SQLite', 'Worker'] as const) assert.deepEqual(await scenario(await make(t, backend)), reference, backend);
});
