import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { TaskCore } from '../src/main/task-core';
import { createScheduleClient } from '../src/client/schedule-client';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { CalendarEventsClient } from '../src/contracts/calendar-events';
import type { ProjectsClient } from '../src/contracts/organization';
import type { ScheduleClient } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';
const id = (n: number) => `8b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T12:00:00.000Z';
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
type Clients = { calendarEvents: Pick<CalendarEventsClient, 'create' | 'get' | 'update' | 'delete'>;
  projects: Pick<ProjectsClient, 'create' | 'setArchived'>; schedule: Pick<ScheduleClient, 'calendar' | 'today'> };
async function make(t: TestContext, backend: 'Mock' | 'SQLite' | 'Worker'): Promise<Clients> {
  if (backend === 'Mock') return createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'reipanel-calendar-recurrence-parity-'));
  const databasePath = path.join(directory, 'data.sqlite');
  if (backend === 'SQLite') {
    const store = new TaskStore({ databasePath, now: () => now, timeZone: () => 'UTC' });
    t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
    return { calendarEvents: { create: async input => store.calendarEvents.create(input), get: async input => store.calendarEvents.get(input),
      update: async input => { const result = store.calendarEvents.update(input);
        return result.ok ? { ok: true, value: { event: result.value, cleanupPending: false } } : result; },
      delete: async input => { const result = store.calendarEvents.delete(input);
        return result.ok ? { ok: true, value: { ...result.value, cleanupPending: false } } : result; } },
    projects: { create: async input => store.createProject(input), setArchived: async input => store.setProjectArchived(input) },
    schedule: { calendar: async input => store.schedule.calendar(input), today: async input => store.schedule.today(input) } };
  }
  const core = new TaskCore({ workerPath: path.join(__dirname, 'schedule-parity-worker.cjs'), databasePath, onChanged: () => {} });
  t.after(async () => { await core.close(); await rm(directory, { recursive: true, force: true }); });
  take(await core.info());
  const onChanged = (_listener: (event: unknown) => void) => () => {};
  return {
    calendarEvents: createCalendarEventsClient({ onChanged, invoke: (operation, input) => {
      switch (operation) {
        case 'create': return core.request('calendarEvents.create', input);
        case 'get': return core.request('calendarEvents.get', input);
        case 'update': return core.request('calendarEvents.update', input);
        case 'delete': return core.request('calendarEvents.delete', input);
        default: throw new Error('Parity script only uses calendar metadata operations.');
      }
    } }),
    projects: createOrganizationClients({ onChanged, invoke: (operation, input) => core.request(operation, input) }).projects,
    schedule: createScheduleClient({ onChanged, invoke: (operation, input) => core.request(`schedule.${operation}`, input) }),
  };
}
const time = (startDate: string, endDate = startDate) => ({ kind: 'all-day' as const, startDate, endDate });
const daily = { schedule: { unit: 'day' as const, interval: 1 }, end: { kind: 'count' as const, count: 3 } };
async function script(c: Clients) {
  const query = { startDate: '2026-10-22', endDate: '2026-10-22', timeZone: 'UTC', types: ['event' as const] };
  let archived = take(await c.projects.create({ id: id(1), name: 'Root archive' }));
  const active = take(await c.projects.create({ id: id(2), name: 'Actual project' }));
  take(await c.calendarEvents.create({ id: id(3), title: 'Overlap', time: time('2026-10-20', '2026-10-22'), recurrenceRule: daily }));
  let root = take(await c.calendarEvents.create({ id: id(4), projectId: archived.id, title: 'Root', time: time('2026-10-20'), recurrenceRule: daily }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'this', occurrence },
    changes: { title: 'Retain override', projectId: active.id, time: time('2026-11-02') } })).event;
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'all' }, changes: { title: 'New root' } })).event;
  archived = take(await c.projects.setArchived({ id: archived.id, expectedRevision: archived.revision, archived: true }));
  const calendar = take(await c.schedule.calendar(query));
  assert.equal(calendar.entries.length, 3);
  assert.equal(take(await c.schedule.today({ date: query.startDate, timeZone: 'UTC' })).events.length, 3);
  const novemberQuery = { ...query, startDate: '2026-11-02', endDate: '2026-11-02', project: { kind: 'project' as const, projectId: active.id } };
  const november = take(await c.schedule.calendar(novemberQuery));
  assert.equal(november.entries.length, 1);
  assert.equal(take(await c.calendarEvents.get({ id: root.id, occurrence })).title, 'Retain override');
  const scopeError = await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, changes: { title: 'Missing scope' } });
  assert.equal(scopeError.ok, false);
  take(await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision,
    target: { scope: 'future', occurrence: { segmentId: 1, originalDate: '2026-10-21' } } }));
  assert.equal(take(await c.schedule.calendar(novemberQuery)).entries.length, 1);
  const workdays = take(await c.calendarEvents.create({ id: id(5), title: 'Makeup Saturday', time: time('2026-10-09'), recurrenceRule:
    { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 3 } } }));
  const workdayCalendar = take(await c.schedule.calendar({ ...query, startDate: '2026-10-09', endDate: '2026-10-12' }));
  assert.deepEqual(workdayCalendar.entries.map(entry => entry.date), ['2026-10-09', '2026-10-10', '2026-10-12']);
  assert.equal(workdayCalendar.holidays, null); assert.deepEqual(workdayCalendar.recurrenceCoverage.missingYears, []);
  assert.equal(take(await c.calendarEvents.get({ id: workdays.id })).revision, 1);
  take(await c.calendarEvents.create({ id: id(6), title: 'Missing history', time: time('2024-10-21'), recurrenceRule:
    { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 900 } } }));
  const missing = take(await c.schedule.calendar(query)).recurrenceCoverage;
  assert.deepEqual(missing.missingYears, [2024]);
  return { calendar, november, workdayCalendar, missing, scopeError: scopeError.ok ? null : scopeError.error.code };
}
test('SQLite and Worker execute the same recurrence script and return the same schedule snapshots as Mock', async t => {
  const reference = await script(await make(t, 'Mock'));
  for (const backend of ['SQLite', 'Worker'] as const) assert.deepEqual(await script(await make(t, backend)), reference, backend);
});

async function rescheduleSelected(c: Clients, moved: boolean) {
  const project = take(await c.projects.create({ id: id(1), name: 'Selected project' }));
  let root = take(await c.calendarEvents.create({ id: id(2), title: 'Daily', time: time('2026-10-19'),
    recurrenceRule: { ...daily, end: { kind: 'count', count: 5 } } }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'this', occurrence },
    changes: { title: 'Selected title', projectId: project.id, markdown: 'Selected body', ...(moved ? { time: time('2026-10-25') } : {}) } })).event;
  for (const [originalDate, date] of [['2026-10-19', '2026-11-10'], ['2026-10-21', '2026-10-01']]) {
    root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision,
      target: { scope: 'this', occurrence: { segmentId: 1, originalDate: originalDate! } }, changes: { time: time(date!) } })).event;
  }
  take(await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision,
    target: { scope: 'this', occurrence: { segmentId: 1, originalDate: '2026-10-22' } } }));
  root = take(await c.calendarEvents.get({ id: root.id }));
  const revision = root.revision;
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: revision,
    target: { scope: 'future', occurrence }, changes: { time: time('2026-10-27') } })).event;
  assert.equal(root.revision, revision + 1);
  const selected = take(await c.calendarEvents.get({ id: root.id, occurrence }));
  assert.deepEqual(selected.time, time('2026-10-27'));
  assert.deepEqual(selected.recurrence?.occurrence, occurrence);
  assert.equal(selected.title, 'Selected title'); assert.equal(selected.projectId, project.id); assert.equal(selected.markdown, 'Selected body');
  const calendar = take(await c.schedule.calendar({
    startDate: '2026-10-01', endDate: '2026-11-30', timeZone: 'UTC', types: ['event'],
  }));
  const entries = calendar.entries.filter(entry => entry.kind === 'event' && entry.event.id === root.id);
  assert.equal(entries.filter(entry => entry.kind === 'event' && entry.event.recurrence?.occurrence?.segmentId === occurrence.segmentId
    && entry.event.recurrence.occurrence.originalDate === occurrence.originalDate).length, 1);
  assert.equal(entries.filter(entry => entry.date === '2026-10-27').length, 1);
  for (const [originalDate, date] of [['2026-10-19', '2026-11-10'], ['2026-10-21', '2026-10-01']]) {
    assert.deepEqual(take(await c.calendarEvents.get({ id: root.id, occurrence: { segmentId: 1, originalDate: originalDate! } })).time, time(date!));
  }
  const canceled = await c.calendarEvents.get({ id: root.id, occurrence: { segmentId: 1, originalDate: '2026-10-22' } });
  assert.equal(canceled.ok ? undefined : canceled.error.code, 'CALENDAR_OCCURRENCE_NOT_FOUND');
  return { selected, calendar };
}

for (const moved of [true, false]) test(`Mock, SQLite and Worker agree on selected ${moved ? 'moved' : 'metadata-only'} future rescheduling`, async t => {
  const reference = await rescheduleSelected(await make(t, 'Mock'), moved);
  for (const backend of ['SQLite', 'Worker'] as const)
    assert.deepEqual(await rescheduleSelected(await make(t, backend), moved), reference, backend);
});
