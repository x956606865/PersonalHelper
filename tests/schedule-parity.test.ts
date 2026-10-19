import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Temporal } from '@js-temporal/polyfill';
import { TaskCore } from '../src/main/task-core';
import { createScheduleClient } from '../src/client/schedule-client';
import { createTasksClient } from '../src/client/tasks-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { createMilestonesClient } from '../src/client/milestones-client';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { WorkspaceClient } from '../src/mocks/workspace';
import type { Result } from '../src/contracts/result';
import type { ScheduleChangedEvent, TodayTaskEntry } from '../src/contracts/schedule';

const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T12:00:00.000Z', date = now.slice(0, 10), timeZone = 'UTC';
const previous = Temporal.PlainDate.from(date).subtract({ days: 1 }).toString();
const next = Temporal.PlainDate.from(date).add({ days: 1 }).toString();
const query = { date, timeZone }, calendar = { startDate: date, endDate: date, timeZone };
const day = (date: string) => ({ kind: 'date' as const, date });
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const taskIds = (entries: TodayTaskEntry[]) => entries.map((entry) => entry.task.id).sort();
type Clients = Pick<WorkspaceClient, 'schedule' | 'tasks' | 'projects' | 'calendarEvents' | 'milestones'>;
async function make(t: TestContext, backend: 'Mock' | 'Worker'): Promise<Clients> {
  if (backend === 'Mock') return createMockWorkspaceClient({ now: () => now, timeZone: () => timeZone });
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-schedule-parity-'));
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => { for (const listener of listeners) listener(event); };
  const onChanged = (listener: (event: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const core = new TaskCore({ workerPath: path.join(__dirname, 'schedule-parity-worker.cjs'), databasePath: path.join(root, 'data.sqlite'),
    onChanged: emit, onOrganizationChanged: emit, onResourceChanged: emit });
  t.after(async () => { await core.close(); await rm(root, { recursive: true, force: true }); });
  take(await core.info());
  return {
    schedule: createScheduleClient({ invoke: (operation, input) => core.request(`schedule.${operation}`, input), onChanged }),
    tasks: createTasksClient({ invoke: (operation, input) => core.request(operation, input), onChanged }),
    projects: createOrganizationClients({ invoke: (operation, input) => core.request(operation, input), onChanged }).projects,
    milestones: createMilestonesClient({ invoke: (operation, input) => core.request(operation, input), onChanged }),
    calendarEvents: createCalendarEventsClient({ invoke: (operation, input) => {
      switch (operation) {
        case 'create': return core.request('calendarEvents.create', input);
        case 'get': return core.request('calendarEvents.get', input);
        case 'update': return core.request('calendarEvents.update', input);
        case 'list': return core.request('calendarEvents.list', input);
        default: throw new Error('Only metadata operations are needed by this parity adapter.');
      }
    }, onChanged }),
  };
}

for (const backend of ['Mock', 'Worker'] as const) {
  test(`${backend} schedule groups current sources, applies filters and reuses source revisions`, async (t) => {
    const c = await make(t, backend);
    const changes: ScheduleChangedEvent[] = [];
    const off = c.schedule.subscribe((event) => { if (event.type !== 'holidays.changed') changes.push(event); }); t.after(off);
    let project = take(await c.projects.create({ id: id(1), name: '聚合项目' }));
    take(await c.projects.create({ id: id(2), name: '移入项目' }));
    let current = take(await c.tasks.create({ id: id(10), projectId: project.id, title: '今日优先', planned: day(previous), due: day(date) }));
    take(await c.tasks.create({ id: id(11), title: '旧任务', due: day(previous) }));
    take(await c.tasks.create({ id: id(12), title: '仅未来', due: day(next) }));
    take(await c.tasks.create({ id: id(13), title: '无日期' }));
    let completed = take(await c.tasks.create({ id: id(14), title: '无日期完成', projectId: project.id }));
    completed = take(await c.tasks.setCompleted({ id: completed.id, expectedRevision: completed.revision, completed: true }));
    assert.equal(completed.completedAt, now);
    let futureDone = take(await c.tasks.create({ id: id(15), title: '提前完成', planned: day(next) }));
    futureDone = take(await c.tasks.setCompleted({ id: futureDone.id, expectedRevision: futureDone.revision, completed: true }));
    take(await c.calendarEvents.create({ id: id(20), title: '两天全天', projectId: project.id,
      time: { kind: 'all-day', startDate: date, endDate: next }, markdown: '不返回正文' }));
    let timed = take(await c.calendarEvents.create({ id: id(21), title: '午夜结束',
      time: { kind: 'timed', startInstant: `${date}T23:00:00.000Z`, endInstant: `${next}T00:00:00.000Z`, timeZone } }));
    let oldGoal = take(await c.milestones.create({ id: id(30), title: '旧目标', projectId: project.id, targetDate: previous }));
    oldGoal = take(await c.milestones.setAchieved({ id: oldGoal.id, expectedRevision: oldGoal.revision, achieved: true }));
    let earlyGoal = take(await c.milestones.create({ id: id(31), title: '提前达成', projectId: project.id, targetDate: next }));
    earlyGoal = take(await c.milestones.setAchieved({ id: earlyGoal.id, expectedRevision: earlyGoal.revision, achieved: true }));
    const beforeRead = changes.length, today = take(await c.schedule.today(query));
    assert.deepEqual(taskIds(today.todayTasks), [id(10)]);
    assert.deepEqual(taskIds(today.overdueTasks), [id(11)]);
    assert.deepEqual(taskIds(today.completedTasks), [id(14), id(15)]);
    assert.deepEqual(today.milestones.map((entry) => entry.milestone.id), [id(30)]);
    assert.deepEqual(today.events.map((entry) => entry.event.id), [id(20), id(21)]);
    const tomorrow = take(await c.schedule.today({ ...query, date: next }));
    assert.equal(tomorrow.completedTasks.length, 0);
    assert.deepEqual(tomorrow.milestones.map((entry) => entry.milestone.id), [id(31)]);
    assert.deepEqual(tomorrow.events.map((entry) => entry.event.id), [id(20)]);
    assert.equal(changes.length, beforeRead);
    assert.equal('subtasks' in today.todayTasks[0]!.task, false);
    assert.equal('markdown' in today.events[0]!.event, false);
    assert.equal('taskIds' in today.milestones[0]!.milestone, false);
    assert.deepEqual(take(await c.schedule.calendar({ ...calendar, types: [] })).entries, []);
    assert.deepEqual(take(await c.schedule.calendar({ ...calendar, types: ['event'], project: { kind: 'unassigned' } })).entries
      .map((entry) => entry.kind === 'event' && entry.event.id), [id(21)]);
    const missing = await c.schedule.calendar({ ...calendar, types: [], project: { kind: 'project', projectId: id(99) } });
    assert.ok(!missing.ok && missing.error.code === 'PROJECT_NOT_FOUND');
    current = take(await c.tasks.update({ id: current.id, expectedRevision: today.todayTasks[0]!.task.revision,
      changes: { planned: day(date) } }));
    const merged = take(await c.schedule.calendar({ ...calendar, types: ['task'] })).entries[0]!;
    assert.ok(merged.kind === 'task'); assert.deepEqual(merged.roles, ['planned', 'due']);
    assert.equal(merged.task.revision, current.revision);
    project = take(await c.projects.update({ id: project.id, expectedRevision: project.revision, changes: { name: '新项目名' } }));
    assert.equal(take(await c.schedule.today(query)).todayTasks[0]!.project!.name, '新项目名');
    assert.equal(take(await c.tasks.get({ id: current.id })).revision, current.revision);
    project = take(await c.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
    const hidden = take(await c.schedule.today(query));
    assert.deepEqual(hidden.todayTasks, []); assert.deepEqual(hidden.milestones, []);
    assert.deepEqual(taskIds(hidden.completedTasks), [id(15)]);
    const filter = { kind: 'project' as const, projectId: project.id };
    assert.deepEqual(take(await c.schedule.calendar({ ...calendar, project: filter })).entries, []);
    assert.equal(take(await c.schedule.calendar({ ...calendar, project: filter, includeArchived: true })).entries.length, 2);
    take(await c.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: false }));
    current = take(await c.tasks.setProject({ id: current.id, expectedRevision: current.revision, projectId: id(2) }));
    timed = take(await c.calendarEvents.update({ id: timed.id, expectedRevision: timed.revision, changes: { projectId: id(2) } })).event;
    assert.deepEqual(take(await c.schedule.calendar({ ...calendar, project: filter, types: ['task'] })).entries, []);
    assert.equal(take(await c.schedule.calendar({ ...calendar, project: { kind: 'project', projectId: id(2) } })).entries.length, 2);
    take(await c.tasks.setCompleted({ id: completed.id, expectedRevision: completed.revision, completed: false }));
    assert.deepEqual(taskIds(take(await c.schedule.today(query)).completedTasks), [id(15)]);
    assert.deepEqual([...new Set(changes.map((event) => event.type))].sort(),
      ['calendar-event.changed', 'milestone.changed', 'project.changed', 'task.changed']);
    off(); const count = changes.length;
    take(await c.tasks.update({ id: current.id, expectedRevision: current.revision, changes: { title: '取消订阅后' } }));
    assert.equal(changes.length, count);
  });

  test(`${backend} recurrence completion advances only the current row and recent undo restores its query date`, async (t) => {
    const c = await make(t, backend);
    let task = take(await c.tasks.create({ id: id(1), title: '重复父任务', planned: day(date) }));
    task = take(await c.tasks.setRecurrence({ id: task.id, expectedRevision: task.revision,
      rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 2 } } }));
    task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    assert.deepEqual(take(await c.schedule.today(query)).todayTasks, []);
    assert.deepEqual(take(await c.schedule.today(query)).completedTasks, []);
    let entries = take(await c.schedule.calendar({ ...calendar, endDate: next })).entries;
    assert.equal(entries.length, 1); assert.equal(entries[0]!.date, next);
    assert.ok(entries[0]!.kind === 'task' && entries[0]!.task.canUndoRecurrence);
    task = take(await c.tasks.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision }));
    assert.deepEqual(taskIds(take(await c.schedule.today(query)).todayTasks), [task.id]);
    task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    entries = take(await c.schedule.calendar({ ...calendar, endDate: next })).entries;
    assert.equal(entries.length, 1); assert.equal(entries[0]!.date, next);
    assert.ok(entries[0]!.kind === 'task' && entries[0]!.task.recurrence?.ended && entries[0]!.task.status === 'completed');
    assert.deepEqual(take(await c.schedule.today(query)).completedTasks, []);
  });
}
