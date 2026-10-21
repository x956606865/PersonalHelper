import { currentTimeZone } from './task-recurrence';
import { calendarAggregateProjectIds, calendarRecurrenceHolidayYears, expandCalendarAggregate } from './calendar-event-recurrence';
import type { CalendarAggregate } from './calendar-event-recurrence';
import { calendarEventSummarySchema } from '../contracts/calendar-events';
import type { CalendarEventSummary } from '../contracts/calendar-events';
import { projectSchema } from '../contracts/organization';
import type { Project } from '../contracts/organization';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { calendarQuerySchema, todayQuerySchema, scheduleTaskSchema, scheduleMilestoneSchema } from '../contracts/schedule';
import type { CalendarQuery, CalendarSnapshot, ScheduleTask, ScheduleMilestone, TodaySnapshot } from '../contracts/schedule';
import type { ResourcePorts } from './project-resource-ports';
import { projectCalendar, projectToday, scheduleUtcBounds } from './schedule-projection';
import type { ScheduleSources } from './schedule-projection';
import type { HolidayRepository } from './holiday-data';
import { holidayYearsForRange } from './holiday-projection';
import { readTodayTaskOrder } from './today-ordering-store';
import { orderTodayTasks } from './today-ordering';
import { readVisibleReleaseVolumes } from './release-store';
import type { ReleaseVolume } from '../contracts/releases';

interface SourceRow {
  id: string; project_id: string | null; title: string; revision: number; created_at: string; updated_at: string;
  p_id: string | null; p_name: string; p_category: Project['category']; p_archived_at: string | null;
  p_revision: number; p_created_at: string; p_updated_at: string;
}
interface TaskRow extends SourceRow {
  planned_kind: 'none' | 'date' | 'datetime'; planned_date: string | null; planned_instant: string | null; planned_time_zone: string | null;
  due_kind: 'none' | 'date' | 'datetime'; due_date: string | null; due_instant: string | null; due_time_zone: string | null;
  completed_at: string | null; state_json: string | null; can_undo: number; source_json: string | null;
}
interface EventRow extends SourceRow {
  time_kind: 'all-day' | 'timed'; start_date: string | null; end_date: string | null;
  start_instant: string | null; end_instant: string | null; time_zone: string | null;
}
interface MilestoneRow extends SourceRow { target_date: string | null; achieved_at: string | null }
const sourceColumns = 's.id, s.project_id, s.title, s.revision, s.created_at, s.updated_at';
const projectColumns = `p.id AS p_id, p.name AS p_name, p.category AS p_category, p.archived_at AS p_archived_at,
  p.revision AS p_revision, p.created_at AS p_created_at, p.updated_at AS p_updated_at`;
const sourceFields = (row: SourceRow) => ({ id: row.id, projectId: row.project_id, title: row.title,
  revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at });
const taskDate = (row: TaskRow, role: 'planned' | 'due') => row[`${role}_kind`] === 'none' ? null
  : row[`${role}_kind`] === 'date' ? { kind: 'date', date: row[`${role}_date`] }
    : { kind: 'datetime', instant: row[`${role}_instant`], timeZone: row[`${role}_time_zone`] };

export class ScheduleStore {
  constructor(private readonly ports: ResourcePorts, private readonly holidays: HolidayRepository,
    private readonly options: { timeZone?: () => string; calendarSeries?: () => Result<CalendarAggregate[]> } = {}) {}

  calendar(input: unknown): Result<CalendarSnapshot> {
    const parsed = validate(calendarQuerySchema, input); if (!parsed.ok) return parsed;
    const query = parsed.value;
    return this.ports.read(() => {
      if (query.project.kind === 'project') {
        const project = this.ports.findProject(query.project.projectId); if (!project.ok) return project;
      }
      const sources = this.sources(query, false);
      return sources.ok ? success(projectCalendar(sources.value, query)) : sources;
    });
  }

  today(input: unknown): Result<TodaySnapshot> {
    const parsed = validate(todayQuerySchema, input); if (!parsed.ok) return parsed;
    const query = parsed.value;
    return this.ports.read(() => {
      const sources = this.sources({ startDate: query.date, endDate: query.date,
        timeZone: query.timeZone, types: ['event', 'task', 'milestone', 'holiday', 'release'], project: { kind: 'all' }, includeArchived: false }, true);
      if (!sources.ok) return sources;
      const order = readTodayTaskOrder(this.ports.db, query), today = projectToday(sources.value, query);
      return success({ ...today, taskOrder: { revision: order.revision }, todayTasks: orderTodayTasks(today.todayTasks, order.taskIds) });
    });
  }

  private sources(query: CalendarQuery, today: boolean): Result<ScheduleSources> {
    const series = query.types.includes('event') ? (this.options.calendarSeries?.() ?? success<CalendarAggregate[]>([])) : success<CalendarAggregate[]>([]);
    if (!series.ok) return series;
    const years = new Set(query.types.includes('holiday') ? holidayYearsForRange(query) : []);
    for (const aggregate of series.value) {
      calendarRecurrenceHolidayYears(aggregate.state, query.startDate, query.endDate).forEach(year => years.add(year));
      for (const item of aggregate.state?.exceptions ?? []) if (item.binding)
        calendarRecurrenceHolidayYears(aggregate.state, item.binding.originalDate, item.binding.originalDate).forEach(year => years.add(year));
    }
    const holidays = this.holidays.readYears([...years].sort((a, b) => a - b));
    if (!holidays.ok) return holidays;
    const bounds = scheduleUtcBounds(query);
    const params = { startDate: query.startDate, endDate: query.endDate, startInstant: bounds.startInstant,
      endInstant: bounds.endInstant, projectId: query.project.kind === 'project' ? query.project.projectId : null };
    const filters: string[] = [];
    if (query.project.kind === 'project') filters.push('s.project_id = @projectId');
    if (query.project.kind === 'unassigned') filters.push('s.project_id IS NULL');
    if (!query.includeArchived) filters.push('p.archived_at IS NULL');
    const where = (candidate: string) => [`(${candidate})`, ...filters].join(' AND ');
    // Omit unbounded comparisons instead of comparing expanded-year strings lexically.
    const instantRange = (column: string) => bounds.empty ? '0' : [
      `${column} IS NOT NULL`, ...(bounds.startInstant === null ? [] : [`${column} >= @startInstant`]),
      ...(bounds.endInstant === null ? [] : [`${column} < @endInstant`]),
    ].join(' AND ');
    const projects = new Map<string, Project>();
    const rememberProject = (row: SourceRow) => {
      if (row.p_id !== null && !projects.has(row.p_id)) projects.set(row.p_id, projectSchema.parse({
        id: row.p_id, name: row.p_name, category: row.p_category, revision: row.p_revision,
        createdAt: row.p_created_at, updatedAt: row.p_updated_at,
        ...(row.p_archived_at === null ? { status: 'active', archivedAt: null } : { status: 'archived', archivedAt: row.p_archived_at }),
      }));
    };
    const taskSelect = `SELECT ${sourceColumns}, ${projectColumns}, s.source_json, s.planned_kind, s.planned_date,
        s.planned_instant, s.planned_time_zone, s.due_kind, s.due_date, s.due_instant, s.due_time_zone, s.completed_at,
        r.state_json, (r.undo_json IS NOT NULL) AS can_undo FROM tasks s
        LEFT JOIN projects p ON p.id = s.project_id LEFT JOIN task_recurrences r ON r.task_id = s.id`;
    const toTask = (row: TaskRow): ScheduleTask => {
      rememberProject(row);
      return scheduleTaskSchema.parse({ ...sourceFields(row), source: row.source_json === null ? null : JSON.parse(row.source_json),
        planned: taskDate(row, 'planned'), due: taskDate(row, 'due'),
        recurrence: row.state_json === null ? null : JSON.parse(row.state_json), canUndoRecurrence: row.can_undo === 1,
        ...(row.completed_at === null ? { status: 'open', completedAt: null } : { status: 'completed', completedAt: row.completed_at }) });
    };
    let tasks: ScheduleTask[] = [], events: CalendarEventSummary[] = [], milestones: ScheduleMilestone[] = [];
    if (query.types.includes('task')) {
      const dated = ['planned', 'due'].flatMap((role) => today
        ? [`s.${role}_date <= @endDate`, bounds.endInstant === null ? `s.${role}_instant IS NOT NULL` : `s.${role}_instant < @endInstant`]
        : [`s.${role}_date BETWEEN @startDate AND @endDate`, `(${instantRange(`s.${role}_instant`)})`]).join(' OR ');
      const candidate = today ? `(s.completed_at IS NULL AND (${dated})) OR
        (r.task_id IS NULL AND (${instantRange('s.completed_at')}))` : dated;
      tasks = (this.ports.db.prepare(`${taskSelect} WHERE ${where(candidate)}`).all(params) as TaskRow[]).map(toTask);
    }
    if (query.types.includes('event')) {
      const overlap = bounds.empty ? '0' : ["s.time_kind = 'timed'",
        ...(bounds.startInstant === null ? [] : ['s.end_instant > @startInstant']),
        ...(bounds.endInstant === null ? [] : ['s.start_instant < @endInstant']),
      ].join(' AND ');
      const candidate = `(s.time_kind = 'all-day' AND s.end_date >= @startDate AND s.start_date <= @endDate) OR (${overlap})`;
      const rows = this.ports.db.prepare(`SELECT ${sourceColumns}, ${projectColumns}, s.time_kind, s.start_date, s.end_date,
        s.start_instant, s.end_instant, s.time_zone FROM calendar_events s LEFT JOIN projects p ON p.id = s.project_id
        WHERE NOT EXISTS (SELECT 1 FROM calendar_event_recurrences r WHERE r.event_id = s.id) AND ${where(candidate)}`).all(params) as EventRow[];
      events = rows.map((row) => {
        rememberProject(row);
        return calendarEventSummarySchema.parse({ ...sourceFields(row), time: row.time_kind === 'all-day'
          ? { kind: 'all-day', startDate: row.start_date, endDate: row.end_date }
          : { kind: 'timed', startInstant: row.start_instant, endInstant: row.end_instant, timeZone: row.time_zone } });
      });
    }
    if (query.types.includes('milestone') && query.project.kind !== 'unassigned') {
      const candidate = today ? `s.target_date <= @endDate AND
        (s.target_date = @endDate OR s.achieved_at IS NULL OR (${instantRange('s.achieved_at')}))`
        : 's.target_date BETWEEN @startDate AND @endDate';
      const rows = this.ports.db.prepare(`SELECT ${sourceColumns}, ${projectColumns}, s.target_date, s.achieved_at
        FROM milestones s JOIN projects p ON p.id = s.project_id WHERE ${where(candidate)}`).all(params) as MilestoneRow[];
      milestones = rows.map((row) => {
        rememberProject(row);
        return scheduleMilestoneSchema.parse({ ...sourceFields(row), targetDate: row.target_date,
          ...(row.achieved_at === null ? { status: 'open', achievedAt: null } : { status: 'achieved', achievedAt: row.achieved_at }) });
      });
    }
    // RSS-R30: releases have no project; their tasks are read by id, whatever their dates or project now are.
    let releases: { release: ReleaseVolume; task: ScheduleTask | null }[] = [];
    if (query.types.includes('release') && query.project.kind !== 'project') {
      const volumes = readVisibleReleaseVolumes(this.ports.db, query.startDate, query.endDate);
      const ids = volumes.flatMap(volume => volume.taskId ?? []);
      const linked = new Map(ids.length ? (this.ports.db.prepare(`${taskSelect} WHERE s.id IN (${ids.map(() => '?').join(',')})`)
        .all(...ids) as TaskRow[]).map(row => { const task = toTask(row); return [task.id, task] as const; }) : []);
      releases = volumes.map(release => ({ release, task: release.taskId === null ? null : linked.get(release.taskId) ?? null }));
    }
    const recurrenceCoverage = { missingYears: [] as number[], dateRangeExceeded: false };
    const missingYears = new Set<number>();
    const context = { timeZone: (this.options.timeZone ?? currentTimeZone)(), holidays: holidays.value };
    for (const aggregate of series.value) {
      for (const id of calendarAggregateProjectIds(aggregate)) if (!projects.has(id)) {
        const project = this.ports.findProject(id); if (!project.ok) return project;
        projects.set(id, project.value);
      }
      const expanded = expandCalendarAggregate(aggregate, query, context);
      events.push(...expanded.events.map(({ markdown: _markdown, images: _images, ...summary }) => summary));
      expanded.coverage.missingYears.forEach(year => missingYears.add(year));
      recurrenceCoverage.dateRangeExceeded ||= expanded.coverage.dateRangeExceeded;
    }
    recurrenceCoverage.missingYears = [...missingYears].sort((a, b) => a - b);
    return success({ tasks, events, milestones, projects: [...projects.values()], holidays: holidays.value, recurrenceCoverage, releases });
  }
}
