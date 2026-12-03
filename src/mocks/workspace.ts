import { calendarMutationHolidayYears } from '../core/calendar-event-recurrence-context';
import { calendarAggregateImageIds, calendarAggregateProjectIds, calendarRecurrenceHolidayYears, calendarSeriesStateSchema,
  createCalendarAggregate, readCalendarAggregate, updateCalendarAggregate, deleteCalendarAggregate,
  importCalendarAggregateImage, expandCalendarAggregate } from '../core/calendar-event-recurrence';
import type { CalendarAggregate, CalendarSeriesState, CalendarRecurrenceContext } from '../core/calendar-event-recurrence';
import type { UpdateCalendarEventChanges } from '../contracts/calendar-events';
import type { CalendarOccurrenceRef } from '../contracts/calendar-event-recurrence';
import { z } from 'zod';
import { newTaskId, success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { instantSchema } from '../contracts/task-dates';
import { createTaskSchema, getTaskSchema, listTasksSchema, updateTaskSchema, setTaskCompletedSchema,
  setTaskProjectSchema, setTaskListMembershipSchema, taskSchema,
  createSubtaskSchema, updateSubtaskSchema, setSubtaskCompletedSchema, deleteSubtaskSchema, reorderSubtasksSchema } from '../contracts/tasks';
import type { Task, TaskChangedEvent, TasksClient } from '../contracts/tasks';
import { projectSchema, taskListSchema, createProjectSchema, updateProjectSchema, setProjectArchivedSchema,
  listProjectsSchema, entityLookupSchema, createTaskListSchema, updateTaskListSchema, deleteTaskListSchema, listTaskListsSchema } from '../contracts/organization';
import type { Project, TaskList, ProjectChangedEvent, TaskListChangedEvent, ProjectsClient, TaskListsClient, ProjectDirectory, ProjectDirectoryClient,
  ProjectDirectorySelection, ProjectLink, ProjectLinks } from '../contracts/organization';
import { projectLinksSchema, setProjectDirectorySchema, setProjectLinksSchema } from '../contracts/organization';
import { projectDirectoryInputSchemas } from '../contracts/project-directory-wire';
import { changeTaskProject, changeTaskMembership } from '../core/task-organization';
import { changeTaskCompletion, changeSubtasks, subtaskError } from '../core/task-subtasks';
import type { SubtaskAction } from '../core/task-subtasks';
import { setTaskRecurrenceSchema, undoRecurrenceCompletionSchema } from '../contracts/task-recurrence';
import { applyRecurrenceCompletion, changeRecurrence, changeTaskDetails, currentTimeZone, recurrenceError } from '../core/task-recurrence';

import { attachmentLookupSchema, attachmentNameSchema, ATTACHMENT_MAX_BYTES, externalLinkSchema, getTaskNoteSchema, importAttachmentSchema,
  NOTE_MAX_ATTACHMENTS, saveTaskNoteSchema, taskNoteSchema } from '../contracts/task-notes';
import type { Attachment, TaskNote, TaskNotesClient } from '../contracts/task-notes';
import { detectAttachmentMediaType } from '../core/attachment-content';
import { getProjectDocumentSchema, projectNoteSchema, projectDocumentSchema, createProjectDocumentSchema, getProjectNoteSchema, saveProjectNoteSchema,
  updateProjectDocumentSchema, deleteProjectDocumentSchema, listProjectDocumentsSchema, normalizeDocumentQuery,
  listDocumentVersionsSchema, getDocumentVersionSchema, restoreDocumentVersionSchema, type DocumentVersion, contentAttachmentLookupSchema, importContentAttachmentSchema } from '../contracts/project-content';
import type { ProjectContentClient, ProjectNote, ProjectDocument, ProjectContent, ContentOwner, DocumentChangedEvent } from '../contracts/project-content';
import { milestoneSchema, createMilestoneSchema, updateMilestoneSchema, setMilestoneTasksSchema, setMilestoneAchievedSchema,
  deleteMilestoneSchema, listMilestonesSchema } from '../contracts/milestones';
import type { Milestone, MilestonesClient, MilestoneChangedEvent } from '../contracts/milestones';
import { calendarEventSchema, createCalendarEventSchema, getCalendarEventSchema, listCalendarEventsSchema,
  updateCalendarEventSchema, deleteCalendarEventSchema, importCalendarImageSchema, calendarImageLookupSchema,
  calendarImageSchema, calendarImagePreviewSchema } from '../contracts/calendar-events';
import type { CalendarEvent, CalendarEventsClient, CalendarEventChangedEvent, CalendarImage, CalendarEventSummary } from '../contracts/calendar-events';
import { calendarQuerySchema, todayQuerySchema } from '../contracts/schedule';
import type { ScheduleClient } from '../contracts/schedule';
import { projectCalendar, projectToday, toScheduleTask, toScheduleMilestone } from '../core/schedule-projection';
import type { ScheduleSources } from '../core/schedule-projection';
import type { HolidaysClient } from '../contracts/holidays';
import { holidayYearsForRange } from '../core/holiday-projection';
import { createMockHolidays } from './holidays';
import type { MockHolidaysOptions } from './holidays';
import { reorderTodayTasksSchema, todayOrderingResultSchema } from '../contracts/today-ordering';
import type { TodayOrderingClient, TodayOrderingResult, TodayOrderingContext, TodayOrderingChangedEvent } from '../contracts/today-ordering';
import { orderTodayTasks, prepareTodayTaskOrder } from '../core/today-ordering';
import type { TodayOrderingRecord } from '../core/today-ordering';
import type { TodaySnapshot } from '../contracts/schedule';
import { createMockEnvWorkspace } from './env';
import type { MockEnvOptions } from './env';
import type { EnvClient } from '../contracts/env';
import { createMockServicesWorkspace } from './services';
import { createMockGitWorkspace } from './git';
import type { MockGitOptions } from './git';
import type { GitClient } from '../contracts/git';
import type { MockServicesOptions } from './services';
import type { ServicesClient } from '../contracts/services';
import { Temporal } from '@js-temporal/polyfill';
import { clearReleaseSourceSchema, listReleaseVolumesSchema, maskReleaseSourceUrl, releaseVolumeSchema, setReleaseExcludedSchema,
  setReleaseSourceSchema } from '../contracts/releases';
import type { ReleaseRefreshStatus, ReleaseSource, ReleasesChanged, ReleasesClient, ReleaseVolume } from '../contracts/releases';
import { decideTasks, deriveVolumes, reconcileEvents } from '../core/release-rules';
import type { ReleaseEventRecord, ReleaseTaskView, ReleaseVolumeRecord } from '../core/release-rules';
import type { IcsEvent } from '../core/release-ics';

export interface WorkspaceClient { taskNotes: TaskNotesClient; tasks: TasksClient; projects: ProjectsClient; projectDirectory: ProjectDirectoryClient; taskLists: TaskListsClient;
  projectContent: ProjectContentClient; milestones: MilestonesClient; calendarEvents: CalendarEventsClient; schedule: ScheduleClient; holidays: HolidaysClient;
  todayOrdering: TodayOrderingClient; env: EnvClient; services: ServicesClient; releases: ReleasesClient; git: GitClient }
export interface MockWorkspaceOptions {
  env?: Omit<MockEnvOptions, 'getProject'>;
  services?: Omit<MockServicesOptions, 'getProject' | 'projectDirectory'>;
  git?: Omit<MockGitOptions, 'getProject' | 'projectDirectory'>;
  /** Directory dialog answers in order (null cancels); `missing` paths read back as gone (PROJECT-R34). */
  projectDirectory?: { directories?: readonly (string | null)[]; missing?: readonly string[]; initial?: Readonly<Record<string, string>> };
  /** No network: `feed` supplies each refresh's parsed events, or a failure kind; `today` overrides the local date. */
  releases?: { feed?: () => readonly IcsEvent[] | Exclude<ReleaseRefreshStatus['outcome'], 'ok'>; today?: () => string };
  holidays?: MockHolidaysOptions;
  initialTasks?: readonly Task[];
  /** Persisted full order including hidden task IDs; only positive revisions represent stored records. */
  initialTodayOrders?: readonly TodayOrderingResult[];
  initialProjects?: readonly Project[];
  initialProjectLinks?: readonly ProjectLinks[];
  initialLists?: readonly TaskList[];
  latencyMs?: number;
  failure?: 'STORAGE_UNAVAILABLE' | 'CORE_UNAVAILABLE';
  now?: () => string;
  timeZone?: () => string;
  initialRecurrenceUndo?: readonly Task[];
  initialNotes?: readonly TaskNote[];
  initialProjectNotes?: readonly ProjectNote[];
  initialDocuments?: readonly ProjectDocument[];
  initialMilestones?: readonly Milestone[];
  initialCalendarEvents?: readonly CalendarEvent[];
  /** Complete roots, state and root-owned image pools; do not repeat roots in initialCalendarEvents. */
  initialCalendarSeries?: readonly CalendarAggregate[];
  initialAttachmentBytes?: Readonly<Record<string, Uint8Array>>;
  attachmentFiles?: readonly { originalName: string; bytes: Uint8Array }[];
  missingAttachmentIds?: readonly string[];
  cleanupPending?: boolean;
}
type Event = TaskChangedEvent | ProjectChangedEvent | TaskListChangedEvent | DocumentChangedEvent | MilestoneChangedEvent | CalendarEventChangedEvent | TodayOrderingChangedEvent | ReleasesChanged;
const clone = <T>(value: T): T => structuredClone(value);
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const invalid = <T>(field: string, message: string): Result<T> => reject({ code: 'VALIDATION_ERROR',
  writeOutcome: 'not_committed', message: '请检查输入内容。', issues: [{ field, message }] });
const afterCursor = (item: { id: string; createdAt: string }, cursor?: { id: string; createdAt: string } | null) =>
  !cursor || item.createdAt < cursor.createdAt || (item.createdAt === cursor.createdAt && item.id < cursor.id);
const descending = (a: { id: string; createdAt: string }, b: { id: string; createdAt: string }) =>
  a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id === b.id ? 0 : -1) : (a.createdAt < b.createdAt ? 1 : -1);

export function createMockWorkspaceClient(options: MockWorkspaceOptions = {}): WorkspaceClient {
  const latency = options.latencyMs ?? 0;
  if (!Number.isFinite(latency) || latency < 0 || latency > 60_000) throw new Error('Invalid mock latency.');
  const now = () => instantSchema.parse((options.now ?? (() => new Date().toISOString()))());
  const timeZone = options.timeZone ?? currentTimeZone;
  const holidays = createMockHolidays({ ...options.holidays, now: options.holidays?.now ?? now,
    latencyMs: options.holidays?.latencyMs ?? latency,
    get failure() { return options.holidays?.failure ?? options.failure; },
    get loadYear() { return options.holidays?.loadYear; },
  });
  let notes = new Map<string, { markdown: string; attachments: Attachment[] }>();
  let projectNotes = new Map<string, { markdown: string; attachments: Attachment[] }>();
  let documentVersions = new Map<string, DocumentVersion[]>();
  function recordDocumentVersion(d: ProjectDocument, source: DocumentVersion['source'], restoredFrom: number | null = null) {
    const { revision, updatedAt, title, category = 'general', module = '', markdown, attachments } = d;
    documentVersions.set(d.id, [{ revision, updatedAt, source, restoredFrom, title, category, module, markdown, attachments }, ...documentVersions.get(d.id) ?? []]);
  }
  function findVersion(id: string, revision: number): Result<DocumentVersion> {
    const item = documentVersions.get(id)?.find(v => v.revision === revision);
    return item ? success(item) : reject({ code: 'DOCUMENT_NOT_FOUND', documentId: id, writeOutcome: 'not_committed', message: '文档版本不存在。' });
  }
  let documents = new Map<string, ProjectDocument>();
  let milestones = new Map<string, Milestone>();
  let calendarEvents = new Map<string, CalendarEvent>();
  let calendarSeries = new Map<string, CalendarSeriesState>();
  let calendarImagePools = new Map<string, CalendarImage[]>();
  let attachmentBytes = new Map<string, Uint8Array>(Object.entries(options.initialAttachmentBytes ?? {}).map(([id, bytes]) => [id, new Uint8Array(bytes)]));
  let selections = new Map<string, { originalName: string; bytes: Uint8Array }>();
  const availableFiles = (options.attachmentFiles ?? []).map((file) => ({ originalName: attachmentNameSchema.parse(file.originalName), bytes: new Uint8Array(file.bytes) }));
  let undo = new Map<string, Task>();
  let tasks = new Map<string, Task>();
  let projects = new Map<string, Project>();
  let lists = new Map<string, TaskList>();
  let todayOrders = new Map<string, TodayOrderingRecord>();
  const orderKey = (context: TodayOrderingContext) => JSON.stringify([context.date, context.timeZone]);
  for (const candidate of options.initialTodayOrders ?? []) {
    const item = todayOrderingResultSchema.parse(candidate), key = orderKey(item);
    if (item.revision === 0 || todayOrders.has(key)) throw new Error('Invalid mock Today ordering.');
    todayOrders.set(key, { revision: item.revision, taskIds: item.taskIds });
  }
  for (const candidate of options.initialProjects ?? []) {
    const item = projectSchema.parse(candidate);
    if (projects.has(item.id)) throw new Error('Duplicate mock project ID.');
    projects.set(item.id, item);
  }
  // Every write validates before it changes anything, so links need no rollback snapshot.
  const projectLinks = new Map<string, ProjectLink[]>();
  for (const candidate of options.initialProjectLinks ?? []) {
    const item = projectLinksSchema.parse(candidate);
    if (!projects.has(item.projectId)) throw new Error('Invalid mock project links.');
    projectLinks.set(item.projectId, item.items);
  }
  for (const candidate of options.initialLists ?? []) {
    const item = taskListSchema.parse(candidate);
    if (lists.has(item.id) || (item.projectId !== null && !projects.has(item.projectId))) throw new Error('Invalid mock list.');
    lists.set(item.id, item);
  }
  for (const candidate of options.initialTasks ?? []) {
    const item = taskSchema.parse(candidate);
    if (tasks.has(item.id) || (item.projectId !== null && !projects.has(item.projectId))
      || item.listIds.some((id) => !lists.has(id) || (lists.get(id)!.projectId !== null && lists.get(id)!.projectId !== item.projectId)))
      throw new Error('Invalid mock task or organization.');
    const existingChildIds = new Set([...tasks.values()].flatMap((task) => task.subtasks.map((child) => child.id)));
    if (item.subtasks.some((child) => existingChildIds.has(child.id))) throw new Error('Duplicate mock subtask ID.');
    tasks.set(item.id, item);
  }
  for (const candidate of options.initialRecurrenceUndo ?? []) {
    const item = taskSchema.parse(candidate); const current = tasks.get(item.id);
    if (undo.has(item.id) || item.canUndoRecurrence || !current?.canUndoRecurrence || item.revision + 1 !== current.revision)
      throw new Error('Invalid mock recurrence undo snapshot.');
    undo.set(item.id, item);
  }
  if ([...tasks.values()].some((task) => task.canUndoRecurrence !== undo.has(task.id))) throw new Error('Missing mock undo snapshot.');
  const assetIds = new Set<string>();
  for (const candidate of options.initialNotes ?? []) {
    const note = taskNoteSchema.parse(candidate);
    if (notes.has(note.taskId) || tasks.get(note.taskId)?.revision !== note.revision || note.attachments.some((asset) => assetIds.has(asset.id)))
      throw new Error('Invalid mock note ownership or revision.');
    for (const asset of note.attachments) assetIds.add(asset.id);
    notes.set(note.taskId, { markdown: note.markdown, attachments: note.attachments });
  }
  for (const candidate of options.initialProjectNotes ?? []) {
    const note = projectNoteSchema.parse(candidate);
    if (projectNotes.has(note.projectId) || projects.get(note.projectId)?.revision !== note.revision
      || note.attachments.some((asset) => assetIds.has(asset.id))) throw new Error('Invalid mock project note.');
    note.attachments.forEach((asset) => assetIds.add(asset.id));
    projectNotes.set(note.projectId, { markdown: note.markdown, attachments: note.attachments });
  }
  for (const candidate of options.initialDocuments ?? []) {
    const document = projectDocumentSchema.parse(candidate);
    if (documents.has(document.id) || !projects.has(document.projectId) || document.attachments.some((asset) => assetIds.has(asset.id)))
      throw new Error('Invalid mock document.');
    recordDocumentVersion(document, 'legacy'); document.attachments.forEach((asset) => assetIds.add(asset.id)); documents.set(document.id, document);
  }
  for (const candidate of options.initialMilestones ?? []) {
    const milestone = milestoneSchema.parse(candidate);
    if (milestones.has(milestone.id) || !projects.has(milestone.projectId)
      || milestone.taskIds.some((taskId) => tasks.get(taskId)?.projectId !== milestone.projectId)) throw new Error('Invalid mock milestone.');
    milestones.set(milestone.id, { ...milestone, taskIds: [...milestone.taskIds].sort() });
  }
  for (const candidate of options.initialCalendarEvents ?? []) {
    const event = calendarEventSchema.parse(candidate);
    if (calendarEvents.has(event.id) || (event.projectId !== null && !projects.has(event.projectId))
      || event.images.some((asset) => assetIds.has(asset.id))) throw new Error('Invalid mock calendar event or image ownership.');
    if (event.recurrence !== null) throw new Error('Recurring mock roots require initialCalendarSeries.');
    event.images.forEach((asset) => assetIds.add(asset.id)); calendarEvents.set(event.id, event);
    calendarImagePools.set(event.id, clone(event.images));
  }
  for (const candidate of options.initialCalendarSeries ?? []) {
    const root = calendarEventSchema.parse(candidate.root), state = calendarSeriesStateSchema.parse(candidate.state);
    const images = z.array(calendarImageSchema).max(NOTE_MAX_ATTACHMENTS).parse(candidate.images);
    const aggregate = { root, state, images }, poolIds = new Set(images.map(image => image.id));
    const referencedImages = calendarAggregateImageIds(aggregate);
    if (calendarEvents.has(root.id) || root.recurrence?.occurrence !== null
      || images.length !== poolIds.size || images.some(image => assetIds.has(image.id))
      || calendarAggregateProjectIds(aggregate).some(id => !projects.has(id))
      || [...referencedImages].some(id => !poolIds.has(id)) || images.some(image => !referencedImages.has(image.id))
      || root.images.some(image => JSON.stringify(image) !== JSON.stringify(images.find(item => item.id === image.id))))
      throw new Error('Invalid mock calendar series or image ownership.');
    images.forEach(image => assetIds.add(image.id));
    calendarEvents.set(root.id, root); calendarSeries.set(root.id, state); calendarImagePools.set(root.id, images);
  }
  const listeners = new Set<{ type: Event['type']; listener: (event: Event) => void }>();
  function subscribe<E extends Event>(type: E['type'], listener: (event: E) => void): () => void {
    const subscription = { type, listener: listener as (event: Event) => void };
    listeners.add(subscription); return () => { listeners.delete(subscription); };
  }
  function emit(events: Event[]): void {
    const subscriptions = [...listeners];
    queueMicrotask(() => {
      for (const event of events) for (const subscription of subscriptions) {
        if (!listeners.has(subscription) || subscription.type !== event.type) continue;
        try { subscription.listener(clone(event)); } catch (error) { console.error('Mock subscriber failed:', error); }
      }
    });
  }
  // Inputs are parsed before latency. Writes stage events and restore state on any rejected/failed operation.
  async function call<I, O>(schema: z.ZodType<I>, input: unknown, write: boolean,
    operation: (value: I, events: Event[]) => Result<O>): Promise<Result<O>> {
    const parsed = validate(schema, input);
    if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
    if (!parsed.ok) return parsed;
    if (options.failure) return reject({ code: options.failure, writeOutcome: 'not_committed', message: '模拟核心或存储不可用。' });
    const before = write ? { ...clone({ tasks, projects, lists, undo, notes, projectNotes, documentVersions, documents, milestones, calendarEvents, calendarSeries, calendarImagePools, todayOrders }),
      attachmentBytes: new Map(attachmentBytes), selections: new Map(selections) } : undefined;
    const events: Event[] = [];
    let result: Result<O>;
    try { result = operation(parsed.value, events); }
    catch { result = reject({ code: 'STORAGE_UNAVAILABLE', writeOutcome: 'not_committed', message: '模拟存储不可用或修订号已达上限。' }); }
    if (!result.ok && before) { tasks = before.tasks; projects = before.projects; lists = before.lists; undo = before.undo; notes = before.notes;
      projectNotes = before.projectNotes; documentVersions = before.documentVersions; documents = before.documents; milestones = before.milestones; calendarEvents = before.calendarEvents;
      calendarSeries = before.calendarSeries; calendarImagePools = before.calendarImagePools;
      todayOrders = before.todayOrders;
      attachmentBytes = before.attachmentBytes; selections = before.selections; }
    if (result.ok && events.length) emit(events);
    return clone(result);
  }
  const nextRevision = (revision: number) => { if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT'); return revision + 1; };
  function findTask(id: string, expectedRevision?: number): Result<Task> {
    const item = tasks.get(id);
    if (!item) return reject({ code: 'NOT_FOUND', taskId: id, writeOutcome: 'not_committed', message: '任务不存在。' });
    if (expectedRevision !== undefined && item.revision !== expectedRevision) return reject({ code: 'CONFLICT', taskId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '任务已发生变化，请重新读取。' });
    return success(item);
  }
  function findProject(id: string, expectedRevision?: number): Result<Project> {
    const item = projects.get(id);
    if (!item) return reject({ code: 'PROJECT_NOT_FOUND', projectId: id, writeOutcome: 'not_committed', message: '项目不存在。' });
    if (expectedRevision !== undefined && item.revision !== expectedRevision) return reject({ code: 'PROJECT_CONFLICT', projectId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '项目已发生变化，请重新读取。' });
    return success(item);
  }
  function findList(id: string, expectedRevision?: number): Result<TaskList> {
    const item = lists.get(id);
    if (!item) return reject({ code: 'LIST_NOT_FOUND', listId: id, writeOutcome: 'not_committed', message: '清单不存在。' });
    if (expectedRevision !== undefined && item.revision !== expectedRevision) return reject({ code: 'LIST_CONFLICT', listId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '清单或其成员已发生变化，请重新读取。' });
    return success(item);
  }
  function resolveLists(ids: readonly string[]): Result<TaskList[]> {
    const found: TaskList[] = [];
    for (const id of [...ids].sort()) { const result = findList(id); if (!result.ok) return result; found.push(result.value); }
    return success(found);
  }
  function touchLists(items: readonly TaskList[], timestamp: string, events: Event[]): void {
    for (const item of items) {
      const revision = nextRevision(item.revision);
      lists.set(item.id, { ...item, revision, updatedAt: timestamp });
      events.push({ type: 'task-list.changed', listId: item.id, revision, reason: 'membership' });
    }
  }
  function saveTask(current: Task, next: Task, reason: TaskChangedEvent['reason'], events: Event[], timestamp?: string): Result<Task> {
    if (JSON.stringify(current) === JSON.stringify(next)) return success(current);
    const when = timestamp ?? now();
    const transition = applyRecurrenceCompletion(current, next, when, timeZone()); if (!transition.ok) return transition;
    next = { ...transition.value.task, revision: nextRevision(current.revision), updatedAt: when,
      canUndoRecurrence: transition.value.undo !== null };
    taskSchema.parse(next);
    if (transition.value.undo) { undo.set(next.id, transition.value.undo); reason = 'recurrence'; }
    else undo.delete(next.id);
    tasks.set(next.id, next);
    events.push({ type: 'task.changed', taskId: next.id, revision: next.revision, reason });
    return success(next);
  }
  function readNote(taskId: string): Result<TaskNote> {
    const task = findTask(taskId); if (!task.ok) return task;
    const note = notes.get(taskId) ?? { markdown: '', attachments: [] };
    return success({ taskId, revision: task.value.revision, ...note });
  }
  function touchNote(task: Task, events: Event[]): void {
    const revision = nextRevision(task.revision);
    tasks.set(task.id, { ...task, revision, updatedAt: now(), canUndoRecurrence: false }); undo.delete(task.id);
    events.push({ type: 'task.changed', taskId: task.id, revision, reason: 'notes' });
  }
  function findAttachment(taskId: string, attachmentId: string): Result<Attachment> {
    const note = readNote(taskId); if (!note.ok) return note;
    const asset = note.value.attachments.find((item) => item.id === attachmentId);
    return asset ? success(asset) : reject({ code: 'ATTACHMENT_NOT_FOUND', taskId, attachmentId, writeOutcome: 'not_committed', message: '此任务没有该附件。' });
  }
  function accessibleAttachment(taskId: string, attachmentId: string): Result<Attachment> {
    const result = findAttachment(taskId, attachmentId); if (!result.ok) return result;
    return options.missingAttachmentIds?.includes(attachmentId) || !attachmentBytes.has(attachmentId)
      ? reject({ code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '模拟内部附件副本缺失。' }) : result;
  }
  function saveOrganization(current: Task, organization: { projectId: string | null; listIds: string[] }, events: Event[]): Result<Task> {
    if (current.projectId === organization.projectId && JSON.stringify(current.listIds) === JSON.stringify(organization.listIds)) return success(current);
    const changed = [...current.listIds.filter((id) => !organization.listIds.includes(id)),
      ...organization.listIds.filter((id) => !current.listIds.includes(id))];
    const found = resolveLists(changed); if (!found.ok) return found;
    const revision = nextRevision(current.revision); const timestamp = now();
    touchLists(found.value, timestamp, events);
    if (current.projectId !== organization.projectId) for (const milestone of milestones.values()) {
      if (milestone.taskIds.includes(current.id)) saveMilestone(milestone, { ...milestone,
        taskIds: milestone.taskIds.filter((taskId) => taskId !== current.id) }, 'membership', events, timestamp);
    }
    const next = { ...current, ...organization, revision, updatedAt: timestamp, canUndoRecurrence: false };
    undo.delete(next.id);
    tasks.set(next.id, next);
    events.push({ type: 'task.changed', taskId: next.id, revision, reason: 'organized' });
    return success(next);
  }
  function mutateSubtask<I extends { id: string; expectedRevision: number }>(schema: z.ZodType<I>, input: unknown,
    actionFor: (value: I) => SubtaskAction): Promise<Result<Task>> {
    return call(schema, input, true, (value, events) => {
      const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
      const action = actionFor(value);
      if (action.kind === 'create' && [...tasks.values()].some((task) => task.subtasks.some((child) => child.id === action.subtaskId)))
        return subtaskError('SUBTASK_ALREADY_EXISTS', value.id, action.subtaskId);
      const timestamp = now();
      const next = changeSubtasks(found.value, action, timestamp); if (!next.ok) return next;
      return saveTask(found.value, next.value, 'subtasks', events, timestamp);
    });
  }
  function findDocument(id: string, expectedRevision?: number, projectId?: string): Result<ProjectDocument> {
    const item = documents.get(id);
    if (!item || (projectId !== undefined && projectId !== item.projectId)) return reject({ code: 'DOCUMENT_NOT_FOUND', documentId: id, writeOutcome: 'not_committed', message: '文档不存在。' });
    if (expectedRevision !== undefined && expectedRevision !== item.revision) return reject({ code: 'DOCUMENT_CONFLICT', documentId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '文档已发生变化，请重新读取。' });
    return success(item);
  }
  function readContent(owner: ContentOwner, expectedRevision?: number): Result<ProjectContent> {
    if (owner.kind === 'document') return findDocument(owner.id, expectedRevision, owner.projectId);
    const project = findProject(owner.id, expectedRevision); if (!project.ok) return project;
    return success({ kind: 'project', projectId: owner.id, revision: project.value.revision,
      ...(projectNotes.get(owner.id) ?? { markdown: '', attachments: [] }) });
  }
  function saveContent(current: ProjectContent, changes: Partial<Pick<ProjectDocument, 'markdown' | 'title' | 'category' | 'module' | 'attachments'>>,
    events: Event[], reason: DocumentChangedEvent['reason'] = 'updated', restoredFrom: number | null = null): ProjectContent {
    const next = { ...current, ...changes, revision: nextRevision(current.revision) };
    const timestamp = now();
    if (current.kind === 'project') {
      const project = projects.get(current.projectId)!;
      projects.set(project.id, { ...project, revision: next.revision, updatedAt: timestamp });
      projectNotes.set(project.id, { markdown: next.markdown, attachments: next.attachments });
      events.push({ type: 'project.changed', projectId: project.id, revision: next.revision, reason: 'notes' });
    } else {
      const document: ProjectDocument = { ...current, ...changes, revision: next.revision, updatedAt: timestamp };
      if (document.category === 'general') delete document.category;
      if (!document.module) delete document.module;
      documents.set(document.id, document);
      recordDocumentVersion(document, 'workbench', restoredFrom);
      events.push({ type: 'project-document.changed', documentId: document.id, projectId: document.projectId, revision: document.revision, reason });
      return document;
    }
    return next;
  }
  function contentAsset(owner: ContentOwner, attachmentId: string, accessible = false): Result<Attachment> {
    const content = readContent(owner); if (!content.ok) return content;
    const asset = content.value.attachments.find((item) => item.id === attachmentId);
    if (!asset) return reject({ code: 'CONTENT_ATTACHMENT_NOT_FOUND', owner: { kind: owner.kind, id: owner.id }, attachmentId, writeOutcome: 'not_committed', message: '此内容没有该附件。' });
    if (accessible && (options.missingAttachmentIds?.includes(attachmentId) || !attachmentBytes.has(attachmentId)))
      return reject({ code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '模拟内部附件副本缺失。' });
    return success(asset);
  }
  function hasAsset(attachmentId: string): boolean {
    return [...notes.values(), ...projectNotes.values(), ...documents.values()].some((note) => note.attachments.some((asset) => asset.id === attachmentId))
      || [...documentVersions.values()].some(versions => versions.some(v => v.attachments.some(a => a.id === attachmentId)))
      || [...calendarImagePools.values()].some((images) => images.some((asset) => asset.id === attachmentId));
  }
  function preview(asset: Result<Attachment>): Result<{ url: string; mediaType: Attachment['mediaType'] }> {
    if (!asset.ok) return asset;
    if (!asset.value.mediaType.startsWith('image/')) return reject({ code: 'ATTACHMENT_PREVIEW_UNAVAILABLE', writeOutcome: 'not_committed', message: '此格式不提供图片预览。' });
    const bytes = attachmentBytes.get(asset.value.id)!; let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return success({ url: 'data:' + asset.value.mediaType + ';base64,' + btoa(binary), mediaType: asset.value.mediaType });
  }
  async function importSelected<I extends { selectionId: string }, O>(schema: z.ZodType<I>, input: unknown, assetId: (value: I) => string,
    apply: (value: I, asset: Attachment, events: Event[]) => Result<O>): Promise<Result<O>> {
    const parsed = validate(schema, input); if (!parsed.ok) return parsed;
    const selected = selections.get(parsed.value.selectionId);
    if (!selected) return reject({ code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请重新选择附件。' });
    const bytes = new Uint8Array(selected.bytes);
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return call(schema, parsed.value, true, (value, events) => {
      if (selections.get(value.selectionId) !== selected) return reject({ code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请重新选择附件。' });
      const asset: Attachment = { id: assetId(value), originalName: selected.originalName, byteLength: bytes.length,
        mediaType: detectAttachmentMediaType(bytes), sha256, createdAt: now() };
      const result = apply(value, asset, events);
      if (result.ok) { attachmentBytes.set(asset.id, bytes); selections.delete(value.selectionId); }
      return result;
    });
  }
  function findMilestone(id: string, expectedRevision?: number): Result<Milestone> {
    const item = milestones.get(id);
    if (!item) return reject({ code: 'MILESTONE_NOT_FOUND', milestoneId: id, writeOutcome: 'not_committed', message: '里程碑不存在。' });
    if (expectedRevision !== undefined && expectedRevision !== item.revision) return reject({ code: 'MILESTONE_CONFLICT', milestoneId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '里程碑已发生变化，请重新读取。' });
    return success(item);
  }
  function checkMilestoneTasks(projectId: string, taskIds: readonly string[]): Result<true> {
    for (const taskId of taskIds) {
      const found = findTask(taskId); if (!found.ok) return found;
      if (found.value.projectId !== projectId) return invalid('taskIds', '只能关联同项目的父任务。');
    }
    return success(true);
  }
  function saveMilestone(current: Milestone, next: Milestone, reason: MilestoneChangedEvent['reason'], events: Event[], timestamp = now()): Result<Milestone> {
    if (JSON.stringify(current) === JSON.stringify(next)) return success(current);
    next = { ...next, revision: nextRevision(current.revision), updatedAt: timestamp };
    milestones.set(next.id, next);
    events.push({ type: 'milestone.changed', milestoneId: next.id, projectId: next.projectId, revision: next.revision, reason });
    return success(next);
  }
  function findCalendarEvent(id: string, expectedRevision?: number): Result<CalendarEvent> {
    const item = calendarEvents.get(id);
    if (!item) return reject({ code: 'CALENDAR_EVENT_NOT_FOUND', eventId: id, writeOutcome: 'not_committed', message: '日程不存在。' });
    if (expectedRevision !== undefined && expectedRevision !== item.revision) return reject({ code: 'CALENDAR_EVENT_CONFLICT', eventId: id,
      expectedRevision, currentRevision: item.revision, writeOutcome: 'not_committed', message: '日程已发生变化，请重新读取。' });
    return success(item);
  }
  function calendarImage(eventId: string, imageId: string, accessible = false): Result<CalendarImage> {
    const found = findCalendarEvent(eventId); if (!found.ok) return found;
    const asset = calendarImagePools.get(eventId)!.find((image) => image.id === imageId);
    if (!asset) return reject({ code: 'CALENDAR_IMAGE_NOT_FOUND', eventId, imageId, writeOutcome: 'not_committed', message: '此日程没有该图片。' });
    if (accessible && (options.missingAttachmentIds?.includes(imageId) || !attachmentBytes.has(imageId)))
      return reject({ code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '模拟内部图片副本缺失。' });
    return success(asset);
  }
  function aggregate(event: CalendarEvent): CalendarAggregate {
    return { root: event, state: calendarSeries.get(event.id) ?? null, images: calendarImagePools.get(event.id)! };
  }
  function recurrenceContext(source: CalendarAggregate, occurrence?: CalendarOccurrenceRef,
    changes?: UpdateCalendarEventChanges): Result<CalendarRecurrenceContext> {
    const zone = timeZone();
    const records = holidays.repository.readYears(calendarMutationHolidayYears(source, zone, occurrence, changes));
    return records.ok ? success({ timeZone: zone, holidays: records.value }) : records;
  }
  function saveCalendarAggregate(current: CalendarAggregate, next: CalendarAggregate,
    reason: CalendarEventChangedEvent['reason'], events: Event[]): CalendarEvent {
    const comparable = (value: CalendarAggregate) => ({ state: value.state, images: value.images, root: { ...calendarEventSchema.parse(value.root), recurrence: value.root.recurrence
      ? { ...value.root.recurrence, coverage: null } : null } });
    if (JSON.stringify(comparable(current)) === JSON.stringify(comparable(next))) return next.root;
    next.root = { ...next.root, revision: nextRevision(current.root.revision), updatedAt: now() };
    calendarEvents.set(next.root.id, next.root);
    if (next.state) calendarSeries.set(next.root.id, next.state); else calendarSeries.delete(next.root.id);
    calendarImagePools.set(next.root.id, next.images);
    for (const image of current.images) if (!next.images.some(item => item.id === image.id)) attachmentBytes.delete(image.id);
    events.push({ type: 'calendar-event.changed', eventId: next.root.id, projectId: next.root.projectId, revision: next.root.revision, reason });
    return next.root;
  }
  function scheduleSources(query: { startDate: string; endDate: string; timeZone: string }, includeHolidays = true,
    includeEvents = true): Result<ScheduleSources> {
    const series = includeEvents ? [...calendarSeries.keys()].map(id => aggregate(calendarEvents.get(id)!)) : [];
    const years = new Set(includeHolidays ? holidayYearsForRange(query) : []);
    for (const value of series) {
      calendarRecurrenceHolidayYears(value.state, query.startDate, query.endDate).forEach(year => years.add(year));
      for (const item of value.state?.exceptions ?? []) if (item.binding)
        calendarRecurrenceHolidayYears(value.state, item.binding.originalDate, item.binding.originalDate).forEach(year => years.add(year));
    }
    const records = holidays.repository.readYears([...years].sort((a, b) => a - b));
    if (!records.ok) return records;
    const expanded = series.map(value => expandCalendarAggregate(value, query, { timeZone: timeZone(), holidays: records.value }));
    const recurrenceCoverage = { missingYears: [...new Set(expanded.flatMap(value => value.coverage.missingYears))].sort((a, b) => a - b),
      dateRangeExceeded: expanded.some(value => value.coverage.dateRangeExceeded) };
    const releases = releaseVolumes.filter(volume => !volume.excluded && volume.releaseDate >= query.startDate && volume.releaseDate <= query.endDate)
      .map(volume => { const task = volume.taskId === null ? undefined : tasks.get(volume.taskId);
        return { release: publicVolume(volume), task: task ? toScheduleTask(task) : null }; });
    return success({ holidays: records.value, recurrenceCoverage, releases, tasks: [...tasks.values()].map(toScheduleTask), projects: [...projects.values()],
      milestones: [...milestones.values()].map(toScheduleMilestone),
      events: [...calendarEvents.values()].filter(event => !calendarSeries.has(event.id)).concat(expanded.flatMap(value => value.events))
        .map(({ markdown: _markdown, images: _images, ...summary }) => summary) });
  }
  function readToday(context: TodayOrderingContext): Result<TodaySnapshot> {
    const sources = scheduleSources({ startDate: context.date, endDate: context.date, timeZone: context.timeZone });
    if (!sources.ok) return sources;
    const snapshot = projectToday(sources.value, context);
    const order = todayOrders.get(orderKey(context)) ?? { revision: 0, taskIds: [] };
    return success({ ...snapshot, todayTasks: orderTodayTasks(snapshot.todayTasks, order.taskIds), taskOrder: { revision: order.revision } });
  }
  // Releases: same pure rules as the core (RSS-R11—R32); the feed is synthetic and never fetched.
  let releaseSource = { url: null as string | null, firstAccessDate: null as string | null, listId: null as string | null,
    listCreated: false, lastRefresh: null as ReleaseRefreshStatus | null, revision: 1 };
  let releaseEvents: ReleaseEventRecord[] = [], releaseVolumes: ReleaseVolumeRecord[] = [];
  const releaseToday = () => options.releases?.today?.() ?? Temporal.Instant.from(now()).toZonedDateTimeISO(timeZone()).toPlainDate().toString();
  const publicVolume = (volume: ReleaseVolumeRecord): ReleaseVolume => releaseVolumeSchema.parse({ id: volume.id, title: volume.title,
    volume: volume.volume, releaseDate: volume.releaseDate, state: volume.state, editionConfirmed: volume.editionConfirmed,
    excluded: volume.excluded, taskId: volume.taskId, taskGenerated: volume.taskGenerated, revision: volume.revision });
  const sourceView = (): ReleaseSource => ({ configured: releaseSource.url !== null,
    maskedUrl: releaseSource.url === null ? null : maskReleaseSourceUrl(releaseSource.url), firstAccessDate: releaseSource.firstAccessDate,
    lastRefresh: releaseSource.lastRefresh, revision: releaseSource.revision });
  const releaseFailure = <T>(code: 'RELEASE_SOURCE_MISSING'): Result<T> => reject({ code, writeOutcome: 'not_committed', message: '尚未设置 Google 日历私密地址。' });
  function generateReleaseTasks(events: Event[]): number {
    const views = new Map<string, ReleaseTaskView>();
    for (const volume of releaseVolumes) { const task = volume.taskId === null ? undefined : tasks.get(volume.taskId);
      if (task) views.set(task.id, { status: task.status, plannedDate: task.planned?.kind === 'date' ? task.planned.date : null,
        canceled: task.source?.canceled === true }); }
    let created = 0;
    for (const action of decideTasks(releaseVolumes, views, releaseToday(), releaseSource.firstAccessDate)) {
      const timestamp = now();
      if (action.type !== 'create') {
        const task = tasks.get(action.taskId)!;
        const next: Task = action.type === 'reschedule' ? { ...task, planned: { kind: 'date', date: action.date } }
          : { ...task, source: { kind: 'release', volumeId: action.volumeId, canceled: action.canceled } };
        tasks.set(task.id, { ...next, revision: nextRevision(task.revision), updatedAt: timestamp, canUndoRecurrence: false });
        undo.delete(task.id);
        events.push({ type: 'task.changed', taskId: task.id, revision: task.revision + 1, reason: 'updated' });
        continue;
      }
      if (!releaseSource.listCreated) {
        const list: TaskList = { id: newTaskId(), name: '作品发售', projectId: null, revision: 1, createdAt: timestamp, updatedAt: timestamp };
        lists.set(list.id, list); releaseSource = { ...releaseSource, listId: list.id, listCreated: true };
        events.push({ type: 'task-list.changed', listId: list.id, revision: 1, reason: 'created' });
      }
      const list = releaseSource.listId === null ? undefined : lists.get(releaseSource.listId);
      if (list) touchLists([list], timestamp, events);
      const task: Task = { id: newTaskId(), title: action.title, projectId: null, listIds: list ? [list.id] : [], subtasks: [], recurrence: null,
        canUndoRecurrence: false, source: { kind: 'release', volumeId: action.volumeId, canceled: false }, planned: { kind: 'date', date: action.date },
        due: null, status: 'open', completedAt: null, revision: 1, createdAt: timestamp, updatedAt: timestamp };
      tasks.set(task.id, task);
      events.push({ type: 'task.changed', taskId: task.id, revision: 1, reason: 'created' });
      releaseVolumes = releaseVolumes.map(volume => volume.id === action.volumeId
        ? { ...volume, taskId: task.id, taskGenerated: true, revision: volume.revision + 1 } : volume);
      created++;
    }
    return created;
  }
  const releasesClient: ReleasesClient = {
    getSource: () => call(z.strictObject({}), {}, false, () => success(sourceView())),
    setSource: async (input) => {
      const result = await call(setReleaseSourceSchema, input, true, (value, events): Result<ReleaseSource> => {
        if (value.expectedRevision !== releaseSource.revision) return reject({ code: 'RELEASE_SOURCE_CONFLICT', writeOutcome: 'not_committed',
          expectedRevision: value.expectedRevision, currentRevision: releaseSource.revision, message: '作品发售来源已发生变化，请重新读取。' });
        if (releaseSource.url === value.url) return success(sourceView());
        releaseSource = { ...releaseSource, url: value.url, revision: releaseSource.revision + 1 };
        events.push({ type: 'releases.changed', reason: 'source' });
        return success(sourceView());
      });
      // Like the core: a new address is refreshed right after the write, not inside it.
      if (result.ok) setTimeout(() => { void releasesClient.refresh(); }, 0);
      return result;
    },
    clearSource: (input) => call(clearReleaseSourceSchema, input, true, (value, events) => {
      if (value.expectedRevision !== releaseSource.revision) return reject({ code: 'RELEASE_SOURCE_CONFLICT', writeOutcome: 'not_committed',
        expectedRevision: value.expectedRevision, currentRevision: releaseSource.revision, message: '作品发售来源已发生变化，请重新读取。' });
      if (releaseSource.url === null) return success(sourceView());
      releaseSource = { ...releaseSource, url: null, revision: releaseSource.revision + 1 };
      events.push({ type: 'releases.changed', reason: 'source' });
      return success(sourceView());
    }),
    refresh: () => call(z.strictObject({}), {}, true, (_value, events) => {
      if (releaseSource.url === null) return releaseFailure('RELEASE_SOURCE_MISSING');
      const feed = options.releases?.feed?.() ?? [], at = now();
      if (typeof feed === 'string') {
        releaseSource = { ...releaseSource, lastRefresh: { at, outcome: feed, eventCount: null } };
        events.push({ type: 'releases.changed', reason: 'refreshed' });
        return success({ status: releaseSource.lastRefresh!, createdTasks: 0 });
      }
      releaseEvents = reconcileEvents(releaseEvents, feed, at);
      releaseVolumes = deriveVolumes(releaseEvents, releaseVolumes, newTaskId);
      releaseSource = { ...releaseSource, firstAccessDate: releaseSource.firstAccessDate ?? releaseToday(),
        lastRefresh: { at, outcome: 'ok', eventCount: feed.length } };
      const createdTasks = generateReleaseTasks(events);
      events.push({ type: 'releases.changed', reason: 'refreshed' });
      return success({ status: releaseSource.lastRefresh!, createdTasks });
    }),
    listVolumes: (input) => call(listReleaseVolumesSchema, input, false, (value) => success(releaseVolumes
      .filter(volume => volume.releaseDate >= value.startDate && volume.releaseDate <= value.endDate).map(publicVolume))),
    setExcluded: (input) => call(setReleaseExcludedSchema, input, true, (value, events) => {
      const volume = releaseVolumes.find(item => item.id === value.volumeId);
      if (!volume) return reject({ code: 'RELEASE_VOLUME_NOT_FOUND', writeOutcome: 'not_committed', volumeId: value.volumeId, message: '这一卷已不存在。' });
      if (volume.revision !== value.expectedRevision) return reject({ code: 'RELEASE_VOLUME_CONFLICT', writeOutcome: 'not_committed',
        volumeId: volume.id, expectedRevision: value.expectedRevision, currentRevision: volume.revision, message: '这一卷的信息已更新，请重新读取。' });
      if (volume.excluded === value.excluded) return success(publicVolume(volume));
      const next = { ...volume, excluded: value.excluded, revision: volume.revision + 1 };
      releaseVolumes = releaseVolumes.map(item => item.id === next.id ? next : item);
      events.push({ type: 'releases.changed', reason: 'volume' });
      return success(publicVolume(next));
    }),
    subscribe: (listener) => subscribe<ReleasesChanged>('releases.changed', listener),
  };
  // PROJECT-R31: paths stand in for what main resolves; no disk is touched.
  const projectDirectories = new Map<string, string>(Object.entries(options.projectDirectory?.initial ?? {}));
  const directoryAnswers = [...options.projectDirectory?.directories ?? []];
  const missingDirectories = new Set(options.projectDirectory?.missing ?? []);
  const directorySelections = new Map<string, string>();
  const existingDirectory = (projectId: string) => {
    const directory = projectDirectories.get(projectId);
    return directory && !missingDirectories.has(directory) ? directory : undefined;
  };
  const projectDirectoryClient: ProjectDirectoryClient = {
    choose: (input = {}) => call(projectDirectoryInputSchemas['projects.chooseDirectory'], input, false, (): Result<ProjectDirectorySelection> => {
      const directory = directoryAnswers.shift() ?? null;
      if (!directory) return success({ canceled: true, selectionId: null, displayPath: null });
      directorySelections.clear();
      const selectionId = crypto.randomUUID(); directorySelections.set(selectionId, directory);
      return success({ canceled: false, selectionId, displayPath: directory });
    }),
    get: (input) => call(entityLookupSchema, input, false, (value): Result<ProjectDirectory> => {
      const project = findProject(value.id); if (!project.ok) return project;
      const directory = projectDirectories.get(value.id) ?? null;
      return success({ projectId: value.id, directory, state: directory === null ? 'none' : missingDirectories.has(directory) ? 'missing' : 'ok' });
    }),
    set: (input) => call(setProjectDirectorySchema, input, true, (value, events) => {
      let directory: string | null = null;
      if (value.selectionId !== null) {
        directory = directorySelections.get(value.selectionId) ?? null;
        if (directory === null) return reject({ code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择项目目录。' });
      }
      const found = findProject(value.id, value.expectedRevision); if (!found.ok) return found;
      if (value.selectionId !== null) directorySelections.delete(value.selectionId);
      if ((projectDirectories.get(value.id) ?? null) === directory) return found;
      if (directory === null) projectDirectories.delete(value.id); else projectDirectories.set(value.id, directory);
      const next: Project = { ...found.value, revision: nextRevision(found.value.revision), updatedAt: now() };
      projects.set(next.id, next);
      events.push({ type: 'project.changed', projectId: next.id, revision: next.revision, reason: 'updated' });
      return success(next);
    }),
  };
  const client: WorkspaceClient = {
    releases: releasesClient,
    projectDirectory: projectDirectoryClient,
    git: createMockGitWorkspace({ now, ...options.git, getProject: id => findProject(id), projectDirectory: existingDirectory }).createClient(),
    env: createMockEnvWorkspace({ ...options.env, getProject: id => findProject(id) }).createClient(),
    services: createMockServicesWorkspace({ now, ...options.services, getProject: id => findProject(id), projectDirectory: existingDirectory }).createClient(),
    holidays: holidays.client,
    todayOrdering: {
      reorder: (input) => call(reorderTodayTasksSchema, input, true, (value, events) => {
        const current = readToday(value); if (!current.ok) return current;
        const key = orderKey(value), saved = todayOrders.get(key) ?? { revision: 0, taskIds: [] };
        const prepared = prepareTodayTaskOrder(value, current.value.todayTasks.map(entry => entry.task.id), saved);
        if (!prepared.ok) return prepared;
        const { changed, order } = prepared.value;
        if (changed) {
          todayOrders.set(key, order);
          events.push({ type: 'today-ordering.changed', date: value.date, timeZone: value.timeZone, revision: order.revision });
        }
        return success({ date: value.date, timeZone: value.timeZone, revision: order.revision, taskIds: value.taskIds });
      }),
    },
    schedule: {
      calendar: (input) => call(calendarQuerySchema, input, false, (value) => {
        if (value.project.kind === 'project') { const project = findProject(value.project.projectId); if (!project.ok) return project; }
        const sources = scheduleSources(value, value.types.includes('holiday'), value.types.includes('event'));
        return sources.ok ? success(projectCalendar(sources.value, value)) : sources;
      }),
      today: (input) => call(todayQuerySchema, input, false, readToday),
      subscribe: (listener) => {
        const unsubscribers = [subscribe<TaskChangedEvent>('task.changed', listener),
          subscribe<ProjectChangedEvent>('project.changed', listener),
          subscribe<TodayOrderingChangedEvent>('today-ordering.changed', listener),
          subscribe<CalendarEventChangedEvent>('calendar-event.changed', listener),
          subscribe<MilestoneChangedEvent>('milestone.changed', listener), subscribe<ReleasesChanged>('releases.changed', listener),
          holidays.client.subscribe(listener)];
        return () => { unsubscribers.forEach((unsubscribe) => unsubscribe()); };
      },
    },
    calendarEvents: {
      create: (input) => call(createCalendarEventSchema, input, true, (value, events) => {
        if (calendarEvents.has(value.id)) return reject({ code: 'CALENDAR_EVENT_ALREADY_EXISTS', eventId: value.id,
          writeOutcome: 'not_committed', message: '日程 ID 已存在。' });
        if (value.projectId !== null) { const project = findProject(value.projectId); if (!project.ok) return project; }
        const timestamp = now();
        const { recurrenceRule, ...fields } = value;
        const event: CalendarEvent = { ...fields, recurrence: null, images: [], revision: 1, createdAt: timestamp, updatedAt: timestamp };
        const context = recurrenceContext({ root: event, state: null, images: [] }, undefined, { recurrenceRule }); if (!context.ok) return context;
        const created = createCalendarAggregate(event, recurrenceRule, context.value); if (!created.ok) return created;
        calendarEvents.set(event.id, created.value.root); calendarImagePools.set(event.id, created.value.images);
        if (created.value.state) calendarSeries.set(event.id, created.value.state);
        events.push({ type: 'calendar-event.changed', eventId: event.id, projectId: event.projectId, revision: 1, reason: 'created' });
        return success(created.value.root);
      }),
      get: (input) => call(getCalendarEventSchema, input, false, (value) => {
        const found = findCalendarEvent(value.id); if (!found.ok) return found;
        const source = aggregate(found.value), context = recurrenceContext(source, value.occurrence);
        return context.ok ? readCalendarAggregate(source, value.occurrence, context.value) : context;
      }),
      list: (input = {}) => call(listCalendarEventsSchema, input, false, (value) => {
        if (value.project.kind === 'project') { const project = findProject(value.project.projectId); if (!project.ok) return project; }
        const rows = [...calendarEvents.values()].filter((event) => (value.project.kind === 'all'
          || (value.project.kind === 'unassigned' ? event.projectId === null : event.projectId === value.project.projectId))
          && (value.includeArchived || event.projectId === null || projects.get(event.projectId)!.status !== 'archived')
          && (!value.cursor || event.updatedAt < value.cursor.updatedAt || (event.updatedAt === value.cursor.updatedAt && event.id < value.cursor.id)))
          .sort((a, b) => descending({ id: a.id, createdAt: a.updatedAt }, { id: b.id, createdAt: b.updatedAt }));
        const items: CalendarEventSummary[] = [];
        for (const row of rows.slice(0, value.limit)) {
          const source = aggregate(row), context = recurrenceContext(source); if (!context.ok) return context;
          const current = readCalendarAggregate(source, undefined, context.value); if (!current.ok) return current;
          const { markdown: _markdown, images: _images, ...summary } = current.value; items.push(summary);
        }
        const last = items.at(-1);
        return success({ items, nextCursor: rows.length > value.limit && last
          ? { project: value.project, includeArchived: value.includeArchived, updatedAt: last.updatedAt, id: last.id } : null });
      }),
      update: (input) => call(updateCalendarEventSchema, input, true, (value, events) => {
        const found = findCalendarEvent(value.id, value.expectedRevision); if (!found.ok) return found;
        if (value.changes.projectId !== undefined && value.changes.projectId !== null) {
          const project = findProject(value.changes.projectId); if (!project.ok) return project;
        }
        const source = aggregate(found.value), context = recurrenceContext(source, value.target && value.target.scope !== 'all' ? value.target.occurrence : undefined, value.changes);
        if (!context.ok) return context;
        const changed = updateCalendarAggregate(source, value.target, value.changes, context.value); if (!changed.ok) return changed;
        const event = saveCalendarAggregate(source, changed.value, 'updated', events);
        return success({ event, cleanupPending: Boolean(options.cleanupPending && source.images.length > changed.value.images.length) });
      }),
      delete: (input) => call(deleteCalendarEventSchema, input, true, (value, events) => {
        const found = findCalendarEvent(value.id, value.expectedRevision); if (!found.ok) return found;
        const source = aggregate(found.value), context = recurrenceContext(source, value.target && value.target.scope !== 'all' ? value.target.occurrence : undefined);
        if (!context.ok) return context;
        const changed = deleteCalendarAggregate(source, value.target, context.value); if (!changed.ok) return changed;
        if (changed.value) saveCalendarAggregate(source, changed.value, 'updated', events);
        else {
          const revision = nextRevision(found.value.revision);
          calendarEvents.delete(value.id); calendarSeries.delete(value.id); calendarImagePools.delete(value.id);
          source.images.forEach(image => attachmentBytes.delete(image.id));
          events.push({ type: 'calendar-event.changed', eventId: value.id, projectId: found.value.projectId, revision, reason: 'deleted' });
        }
        return success({ id: value.id, projectId: found.value.projectId,
          cleanupPending: Boolean(options.cleanupPending && source.images.length > (changed.value?.images.length ?? 0)) });
      }),
      chooseImages: () => client.taskNotes.chooseFiles(),
      importImage: (input) => importSelected(importCalendarImageSchema, input, (value) => value.imageId, (value, asset, events) => {
        const found = findCalendarEvent(value.eventId, value.expectedRevision); if (!found.ok) return found;
        if (hasAsset(value.imageId)) return reject({ code: 'CALENDAR_IMAGE_ALREADY_EXISTS', eventId: value.eventId, imageId: value.imageId,
          writeOutcome: 'not_committed', message: '图片 ID 已存在。' });
        const image = validate(calendarImageSchema, asset); if (!image.ok) return image;
        const source = aggregate(found.value), context = recurrenceContext(source, value.target && value.target.scope !== 'all' ? value.target.occurrence : undefined);
        if (!context.ok) return context;
        const changed = importCalendarAggregateImage(source, value.target, image.value, context.value); if (!changed.ok) return changed;
        return success({ event: saveCalendarAggregate(source, changed.value, 'image', events), cleanupPending: false });
      }),
      getPreview: (input) => call(calendarImageLookupSchema, input, false, (value) => {
        const result = preview(calendarImage(value.eventId, value.imageId, true));
        return result.ok ? success(calendarImagePreviewSchema.parse(result.value)) : result;
      }),
      revealImage: (input) => call(calendarImageLookupSchema, input, false, (value) => {
        const asset = calendarImage(value.eventId, value.imageId, true); return asset.ok ? success({ done: true as const }) : asset;
      }),
      exportImage: (input) => call(calendarImageLookupSchema, input, false, (value) => {
        const asset = calendarImage(value.eventId, value.imageId, true); return asset.ok ? success({ canceled: false }) : asset;
      }),
      openLink: (input) => client.taskNotes.openLink(input),
      subscribe: (listener) => subscribe<CalendarEventChangedEvent>('calendar-event.changed', listener),
    },
    projectContent: {
      getNote: (input) => call(getProjectNoteSchema, input, false, (value) => {
        const content = readContent({ kind: 'project', id: value.projectId });
        return content.ok ? success(projectNoteSchema.parse(content.value)) : content;
      }),
      saveNote: (input) => call(saveProjectNoteSchema, input, true, (value, events) => {
        const owner: ContentOwner = { kind: 'project', id: value.projectId };
        const current = readContent(owner, value.expectedRevision); if (!current.ok) return current;
        for (const attachmentId of value.removeAttachmentIds) { const asset = contentAsset(owner, attachmentId); if (!asset.ok) return asset; }
        let content = current.value;
        if (content.markdown !== value.markdown || value.removeAttachmentIds.length) {
          content = saveContent(content, { markdown: value.markdown,
            attachments: content.attachments.filter((asset) => !value.removeAttachmentIds.includes(asset.id)) }, events);
          value.removeAttachmentIds.forEach((attachmentId) => attachmentBytes.delete(attachmentId));
        }
        return success({ content, cleanupPending: Boolean(options.cleanupPending && value.removeAttachmentIds.length) });
      }),
      createDocument: (input) => call(createProjectDocumentSchema, input, true, (value, events) => {
        if (documents.has(value.id)) return reject({ code: 'DOCUMENT_ALREADY_EXISTS', documentId: value.id, writeOutcome: 'not_committed', message: '文档 ID 已存在。' });
        const project = findProject(value.projectId); if (!project.ok) return project;
        const timestamp = now();
        const document: ProjectDocument = { ...value, kind: 'document', attachments: [], revision: 1, createdAt: timestamp, updatedAt: timestamp };
        if (document.category === 'general') delete document.category;
        if (!document.module) delete document.module;
        documents.set(document.id, document);
        recordDocumentVersion(document, 'workbench');
        events.push({ type: 'project-document.changed', documentId: document.id, projectId: document.projectId, revision: 1, reason: 'created' });
        return success(document);
      }),
      getDocument: (input) => call(getProjectDocumentSchema, input, false, (value) => findDocument(value.id, undefined, value.projectId)),
      listDocumentVersions: input => call(listDocumentVersionsSchema, input, false, value => {
        const current = findDocument(value.id, undefined, value.projectId); if (!current.ok) return current;
        const all = (documentVersions.get(value.id) ?? []).filter(v => !value.beforeRevision || v.revision < value.beforeRevision);
        const items = all.slice(0, value.limit).map(({ revision, source, updatedAt, restoredFrom }) => ({ revision, source, updatedAt, restoredFrom }));
        return success({ items, nextBefore: all.length > value.limit ? items.at(-1)!.revision : null });
      }),
      getDocumentVersion: input => call(getDocumentVersionSchema, input, false, value => {
        const current = findDocument(value.id, undefined, value.projectId); return current.ok ? findVersion(value.id, value.revision) : current;
      }),
      restoreDocumentVersion: input => call(restoreDocumentVersionSchema, input, true, (value, events) => {
        const current = findDocument(value.id, value.expectedRevision, value.projectId); if (!current.ok || value.revision === value.expectedRevision) return current;
        const v = findVersion(value.id, value.revision); if (!v.ok) return v;
        const { markdown, category, module, title, attachments } = v.value;
        return success(saveContent(current.value, { markdown, category, module, title, attachments }, events, 'updated', value.revision) as ProjectDocument);
      }),
      listDocuments: (input) => call(listProjectDocumentsSchema, input, false, (value) => {
        const project = findProject(value.projectId); if (!project.ok) return project;
        const { scope, category, module } = value;
        const terms = value.query.split(/\s+/u).filter(Boolean);
        const matches = (document: ProjectDocument) => {
          const title = normalizeDocumentQuery(document.title);
          if (scope !== 'content') return title.includes(value.query);
          const fields = [title, document.markdown.toLowerCase(), document.module?.toLowerCase() ?? ''];
          return terms.every(term => fields.some(field => field.includes(term)));
        };
        const rows = [...documents.values()].filter((document) => document.projectId === value.projectId
          && (!category || (document.category ?? 'general') === category) && (module === undefined || (document.module ?? '') === module) && matches(document)
          && (!value.cursor || document.updatedAt < value.cursor.updatedAt || (document.updatedAt === value.cursor.updatedAt && document.id < value.cursor.id)))
          .sort((a, b) => descending({ id: a.id, createdAt: a.updatedAt }, { id: b.id, createdAt: b.updatedAt }));
        const items = rows.slice(0, value.limit).map(({ kind: _kind, markdown, attachments: _attachments, ...summary }) => {
          const start = Math.max(0, markdown.toLowerCase().indexOf(terms[0] ?? '') - 32);
          return scope === 'content' && terms.length && markdown ? { ...summary, snippet: markdown.slice(start, start + 120) } : summary;
        });
        const last = items.at(-1);
        return success({ items, nextCursor: rows.length > value.limit && last
          ? { projectId: value.projectId, query: value.query, ...(scope && { scope }), ...(category && { category }), ...(module !== undefined && { module }), updatedAt: last.updatedAt, id: last.id } : null });
      }),
      updateDocument: (input) => call(updateProjectDocumentSchema, input, true, (value, events) => {
        const found = findDocument(value.id, value.expectedRevision, value.projectId); if (!found.ok) return found;
        const remove = value.changes.removeAttachmentIds ?? [];
        for (const attachmentId of remove) { const asset = contentAsset({ kind: 'document', id: value.id }, attachmentId); if (!asset.ok) return asset; }
        const title = value.changes.title ?? found.value.title, markdown = value.changes.markdown ?? found.value.markdown;
        let content: ProjectContent = found.value;
        const category = value.changes.category ?? found.value.category ?? 'general', module = value.changes.module ?? found.value.module ?? '';
        if (title !== found.value.title || markdown !== content.markdown || category !== (found.value.category ?? 'general') ||
          module !== (found.value.module ?? '') || remove.length) {
          content = saveContent(content, { title, markdown, category, module, attachments: content.attachments.filter((asset) => !remove.includes(asset.id)) }, events);
        }
        return success({ content, cleanupPending: Boolean(options.cleanupPending && remove.length) });
      }),
      deleteDocument: (input) => call(deleteProjectDocumentSchema, input, true, (value, events) => {
        const found = findDocument(value.id, value.expectedRevision); if (!found.ok) return found;
        const revision = nextRevision(found.value.revision);
        documents.delete(value.id);
        documentVersions.get(value.id)?.forEach(v => v.attachments.forEach(asset => attachmentBytes.delete(asset.id)));
        documentVersions.delete(value.id);
        events.push({ type: 'project-document.changed', documentId: value.id, projectId: found.value.projectId, revision, reason: 'deleted' });
        return success({ id: value.id, projectId: found.value.projectId, cleanupPending: Boolean(options.cleanupPending && found.value.attachments.length) });
      }),
      chooseFiles: () => client.taskNotes.chooseFiles(),
      importAttachment: (input) => importSelected(importContentAttachmentSchema, input, (value) => value.attachmentId, (value, asset, events) => {
        const current = readContent(value.owner, value.expectedRevision); if (!current.ok) return current;
        if (hasAsset(value.attachmentId)) return reject({ code: 'CONTENT_ATTACHMENT_ALREADY_EXISTS', owner: { kind: value.owner.kind, id: value.owner.id },
          attachmentId: value.attachmentId, writeOutcome: 'not_committed', message: '附件 ID 已存在。' });
        if (current.value.attachments.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'CONTENT_ATTACHMENT_LIMIT', owner: { kind: value.owner.kind, id: value.owner.id },
          writeOutcome: 'not_committed', message: '每篇最多 50 个附件。' });
        const attachments = [...current.value.attachments, asset].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        const content = saveContent(current.value, { attachments }, events, 'attachment');
        return success({ content, cleanupPending: false });
      }),
      getPreview: (input) => call(contentAttachmentLookupSchema, input, false, (value) => preview(contentAsset(value.owner, value.attachmentId, true))),
      revealAttachment: (input) => call(contentAttachmentLookupSchema, input, false, (value) => {
        const asset = contentAsset(value.owner, value.attachmentId, true); return asset.ok ? success({ done: true as const }) : asset;
      }),
      exportAttachment: (input) => call(contentAttachmentLookupSchema, input, false, (value) => {
        const asset = contentAsset(value.owner, value.attachmentId, true); return asset.ok ? success({ canceled: false }) : asset;
      }),
      openLink: (input) => client.taskNotes.openLink(input),
      subscribe: (listener) => subscribe<DocumentChangedEvent>('project-document.changed', listener),
    },
    milestones: {
      create: (input) => call(createMilestoneSchema, input, true, (value, events) => {
        if (milestones.has(value.id)) return reject({ code: 'MILESTONE_ALREADY_EXISTS', milestoneId: value.id, writeOutcome: 'not_committed', message: '里程碑 ID 已存在。' });
        const project = findProject(value.projectId); if (!project.ok) return project;
        const checked = checkMilestoneTasks(value.projectId, value.taskIds); if (!checked.ok) return checked;
        const timestamp = now();
        const milestone: Milestone = { ...value, taskIds: [...value.taskIds].sort(), status: 'open', achievedAt: null,
          revision: 1, createdAt: timestamp, updatedAt: timestamp };
        milestones.set(milestone.id, milestone);
        events.push({ type: 'milestone.changed', milestoneId: milestone.id, projectId: milestone.projectId, revision: 1, reason: 'created' });
        return success(milestone);
      }),
      get: (input) => call(entityLookupSchema, input, false, (value) => findMilestone(value.id)),
      list: (input) => call(listMilestonesSchema, input, false, (value) => {
        const project = findProject(value.projectId); if (!project.ok) return project;
        const rows = [...milestones.values()].filter((milestone) => milestone.projectId === value.projectId
          && (value.status === 'all' || milestone.status === value.status)
          && (value.taskId === null || milestone.taskIds.includes(value.taskId))).sort(descending).filter((item) => afterCursor(item, value.cursor));
        const items = rows.slice(0, value.limit); const last = items.at(-1);
        return success({ items, nextCursor: rows.length > value.limit && last
          ? { projectId: value.projectId, status: value.status, taskId: value.taskId, createdAt: last.createdAt, id: last.id } : null });
      }),
      update: (input) => call(updateMilestoneSchema, input, true, (value, events) => {
        const found = findMilestone(value.id, value.expectedRevision); if (!found.ok) return found;
        const changes = Object.fromEntries(Object.entries(value.changes).filter(([, entry]) => entry !== undefined));
        return saveMilestone(found.value, { ...found.value, ...changes }, 'updated', events);
      }),
      setTasks: (input) => call(setMilestoneTasksSchema, input, true, (value, events) => {
        const found = findMilestone(value.id, value.expectedRevision); if (!found.ok) return found;
        const checked = checkMilestoneTasks(found.value.projectId, value.taskIds); if (!checked.ok) return checked;
        return saveMilestone(found.value, { ...found.value, taskIds: [...value.taskIds].sort() }, 'membership', events);
      }),
      setAchieved: (input) => call(setMilestoneAchievedSchema, input, true, (value, events) => {
        const found = findMilestone(value.id, value.expectedRevision); if (!found.ok) return found;
        if ((found.value.status === 'achieved') === value.achieved) return found;
        return saveMilestone(found.value, { ...found.value, ...(value.achieved
          ? { status: 'achieved', achievedAt: now() } as const : { status: 'open', achievedAt: null } as const) },
        value.achieved ? 'achieved' : 'reopened', events);
      }),
      delete: (input) => call(deleteMilestoneSchema, input, true, (value, events) => {
        const found = findMilestone(value.id, value.expectedRevision); if (!found.ok) return found;
        const revision = nextRevision(found.value.revision); milestones.delete(value.id);
        events.push({ type: 'milestone.changed', milestoneId: value.id, projectId: found.value.projectId, revision, reason: 'deleted' });
        return success({ id: value.id, projectId: found.value.projectId });
      }),
      subscribe: (listener) => subscribe<MilestoneChangedEvent>('milestone.changed', listener),
    },
    taskNotes: {
      get: (input) => call(getTaskNoteSchema, input, false, (value) => readNote(value.taskId)),
      save: (input) => call(saveTaskNoteSchema, input, true, (value, events) => {
        const task = findTask(value.taskId, value.expectedRevision); if (!task.ok) return task;
        const current = readNote(value.taskId); if (!current.ok) return current;
        for (const attachmentId of value.removeAttachmentIds) { const asset = findAttachment(value.taskId, attachmentId); if (!asset.ok) return asset; }
        if (current.value.markdown !== value.markdown || value.removeAttachmentIds.length) {
          notes.set(value.taskId, { markdown: value.markdown, attachments: current.value.attachments.filter((asset) => !value.removeAttachmentIds.includes(asset.id)) });
          for (const assetId of value.removeAttachmentIds) attachmentBytes.delete(assetId);
          touchNote(task.value, events);
        }
        const result = readNote(value.taskId); return result.ok ? success({ note: result.value, cleanupPending: Boolean(options.cleanupPending && value.removeAttachmentIds.length) }) : result;
      }),
      chooseFiles: () => call(z.strictObject({}), {}, false, () => {
        if (availableFiles.length > NOTE_MAX_ATTACHMENTS) return reject({ code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '一次最多选择 50 个文件。' });
        if (availableFiles.some((file) => file.bytes.length > ATTACHMENT_MAX_BYTES)) return reject({ code: 'FILE_TOO_LARGE', writeOutcome: 'not_committed', message: '单个附件不能超过 100 MiB。' });
        selections.clear();
        const files = availableFiles.map((file) => { const selectionId = crypto.randomUUID(); selections.set(selectionId, file);
          return { selectionId, originalName: file.originalName, byteLength: file.bytes.length }; });
        return success({ canceled: !files.length, files });
      }),
      importAttachment: (input) => importSelected(importAttachmentSchema, input, (value) => value.attachmentId, (value, asset, events) => {
        const task = findTask(value.taskId, value.expectedRevision); if (!task.ok) return task;
        const current = readNote(value.taskId); if (!current.ok) return current;
        if (hasAsset(value.attachmentId)) return reject({ code: 'ATTACHMENT_ALREADY_EXISTS', taskId: value.taskId,
          attachmentId: value.attachmentId, writeOutcome: 'not_committed', message: '附件 ID 已存在。' });
        if (current.value.attachments.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'ATTACHMENT_LIMIT', taskId: value.taskId,
          writeOutcome: 'not_committed', message: '每条备注最多 50 个附件。' });
        const attachments = [...current.value.attachments, asset].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        notes.set(value.taskId, { markdown: current.value.markdown, attachments }); touchNote(task.value, events);
        const note = readNote(value.taskId); return note.ok ? success({ note: note.value, cleanupPending: false }) : note;
      }),
      getPreview: (input) => call(attachmentLookupSchema, input, false, (value) => preview(accessibleAttachment(value.taskId, value.attachmentId))),
      revealAttachment: (input) => call(attachmentLookupSchema, input, false, (value) => {
        const asset = accessibleAttachment(value.taskId, value.attachmentId); return asset.ok ? success({ done: true as const }) : asset;
      }),
      exportAttachment: (input) => call(attachmentLookupSchema, input, false, (value) => {
        const asset = accessibleAttachment(value.taskId, value.attachmentId); return asset.ok ? success({ canceled: false }) : asset;
      }),
      openLink: (input) => call(externalLinkSchema, input, false, () => success({ done: true as const })),
    },
    tasks: {
      create: (input) => call(createTaskSchema, input, true, (value, events) => {
        if (tasks.has(value.id)) return reject({ code: 'ALREADY_EXISTS', taskId: value.id, writeOutcome: 'not_committed', message: '此任务 ID 已存在，请读取现有任务。' });
        const related = resolveLists(value.listIds); if (!related.ok) return related;
        const owners = [...new Set(related.value.map((list) => list.projectId).filter((id) => id !== null))];
        if (owners.length > 1) return invalid('listIds', '初始清单必须属于同一个项目。');
        const projectId = owners[0] ?? value.projectId ?? null;
        if (owners.length && value.projectId !== undefined && value.projectId !== projectId)
          return invalid('projectId', '显式项目必须与初始项目清单一致；也可以省略项目让核心推导。');
        if (projectId !== null) { const found = findProject(projectId); if (!found.ok) return found; }
        const timestamp = now();
        const task: Task = { id: value.id, title: value.title, projectId, listIds: [...value.listIds].sort(), subtasks: [], recurrence: null, canUndoRecurrence: false, source: null,
          planned: value.planned ?? null, due: value.due ?? null, status: 'open', completedAt: null,
          revision: 1, createdAt: timestamp, updatedAt: timestamp };
        touchLists(related.value, timestamp, events); tasks.set(task.id, task);
        events.push({ type: 'task.changed', taskId: task.id, revision: 1, reason: 'created' });
        return success(task);
      }),
      get: (input) => call(getTaskSchema, input, false, (value) => findTask(value.id)),
      list: (input = {}) => call(listTasksSchema, input, false, (value) => {
        const { view, status, includeArchived, cursor, limit } = value;
        if ((view.kind === 'project' || view.kind === 'inbox') && view.projectId !== null) {
          const found = findProject(view.projectId); if (!found.ok) return found;
        }
        if (view.kind === 'list') { const found = findList(view.listId); if (!found.ok) return found; }
        if (view.kind === 'milestone') { const found = findMilestone(view.milestoneId); if (!found.ok) return found; }
        const rows = [...tasks.values()].filter((task) => (status === 'all' || task.status === status)
          && (includeArchived || task.projectId === null || projects.get(task.projectId)!.status === 'active')
          && (view.kind === 'all' || (view.kind === 'list' ? task.listIds.includes(view.listId)
            : view.kind === 'milestone' ? milestones.get(view.milestoneId)!.taskIds.includes(task.id)
            : task.projectId === view.projectId && (view.kind !== 'inbox' || task.listIds.length === 0))))
          .sort(descending).filter((task) => afterCursor(task, cursor));
        const items = rows.slice(0, limit); const last = items.at(-1);
        return success({ items, nextCursor: rows.length > limit && last
          ? { filter: status, view, includeArchived, createdAt: last.createdAt, id: last.id } : null });
      }),
      update: (input) => call(updateTaskSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        const next = changeTaskDetails(found.value, value.changes, value.recurrenceScope, timeZone()); if (!next.ok) return next;
        return saveTask(found.value, next.value, 'updated', events);
      }),
      setCompleted: (input) => call(setTaskCompletedSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        if ((found.value.status === 'completed') === value.completed) return found;
        const timestamp = now();
        return saveTask(found.value, changeTaskCompletion(found.value, value.completed, timestamp),
          value.completed ? 'completed' : 'reopened', events, timestamp);
      }),
      setRecurrence: (input) => call(setTaskRecurrenceSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        const next = changeRecurrence(found.value, value.rule, timeZone()); if (!next.ok) return next;
        return saveTask(found.value, next.value, 'recurrence', events);
      }),
      undoRecurrenceCompletion: (input) => call(undoRecurrenceCompletionSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        const previous = undo.get(value.id);
        if (!previous || previous.revision + 1 !== found.value.revision
          || [...tasks.values()].some((task) => task.id !== value.id && task.subtasks.some((child) => previous.subtasks.some((old) => old.id === child.id))))
          return recurrenceError(value.id, 'RECURRENCE_UNDO_UNAVAILABLE');
        return saveTask(found.value, { ...previous, revision: found.value.revision }, 'recurrence', events);
      }),
      createSubtask: (input) => mutateSubtask(createSubtaskSchema, input, (value) => ({ kind: 'create', subtaskId: value.subtaskId, title: value.title })),
      updateSubtask: (input) => mutateSubtask(updateSubtaskSchema, input, (value) => ({ kind: 'update', subtaskId: value.subtaskId, title: value.title })),
      setSubtaskCompleted: (input) => mutateSubtask(setSubtaskCompletedSchema, input, (value) => ({ kind: 'complete', subtaskId: value.subtaskId, completed: value.completed })),
      deleteSubtask: (input) => mutateSubtask(deleteSubtaskSchema, input, (value) => ({ kind: 'delete', subtaskId: value.subtaskId })),
      reorderSubtasks: (input) => mutateSubtask(reorderSubtasksSchema, input, (value) => ({ kind: 'reorder', subtaskIds: value.subtaskIds })),
      setProject: (input) => call(setTaskProjectSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        if (value.projectId !== null) { const project = findProject(value.projectId); if (!project.ok) return project; }
        const related = resolveLists(found.value.listIds); if (!related.ok) return related;
        return saveOrganization(found.value, changeTaskProject(found.value, value.projectId, related.value), events);
      }),
      setListMembership: (input) => call(setTaskListMembershipSchema, input, true, (value, events) => {
        const found = findTask(value.id, value.expectedRevision); if (!found.ok) return found;
        const target = findList(value.listId); if (!target.ok) return target;
        const related = resolveLists(found.value.listIds); if (!related.ok) return related;
        return saveOrganization(found.value, changeTaskMembership(found.value, target.value, value.member, related.value), events);
      }),
      subscribe: (listener) => subscribe<TaskChangedEvent>('task.changed', listener),
    },
    projects: {
      getOverview: (input) => call(entityLookupSchema, input, false, (value) => {
        const project = findProject(value.id); if (!project.ok) return project;
        const related = [...tasks.values()].filter((task) => task.projectId === value.id);
        const completed = related.filter((task) => task.status === 'completed').length;
        const goals = [...milestones.values()].filter((milestone) => milestone.projectId === value.id);
        const achieved = goals.filter((milestone) => milestone.status === 'achieved').length;
        return success({ projectId: value.id, tasks: { open: related.length - completed, completed, total: related.length },
          milestones: { open: goals.length - achieved, achieved, total: goals.length } });
      }),
      create: (input) => call(createProjectSchema, input, true, (value, events) => {
        if (projects.has(value.id)) return reject({ code: 'PROJECT_ALREADY_EXISTS', projectId: value.id, writeOutcome: 'not_committed', message: '项目 ID 已存在，请读取现有项目。' });
        const timestamp = now();
        const project: Project = { ...value, status: 'active', archivedAt: null, revision: 1, createdAt: timestamp, updatedAt: timestamp };
        projects.set(project.id, project);
        events.push({ type: 'project.changed', projectId: project.id, revision: 1, reason: 'created' });
        return success(project);
      }),
      get: (input) => call(entityLookupSchema, input, false, (value) => findProject(value.id)),
      list: (input = {}) => call(listProjectsSchema, input, false, (value) => {
        const rows = [...projects.values()].filter((project) => (value.status === 'all' || project.status === value.status)
          && (value.category === null || project.category === value.category)).sort(descending).filter((item) => afterCursor(item, value.cursor));
        const items = rows.slice(0, value.limit); const last = items.at(-1);
        return success({ items, nextCursor: rows.length > value.limit && last
          ? { status: value.status, category: value.category, createdAt: last.createdAt, id: last.id } : null });
      }),
      update: (input) => call(updateProjectSchema, input, true, (value, events) => {
        const found = findProject(value.id, value.expectedRevision); if (!found.ok) return found;
        const next = { ...found.value, ...Object.fromEntries(Object.entries(value.changes).filter(([, entry]) => entry !== undefined)) };
        if (next.name === found.value.name && next.category === found.value.category) return found;
        next.revision = nextRevision(next.revision); next.updatedAt = now(); projects.set(next.id, next);
        events.push({ type: 'project.changed', projectId: next.id, revision: next.revision, reason: 'updated' });
        return success(next);
      }),
      setArchived: (input) => call(setProjectArchivedSchema, input, true, (value, events) => {
        const found = findProject(value.id, value.expectedRevision); if (!found.ok) return found;
        if ((found.value.status === 'archived') === value.archived) return found;
        const timestamp = now();
        const next: Project = { ...found.value, revision: nextRevision(found.value.revision), updatedAt: timestamp,
          ...(value.archived ? { status: 'archived', archivedAt: timestamp } : { status: 'active', archivedAt: null }) };
        projects.set(next.id, next);
        events.push({ type: 'project.changed', projectId: next.id, revision: next.revision, reason: value.archived ? 'archived' : 'restored' });
        return success(next);
      }),
      getLinks: (input) => call(entityLookupSchema, input, false, (value) => {
        const found = findProject(value.id); if (!found.ok) return found;
        return success({ projectId: value.id, items: structuredClone(projectLinks.get(value.id) ?? []) });
      }),
      setLinks: (input) => call(setProjectLinksSchema, input, true, (value, events) => {
        const found = findProject(value.id, value.expectedRevision); if (!found.ok) return found;
        if (JSON.stringify(projectLinks.get(value.id) ?? []) === JSON.stringify(value.items)) return found;
        const next: Project = { ...found.value, revision: nextRevision(found.value.revision), updatedAt: now() };
        projects.set(next.id, next); projectLinks.set(next.id, structuredClone(value.items));
        events.push({ type: 'project.changed', projectId: next.id, revision: next.revision, reason: 'updated' });
        return success(next);
      }),
      subscribe: (listener) => subscribe<ProjectChangedEvent>('project.changed', listener),
    },
    taskLists: {
      create: (input) => call(createTaskListSchema, input, true, (value, events) => {
        if (lists.has(value.id)) return reject({ code: 'LIST_ALREADY_EXISTS', listId: value.id, writeOutcome: 'not_committed', message: '清单 ID 已存在，请读取现有清单。' });
        if (value.projectId !== null) { const found = findProject(value.projectId); if (!found.ok) return found; }
        const timestamp = now();
        const list: TaskList = { ...value, revision: 1, createdAt: timestamp, updatedAt: timestamp }; lists.set(list.id, list);
        events.push({ type: 'task-list.changed', listId: list.id, revision: 1, reason: 'created' }); return success(list);
      }),
      get: (input) => call(entityLookupSchema, input, false, (value) => findList(value.id)),
      list: (input = {}) => call(listTaskListsSchema, input, false, (value) => {
        if (value.projectId !== null) { const found = findProject(value.projectId); if (!found.ok) return found; }
        const rows = [...lists.values()].filter((list) => list.projectId === value.projectId).sort(descending).filter((item) => afterCursor(item, value.cursor));
        const items = rows.slice(0, value.limit); const last = items.at(-1);
        return success({ items, nextCursor: rows.length > value.limit && last
          ? { projectId: value.projectId, createdAt: last.createdAt, id: last.id } : null });
      }),
      update: (input) => call(updateTaskListSchema, input, true, (value, events) => {
        const found = findList(value.id, value.expectedRevision); if (!found.ok) return found;
        if (found.value.name === value.name) return found;
        const next = { ...found.value, name: value.name, revision: nextRevision(found.value.revision), updatedAt: now() }; lists.set(next.id, next);
        events.push({ type: 'task-list.changed', listId: next.id, revision: next.revision, reason: 'renamed' }); return success(next);
      }),
      delete: (input) => call(deleteTaskListSchema, input, true, (value, events) => {
        const found = findList(value.id, value.expectedRevision); if (!found.ok) return found;
        const revision = nextRevision(found.value.revision); const timestamp = now();
        const related = [...tasks.values()].filter((task) => task.listIds.includes(value.id)).sort((a, b) => a.id.localeCompare(b.id));
        for (const task of related) {
          const next = { ...task, listIds: task.listIds.filter((id) => id !== value.id), revision: nextRevision(task.revision), updatedAt: timestamp, canUndoRecurrence: false };
          undo.delete(next.id);
          tasks.set(next.id, next); events.push({ type: 'task.changed', taskId: next.id, revision: next.revision, reason: 'organized' });
        }
        lists.delete(value.id);
        events.push({ type: 'task-list.changed', listId: value.id, revision, reason: 'deleted' });
        return success({ id: value.id, affectedTaskCount: related.length });
      }),
      subscribe: (listener) => subscribe<TaskListChangedEvent>('task-list.changed', listener),
    },
  };
  return client;
}
