import { netFetchAbortSchema, netFetchRequestSchema } from './net-fetch-wire';
import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import { createTaskSchema, getTaskSchema, listTasksSchema, updateTaskSchema, setTaskCompletedSchema,
  taskSchema, taskPageSchema, taskChangedEventSchema, setTaskProjectSchema, setTaskListMembershipSchema,
  createSubtaskSchema, updateSubtaskSchema, setSubtaskCompletedSchema, deleteSubtaskSchema, reorderSubtasksSchema } from './tasks';
import { setTaskRecurrenceSchema, undoRecurrenceCompletionSchema } from './task-recurrence';
import type { Task, TaskPage } from './tasks';
import { organizationOperationSchema, parseOrganizationReply, validateOrganizationInput, organizationEventSchema } from './organization-wire';
import type { OrganizationOperation, OrganizationReply } from './organization-wire';

import { notesCoreOperationSchema, parseNotesCoreReply, validateNotesCoreInput } from './task-notes-wire';
import type { NotesCoreOperation, NotesCoreReply } from './task-notes-wire';
import { milestoneOperationSchema, parseMilestoneReply, validateMilestoneInput } from './milestones-wire';
import type { MilestoneOperation, MilestoneReply } from './milestones-wire';
import { projectContentCoreOperationSchema, parseProjectContentCoreReply, validateProjectContentCoreInput } from './project-content-wire';
import type { ProjectContentCoreOperation, ProjectContentCoreReply } from './project-content-wire';
import { milestoneChangedEventSchema } from './milestones';
import { documentChangedEventSchema } from './project-content';
import { calendarEventChangedEventSchema } from './calendar-events';
import { holidayChangedEventSchema } from './holidays';
import { calendarEventsCoreOperationSchema, parseCalendarEventsCoreReply, validateCalendarEventsCoreInput } from './calendar-events-wire';
import type { CalendarEventsCoreOperation, CalendarEventsCoreReply } from './calendar-events-wire';
import { scheduleCoreOperationSchema, parseScheduleCoreReply, validateScheduleCoreInput } from './schedule-wire';
import type { ScheduleCoreOperation, ScheduleReply } from './schedule-wire';
import { holidayCoreOperationSchema, validateHolidayCoreInput, parseHolidayCoreReply } from './holidays-wire';
import type { HolidayCoreOperation, HolidayReply } from './holidays-wire';
import { todayOrderingChangedEventSchema } from './today-ordering';
import type { TodayOrderingResult } from './today-ordering';
import { todayOrderingOperationSchema, validateTodayOrderingInput, parseTodayOrderingReply } from './today-ordering-wire';
import type { TodayOrderingOperation } from './today-ordering-wire';
import { envChangedSchema } from './env';
import { envCoreOperationSchema, interruptedEnv, parseEnvCoreReply, validateEnvCoreInput } from './env-wire';
import type { EnvCoreOperation, EnvWireValue } from './env-wire';
import { servicesChangedSchema } from './services';
import { releasesChangedSchema } from './releases';
import { gitChangedSchema } from './git';
import { gitCoreOperationSchema, interruptedGitCore, parseGitCoreReply, validateGitCoreInput } from './git-wire';
import type { GitCoreOperation, GitCoreValue } from './git-wire';
import { interruptedReleasesCore, parseReleasesCoreReply, releasesCoreOperationSchema, validateReleasesCoreInput } from './releases-wire';
import type { ReleasesCoreOperation, ReleasesCoreValue } from './releases-wire';
import { interruptedServicesCore, parseServicesCoreReply, servicesCoreOperationSchema, validateServicesCoreInput } from './services-wire';
import type { ServicesCoreOperation, ServicesCoreValue } from './services-wire';
import { interruptedProjectDirectoryCore, parseProjectDirectoryCoreReply, projectDirectoryCoreOperationSchema, validateProjectDirectoryCoreInput } from './project-directory-wire';
import type { ProjectDirectoryCoreOperation, ProjectDirectoryCoreValue } from './project-directory-wire';
export const resourceEventSchema = z.union([gitChangedSchema, releasesChangedSchema, servicesChangedSchema, envChangedSchema, milestoneChangedEventSchema, documentChangedEventSchema, calendarEventChangedEventSchema, holidayChangedEventSchema, todayOrderingChangedEventSchema]);
export type ResourceEvent = z.infer<typeof resourceEventSchema>;

// Internal transports have fixed operations; no SQL, file paths or arbitrary commands are exposed.
export const taskChannels = {
  create: 'tasks:create', get: 'tasks:get', list: 'tasks:list', update: 'tasks:update',
  setCompleted: 'tasks:set-completed', changed: 'tasks:changed', info: 'core:info',
  createSubtask: 'tasks:create-subtask', updateSubtask: 'tasks:update-subtask', setSubtaskCompleted: 'tasks:set-subtask-completed',
  deleteSubtask: 'tasks:delete-subtask', reorderSubtasks: 'tasks:reorder-subtasks',
  setRecurrence: 'tasks:set-recurrence', undoRecurrenceCompletion: 'tasks:undo-recurrence-completion',
  setProject: 'tasks:set-project', setListMembership: 'tasks:set-list-membership',
} as const;
export const taskOperationSchema = z.enum(['create', 'get', 'list', 'update', 'setCompleted', 'setProject', 'setListMembership',
  'createSubtask', 'updateSubtask', 'setSubtaskCompleted', 'deleteSubtask', 'reorderSubtasks', 'setRecurrence', 'undoRecurrenceCompletion']);
export type TaskOperation = z.infer<typeof taskOperationSchema>;
export type TaskReply = Result<Task | TaskPage>;
export const isTaskWrite = (operation: TaskOperation): boolean => operation !== 'get' && operation !== 'list';

export function validateTaskInput(operation: TaskOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'create': return validate(createTaskSchema, input);
    case 'get': return validate(getTaskSchema, input);
    case 'list': return validate(listTasksSchema, input);
    case 'update': return validate(updateTaskSchema, input);
    case 'setCompleted': return validate(setTaskCompletedSchema, input);
    case 'setRecurrence': return validate(setTaskRecurrenceSchema, input);
    case 'undoRecurrenceCompletion': return validate(undoRecurrenceCompletionSchema, input);
    case 'createSubtask': return validate(createSubtaskSchema, input);
    case 'updateSubtask': return validate(updateSubtaskSchema, input);
    case 'setSubtaskCompleted': return validate(setSubtaskCompletedSchema, input);
    case 'deleteSubtask': return validate(deleteSubtaskSchema, input);
    case 'reorderSubtasks': return validate(reorderSubtasksSchema, input);
    case 'setProject': return validate(setTaskProjectSchema, input);
    case 'setListMembership': return validate(setTaskListMembershipSchema, input);
  }
}

const taskResultSchema = resultSchema(taskSchema);
const pageResultSchema = resultSchema(taskPageSchema);
export function parseTaskReply(operation: TaskOperation, input: unknown): TaskReply | undefined {
  const parsed = operation === 'list' ? pageResultSchema.safeParse(input) : taskResultSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function unavailable<T = never>(): Result<T> {
  return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '任务核心暂不可用，请重新打开应用后读取当前状态。' } };
}
export function interrupted(operation: TaskOperation): TaskReply {
  return isTaskWrite(operation)
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认保存结果，请按原任务 ID 重新读取，不要直接重发。' } }
    : unavailable();
}

export type CoreOperation = ProjectDirectoryCoreOperation | TaskOperation | OrganizationOperation | NotesCoreOperation | MilestoneOperation | ProjectContentCoreOperation | CalendarEventsCoreOperation | ScheduleCoreOperation | HolidayCoreOperation | TodayOrderingOperation | EnvCoreOperation | ServicesCoreOperation | ReleasesCoreOperation | GitCoreOperation;
export type CoreReply = Result<Extract<TaskReply | OrganizationReply | NotesCoreReply | MilestoneReply | ProjectContentCoreReply | CalendarEventsCoreReply | ScheduleReply | HolidayReply | Result<TodayOrderingResult> | Result<EnvWireValue> | Result<ServicesCoreValue> | Result<ReleasesCoreValue> | Result<GitCoreValue> | Result<ProjectDirectoryCoreValue>, { ok: true }>['value']>;
export const coreOperationSchema = z.enum([...projectDirectoryCoreOperationSchema.options, ...gitCoreOperationSchema.options, ...releasesCoreOperationSchema.options, ...servicesCoreOperationSchema.options, ...envCoreOperationSchema.options, ...taskOperationSchema.options, ...organizationOperationSchema.options, ...notesCoreOperationSchema.options,
  ...milestoneOperationSchema.options, ...projectContentCoreOperationSchema.options, ...calendarEventsCoreOperationSchema.options, ...scheduleCoreOperationSchema.options, ...holidayCoreOperationSchema.options, ...todayOrderingOperationSchema.options]);
const isTaskOperation = (operation: CoreOperation): operation is TaskOperation => taskOperationSchema.safeParse(operation).success;
export function validateCoreInput(operation: CoreOperation, input: unknown): Result<unknown> {
  const directory = projectDirectoryCoreOperationSchema.safeParse(operation);
  if (directory.success) return validateProjectDirectoryCoreInput(directory.data, input);
  const git = gitCoreOperationSchema.safeParse(operation);
  if (git.success) return validateGitCoreInput(git.data, input);
  const releases = releasesCoreOperationSchema.safeParse(operation);
  if (releases.success) return validateReleasesCoreInput(releases.data, input);
  const services = servicesCoreOperationSchema.safeParse(operation);
  if (services.success) return validateServicesCoreInput(services.data, input);
  const env = envCoreOperationSchema.safeParse(operation);
  if (env.success) return validateEnvCoreInput(env.data, input);
  if (operation === 'todayOrdering.reorder') return validateTodayOrderingInput(operation, input);
  if (isTaskOperation(operation)) return validateTaskInput(operation, input);
  const holidays = holidayCoreOperationSchema.safeParse(operation);
  const schedule = scheduleCoreOperationSchema.safeParse(operation);
  if (holidays.success) return validateHolidayCoreInput(holidays.data, input);
  if (schedule.success) return validateScheduleCoreInput(schedule.data, input);
  const milestones = milestoneOperationSchema.safeParse(operation);
  if (milestones.success) return validateMilestoneInput(milestones.data, input);
  const content = projectContentCoreOperationSchema.safeParse(operation);
  if (content.success) return validateProjectContentCoreInput(content.data, input);
  const calendar = calendarEventsCoreOperationSchema.safeParse(operation);
  if (calendar.success) return validateCalendarEventsCoreInput(calendar.data, input);
  const notes = notesCoreOperationSchema.safeParse(operation);
  return notes.success ? validateNotesCoreInput(notes.data, input) : validateOrganizationInput(operation as OrganizationOperation, input);
}
export function parseCoreReply(operation: CoreOperation, input: unknown, request?: unknown): CoreReply | undefined {
  const directory = projectDirectoryCoreOperationSchema.safeParse(operation);
  if (directory.success) return parseProjectDirectoryCoreReply(directory.data, input, request);
  const git = gitCoreOperationSchema.safeParse(operation);
  if (git.success) return parseGitCoreReply(git.data, input, request);
  const releases = releasesCoreOperationSchema.safeParse(operation);
  if (releases.success) return parseReleasesCoreReply(releases.data, input, request);
  const services = servicesCoreOperationSchema.safeParse(operation);
  if (services.success) return parseServicesCoreReply(services.data, input, request);
  const env = envCoreOperationSchema.safeParse(operation);
  if (env.success) return parseEnvCoreReply(env.data, input, request);
  if (operation === 'todayOrdering.reorder') return parseTodayOrderingReply(operation, input, request);
  if (isTaskOperation(operation)) return parseTaskReply(operation, input);
  const holidays = holidayCoreOperationSchema.safeParse(operation);
  const schedule = scheduleCoreOperationSchema.safeParse(operation);
  if (holidays.success) return parseHolidayCoreReply(holidays.data, input);
  if (schedule.success) return parseScheduleCoreReply(schedule.data, input);
  const milestones = milestoneOperationSchema.safeParse(operation);
  if (milestones.success) return parseMilestoneReply(milestones.data, input);
  const content = projectContentCoreOperationSchema.safeParse(operation);
  if (content.success) return parseProjectContentCoreReply(content.data, input);
  const calendar = calendarEventsCoreOperationSchema.safeParse(operation);
  if (calendar.success) return parseCalendarEventsCoreReply(calendar.data, input, request);
  const notes = notesCoreOperationSchema.safeParse(operation);
  return notes.success ? parseNotesCoreReply(notes.data, input) : parseOrganizationReply(operation as OrganizationOperation, input);
}
export function interruptedCore(operation: CoreOperation, request?: unknown): CoreReply {
  const directory = projectDirectoryCoreOperationSchema.safeParse(operation);
  if (directory.success) return interruptedProjectDirectoryCore(directory.data);
  const git = gitCoreOperationSchema.safeParse(operation);
  if (git.success) return interruptedGitCore(git.data);
  const releases = releasesCoreOperationSchema.safeParse(operation);
  if (releases.success) return interruptedReleasesCore(releases.data);
  const services = servicesCoreOperationSchema.safeParse(operation);
  if (services.success) return interruptedServicesCore(services.data);
  const env = envCoreOperationSchema.safeParse(operation);
  if (env.success) return interruptedEnv(env.data, request);
  const read = operation === 'get' || operation === 'list' || operation.endsWith('.get') || operation.endsWith('.list')
    || operation.endsWith('.resolveFile') || operation === 'projects.getOverview'
    || operation === 'schedule.calendar' || operation === 'schedule.today' || operation === 'holidays.query'
    || operation === 'projectContent.getNote' || operation === 'projectContent.getDocument' || operation === 'projectContent.listDocuments'
    || operation === 'projectContent.getDocumentVersion' || operation === 'projectContent.listDocumentVersions';
  return read ? unavailable() : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
    message: '未能确认保存结果，请按原 ID 重新读取，不要直接重发。' } };
}

export const taskCoreInfoSchema = z.strictObject({
  databasePath: z.string(), schemaVersion: z.number().int().positive(), sqliteVersion: z.string(),
  threadId: z.number().int().positive(), journalMode: z.literal('wal'),
});
export type TaskCoreInfo = z.infer<typeof taskCoreInfoSchema>;
export const taskRequestSchema = z.strictObject({
  kind: z.literal('request'), requestId: taskIdSchema, operation: coreOperationSchema, input: z.unknown(),
});
export const taskWorkerMessageSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ready'), info: taskCoreInfoSchema }),
  z.strictObject({ kind: z.literal('failed') }),
  z.strictObject({ kind: z.literal('response'), requestId: taskIdSchema, result: z.unknown() }),
  z.strictObject({ kind: z.literal('event'), event: taskChangedEventSchema }),
  z.strictObject({ kind: z.literal('organization-event'), event: organizationEventSchema }),
  z.strictObject({ kind: z.literal('resource-event'), event: resourceEventSchema }),
  netFetchRequestSchema, netFetchAbortSchema,
]);
