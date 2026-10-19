import type { ReiPanelBridge } from '../contracts/desktop';
import type { Result } from '../contracts/result';
import type { CalendarSnapshot, ScheduleChangedEvent, TodaySnapshot } from '../contracts/schedule';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';

const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projectId = id(1), taskId = id(2), eventId = id(3), milestoneId = id(4);
const date = '2026-10-19', timeZone = 'UTC';
const calendarQuery = { startDate: date, endDate: date, timeZone, project: { kind: 'project' as const, projectId } };
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
type ScheduleBridge = Pick<Extract<ReiPanelBridge, { mode: 'tasks' }>, 'schedule' | 'tasks' | 'projects' | 'calendarEvents' | 'milestones'>;

function sources(snapshot: CalendarSnapshot) {
  const task = snapshot.entries.find((entry) => entry.kind === 'task' && entry.task.id === taskId);
  const event = snapshot.entries.find((entry) => entry.kind === 'event' && entry.event.id === eventId);
  const milestone = snapshot.entries.find((entry) => entry.kind === 'milestone' && entry.milestone.id === milestoneId);
  if (task?.kind !== 'task' || event?.kind !== 'event' || milestone?.kind !== 'milestone')
    throw new Error('Schedule snapshot is missing a smoke source.');
  return { task, event, milestone };
}

/** Called with window.reiPanel only during isolated desktop launches; every operation uses the real preload. */
export async function runScheduleDesktopSmoke(c: ScheduleBridge, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], received: ScheduleChangedEvent[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error('schedule: ' + name); checks.push('schedule: ' + name); };
  let off = () => {}, wake = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const taskRevision = testing.run === 1 ? 2 : 5, projectRevision = testing.run === 1 ? 2 : 5;
  const resourceRevision = testing.run === 1 ? 2 : 3;
  const seen = (type: ScheduleChangedEvent['type'], revision: number) => received.some((event) => event.type === type && 'revision' in event && event.revision === revision);
  const waitForChange = (type: ScheduleChangedEvent['type'], revision: number) => {
    if (seen(type, revision)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Schedule ${type} revision ${revision} timed out.`)), 12_000);
      wake = () => { if (seen(type, revision)) { clearTimeout(timer); wake = () => {}; resolve(); } };
    });
  };
  const readCalendar = async (includeArchived = false) => take(await c.schedule.calendar({ ...calendarQuery, includeArchived }));
  const readToday = async (queryDate = date) => take(await c.schedule.today({ date: queryDate, timeZone }));
  const readSnapshots = async () => {
    const [calendar, today] = await Promise.all([readCalendar(), readToday()]);
    return { calendar, today };
  };
  const assertSources = (name: string, calendar: CalendarSnapshot, today: TodaySnapshot,
    sourceRun: number, expectedTaskRevision: number, expectedProjectRevision: number) => {
    const { task, event, milestone } = sources(calendar);
    check(name, calendar.entries.length === 3 && calendar.timeZone === timeZone && today.date === date && today.timeZone === timeZone
      && calendar.entries.every((entry) => entry.project?.id === projectId && entry.project.name === `schedule-project-${sourceRun}`
        && entry.project.revision === expectedProjectRevision && entry.project.status === 'active')
      && task.task.title === `schedule-task-${sourceRun}` && task.task.revision === expectedTaskRevision && task.task.status === 'open'
      && task.roles.join(',') === 'planned,due' && task.task.planned?.kind === 'date' && task.task.planned.date === date
      && task.task.due?.kind === 'datetime' && task.task.due.instant === `${date}T09:00:00.000Z`
      && event.event.title === `schedule-event-${sourceRun}` && event.event.revision === sourceRun + 1
      && milestone.milestone.revision === sourceRun + 1 && milestone.milestone.status === (sourceRun === 1 ? 'achieved' : 'open')
      && today.events.some((entry) => entry.event.id === eventId && entry.event.revision === event.event.revision)
      && today.todayTasks.some((entry) => entry.task.id === taskId && entry.task.revision === expectedTaskRevision)
      && ![...today.overdueTasks, ...today.completedTasks].some((entry) => entry.task.id === taskId)
      && today.milestones.some((entry) => entry.milestone.id === milestoneId && entry.milestone.revision === milestone.milestone.revision));
    return { task, event, milestone };
  };
  try {
    // Subscribe before either query, including the restart reads, and filter only this phase's source identities.
    off = c.schedule.subscribe((event) => {
      const belongs = event.type === 'task.changed' ? event.taskId === taskId
        : event.type === 'project.changed' ? event.projectId === projectId
          : event.type === 'calendar-event.changed' ? event.eventId === eventId : event.type === 'milestone.changed' && event.milestoneId === milestoneId;
      if (belongs) { received.push(event); wake(); }
    });
    if (testing.role === 'observer') {
      if (testing.run === 2) {
        const { calendar, today } = await readSnapshots();
        assertSources('all three sources survive a full process restart', calendar, today, 1, 4, 4);
      }
      await testing.observerReady('schedule');
      await waitForChange('project.changed', projectRevision);
      const { calendar, today } = await readSnapshots();
      assertSources('Calendar and Today read all three committed sources', calendar, today, testing.run, taskRevision, projectRevision);
      for (const [type, revision] of [['task.changed', taskRevision], ['project.changed', projectRevision],
        ['calendar-event.changed', resourceRevision], ['milestone.changed', resourceRevision]] as const)
        check(`observer receives ${type} across windows`, seen(type, revision));
      await testing.observerReady('schedule-sources');

      await waitForChange('task.changed', taskRevision + 1);
      const completed = sources(await readCalendar()).task.task;
      if (completed.status !== 'completed') throw new Error('Schedule task completion was not committed.');
      // Use the actual completion's UTC date, independent of the fixed historical date used by the calendar fixture.
      const completionDate = completed.completedAt.slice(0, 10);
      const afterCompletion = await readToday(completionDate);
      check('observer refreshes ordinary completion on its actual UTC date',
        afterCompletion.completedTasks.some((entry) => entry.task.id === taskId && entry.task.revision === taskRevision + 1)
        && ![...afterCompletion.todayTasks, ...afterCompletion.overdueTasks].some((entry) => entry.task.id === taskId));
      check('ordinary completed task retains its original Calendar entry', completed.revision === taskRevision + 1
        && completed.planned?.kind === 'date' && completed.planned.date === date);
      await testing.observerReady('schedule-completed');

      await waitForChange('project.changed', projectRevision + 1);
      const [hiddenCalendar, archivedCalendar, hiddenToday, hiddenCompletionDay] = await Promise.all([
        readCalendar(), readCalendar(true), readToday(), readToday(completionDate),
      ]);
      const hasProject = (snapshot: TodaySnapshot) => [...snapshot.events, ...snapshot.todayTasks, ...snapshot.overdueTasks,
        ...snapshot.completedTasks, ...snapshot.milestones].some((entry) => entry.project?.id === projectId);
      check('project archive hides every Today group and default Calendar entry', hiddenCalendar.entries.length === 0
        && !hasProject(hiddenToday) && !hasProject(hiddenCompletionDay));
      check('Calendar includeArchived retains all three original sources', archivedCalendar.entries.length === 3
        && archivedCalendar.entries.every((entry) => entry.project?.status === 'archived')
        && sources(archivedCalendar).task.task.revision === completed.revision);
      await testing.observerReady('schedule-archived');

      await waitForChange('project.changed', projectRevision + 2);
      const restored = await readToday(completionDate), restoredCalendar = await readCalendar();
      const taskEntry = restored.completedTasks.find((entry) => entry.task.id === taskId);
      check('project restoration refreshes Calendar and completion-day Today', restoredCalendar.entries.length === 3
        && restoredCalendar.entries.every((entry) => entry.project?.status === 'active' && entry.project.revision === projectRevision + 2)
        && taskEntry?.task.revision === completed.revision);
      if (!taskEntry) throw new Error('Restored Today task is missing.');
      take(await c.tasks.setCompleted({ id: taskEntry.task.id, expectedRevision: taskEntry.task.revision, completed: false }));
      const afterUndo = await readToday(), completionDayAfterUndo = await readToday(completionDate);
      check('observer undoes completion using the aggregate source identity and revision',
        afterUndo.todayTasks.some((entry) => entry.task.id === taskId && entry.task.revision === taskRevision + 2)
        && !completionDayAfterUndo.completedTasks.some((entry) => entry.task.id === taskId));
    } else {
      await testing.waitForObserver('schedule');
      if (testing.run === 1) {
        take(await c.projects.create({ id: projectId, name: '聚合桌面联调' }));
        take(await c.tasks.create({ id: taskId, projectId, title: '聚合任务', planned: { kind: 'date', date },
          due: { kind: 'datetime', instant: `${date}T09:00:00.000Z`, timeZone } }));
        take(await c.calendarEvents.create({ id: eventId, projectId, title: '聚合日程', time: { kind: 'all-day', startDate: date, endDate: date } }));
        take(await c.milestones.create({ id: milestoneId, projectId, title: '聚合里程碑', targetDate: date }));
      } else {
        const { calendar, today } = await readSnapshots();
        assertSources('all three sources survive a full process restart', calendar, today, 1, 4, 4);
      }
      const initial = sources(await readCalendar());
      take(await c.tasks.update({ id: initial.task.task.id, expectedRevision: initial.task.task.revision, changes: { title: `schedule-task-${testing.run}` } }));
      take(await c.calendarEvents.update({ id: initial.event.event.id, expectedRevision: initial.event.event.revision,
        changes: { title: `schedule-event-${testing.run}` } }));
      take(await c.milestones.setAchieved({ id: initial.milestone.milestone.id, expectedRevision: initial.milestone.milestone.revision, achieved: testing.run === 1 }));
      const project = initial.milestone.project;
      take(await c.projects.update({ id: project.id, expectedRevision: project.revision, changes: { name: `schedule-project-${testing.run}` } }));
      await testing.waitForObserver('schedule-sources');
      const { calendar, today } = await readSnapshots();
      assertSources('Calendar and Today read all three committed sources', calendar, today, testing.run, taskRevision, projectRevision);
      const taskEntry = today.todayTasks.find((entry) => entry.task.id === taskId)!;
      const completed = take(await c.tasks.setCompleted({ id: taskEntry.task.id, expectedRevision: taskEntry.task.revision, completed: true }));
      check('driver completes an ordinary task using its Today source revision', completed.status === 'completed' && completed.revision === taskRevision + 1);
      await testing.waitForObserver('schedule-completed');
      const archived = take(await c.projects.setArchived({ id: projectId, expectedRevision: projectRevision, archived: true }));
      await testing.waitForObserver('schedule-archived');
      take(await c.projects.setArchived({ id: projectId, expectedRevision: archived.revision, archived: false }));
      await waitForChange('task.changed', taskRevision + 2);
      const final = await readSnapshots();
      assertSources('driver refreshes after the other window undoes completion', final.calendar, final.today, testing.run, taskRevision + 2, projectRevision + 2);
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off(); }
}
