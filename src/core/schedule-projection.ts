import { calendarEventIdentity } from '../contracts/calendar-event-recurrence';
import type { CalendarRecurrenceCoverage } from '../contracts/calendar-event-recurrence';
import { Temporal } from '@js-temporal/polyfill';
import type { CalendarEventSummary } from '../contracts/calendar-events';
import type { Milestone } from '../contracts/milestones';
import type { Project } from '../contracts/organization';
import type { TaskDate } from '../contracts/task-dates';
import type { Task } from '../contracts/tasks';
import type { CalendarEntry, CalendarEventEntry, CalendarQuery, CalendarSnapshot, ScheduleMilestone,
  ScheduleTask, TodayQuery, TodaySnapshot, TodayTaskEntry } from '../contracts/schedule';
import { projectHolidays } from './holiday-projection';
import type { HolidayYearRecord } from './holiday-data';
import type { ReleaseVolume } from '../contracts/releases';

/** A single consistent snapshot of metadata; no details, history or source calls; events may include expanded occurrences. */
export interface ScheduleSources {
  tasks: readonly ScheduleTask[];
  events: readonly CalendarEventSummary[];
  milestones: readonly ScheduleMilestone[];
  projects: readonly Project[];
  holidays?: readonly HolidayYearRecord[];
  recurrenceCoverage?: CalendarRecurrenceCoverage;
  /** Non-excluded volumes in range, each with its generated task when one still exists. */
  releases?: readonly { release: ReleaseVolume; task: ScheduleTask | null }[];
}
/** RSS-R30: release tasks appear only through their release entry, never as ordinary task entries. */
const isReleaseTask = (task: ScheduleTask) => task.source?.kind === 'release';
export function toScheduleTask(task: Task): ScheduleTask {
  const { subtasks: _subtasks, listIds: _listIds, ...summary } = task;
  return summary;
}
export function toScheduleMilestone(milestone: Milestone): ScheduleMilestone {
  const { taskIds: _taskIds, ...summary } = milestone;
  return summary;
}
interface InstantRange { start: Temporal.Instant; end: Temporal.Instant }
interface OffsetRange extends InstantRange { offsetNanoseconds: number }
interface DayWindow { date: string; ranges: InstantRange[] }
const earlier = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) <= 0 ? a : b;
const later = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) >= 0 ? a : b;
const utcMidnight = (date: Temporal.PlainDate) => date.toZonedDateTime('UTC').toInstant();

function offsetRanges(start: Temporal.PlainDate, end: Temporal.PlainDate, zone: string): OffsetRange[] {
  // Temporal offsets are strictly within ±24 hours, including historical second offsets.
  let cursor = utcMidnight(start).subtract({ hours: 24 }).toZonedDateTimeISO(zone);
  const limit = utcMidnight(end).add({ hours: 24 }), ranges: OffsetRange[] = [];
  while (Temporal.Instant.compare(cursor.toInstant(), limit) < 0) {
    const transition = cursor.getTimeZoneTransition('next');
    const boundary = transition === null ? limit : earlier(transition.toInstant(), limit);
    ranges.push({ start: cursor.toInstant(), end: boundary, offsetNanoseconds: cursor.offsetNanoseconds });
    cursor = boundary.toZonedDateTimeISO(zone);
  }
  return ranges;
}
function civilRanges(start: Temporal.PlainDate, end: Temporal.PlainDate, offsets: OffsetRange[]): InstantRange[] {
  const from = utcMidnight(start), until = utcMidnight(end), ranges: InstantRange[] = [];
  for (const offset of offsets) {
    const startInstant = later(offset.start, from.subtract({ nanoseconds: offset.offsetNanoseconds }));
    const endInstant = earlier(offset.end, until.subtract({ nanoseconds: offset.offsetNanoseconds }));
    if (Temporal.Instant.compare(startInstant, endInstant) < 0) ranges.push({ start: startInstant, end: endInstant });
  }
  return ranges;
}
const validYear = (date: Temporal.PlainDate) => date.year >= 1 && date.year <= 9999;
const sqlInstant = (instant: Temporal.Instant): string | null => validYear(instant.toZonedDateTimeISO('UTC').toPlainDate())
  ? instant.toString({ fractionalSecondDigits: 3 }) : null;
/** Enclosing UTC candidates; civil days can be disjoint after a midnight rollback.
 * Null is unbounded within stored years 0001–9999; empty marks a wholly skipped window. */
export function scheduleUtcBounds(query: { startDate: string; endDate: string; timeZone: string }): {
  startInstant: string | null; endInstant: string | null; empty: boolean;
} {
  const first = Temporal.PlainDate.from(query.startDate), after = Temporal.PlainDate.from(query.endDate).add({ days: 1 });
  const ranges = civilRanges(first, after, offsetRanges(first, after, query.timeZone));
  const start = ranges[0]?.start ?? first.toZonedDateTime(query.timeZone).toInstant();
  const end = ranges.at(-1)?.end ?? after.toZonedDateTime(query.timeZone).toInstant();
  return { startInstant: sqlInstant(start), endInstant: sqlInstant(end), empty: ranges.length === 0 };
}
function dateWindows(query: CalendarQuery): DayWindow[] {
  const first = Temporal.PlainDate.from(query.startDate), after = Temporal.PlainDate.from(query.endDate).add({ days: 1 });
  const offsets = offsetRanges(first, after, query.timeZone), windows: DayWindow[] = [];
  for (let day = first; Temporal.PlainDate.compare(day, after) < 0; day = day.add({ days: 1 }))
    windows.push({ date: day.toString(), ranges: civilRanges(day, day.add({ days: 1 }), offsets) });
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
const kindOrder: Record<CalendarEntry['kind'], number> = { event: 0, task: 1, milestone: 2, release: 3 };

/** Query must already pass calendarQuerySchema. Iteration is bounded by the query's <=62 civil days. */
export function projectCalendar(sources: ScheduleSources, query: CalendarQuery): CalendarSnapshot {
  const projects = projectLookup(sources), windows = dateWindows(query), ordered: OrderedEntry[] = [];
  const add = (entry: CalendarEntry, time: Temporal.Instant | null, id: string) => ordered.push({ entry, time, id });
  if (query.types.includes('event')) for (const event of sources.events) {
    const project = projects(event.projectId);
    if (!visible(project, query)) continue;
    const start = event.time.kind === 'timed' ? Temporal.Instant.from(event.time.startInstant) : null;
    const end = event.time.kind === 'timed' ? Temporal.Instant.from(event.time.endInstant) : null;
    for (const window of windows) {
      let time: Temporal.Instant | null = null;
      if (event.time.kind === 'all-day') {
        if (window.date < event.time.startDate || window.date > event.time.endDate) continue;
      } else {
        const overlap = window.ranges.find((range) => Temporal.Instant.compare(start!, range.end) < 0
          && Temporal.Instant.compare(end!, range.start) > 0);
        if (!overlap) continue;
        time = later(start!, overlap.start);
      }
      add({ kind: 'event', key: `event:${calendarEventIdentity(event)}:${window.date}`, date: window.date, project, event }, time, calendarEventIdentity(event));
    }
  }
  if (query.types.includes('task')) for (const task of sources.tasks) {
    if (isReleaseTask(task)) continue;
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
  // Releases belong to no project: shown for "all" and "unassigned" filters only.
  if (query.types.includes('release') && visible(null, query)) for (const { release, task } of sources.releases ?? []) {
    if (release.excluded || release.releaseDate < query.startDate || release.releaseDate > query.endDate) continue;
    add({ kind: 'release', key: `release:${release.id}:${release.releaseDate}`, date: release.releaseDate, project: null, release, task }, null, release.id);
  }
  ordered.sort((a, b) => compareText(a.entry.date, b.entry.date) || compareTime(a.time, b.time)
    || kindOrder[a.entry.kind] - kindOrder[b.entry.kind] || compareText(a.id, b.id));
  return { ...query, recurrenceCoverage: sources.recurrenceCoverage ?? { missingYears: [], dateRangeExceeded: false }, entries: ordered.map((item) => item.entry), holidays: query.types.includes('holiday')
    ? projectHolidays({ startDate: query.startDate, endDate: query.endDate }, sources.holidays ?? []) : null };
}

const instantOnDate = (instant: string, date: Temporal.PlainDate, zone: string) =>
  Temporal.Instant.from(instant).toZonedDateTimeISO(zone).toPlainDate().equals(date);
/** Query must already pass todayQuerySchema. Ordinary completion is independent of date eligibility. */
export function projectToday(sources: ScheduleSources, query: TodayQuery): TodaySnapshot {
  const date = Temporal.PlainDate.from(query.date), projects = projectLookup(sources);
  const result: TodaySnapshot = { ...query, recurrenceCoverage: sources.recurrenceCoverage ?? { missingYears: [], dateRangeExceeded: false }, events: projectCalendar(sources, { startDate: query.date, endDate: query.date,
    timeZone: query.timeZone, types: ['event'], project: { kind: 'all' }, includeArchived: false }).entries as CalendarEventEntry[],
  taskOrder: { revision: 0 }, todayTasks: [], overdueTasks: [], completedTasks: [], milestones: [],
  releases: (sources.releases ?? []).filter(({ release }) => !release.excluded && release.releaseDate === query.date)
    .sort((a, b) => compareText(a.release.title, b.release.title) || compareText(a.release.id, b.release.id)).map(item => ({ ...item })),
  holidays: projectHolidays({ startDate: query.date, endDate: query.date }, sources.holidays ?? []) };
  const today: { entry: TodayTaskEntry; role: DatedRole }[] = [], overdue: typeof today = [];
  for (const task of sources.tasks) {
    if (isReleaseTask(task)) continue;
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
