import { Temporal } from '@js-temporal/polyfill';
import type { CalendarEventSummary } from '../contracts/calendar-events';
import type { Milestone } from '../contracts/milestones';
import type { Project } from '../contracts/organization';
import type { TaskDate } from '../contracts/task-dates';
import type { Task } from '../contracts/tasks';
import type { CalendarEntry, CalendarEventEntry, CalendarQuery, CalendarSnapshot, ScheduleKind, ScheduleMilestone,
  ScheduleTask, TodayQuery, TodaySnapshot, TodayTaskEntry } from '../contracts/schedule';

/** A single consistent snapshot of metadata; no details, history, generated recurrences or source calls. */
export interface ScheduleSources {
  tasks: readonly ScheduleTask[];
  events: readonly CalendarEventSummary[];
  milestones: readonly ScheduleMilestone[];
  projects: readonly Project[];
}
export function toScheduleTask(task: Task): ScheduleTask {
  const { subtasks: _subtasks, listIds: _listIds, ...summary } = task;
  return summary;
}
export function toScheduleMilestone(milestone: Milestone): ScheduleMilestone {
  const { taskIds: _taskIds, ...summary } = milestone;
  return summary;
}
interface DayWindow { date: string; start: Temporal.Instant; end: Temporal.Instant }
function dayWindow(date: Temporal.PlainDate, zone: string): DayWindow {
  return { date: date.toString(), start: date.toZonedDateTime(zone).toInstant(),
    end: date.add({ days: 1 }).toZonedDateTime(zone).toInstant() };
}
const validYear = (date: Temporal.PlainDate) => date.year >= 1 && date.year <= 9999;
const sqlInstant = (instant: Temporal.Instant): string | null => validYear(instant.toZonedDateTimeISO('UTC').toPlainDate())
  ? instant.toString({ fractionalSecondDigits: 3 }) : null;
/** UTC [startInstant, endInstant) candidates. Null means unbounded within the stored 0001–9999 range.
 * A wholly skipped civil window has empty=true. Never pass expanded-year strings to SQLite comparisons. */
export function scheduleUtcBounds(query: { startDate: string; endDate: string; timeZone: string }): {
  startInstant: string | null; endInstant: string | null; empty: boolean;
} {
  const start = Temporal.PlainDate.from(query.startDate).toZonedDateTime(query.timeZone).toInstant();
  const end = Temporal.PlainDate.from(query.endDate).add({ days: 1 }).toZonedDateTime(query.timeZone).toInstant();
  return { startInstant: sqlInstant(start), endInstant: sqlInstant(end), empty: Temporal.Instant.compare(start, end) >= 0 };
}
function dateWindows(query: CalendarQuery): DayWindow[] {
  const end = Temporal.PlainDate.from(query.endDate), windows: DayWindow[] = [];
  for (let day = Temporal.PlainDate.from(query.startDate); Temporal.PlainDate.compare(day, end) <= 0; day = day.add({ days: 1 }))
    windows.push(dayWindow(day, query.timeZone));
  return windows;
}
interface DatedRole { role: 'planned' | 'due'; date: Temporal.PlainDate; instant: Temporal.Instant | null }
function taskRoles(task: ScheduleTask, zone: string): DatedRole[] {
  const roles: DatedRole[] = [];
  for (const role of ['planned', 'due'] as const) {
    const value: TaskDate | null = task[role];
    if (!value) continue;
    const instant = value.kind === 'datetime' ? Temporal.Instant.from(value.instant) : null;
    roles.push({ role, date: value.kind === 'date' ? Temporal.PlainDate.from(value.date)
      : instant!.toZonedDateTimeISO(zone).toPlainDate(), instant });
  }
  return roles;
}
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function compareTime(a: Temporal.Instant | null, b: Temporal.Instant | null): number {
  return a === null ? (b === null ? 0 : -1) : b === null ? 1 : Temporal.Instant.compare(a, b);
}
const compareRole = (a: DatedRole, b: DatedRole) => Temporal.PlainDate.compare(a.date, b.date) || compareTime(a.instant, b.instant);
const earliestRole = (roles: DatedRole[]) => roles.reduce((first, role) => compareRole(first, role) <= 0 ? first : role);
function projectLookup(sources: ScheduleSources) {
  const projects = new Map(sources.projects.map((project) => [project.id, project]));
  return (id: string | null): Project | null => {
    if (id === null) return null;
    const project = projects.get(id);
    if (!project) throw new Error(`Schedule source references missing project ${id}.`);
    return project;
  };
}
function visible(project: Project | null, query: CalendarQuery): boolean {
  return (query.includeArchived || project?.status !== 'archived') && (query.project.kind === 'all'
    || (query.project.kind === 'unassigned' ? project === null : project?.id === query.project.projectId));
}
interface OrderedEntry { entry: CalendarEntry; time: Temporal.Instant | null; id: string }
const kindOrder: Record<ScheduleKind, number> = { event: 0, task: 1, milestone: 2 };

/** Query must already pass calendarQuerySchema. Iteration is bounded by the query's <=62 civil days. */
export function projectCalendar(sources: ScheduleSources, query: CalendarQuery): CalendarSnapshot {
  const projects = projectLookup(sources), windows = dateWindows(query), ordered: OrderedEntry[] = [];
  const add = (entry: CalendarEntry, time: Temporal.Instant | null, id: string) => ordered.push({ entry, time, id });
  if (query.types.includes('event')) for (const event of sources.events) {
    const project = projects(event.projectId);
    if (!visible(project, query)) continue;
    const start = event.time.kind === 'timed' ? Temporal.Instant.from(event.time.startInstant) : null;
    const end = event.time.kind === 'timed' ? Temporal.Instant.from(event.time.endInstant) : null;
    // Inspect only the clipped query window, even when an event spans thousands of years.
    for (const window of windows) {
      if (event.time.kind === 'all-day' ? window.date < event.time.startDate || window.date > event.time.endDate
        : Temporal.Instant.compare(window.start, window.end) >= 0 || Temporal.Instant.compare(start!, window.end) >= 0
          || Temporal.Instant.compare(end!, window.start) <= 0) continue;
      const time = start === null ? null : Temporal.Instant.compare(start, window.start) >= 0 ? start : window.start;
      add({ kind: 'event', key: `event:${event.id}:${window.date}`, date: window.date, project, event }, time, event.id);
    }
  }
  if (query.types.includes('task')) for (const task of sources.tasks) {
    const project = projects(task.projectId);
    if (!visible(project, query)) continue;
    const byDate = new Map<string, DatedRole[]>();
    for (const role of taskRoles(task, query.timeZone)) {
      // Timed source instants can display in year 0 or 10000; those cannot be Calendar dates.
      if (!validYear(role.date)) continue;
      const date = role.date.toString();
      if (date < query.startDate || date > query.endDate) continue;
      byDate.set(date, [...(byDate.get(date) ?? []), role]);
    }
    for (const [date, roles] of byDate) add({ kind: 'task', key: `task:${task.id}:${date}`, date, project, task,
      roles: roles.map((role) => role.role) }, earliestRole(roles).instant, task.id);
  }
  if (query.types.includes('milestone')) for (const milestone of sources.milestones) {
    if (milestone.targetDate === null || milestone.targetDate < query.startDate || milestone.targetDate > query.endDate) continue;
    const project = projects(milestone.projectId)!;
    if (visible(project, query)) add({ kind: 'milestone', key: `milestone:${milestone.id}:${milestone.targetDate}`,
      date: milestone.targetDate, project, milestone }, null, milestone.id);
  }
  ordered.sort((a, b) => compareText(a.entry.date, b.entry.date) || compareTime(a.time, b.time)
    || kindOrder[a.entry.kind] - kindOrder[b.entry.kind] || compareText(a.id, b.id));
  return { ...query, entries: ordered.map((item) => item.entry) };
}

const instantOnDate = (instant: string, date: Temporal.PlainDate, zone: string) =>
  Temporal.Instant.from(instant).toZonedDateTimeISO(zone).toPlainDate().equals(date);
/** Query must already pass todayQuerySchema. Ordinary completion is independent of date eligibility. */
export function projectToday(sources: ScheduleSources, query: TodayQuery): TodaySnapshot {
  const date = Temporal.PlainDate.from(query.date), projects = projectLookup(sources);
  const result: TodaySnapshot = { ...query, events: projectCalendar(sources, { startDate: query.date, endDate: query.date,
    timeZone: query.timeZone, types: ['event'], project: { kind: 'all' }, includeArchived: false }).entries as CalendarEventEntry[],
  todayTasks: [], overdueTasks: [], completedTasks: [], milestones: [] };
  const today: { entry: TodayTaskEntry; role: DatedRole }[] = [], overdue: typeof today = [];
  for (const task of sources.tasks) {
    const project = projects(task.projectId);
    if (project?.status === 'archived') continue;
    const entry = { task, project };
    if (task.status === 'completed') {
      if (task.recurrence === null && instantOnDate(task.completedAt, date, query.timeZone)) result.completedTasks.push(entry);
      continue;
    }
    const roles = taskRoles(task, query.timeZone), current = roles.filter((role) => role.date.equals(date));
    if (current.length) today.push({ entry, role: earliestRole(current) });
    else {
      // Compare dates numerically: +010000 must never look overdue beside 9999.
      const old = roles.filter((role) => Temporal.PlainDate.compare(role.date, date) < 0);
      if (old.length) overdue.push({ entry, role: earliestRole(old) });
    }
  }
  const sortTasks = (items: typeof today) => items.sort((a, b) => compareRole(a.role, b.role)
    || compareText(a.entry.task.id, b.entry.task.id)).map((item) => item.entry);
  result.todayTasks = sortTasks(today);
  result.overdueTasks = sortTasks(overdue);
  result.completedTasks.sort((a, b) => compareText(b.task.completedAt!, a.task.completedAt!) || compareText(a.task.id, b.task.id));
  for (const milestone of sources.milestones) {
    const project = projects(milestone.projectId)!;
    if (project.status === 'archived' || milestone.targetDate === null || milestone.targetDate > query.date) continue;
    if (milestone.targetDate === query.date || milestone.status === 'open' || instantOnDate(milestone.achievedAt, date, query.timeZone))
      result.milestones.push({ milestone, project });
  }
  result.milestones.sort((a, b) => compareText(a.milestone.targetDate!, b.milestone.targetDate!) || compareText(a.milestone.id, b.milestone.id));
  return result;
}
