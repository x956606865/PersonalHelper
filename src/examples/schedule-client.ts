import type { Result } from '../contracts/result';
import type { ScheduleClient, TodayQueryInput, TodaySnapshot, CalendarSnapshot } from '../contracts/schedule';
import { newTaskId } from '../contracts/result';
import { newProjectId } from '../contracts/organization';
import { newCalendarEventId } from '../contracts/calendar-events';
import { newMilestoneId } from '../contracts/milestones';
import { createMockWorkspaceClient } from '../mocks/workspace';
import type { WorkspaceClient } from '../mocks/workspace';
import { sampleScheduleWorkspace, sampleScheduleContext } from '../mocks/schedule-fixtures';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
type ExampleState = { today: Result<TodaySnapshot>; calendar: Result<CalendarSnapshot> };

/** Example-only view lifecycle. A real UI calls setContext on date/zone changes and refresh on foreground/retry. */
export function createScheduleExampleView(schedule: ScheduleClient, initialContext: TodayQueryInput,
  render: (state: ExampleState) => void) {
  let context = { ...initialContext }, generation = 0, disposed = false;
  let pending = Promise.resolve();
  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    const request = ++generation, query = { ...context };
    pending = (async () => {
      const [today, calendar] = await Promise.all([schedule.today(query), schedule.calendar({
        startDate: query.date, endDate: query.date, timeZone: query.timeZone,
      })]);
      if (!disposed && request === generation) render({ today, calendar });
    })();
    return pending;
  }
  async function whenIdle(): Promise<void> {
    let current: Promise<void>;
    do { current = pending; await current; } while (current !== pending);
  }
  // Register before either first read so no source invalidation is lost between setup and query.
  const unsubscribe = schedule.subscribe(() => { void refresh(); });
  return {
    ready: refresh().then(whenIdle), refresh, whenIdle,
    setContext: (next: TodayQueryInput) => { context = { ...next }; return refresh(); },
    dispose: () => { if (!disposed) { disposed = true; generation++; unsubscribe(); } },
  };
}

export async function runScheduleExample(
  workspace: Pick<WorkspaceClient, 'schedule' | 'tasks' | 'projects' | 'calendarEvents' | 'milestones'>
    = createMockWorkspaceClient(sampleScheduleWorkspace()),
  log: (message: string, value?: unknown) => void = console.log,
): Promise<void> {
  const { schedule, tasks, projects, calendarEvents, milestones } = workspace;
  let latest: ExampleState | undefined;
  const view = createScheduleExampleView(schedule, sampleScheduleContext, (state) => {
    latest = state;
    if (!state.today.ok || !state.calendar.ok) {
      log('查询失败，保留页面上下文并提供重试', !state.today.ok ? state.today.error : !state.calendar.ok ? state.calendar.error : undefined);
      return;
    }
    log('今日五组与当日日历', { events: state.today.value.events.length, todayTasks: state.today.value.todayTasks.length,
      overdueTasks: state.today.value.overdueTasks.length, completedTasks: state.today.value.completedTasks.length,
      milestones: state.today.value.milestones.length, calendarEntries: state.calendar.value.entries.length });
  });
  try {
    await view.ready;
    if (!latest!.today.ok || !latest!.calendar.ok) await view.refresh(); // Retry after the unavailable core/storage has recovered.
    take(latest!.today); take(latest!.calendar);
    const project = take(await projects.create({ id: newProjectId(), name: '聚合编辑示例' }));
    let task = take(await tasks.create({ id: newTaskId(), projectId: project.id, title: '在今日页完成',
      planned: { kind: 'date', date: sampleScheduleContext.date } }));
    const event = take(await calendarEvents.create({ id: newCalendarEventId(), projectId: project.id, title: '从日历修改标题',
      time: { kind: 'all-day', startDate: sampleScheduleContext.date, endDate: sampleScheduleContext.date } }));
    const milestone = take(await milestones.create({ id: newMilestoneId(), projectId: project.id, title: '从今日达成目标',
      targetDate: sampleScheduleContext.date }));
    await view.whenIdle();

    // Aggregate entries carry the same IDs and revisions accepted by the existing source clients.
    const taskEntry = take(latest!.today).todayTasks.find((entry) => entry.task.id === task.id)!;
    task = take(await tasks.update({ id: task.id, expectedRevision: task.revision, changes: { title: '其他入口刚刚编辑' } }));
    const stale = await tasks.setCompleted({ id: taskEntry.task.id, expectedRevision: taskEntry.task.revision, completed: true });
    if (!stale.ok && stale.error.code === 'CONFLICT') {
      // This is a known non-committed conflict; refresh before retrying the same explicit user action.
      task = take(await tasks.get({ id: task.id }));
      task = take(await tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
      log('冲突后重新读取并重试完成');
    } else take(stale);
    await view.whenIdle();
    const eventEntry = take(latest!.calendar).entries.find((entry) => entry.kind === 'event' && entry.event.id === event.id);
    if (eventEntry?.kind !== 'event') throw new Error('Expected the newly created event in Calendar.');
    take(await calendarEvents.update({ id: eventEntry.event.id, expectedRevision: eventEntry.event.revision, changes: { title: '已从日历修改' } }));
    await view.whenIdle();
    const milestoneEntry = take(latest!.today).milestones.find((entry) => entry.milestone.id === milestone.id)!;
    take(await milestones.setAchieved({ id: milestoneEntry.milestone.id, expectedRevision: milestoneEntry.milestone.revision, achieved: true }));
    await view.whenIdle();
    let currentProject = take(await projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
    await view.whenIdle();
    log('归档后日历可显式包含来源', take(await schedule.calendar({ startDate: sampleScheduleContext.date,
      endDate: sampleScheduleContext.date, timeZone: sampleScheduleContext.timeZone,
      project: { kind: 'project', projectId: project.id }, includeArchived: true })).entries);
    currentProject = take(await projects.setArchived({ id: currentProject.id, expectedRevision: currentProject.revision, archived: false }));
    take(await tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false }));
    await view.whenIdle();
    await view.setContext({ ...sampleScheduleContext, date: '2026-10-20' });
    await view.setContext(sampleScheduleContext);
    await view.refresh(); // The same call is used when the app returns to the foreground or the user retries.
  } finally {
    view.dispose();
    log('已取消订阅，后续结果不再更新视图');
  }
}
