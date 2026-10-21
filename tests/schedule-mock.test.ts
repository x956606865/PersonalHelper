import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { MockWorkspaceOptions } from '../src/mocks/workspace';
import type { Result } from '../src/contracts/result';
import type { ScheduleChangedEvent, ScheduleClient, TodaySnapshot, CalendarSnapshot } from '../src/contracts/schedule';
import { calendarSnapshotSchema, todaySnapshotSchema } from '../src/contracts/schedule';
import { sampleScheduleWorkspace, sampleScheduleContext } from '../src/mocks/schedule-fixtures';
import { createScheduleExampleView, runScheduleExample } from '../src/examples/schedule-client';

const id = (n: number) => `95000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-10-19', timestamp = `${date}T05:00:00.000Z`, timeZone = 'Asia/Taipei';
const query = { date, timeZone }, calendarQuery = { startDate: date, endDate: date, timeZone };
const day = { kind: 'date' as const, date };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;

test('shared schedule reads source edits, ordinary completion and undo without changing sources', async () => {
  const workspace = createMockWorkspaceClient({ now: () => timestamp });
  assert.ok(workspace.schedule, 'shared workspace must expose schedule');
  const { schedule, projects, tasks, calendarEvents, milestones } = workspace;
  const changes: ScheduleChangedEvent[] = [];
  const unsubscribe = schedule.subscribe((event) => changes.push(event));
  assert.deepEqual(take(await schedule.today(query)), { ...query, taskOrder: { revision: 0 }, recurrenceCoverage: { missingYears: [], dateRangeExceeded: false }, events: [], todayTasks: [], overdueTasks: [], completedTasks: [], milestones: [], releases: [],
    holidays: take(await workspace.holidays.query({ startDate: date, endDate: date })) });
  const project = take(await projects.create({ id: id(1), name: '发布' }));
  let task = take(await tasks.create({ id: id(2), projectId: project.id, title: '待办', planned: day }));
  let event = take(await calendarEvents.create({ id: id(3), projectId: project.id, title: '日程',
    time: { kind: 'all-day', startDate: date, endDate: date }, markdown: '详情不进入聚合' }));
  let milestone = take(await milestones.create({ id: id(4), projectId: project.id, title: '里程碑', targetDate: date, taskIds: [task.id] }));
  task = take(await tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: '更新待办', due: day } }));
  event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { title: '更新日程' } })).event;
  milestone = take(await milestones.update({ id: milestone.id, expectedRevision: milestone.revision, changes: { title: '更新里程碑' } }));
  const snapshot = take(await schedule.calendar(calendarQuery));
  assert.equal(calendarSnapshotSchema.safeParse(snapshot).success, true);
  assert.deepEqual(snapshot.entries.map((entry) => entry.kind), ['event', 'task', 'milestone']);
  const taskEntry = snapshot.entries.find((entry) => entry.kind === 'task')!;
  assert.equal(taskEntry.task.title, task.title); assert.equal(taskEntry.task.revision, task.revision);
  assert.deepEqual(taskEntry.roles, ['planned', 'due']);
  assert.equal('subtasks' in taskEntry.task, false); assert.equal('listIds' in taskEntry.task, false);
  const eventEntry = snapshot.entries.find((entry) => entry.kind === 'event')!;
  assert.equal(eventEntry.event.title, event.title); assert.equal('markdown' in eventEntry.event, false); assert.equal('images' in eventEntry.event, false);
  const milestoneEntry = snapshot.entries.find((entry) => entry.kind === 'milestone')!;
  assert.equal(milestoneEntry.milestone.title, milestone.title); assert.equal('taskIds' in milestoneEntry.milestone, false);
  const beforeReads = changes.length;
  const current = take(await schedule.today(query));
  assert.equal(todaySnapshotSchema.safeParse(current).success, true);
  assert.deepEqual(current.todayTasks.map((entry) => entry.task.id), [task.id]);
  assert.deepEqual(take(await tasks.get({ id: task.id })), task);
  assert.deepEqual(take(await calendarEvents.get({ id: event.id })), event);
  assert.deepEqual(take(await milestones.get({ id: milestone.id })), milestone);
  assert.equal(changes.length, beforeReads);
  let undated = take(await tasks.create({ id: id(5), title: '从 Todo 完成的无日期任务' }));
  undated = take(await tasks.setCompleted({ id: undated.id, expectedRevision: undated.revision, completed: true }));
  assert.deepEqual(take(await schedule.today(query)).completedTasks.map((entry) => entry.task.id), [undated.id]);
  take(await tasks.setCompleted({ id: undated.id, expectedRevision: undated.revision, completed: false }));
  assert.deepEqual(take(await schedule.today(query)).completedTasks, []);
  take(await milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: true }));
  assert.equal(take(await schedule.today(query)).milestones[0]!.milestone.status, 'achieved');
  take(await calendarEvents.delete({ id: event.id, expectedRevision: event.revision }));
  assert.deepEqual(take(await schedule.today(query)).events, []);
  assert.deepEqual([...new Set(changes.map((change) => change.type))].sort(),
    ['calendar-event.changed', 'milestone.changed', 'project.changed', 'task.changed']);
  unsubscribe();
});

test('moving, renaming, archiving and restoring projects invalidate all views; unsubscribe detaches all four sources', async () => {
  const workspace = createMockWorkspaceClient({ now: () => timestamp });
  const { schedule, tasks, projects, calendarEvents, milestones, taskLists } = workspace;
  let first = take(await projects.create({ id: id(1), name: '原项目' }));
  let second = take(await projects.create({ id: id(2), name: '新项目' }));
  let task = take(await tasks.create({ id: id(3), projectId: first.id, title: '任务', due: day }));
  let event = take(await calendarEvents.create({ id: id(4), projectId: first.id, title: '日程', time: { kind: 'all-day', startDate: date, endDate: date } }));
  let milestone = take(await milestones.create({ id: id(5), projectId: second.id, title: '目标', targetDate: date }));
  const changes: ScheduleChangedEvent[] = [];
  const unsubscribe = schedule.subscribe((change) => changes.push(change));
  const oldProject = { ...calendarQuery, project: { kind: 'project' as const, projectId: first.id } };
  task = take(await tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: second.id }));
  event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { projectId: second.id } })).event;
  assert.deepEqual(take(await schedule.calendar(oldProject)).entries, []);
  second = take(await projects.update({ id: second.id, expectedRevision: second.revision, changes: { name: '已改名' } }));
  assert.ok(take(await schedule.calendar(calendarQuery)).entries.every((entry) => entry.project?.name === '已改名'));
  second = take(await projects.setArchived({ id: second.id, expectedRevision: second.revision, archived: true }));
  assert.deepEqual(take(await schedule.today(query)), { ...query, taskOrder: { revision: 0 }, recurrenceCoverage: { missingYears: [], dateRangeExceeded: false }, events: [], todayTasks: [], overdueTasks: [], completedTasks: [], milestones: [], releases: [],
    holidays: take(await workspace.holidays.query({ startDate: date, endDate: date })) });
  assert.deepEqual(take(await schedule.calendar(calendarQuery)).entries, []);
  assert.equal(take(await schedule.calendar({ ...calendarQuery, includeArchived: true })).entries.length, 3);
  second = take(await projects.setArchived({ id: second.id, expectedRevision: second.revision, archived: false }));
  assert.equal(take(await schedule.calendar(calendarQuery)).entries.length, 3);
  assert.deepEqual(changes.map((change) => 'reason' in change ? change.reason : change.type), ['organized', 'updated', 'updated', 'archived', 'restored']);
  const beforeIgnored = changes.length;
  take(await taskLists.create({ id: id(6), projectId: first.id, name: '清单' }));
  take(await workspace.projectContent.createDocument({ id: id(7), projectId: first.id, title: '文档' }));
  assert.equal(changes.length, beforeIgnored);
  unsubscribe(); unsubscribe();
  first = take(await projects.update({ id: first.id, expectedRevision: first.revision, changes: { name: '不通知' } }));
  task = take(await tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: '不通知' } }));
  event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { title: '不通知' } })).event;
  milestone = take(await milestones.update({ id: milestone.id, expectedRevision: milestone.revision, changes: { title: '不通知' } }));
  assert.equal(changes.length, beforeIgnored);
  assert.equal(code(await schedule.calendar({ ...calendarQuery, project: { kind: 'project', projectId: id(99) } })), 'PROJECT_NOT_FOUND');
});

test('schedule replies and pending inputs are detached, with validation before failure injection and a recoverable slow read', async () => {
  const options: MockWorkspaceOptions = { latencyMs: 3, now: () => timestamp };
  const workspace = createMockWorkspaceClient(options);
  const project = take(await workspace.projects.create({ id: id(1), name: '原项目' }));
  const task = take(await workspace.tasks.create({ id: id(2), projectId: project.id, title: '原任务', due: day }));
  const request = { ...query };
  const pending = workspace.schedule.today(request); request.date = '2026-10-20';
  const snapshot = take(await pending);
  assert.equal(snapshot.date, date);
  snapshot.todayTasks[0]!.task.title = '外部修改'; snapshot.todayTasks[0]!.project!.name = '外部修改';
  const calendar = take(await workspace.schedule.calendar(calendarQuery));
  const entry = calendar.entries.find((entry) => entry.kind === 'task')!;
  entry.roles.push('planned'); entry.task.due = null;
  assert.deepEqual(take(await workspace.tasks.get({ id: task.id })), task);
  assert.deepEqual(take(await workspace.projects.get({ id: project.id })), project);
  assert.deepEqual(take(await workspace.schedule.calendar(calendarQuery)).entries.find((item) => item.kind === 'task')!.roles, ['due']);
  options.failure = 'STORAGE_UNAVAILABLE';
  assert.equal(code(await workspace.schedule.today({ ...query, date: 'invalid' })), 'VALIDATION_ERROR');
  assert.equal(code(await workspace.schedule.calendar({ ...calendarQuery, endDate: '2026-12-31' })), 'VALIDATION_ERROR');
  assert.equal(code(await workspace.schedule.today(query)), 'STORAGE_UNAVAILABLE');
  assert.equal(code(await workspace.schedule.calendar(calendarQuery)), 'STORAGE_UNAVAILABLE');
  delete options.failure;
  assert.equal(take(await workspace.schedule.today(query)).todayTasks[0]!.task.title, '原任务');
});

test('schedule returns all 250 matching records without inheriting source list page limits', async () => {
  const workspace = createMockWorkspaceClient({ initialTasks: Array.from({ length: 250 }, (_, index) => ({
    id: id(index + 1), title: `任务 ${index}`, projectId: null, listIds: [], subtasks: [], planned: null, due: day,
    status: 'open' as const, completedAt: null, recurrence: null, canUndoRecurrence: false, source: null,
    revision: 1, createdAt: timestamp, updatedAt: timestamp,
  })) });
  assert.equal(take(await workspace.schedule.today(query)).todayTasks.length, 250);
  assert.equal(take(await workspace.schedule.calendar(calendarQuery)).entries.length, 250);
});

test('schedule fixtures expose every Today section, current recurrences, merged roles, midnight and archived content', async () => {
  const fixture = sampleScheduleWorkspace();
  const { schedule } = createMockWorkspaceClient(fixture);
  const today = take(await schedule.today(sampleScheduleContext));
  assert.equal(todaySnapshotSchema.safeParse(today).success, true);
  assert.deepEqual([today.events.length, today.todayTasks.length, today.overdueTasks.length, today.completedTasks.length, today.milestones.length], [2, 4, 1, 2, 3]);
  assert.deepEqual(today.completedTasks.map((entry) => entry.task.title).sort(), ['今天完成的无日期任务', '提前完成的未来任务']);
  assert.deepEqual(today.milestones.map((entry) => entry.milestone.title), ['未达成的旧目标', '今天补达成的旧目标', '提前达成的今日目标']);
  const query = { startDate: sampleScheduleContext.date, endDate: '2026-10-20', timeZone: sampleScheduleContext.timeZone };
  const calendar = take(await schedule.calendar(query));
  assert.equal(calendarSnapshotSchema.safeParse(calendar).success, true);
  assert.ok(calendar.entries.some((entry) => entry.kind === 'task' && entry.roles.join(',') === 'planned,due'));
  assert.equal(calendar.entries.filter((entry) => entry.kind === 'event' && entry.event.title === '午夜结束的日程').length, 1);
  assert.equal(calendar.entries.filter((entry) => entry.kind === 'event' && entry.event.title === '跨日全天日程').length, 2);
  assert.equal(calendar.entries.filter((entry) => entry.kind === 'task' && entry.task.recurrence?.ended).length, 1);
  assert.ok(take(await schedule.calendar({ ...query, includeArchived: true })).entries.some((entry) => entry.project?.status === 'archived'));
  assert.deepEqual(take(await schedule.today({ ...sampleScheduleContext, date: '2026-10-20' })).completedTasks, []);
});

test('example subscribes before querying, rejects late generations, retries errors, and disposes pending work', async () => {
  const source = createMockWorkspaceClient();
  const emptyToday = take(await source.schedule.today(query));
  const emptyCalendar = take(await source.schedule.calendar(calendarQuery));
  const calls: string[] = [], todayResolvers: ((value: Result<TodaySnapshot>) => void)[] = [];
  const calendarResolvers: ((value: Result<CalendarSnapshot>) => void)[] = [];
  let listener: ((event: ScheduleChangedEvent) => void) | undefined;
  let unsubscribeCount = 0;
  const client: ScheduleClient = {
    subscribe: (value) => { calls.push('subscribe'); listener = value; return () => { unsubscribeCount++; listener = undefined; }; },
    today: () => { calls.push('today'); return new Promise((resolve) => todayResolvers.push(resolve)); },
    calendar: () => { calls.push('calendar'); return new Promise((resolve) => calendarResolvers.push(resolve)); },
  };
  const rendered: { today: Result<TodaySnapshot>; calendar: Result<CalendarSnapshot> }[] = [];
  const view = createScheduleExampleView(client, query, (state) => rendered.push(state));
  assert.equal(calls[0], 'subscribe');
  const newest = view.setContext({ ...query, date: '2026-10-20' });
  todayResolvers[1]!({ ok: true, value: { ...emptyToday, date: '2026-10-20' } });
  calendarResolvers[1]!({ ok: true, value: { ...emptyCalendar, startDate: '2026-10-20', endDate: '2026-10-20' } });
  await newest;
  todayResolvers[0]!({ ok: true, value: emptyToday }); calendarResolvers[0]!({ ok: true, value: emptyCalendar });
  await view.ready;
  assert.equal(rendered.length, 1); assert.equal(take(rendered[0]!.today).date, '2026-10-20');
  listener!({ type: 'task.changed', taskId: id(1), revision: 1, reason: 'updated' });
  const unavailable = { ok: false as const, error: { code: 'CORE_UNAVAILABLE' as const, writeOutcome: 'not_committed' as const, message: '暂时不可用' } };
  todayResolvers[2]!(unavailable); calendarResolvers[2]!(unavailable);
  await view.whenIdle();
  assert.equal(code(rendered.at(-1)!.today), 'CORE_UNAVAILABLE');
  const retry = view.refresh();
  todayResolvers[3]!({ ok: true, value: emptyToday }); calendarResolvers[3]!({ ok: true, value: emptyCalendar }); await retry;
  assert.equal(rendered.at(-1)!.today.ok, true);
  const pending = view.refresh();
  view.dispose(); view.dispose();
  todayResolvers[4]!({ ok: true, value: emptyToday }); calendarResolvers[4]!({ ok: true, value: emptyCalendar }); await pending;
  assert.equal(rendered.length, 3); assert.equal(unsubscribeCount, 1);
  const callsBefore = calls.length; await view.refresh();
  assert.equal(calls.length, callsBefore); assert.equal(listener, undefined);
});

test('executable example works from empty or mixed data and cleans up its subscription', async () => {
  for (const fixture of [{ now: () => timestamp }, sampleScheduleWorkspace()]) {
    const workspace = createMockWorkspaceClient(fixture);
    let subscriptions = 0;
    const schedule: ScheduleClient = { ...workspace.schedule, subscribe: (listener) => {
      subscriptions++; const unsubscribe = workspace.schedule.subscribe(listener);
      return () => { subscriptions--; unsubscribe(); };
    } };
    const messages: string[] = [];
    await runScheduleExample({ ...workspace, schedule }, (message) => messages.push(message));
    assert.equal(subscriptions, 0);
    assert.ok(messages.includes('冲突后重新读取并重试完成'));
    assert.ok(messages.includes('已取消订阅，后续结果不再更新视图'));
  }
});

test('executable example retries a recovered read error and cleans up when the core remains unavailable', async () => {
  for (const recover of [true, false]) {
    const options: MockWorkspaceOptions = { now: () => timestamp, failure: 'CORE_UNAVAILABLE' };
    const workspace = createMockWorkspaceClient(options);
    let subscriptions = 0;
    const schedule: ScheduleClient = { ...workspace.schedule,
      today: async (input) => { const result = await workspace.schedule.today(input); if (recover) delete options.failure; return result; },
      subscribe: (listener) => {
        subscriptions++; const unsubscribe = workspace.schedule.subscribe(listener);
        return () => { subscriptions--; unsubscribe(); };
      },
    };
    const messages: string[] = [];
    const run = runScheduleExample({ ...workspace, schedule }, (message) => messages.push(message));
    if (recover) await run;
    else await assert.rejects(run, /CORE_UNAVAILABLE/);
    assert.equal(subscriptions, 0);
    assert.ok(messages.includes('查询失败，保留页面上下文并提供重试'));
    assert.ok(messages.includes('已取消订阅，后续结果不再更新视图'));
  }
});

test('executable example awaits a replacement query when the initial read is invalidated', async () => {
  const workspace = createMockWorkspaceClient({ now: () => timestamp });
  let first = true, listener: ((event: ScheduleChangedEvent) => void) | undefined;
  const schedule: ScheduleClient = { ...workspace.schedule,
    today: async (input) => {
      const result = await workspace.schedule.today(input);
      if (first) { first = false; listener!({ type: 'task.changed', taskId: id(1), revision: 1, reason: 'updated' }); }
      else await new Promise((resolve) => setTimeout(resolve, 1));
      return result;
    },
    subscribe: (value) => { listener = value; return workspace.schedule.subscribe(value); },
  };
  await runScheduleExample({ ...workspace, schedule }, () => {});
});
