import { calendarEventIdentity, calendarRecurrenceCoverageSchema } from './calendar-event-recurrence';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { calendarEventSummarySchema, calendarProjectFilterSchema, calendarEventChangedEventSchema } from './calendar-events';
import { milestoneSchema, milestoneChangedEventSchema } from './milestones';
import { projectSchema, projectChangedEventSchema } from './organization';
import type { Result } from './result';
import { civilDateSchema, timeZoneSchema } from './task-dates';
import { taskSchema, taskChangedEventSchema } from './tasks';
import { holidaySnapshotSchema, holidayChangedEventSchema } from './holidays';
import { todayTaskOrderSchema, todayOrderingChangedEventSchema } from './today-ordering';
import { releaseVolumeSchema, releasesChangedSchema } from './releases';

export const SCHEDULE_CONTRACT_VERSION = '0.5.0' as const;
export const SCHEDULE_MAX_CALENDAR_DAYS = 62;
export const scheduleKindSchema = z.enum(['event', 'task', 'milestone', 'holiday', 'release']);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;
const typesSchema = z.array(scheduleKindSchema).refine((types) => new Set(types).size === types.length, '类型不能重复。');
const calendarContext = { startDate: civilDateSchema, endDate: civilDateSchema, timeZone: timeZoneSchema,
  types: typesSchema, project: calendarProjectFilterSchema, includeArchived: z.boolean() };
const validRange = (value: { startDate: string; endDate: string }) => {
  // Refinements can still run after a constituent date failed its own refinement.
  if (!civilDateSchema.safeParse(value.startDate).success || !civilDateSchema.safeParse(value.endDate).success) return false;
  const days = Temporal.PlainDate.from(value.startDate).until(value.endDate).days;
  return days >= 0 && days < SCHEDULE_MAX_CALENDAR_DAYS;
};
export const calendarQuerySchema = z.strictObject({ ...calendarContext,
  types: typesSchema.default(['event', 'task', 'milestone', 'holiday', 'release']),
  project: calendarProjectFilterSchema.default({ kind: 'all' }), includeArchived: z.boolean().default(false),
}).refine(validRange, '日历范围必须按先后顺序包含 1 至 62 个民用日期。');
export const todayQuerySchema = z.strictObject({ date: civilDateSchema, timeZone: timeZoneSchema });
export type CalendarQuery = z.infer<typeof calendarQuerySchema>;
export type TodayQuery = z.infer<typeof todayQuerySchema>;
export type CalendarQueryInput = z.input<typeof calendarQuerySchema>;
export type TodayQueryInput = z.input<typeof todayQuerySchema>;

export const scheduleTaskSchema = z.discriminatedUnion('status', [
  taskSchema.options[0].omit({ subtasks: true, listIds: true }),
  taskSchema.options[1].omit({ subtasks: true, listIds: true }),
]).refine((task) => !task.canUndoRecurrence || task.recurrence !== null, '只有重复任务可以撤销本期完成。');
export const scheduleMilestoneSchema = z.discriminatedUnion('status', [
  milestoneSchema.options[0].omit({ taskIds: true }), milestoneSchema.options[1].omit({ taskIds: true }),
]);
export type ScheduleTask = z.infer<typeof scheduleTaskSchema>;
export type ScheduleMilestone = z.infer<typeof scheduleMilestoneSchema>;

const entryFields = { key: z.string(), date: civilDateSchema, project: projectSchema.nullable() };
const sourceMatchesProject = (source: { projectId: string | null }, project: { id: string } | null) => source.projectId === (project?.id ?? null);
export const calendarEventEntrySchema = z.strictObject({ ...entryFields, kind: z.literal('event'), event: calendarEventSummarySchema })
  .refine((entry) => entry.key === `event:${calendarEventIdentity(entry.event)}:${entry.date}` && sourceMatchesProject(entry.event, entry.project)
      && (entry.event.recurrence === null || entry.event.recurrence.occurrence !== null),
    '日程条目的来源、项目和键必须一致。');
const rolesSchema = z.array(z.enum(['planned', 'due'])).min(1).max(2)
  .refine((roles) => roles.length === 1 || (roles[0] === 'planned' && roles[1] === 'due'), '任务角色必须唯一，按计划、截止排列。');
export const calendarTaskEntrySchema = z.strictObject({ ...entryFields, kind: z.literal('task'), task: scheduleTaskSchema, roles: rolesSchema })
  .refine((entry) => entry.key === `task:${entry.task.id}:${entry.date}` && sourceMatchesProject(entry.task, entry.project)
    && entry.roles.every((role) => entry.task[role] !== null), '任务条目的来源、角色、项目和键必须一致。');
export const calendarMilestoneEntrySchema = z.strictObject({ ...entryFields, kind: z.literal('milestone'),
  project: projectSchema, milestone: scheduleMilestoneSchema })
  .refine((entry) => entry.key === `milestone:${entry.milestone.id}:${entry.date}`
    && sourceMatchesProject(entry.milestone, entry.project) && entry.milestone.targetDate === entry.date,
  '里程碑条目的目标日期、来源、项目和键必须一致。');
/**
 * RSS-R30: a release volume with its generated task, if any. Excluded volumes never appear; release tasks are
 * shown only here, never as task entries. Releases belong to no project.
 */
const releaseTaskMatches = (release: { taskId: string | null }, task: ScheduleTask | null) =>
  task === null || (task.id === release.taskId && task.source?.kind === 'release');
export const calendarReleaseEntrySchema = z.strictObject({ ...entryFields, kind: z.literal('release'), project: z.null(),
  release: releaseVolumeSchema, task: scheduleTaskSchema.nullable() })
  .refine((entry) => entry.key === `release:${entry.release.id}:${entry.date}` && entry.date === entry.release.releaseDate
    && !entry.release.excluded && releaseTaskMatches(entry.release, entry.task), '发售条目的日期、来源、待办和键必须一致。');
export const calendarEntrySchema = z.discriminatedUnion('kind', [calendarEventEntrySchema, calendarTaskEntrySchema, calendarMilestoneEntrySchema, calendarReleaseEntrySchema]);
export type CalendarEventEntry = z.infer<typeof calendarEventEntrySchema>;
export type CalendarTaskEntry = z.infer<typeof calendarTaskEntrySchema>;
export type CalendarMilestoneEntry = z.infer<typeof calendarMilestoneEntrySchema>;
export type CalendarReleaseEntry = z.infer<typeof calendarReleaseEntrySchema>;
export type CalendarEntry = z.infer<typeof calendarEntrySchema>;
export const todayTaskEntrySchema = z.strictObject({ task: scheduleTaskSchema, project: projectSchema.nullable() })
  .refine((entry) => sourceMatchesProject(entry.task, entry.project), '任务与项目身份必须一致。');
export const todayReleaseEntrySchema = z.strictObject({ release: releaseVolumeSchema, task: scheduleTaskSchema.nullable() })
  .refine((entry) => !entry.release.excluded && releaseTaskMatches(entry.release, entry.task), '发售与待办身份必须一致。');
export type TodayReleaseEntry = z.infer<typeof todayReleaseEntrySchema>;
export const todayMilestoneEntrySchema = z.strictObject({ milestone: scheduleMilestoneSchema, project: projectSchema })
  .refine((entry) => sourceMatchesProject(entry.milestone, entry.project), '里程碑与项目身份必须一致。');
export type TodayTaskEntry = z.infer<typeof todayTaskEntrySchema>;
export type TodayMilestoneEntry = z.infer<typeof todayMilestoneEntrySchema>;

export const calendarSnapshotSchema = z.strictObject({ ...calendarContext, entries: z.array(calendarEntrySchema), recurrenceCoverage: calendarRecurrenceCoverageSchema, holidays: holidaySnapshotSchema.nullable() })
  .refine(validRange, '日历范围必须按先后顺序包含 1 至 62 个民用日期。')
  .refine((snapshot) => snapshot.types.includes('holiday')
    ? snapshot.holidays !== null && snapshot.holidays.startDate === snapshot.startDate && snapshot.holidays.endDate === snapshot.endDate
    : snapshot.holidays === null, '节假日元数据必须与日期范围和类型筛选一致。')
  .refine((snapshot) => new Set(snapshot.entries.map((entry) => entry.key)).size === snapshot.entries.length
    && snapshot.entries.every((entry) => entry.date >= snapshot.startDate && entry.date <= snapshot.endDate
      && snapshot.types.includes(entry.kind) && (snapshot.includeArchived || entry.project?.status !== 'archived')
      && (snapshot.project.kind === 'all' || (snapshot.project.kind === 'unassigned' ? entry.project === null
        : entry.project?.id === snapshot.project.projectId))), '日历条目必须唯一且符合查询范围和筛选条件。');
export const todaySnapshotSchema = z.strictObject({ date: civilDateSchema, timeZone: timeZoneSchema,
  taskOrder: todayTaskOrderSchema,
  events: z.array(calendarEventEntrySchema), recurrenceCoverage: calendarRecurrenceCoverageSchema, todayTasks: z.array(todayTaskEntrySchema), overdueTasks: z.array(todayTaskEntrySchema),
  completedTasks: z.array(todayTaskEntrySchema), milestones: z.array(todayMilestoneEntrySchema), holidays: holidaySnapshotSchema,
  /** TODAY-R2 作品发售 partition: volumes released on this date (RSS-R3, R12). */
  releases: z.array(todayReleaseEntrySchema),
}).refine((snapshot) => {
  if (snapshot.holidays.startDate !== snapshot.date || snapshot.holidays.endDate !== snapshot.date) return false;
  const tasks = new Set<string>(), events = new Set<string>(), milestones = new Set<string>();
  for (const [entries, completed] of [[snapshot.todayTasks, false], [snapshot.overdueTasks, false], [snapshot.completedTasks, true]] as const) {
    for (const { task, project } of entries) {
      if (tasks.has(task.id) || project?.status === 'archived' || task.source?.kind === 'release'
        || task.status !== (completed ? 'completed' : 'open') || (completed && task.recurrence !== null)) return false;
      tasks.add(task.id);
    }
  }
  for (const entry of snapshot.events) {
    if (events.has(calendarEventIdentity(entry.event)) || entry.project?.status === 'archived' || entry.date !== snapshot.date) return false;
    events.add(calendarEventIdentity(entry.event));
  }
  for (const entry of snapshot.milestones) {
    if (milestones.has(entry.milestone.id) || entry.project.status === 'archived') return false;
    milestones.add(entry.milestone.id);
  }
  const releases = new Set<string>();
  for (const { release } of snapshot.releases) {
    if (releases.has(release.id) || release.releaseDate !== snapshot.date) return false;
    releases.add(release.id);
  }
  return true;
}, '今日来源必须唯一、未归档且符合各集合状态。');
export type CalendarSnapshot = z.infer<typeof calendarSnapshotSchema>;
export type TodaySnapshot = z.infer<typeof todaySnapshotSchema>;
export const scheduleChangedEventSchema = z.discriminatedUnion('type', [taskChangedEventSchema, projectChangedEventSchema,
  calendarEventChangedEventSchema, milestoneChangedEventSchema, holidayChangedEventSchema, todayOrderingChangedEventSchema, releasesChangedSchema]);
export type ScheduleChangedEvent = z.infer<typeof scheduleChangedEventSchema>;

/** Full read-only snapshots. Subscribe before querying; any source invalidation warrants a refresh. */
export interface ScheduleClient {
  calendar(input: CalendarQueryInput): Promise<Result<CalendarSnapshot>>;
  today(input: TodayQueryInput): Promise<Result<TodaySnapshot>>;
  subscribe(listener: (event: ScheduleChangedEvent) => void): () => void;
}
