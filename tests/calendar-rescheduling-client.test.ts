import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalendarReschedulingExample } from '../src/examples/calendar-rescheduling-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { CalendarRescheduleInput } from '../src/contracts/calendar-rescheduling';
import type { CalendarQueryInput, CalendarSnapshot } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';
import type { Task, TasksClient } from '../src/contracts/tasks';

const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-20T00:00:00.000Z';
const query: CalendarQueryInput = { startDate: '2026-10-01', endDate: '2026-11-30', timeZone: 'UTC', types: ['task', 'event', 'milestone'] };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const day = (date: string) => ({ kind: 'date' as const, date });
function intent(snapshot: CalendarSnapshot, sourceId: string, grabbedDate: string, targetDate: string): CalendarRescheduleInput {
  const entry = snapshot.entries.find(item => item.date === grabbedDate && (item.kind === 'task' ? item.task.id === sourceId : item.kind === 'event' && item.event.id === sourceId));
  assert.ok(entry); return { snapshot, entryKey: entry.key, grabbedDate, targetDate, timeZone: snapshot.timeZone };
}
async function setup() {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Mixed dates', planned: day('2026-10-20'),
    due: { kind: 'datetime', instant: '2026-10-20T18:30:17.123Z', timeZone: 'Asia/Taipei' } }));
  let writes = 0;
  const tasks: TasksClient = { ...workspace.tasks, update: input => { writes++; return workspace.tasks.update(input); } };
  const view = createCalendarReschedulingExample({ ...workspace, tasks }, query);
  await view.ready;
  return { workspace, view, task, writes: () => writes };
}

test('merged fields require a choice, save atomically, and ignore repeated submit', async () => {
  const { workspace, view, task, writes } = await setup();
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'));
    const preparation = view.getState().preparation;
    assert.equal(preparation?.ok && preparation.value.kind, 'needs-choice');
    await view.submit(); assert.equal(writes(), 0);
    await view.choose({ taskRole: 'both' });
    await Promise.all([view.submit(), view.submit()]);
    assert.equal(writes(), 1);
    const saved = take(await workspace.tasks.get({ id: task.id }));
    assert.equal(saved.revision, task.revision + 1); assert.deepEqual(saved.planned, day('2026-10-22'));
    assert.deepEqual(saved.due, { kind: 'datetime', instant: '2026-10-22T18:30:17.123Z', timeZone: 'Asia/Taipei' });
    assert.equal(view.getState().phase, 'saved');
    await view.submit(); assert.equal(writes(), 1);
  } finally { view.dispose(); }
});

test('unrelated invalidations refresh without discarding choices; related edits invalidate the original version', async () => {
  const { workspace, view, task, writes } = await setup();
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'), taskRole: 'both' });
    take(await workspace.tasks.create({ id: id(2), title: 'Other', due: day('2026-10-23') }));
    await view.whenIdle();
    assert.equal(view.getState().phase, 'draft'); assert.equal(view.getState().input?.taskRole, 'both');
    const preparation = view.getState().preparation;
    assert.ok(preparation?.ok && preparation.value.kind === 'ready');
    assert.equal(preparation.value.update.expectedRevision, task.revision);
    take(await workspace.tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: 'Other window' } }));
    await view.whenIdle();
    assert.equal(view.getState().phase, 'invalidated');
    await view.submit(); assert.equal(writes(), 0);
  } finally { view.dispose(); }
});

test('a Today ordering save refreshes the calendar without invalidating its rescheduling draft', async () => {
  const { workspace, view, task, writes } = await setup();
  try {
    take(await workspace.tasks.create({ id: id(2), title: 'Second task', planned: day('2026-10-20') }));
    await view.whenIdle();
    await view.begin({ ...intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'), taskRole: 'both' });
    const context = { date: '2026-10-20', timeZone: 'UTC' };
    const snapshot = take(await workspace.schedule.today(context));
    take(await workspace.todayOrdering.reorder({ ...context, expectedRevision: 0,
      taskIds: snapshot.todayTasks.map(entry => entry.task.id).reverse() }));
    await view.whenIdle();
    assert.equal(view.getState().phase, 'draft');
    assert.equal(view.getState().input?.taskRole, 'both');
    assert.equal(writes(), 0);
  } finally { view.dispose(); }
});

test('a committed write with a lost reply reads back without replaying', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Lost reply', planned: day('2026-10-20') }));
  let writes = 0;
  const tasks: TasksClient = { ...workspace.tasks, update: async input => {
    writes++; take(await workspace.tasks.update(input));
    return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'Lost reply' } };
  } };
  const view = createCalendarReschedulingExample({ ...workspace, tasks }, query); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'));
    await view.submit(); await view.submit();
    const state = view.getState();
    assert.equal(writes, 1); assert.equal(state.phase, 'unknown');
    assert.ok(state.readback?.ok); assert.deepEqual((state.readback.value as Task).planned, day('2026-10-22'));
    assert.equal(state.write?.ok, false);
  } finally { view.dispose(); }
});

const allDay = (date: string) => ({ kind: 'all-day' as const, startDate: date, endDate: date });
const daily = { schedule: { unit: 'day' as const, interval: 1 }, end: { kind: 'count' as const, count: 4 } };

test('AE6 a weekly rule rejection retains intent and repairs time plus an explicit new count in one write', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Monday', time: allDay('2026-10-19'),
    recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 8 } } }));
  const calls: Parameters<typeof workspace.calendarEvents.update>[0][] = [];
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    update: input => { calls.push(structuredClone(input)); return workspace.calendarEvents.update(input); } } }, query);
  await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(query)), event.id, '2026-10-19', '2026-10-20'), eventScope: 'future' });
    const rejected = await view.submit(); assert.ok(rejected && !rejected.ok && rejected.error.code === 'VALIDATION_ERROR');
    assert.equal(view.getState().phase, 'rejected');
    assert.equal(Object.hasOwn(calls[0]!.changes, 'recurrenceRule'), false);
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id })).time, allDay('2026-10-19'));
    assert.equal(take(await workspace.calendarEvents.get({ id: event.id })).revision, event.revision);
    const rule = { schedule: { unit: 'week' as const, interval: 1, weekdays: [2] }, end: { kind: 'count' as const, count: 3 } };
    await view.choose({ recurrenceRule: rule }); take((await view.submit())!);
    assert.equal(calls.length, 2); assert.deepEqual(calls[1]!.changes, { time: allDay('2026-10-20'), recurrenceRule: rule });
    assert.equal(take(await workspace.calendarEvents.get({ id: event.id })).revision, event.revision + 1);
    assert.deepEqual(take(await workspace.schedule.calendar(query)).entries.map(item => item.date), ['2026-10-20', '2026-10-27', '2026-11-03']);
  } finally { view.dispose(); }
});

for (const scope of ['current', 'series'] as const) test(`AE7 ${scope} preserves count, changes the proper template and clears undo only for a real edit`, async () => {
  const workspace = createMockWorkspaceClient({ now: () => '2026-10-19T00:00:00.000Z', timeZone: () => 'UTC' });
  let task = take(await workspace.tasks.create({ id: id(1), title: 'Repeat', planned: day('2026-10-19') }));
  task = take(await workspace.tasks.setRecurrence({ id: task.id, expectedRevision: task.revision,
    rule: { mode: 'fixed', anchor: 'planned', ...daily } }));
  task = take(await workspace.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  assert.equal(task.canUndoRecurrence, true);
  let writes = 0;
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks,
    update: input => { writes++; return workspace.tasks.update(input); } } }, query); await view.ready;
  try {
    const snapshot = take(await workspace.schedule.calendar(query));
    await view.begin(intent(snapshot, task.id, '2026-10-20', '2026-10-20'));
    await view.submit(); assert.equal(writes, 0); assert.equal(take(await workspace.tasks.get({ id: task.id })).canUndoRecurrence, true);
    await view.begin(intent(snapshot, task.id, '2026-10-20', '2026-10-22'));
    await view.submit(); assert.equal(writes, 0);
    await view.choose({ taskScope: scope }); take((await view.submit())!);
    const updated = take(await workspace.tasks.get({ id: task.id }));
    assert.equal(writes, 1); assert.equal(updated.recurrence!.completedCount, 1); assert.equal(updated.recurrence!.ended, false);
    assert.equal(updated.status, 'open'); assert.equal(updated.canUndoRecurrence, false);
    assert.deepEqual(updated.planned, day('2026-10-22'));
    const next = take(await workspace.tasks.setCompleted({ id: task.id, expectedRevision: updated.revision, completed: true }));
    assert.deepEqual(next.planned, day(scope === 'current' ? '2026-10-21' : '2026-10-23'));
  } finally { view.dispose(); }
});

test('completed ended tasks in archived projects can move without restarting recurrence', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const project = take(await workspace.projects.create({ id: id(4), name: 'Archived' }));
  let task = take(await workspace.tasks.create({ id: id(1), title: 'Finished', projectId: project.id, planned: day('2026-10-20') }));
  task = take(await workspace.tasks.setRecurrence({ id: task.id, expectedRevision: task.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 1 } } }));
  task = take(await workspace.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  take(await workspace.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
  const archivedQuery = { ...query, includeArchived: true };
  const view = createCalendarReschedulingExample(workspace, archivedQuery); await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(archivedQuery)), task.id, '2026-10-20', '2026-10-22'), taskScope: 'series' });
    take((await view.submit())!); const saved = take(await workspace.tasks.get({ id: task.id }));
    assert.equal(saved.status, 'completed'); assert.equal(saved.completedAt, task.completedAt);
    assert.equal(saved.recurrence!.ended, true); assert.equal(saved.recurrence!.completedCount, 1);
  } finally { view.dispose(); }
});

for (const interruption of ['context', 'source', 'cancel'] as const) test(`AE8 delayed all-root result cannot revive a draft after ${interruption}`, async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Daily', time: allDay('2026-10-19'), recurrenceRule: daily }));
  let release!: () => void, writes = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    get: async input => { const result = await workspace.calendarEvents.get(input); await gate; return result; },
    update: input => { writes++; return workspace.calendarEvents.update(input); } } }, query); await view.ready;
  try {
    const preparation = view.begin({ ...intent(take(await workspace.schedule.calendar(query)), event.id, '2026-10-20', '2026-10-22'), eventScope: 'all' });
    assert.equal(view.getState().phase, 'preparing');
    if (interruption === 'context') await view.setContext({ ...query, timeZone: 'Asia/Tokyo' });
    else if (interruption === 'cancel') assert.equal(view.cancel(), true);
    else take(await workspace.calendarEvents.update({ id: event.id, expectedRevision: event.revision, target: { scope: 'all' }, changes: { title: 'Other window' } }));
    release(); await preparation; await view.whenIdle();
    assert.equal(view.getState().phase, interruption === 'cancel' ? 'idle' : 'invalidated');
    await view.submit(); assert.equal(writes, 0);
  } finally { release(); view.dispose(); }
});

test('a write race returns conflict and reads current values without upgrading or replaying the old draft', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Original', planned: day('2026-10-20') }));
  const calls: Parameters<TasksClient['update']>[0][] = [];
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks, update: async input => {
    calls.push(structuredClone(input));
    take(await workspace.tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: 'Concurrent' } }));
    return workspace.tasks.update(input);
  } } }, query); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'));
    const result = await view.submit(); assert.ok(result && !result.ok && result.error.code === 'CONFLICT');
    assert.equal(view.getState().phase, 'conflict');
    await view.submit(); assert.equal(calls.length, 1); assert.equal(calls[0]!.expectedRevision, task.revision);
    const source = take(await workspace.tasks.get({ id: task.id })); assert.deepEqual(source.planned, day('2026-10-20'));
    assert.equal(source.title, 'Concurrent'); assert.equal(source.revision, task.revision + 1);
  } finally { view.dispose(); }
});

test('successful save remains saved when calendar refresh fails', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Save', planned: day('2026-10-20') }));
  let fail = false;
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks, update: async input => {
    fail = true; return workspace.tasks.update(input);
  } }, schedule: { ...workspace.schedule, calendar: async input => fail
    ? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'Read failed' } }
    : workspace.schedule.calendar(input) } }, query); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'));
    take((await view.submit())!);
    assert.equal(view.getState().phase, 'saved'); assert.equal(view.getState().calendar?.ok, false);
    assert.equal(view.getState().write?.ok, true); assert.equal(view.getState().readback?.ok, true);
    fail = false; await view.refresh(); assert.equal(view.getState().phase, 'saved'); assert.equal(view.getState().calendar?.ok, true);
  } finally { view.dispose(); }
});

test('pending writes cannot be cancelled or duplicated, and caller mutations cannot alter the captured request', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Pending', planned: day('2026-10-20') }));
  let release!: () => void, writes = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks, update: async input => {
    writes++; await gate; return workspace.tasks.update(input);
  } } }, query); await view.ready;
  try {
    const input = intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22');
    await view.begin(input); input.targetDate = '2026-10-30';
    view.getState().input!.targetDate = '2026-10-31';
    const save = view.submit(), duplicate = view.submit(); assert.equal(view.cancel(), false);
    await view.setContext({ ...query, timeZone: 'Asia/Tokyo' });
    release(); await Promise.all([save, duplicate]);
    assert.equal(writes, 1); assert.equal(view.getState().phase, 'saved');
    assert.deepEqual(take(await workspace.tasks.get({ id: task.id })).planned, day('2026-10-22'));
  } finally { release(); view.dispose(); }
});

test('two DST fields resolve independently and cancellation never submits a partial update', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Overlap',
    planned: { kind: 'datetime', instant: '2026-10-31T05:15:17.123Z', timeZone: 'UTC' },
    due: { kind: 'datetime', instant: '2026-10-31T05:45:18.456Z', timeZone: 'UTC' } }));
  let writes = 0;
  const localQuery = { ...query, timeZone: 'America/New_York' };
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks,
    update: input => { writes++; return workspace.tasks.update(input); } } }, localQuery); await view.ready;
  try {
    const input = { ...intent(take(await workspace.schedule.calendar(localQuery)), task.id, '2026-10-31', '2026-11-01'), taskRole: 'both' as const };
    await view.begin(input); await view.choose({ timeChoices: { planned: 'earlier' } }); await view.submit(); assert.equal(writes, 0);
    assert.equal(view.cancel(), true); await view.submit(); assert.equal(writes, 0);
    await view.begin(input); await view.choose({ timeChoices: { planned: 'earlier' } }); await view.choose({ timeChoices: { due: 'later' } });
    take((await view.submit())!); assert.equal(writes, 1);
    const saved = take(await workspace.tasks.get({ id: task.id }));
    assert.deepEqual(saved.planned, { kind: 'datetime', instant: '2026-11-01T05:15:17.123Z', timeZone: 'UTC' });
    assert.deepEqual(saved.due, { kind: 'datetime', instant: '2026-11-01T06:45:18.456Z', timeZone: 'UTC' });
  } finally { view.dispose(); }
});

test('detached exceptions reject future but allow all even when the root rule is null', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  let event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Daily', time: allDay('2026-10-19'), recurrenceRule: daily }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  event = take(await workspace.calendarEvents.update({ id: event.id, expectedRevision: event.revision,
    target: { scope: 'this', occurrence }, changes: { title: 'Retain' } })).event;
  event = take(await workspace.calendarEvents.update({ id: event.id, expectedRevision: event.revision, target: { scope: 'all' }, changes: {
    recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 2 } } } })).event;
  event = take(await workspace.calendarEvents.update({ id: event.id, expectedRevision: event.revision, target: { scope: 'all' }, changes: { recurrenceRule: null } })).event;
  assert.equal(event.recurrence!.rule, null);
  let writes = 0;
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    update: input => { writes++; return workspace.calendarEvents.update(input); } } }, query); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), event.id, '2026-10-20', '2026-10-22'));
    await view.choose({ eventScope: 'future' }); await view.submit(); assert.equal(writes, 0);
    await view.choose({ eventScope: 'all' }); take((await view.submit())!); assert.equal(writes, 1);
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id })).time, allDay('2026-10-21'));
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id, occurrence })).time, allDay('2026-10-20'));
  } finally { view.dispose(); }
});

for (const interruption of ['context', 'source'] as const) test(`a rejected in-flight write cannot revive a draft invalidated by ${interruption}`, async () => {
  const { workspace, task, view: initialView } = await setup();
  initialView.dispose();
  let release!: () => void, writes = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks, update: async () => {
    writes++; await gate;
    return { ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message: 'Rejected', issues: [{ field: 'planned', message: 'Rejected' }] } };
  } } }, query); await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'), taskRole: 'both' });
    const save = view.submit();
    if (interruption === 'context') await view.setContext({ ...query, timeZone: 'Asia/Tokyo' });
    else take(await workspace.tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: 'Concurrent' } }));
    release(); await save;
    assert.equal(view.getState().phase, 'invalidated');
    await view.choose({ taskRole: 'planned' }); await view.submit(); assert.equal(writes, 1);
  } finally { release(); view.dispose(); }
});

test('switching a rejected future rule edit to this-only discards the inapplicable rule', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Monday', time: allDay('2026-10-19'),
    recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 3 } } }));
  const calls: Parameters<typeof workspace.calendarEvents.update>[0][] = [];
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    update: input => { calls.push(structuredClone(input)); return workspace.calendarEvents.update(input); } } }, query);
  await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(query)), event.id, '2026-10-19', '2026-10-20'), eventScope: 'future' });
    await view.choose({ recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [3] }, end: { kind: 'count', count: 2 } } });
    const rejected = await view.submit(); assert.ok(rejected && !rejected.ok && rejected.error.code === 'VALIDATION_ERROR');
    await view.choose({ eventScope: 'this' });
    const prepared = view.getState().preparation; assert.ok(prepared?.ok && prepared.value.kind === 'ready');
    take((await view.submit())!);
    assert.equal(calls.length, 2); assert.equal(Object.hasOwn(calls[1]!.changes, 'recurrenceRule'), false);
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id })).recurrence?.rule?.schedule,
      { unit: 'week', interval: 1, weekdays: [1] });
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id, occurrence: { segmentId: 1, originalDate: '2026-10-19' } })).time, allDay('2026-10-20'));
  } finally { view.dispose(); }
});

for (const reorderAt of ['initial', 'update'] as const) test(`equivalent context property order at ${reorderAt} preserves an actionable draft`, async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const project = take(await workspace.projects.create({ id: id(4), name: 'Project' }));
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Task', projectId: project.id, planned: day('2026-10-20') }));
  const canonical = { ...query, project: { kind: 'project' as const, projectId: project.id } };
  const reordered = { ...query, project: { projectId: project.id, kind: 'project' as const } };
  const view = createCalendarReschedulingExample(workspace, reorderAt === 'initial' ? reordered : canonical); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(canonical)), task.id, '2026-10-20', '2026-10-22'));
    if (reorderAt === 'update') await view.setContext({ ...reordered, includeArchived: false, types: [...query.types!].reverse() });
    assert.equal(view.getState().phase, 'draft');
    take((await view.submit())!);
    assert.deepEqual(take(await workspace.tasks.get({ id: task.id })).planned, day('2026-10-22'));
  } finally { view.dispose(); }
});

test('changing task role requires a fresh DST choice for the remaining field', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Fold',
    planned: { kind: 'datetime', instant: '2026-10-31T05:15:17.123Z', timeZone: 'UTC' },
    due: { kind: 'datetime', instant: '2026-10-31T05:45:18.456Z', timeZone: 'UTC' } }));
  let writes = 0;
  const localQuery = { ...query, timeZone: 'America/New_York' };
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks,
    update: input => { writes++; return workspace.tasks.update(input); } } }, localQuery); await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(localQuery)), task.id, '2026-10-31', '2026-11-01'), taskRole: 'both' });
    await view.choose({ timeChoices: { planned: 'earlier', due: 'later' } });
    await view.choose({ taskRole: 'due' });
    const prepared = view.getState().preparation; assert.ok(prepared?.ok && prepared.value.kind === 'needs-time');
    assert.deepEqual(prepared.value.fields.map(field => field.field), ['due']);
    await view.submit(); assert.equal(writes, 0);
    await view.choose({ timeChoices: { due: 'earlier' } }); take((await view.submit())!);
    const saved = take(await workspace.tasks.get({ id: task.id }));
    assert.deepEqual(saved.planned, task.planned);
    assert.deepEqual(saved.due, { kind: 'datetime', instant: '2026-11-01T05:45:18.456Z', timeZone: 'UTC' });
    assert.equal(writes, 1);
  } finally { view.dispose(); }
});

test('changing event clock and scope requires new DST choices for the new basis', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Fold',
    time: { kind: 'timed', startInstant: '2026-10-31T05:30:17.123Z', endInstant: '2026-10-31T06:00:17.123Z', timeZone: 'UTC' },
    recurrenceRule: daily }));
  let writes = 0;
  const localQuery = { ...query, timeZone: 'America/New_York' };
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    update: input => { writes++; return workspace.calendarEvents.update(input); } } }, localQuery); await view.ready;
  try {
    await view.begin({ ...intent(take(await workspace.schedule.calendar(localQuery)), event.id, '2026-10-31', '2026-11-01'), eventScope: 'this' });
    await view.choose({ timeChoices: { start: 'earlier' } });
    await view.choose({ timeOverrides: { start: '01:45:17.123' } });
    let prepared = view.getState().preparation; assert.ok(prepared?.ok && prepared.value.kind === 'needs-time');
    assert.equal(prepared.value.fields[0]?.localDateTime, '2026-11-01T01:45:17.123');
    await view.submit(); assert.equal(writes, 0);
    await view.choose({ timeChoices: { start: 'later' } });
    await view.choose({ eventScope: 'all' });
    prepared = view.getState().preparation; assert.ok(prepared?.ok && prepared.value.kind === 'needs-time');
    assert.equal(prepared.value.fields[0]?.localDateTime, '2026-11-01T01:30:17.123');
    await view.submit(); assert.equal(writes, 0);
    await view.choose({ timeChoices: { start: 'earlier' } }); take((await view.submit())!);
    assert.equal(writes, 1);
    assert.deepEqual(take(await workspace.calendarEvents.get({ id: event.id })).time,
      { kind: 'timed', startInstant: '2026-11-01T05:30:17.123Z', endInstant: '2026-11-01T06:00:17.123Z', timeZone: 'UTC' });
  } finally { view.dispose(); }
});

for (const outcome of ['not-committed', 'read-unavailable'] as const) test(`unknown write with ${outcome} remains unknown and never replays`, async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const task = take(await workspace.tasks.create({ id: id(1), title: 'Unknown', planned: day('2026-10-20') }));
  let writes = 0;
  const view = createCalendarReschedulingExample({ ...workspace, tasks: { ...workspace.tasks,
    update: async input => {
      writes++; if (outcome === 'read-unavailable') take(await workspace.tasks.update(input));
      return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'Lost reply' } };
    }, get: async input => outcome === 'read-unavailable'
      ? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'Read unavailable' } }
      : workspace.tasks.get(input),
  } }, query); await view.ready;
  try {
    await view.begin(intent(take(await workspace.schedule.calendar(query)), task.id, '2026-10-20', '2026-10-22'));
    await view.submit();
    const state = view.getState(); assert.equal(state.phase, 'unknown'); assert.equal(state.write?.ok, false);
    if (outcome === 'not-committed') {
      assert.ok(state.readback?.ok); assert.deepEqual((state.readback.value as Task).planned, day('2026-10-20'));
    } else assert.equal(state.readback?.ok, false);
    await view.choose({ taskRole: 'planned' }); await view.submit(); assert.equal(writes, 1);
    assert.deepEqual(take(await workspace.tasks.get({ id: task.id })).planned,
      day(outcome === 'not-committed' ? '2026-10-20' : '2026-10-22'));
  } finally { view.dispose(); }
});

test('all-event drafts retain choices for unrelated projects but invalidate for root and effective projects', async () => {
  const workspace = createMockWorkspaceClient({ now: () => now, timeZone: () => 'UTC' });
  const rootProject = take(await workspace.projects.create({ id: id(4), name: 'Root' }));
  const actualProject = take(await workspace.projects.create({ id: id(5), name: 'Actual' }));
  const unrelated = take(await workspace.projects.create({ id: id(6), name: 'Unrelated' }));
  let event = take(await workspace.calendarEvents.create({ id: id(3), title: 'Daily', projectId: rootProject.id,
    time: allDay('2026-10-19'), recurrenceRule: daily }));
  event = take(await workspace.calendarEvents.update({ id: event.id, expectedRevision: event.revision,
    target: { scope: 'this', occurrence: { segmentId: 1, originalDate: '2026-10-20' } }, changes: { projectId: actualProject.id } })).event;
  let writes = 0;
  const view = createCalendarReschedulingExample({ ...workspace, calendarEvents: { ...workspace.calendarEvents,
    update: input => { writes++; return workspace.calendarEvents.update(input); } } }, query); await view.ready;
  const begin = async () => view.begin({ ...intent(take(await workspace.schedule.calendar(query)), event.id, '2026-10-20', '2026-10-22'), eventScope: 'all' });
  try {
    await begin();
    take(await workspace.projects.update({ id: unrelated.id, expectedRevision: unrelated.revision, changes: { name: 'Unrelated renamed' } }));
    await view.whenIdle(); assert.equal(view.getState().phase, 'draft'); assert.equal(view.getState().input?.eventScope, 'all');
    const ready = view.getState().preparation; assert.ok(ready?.ok && ready.value.kind === 'ready');
    assert.equal(ready.value.update.expectedRevision, event.revision);
    take(await workspace.projects.update({ id: rootProject.id, expectedRevision: rootProject.revision, changes: { name: 'Root renamed' } }));
    await view.whenIdle(); assert.equal(view.getState().phase, 'invalidated'); await view.submit(); assert.equal(writes, 0);
    await begin();
    take(await workspace.projects.update({ id: actualProject.id, expectedRevision: actualProject.revision, changes: { name: 'Actual renamed' } }));
    await view.whenIdle(); assert.equal(view.getState().phase, 'invalidated'); await view.submit(); assert.equal(writes, 0);
  } finally { view.dispose(); }
});
