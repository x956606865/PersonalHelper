import type { z } from 'zod';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskNotesStore } from './task-notes-store';
import { ProjectContentStore } from './project-content-store';
import { MilestoneStore } from './milestone-store';
import { CalendarEventStore } from './calendar-event-store';
import { ScheduleStore } from './schedule-store';
import { TodayOrderingStore } from './today-ordering-store';
import { EnvStore } from './env-store';
import { ServiceStore } from './service-store';
import { secureDatabaseStorage } from './private-storage';
import type { EnvChanged } from '../contracts/env';
import type { ServicesChanged } from '../contracts/services';
import type { ReleasesChanged } from '../contracts/releases';
import type { GitChanged } from '../contracts/git';
import { GitStore } from './git-store';
import { ReleaseStore } from './release-store';
import type { ReleaseTaskPort } from './release-store';
import type { ReleaseTaskView } from './release-rules';
import { randomUUID } from 'node:crypto';
import { HolidayStore } from './holiday-store';
import type { CoreChangeEvent, ResourcePorts } from './project-resource-ports';
import type { DocumentChangedEvent } from '../contracts/project-content';
import type { CalendarEventChangedEvent } from '../contracts/calendar-events';
import type { HolidayChangedEvent } from '../contracts/holidays';
import type { TodayOrderingChangedEvent } from '../contracts/today-ordering';
import type { MilestoneChangedEvent, ProjectOverview } from '../contracts/milestones';
import { migrateTaskDatabase, taskMigrations } from './task-migrations';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { instantSchema } from '../contracts/task-dates';
import type { TaskDate } from '../contracts/task-dates';
import { createTaskSchema, getTaskSchema, listTasksSchema, updateTaskSchema, setTaskCompletedSchema, taskSchema,
  setTaskProjectSchema, setTaskListMembershipSchema,
  createSubtaskSchema, updateSubtaskSchema, setSubtaskCompletedSchema, deleteSubtaskSchema, reorderSubtasksSchema } from '../contracts/tasks';
import type { Task, Subtask, TaskPage, TaskChangedEvent } from '../contracts/tasks';
import { projectDirectoryCoreInputSchemas } from '../contracts/project-directory-wire';
import type { StoredProjectDirectory } from '../contracts/project-directory-wire';
import { projectSchema, projectLinkItemsSchema, setProjectLinksSchema, taskListSchema, createProjectSchema, updateProjectSchema, setProjectArchivedSchema,
  listProjectsSchema, entityLookupSchema, createTaskListSchema, updateTaskListSchema, deleteTaskListSchema,
  listTaskListsSchema } from '../contracts/organization';
import type { Project, ProjectLinks, ProjectPage, TaskList, TaskListPage, DeletedTaskList, ProjectChangedEvent, TaskListChangedEvent } from '../contracts/organization';
import { changeTaskProject, changeTaskMembership } from './task-organization';
import { changeTaskCompletion, changeSubtasks, subtaskError } from './task-subtasks';
import type { SubtaskAction } from './task-subtasks';
import { setTaskRecurrenceSchema, undoRecurrenceCompletionSchema } from '../contracts/task-recurrence';
import { applyRecurrenceCompletion, changeRecurrence, changeTaskDetails, currentTimeZone, recurrenceError } from './task-recurrence';

type OrganizationEvent = ProjectChangedEvent | TaskListChangedEvent;
type ChangeEvent = CoreChangeEvent;
type ResourceEvent = DocumentChangedEvent | MilestoneChangedEvent | CalendarEventChangedEvent | HolidayChangedEvent | TodayOrderingChangedEvent | EnvChanged | ServicesChanged | ReleasesChanged | GitChanged;

interface TaskRow {
  id: string; title: string; revision: number; project_id: string | null; source_json: string | null;
  planned_kind: 'none' | 'date' | 'datetime'; planned_date: string | null; planned_instant: string | null; planned_time_zone: string | null;
  due_kind: 'none' | 'date' | 'datetime'; due_date: string | null; due_instant: string | null; due_time_zone: string | null;
  created_at: string; updated_at: string; completed_at: string | null;
}
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
function storageFailure<T>(unknown = false): Result<T> {
  return unknown
    ? reject({ code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认数据库提交结果，请重新读取任务状态。' })
    : reject({ code: 'STORAGE_UNAVAILABLE', writeOutcome: 'not_committed', message: '任务存储暂不可用，原数据已保留。' });
}
const fromDateColumns = (kind: TaskRow['planned_kind'], date: string | null, instant: string | null, timeZone: string | null) =>
  kind === 'none' ? null : kind === 'date' ? { kind, date } : { kind, instant, timeZone };
function fromRow(row: TaskRow, listIds: string[], subtasks: Subtask[], recurrence: { state_json: string; undo_json: string | null } | undefined): Task {
  return taskSchema.parse({ id: row.id, title: row.title, revision: row.revision,
    projectId: row.project_id, listIds, subtasks, source: row.source_json === null ? null : JSON.parse(row.source_json),
    recurrence: recurrence ? JSON.parse(recurrence.state_json) : null, canUndoRecurrence: Boolean(recurrence?.undo_json),
    planned: fromDateColumns(row.planned_kind, row.planned_date, row.planned_instant, row.planned_time_zone),
    due: fromDateColumns(row.due_kind, row.due_date, row.due_instant, row.due_time_zone),
    createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.completed_at === null ? { status: 'open', completedAt: null } : { status: 'completed', completedAt: row.completed_at }) });
}
function dateColumns(prefix: 'planned' | 'due', value: TaskDate | null): Record<string, string | null> {
  return { [`${prefix}_kind`]: value?.kind ?? 'none', [`${prefix}_date`]: value?.kind === 'date' ? value.date : null,
    [`${prefix}_instant`]: value?.kind === 'datetime' ? value.instant : null,
    [`${prefix}_time_zone`]: value?.kind === 'datetime' ? value.timeZone : null };
}
function columns(task: Task) {
  return { id: task.id, title: task.title, revision: task.revision, ...dateColumns('planned', task.planned), ...dateColumns('due', task.due),
    created_at: task.createdAt, updated_at: task.updatedAt, completed_at: task.completedAt, project_id: task.projectId };
}

interface OrganizationRow { id: string; name: string; created_at: string; updated_at: string; revision: number }
interface ProjectRow extends OrganizationRow { category: Project['category']; archived_at: string | null; directory: string | null }
interface TaskListRow extends OrganizationRow { project_id: string | null }
const organizationFields = (row: OrganizationRow) => ({ id: row.id, name: row.name,
  createdAt: row.created_at, updatedAt: row.updated_at, revision: row.revision });
const fromProjectRow = (row: ProjectRow): Project => projectSchema.parse({ ...organizationFields(row), category: row.category,
  ...(row.archived_at === null ? { status: 'active', archivedAt: null } : { status: 'archived', archivedAt: row.archived_at }) });
const fromListRow = (row: TaskListRow): TaskList => taskListSchema.parse({ ...organizationFields(row), projectId: row.project_id });
const invalid = <T>(field: string, message: string): Result<T> => reject({ code: 'VALIDATION_ERROR',
  writeOutcome: 'not_committed', message: '请检查输入内容。', issues: [{ field, message }] });
function requireNextRevision(revision: number): void {
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
}

/** Synchronous core service: construct and use only on the owning Worker thread. */
export class TaskStore {
  readonly notes: TaskNotesStore;
  readonly projectContent: ProjectContentStore;
  readonly milestones: MilestoneStore;
  readonly calendarEvents: CalendarEventStore;
  readonly schedule: ScheduleStore;
  readonly todayOrdering: TodayOrderingStore;
  readonly holidays: HolidayStore;
  readonly env: EnvStore;
  readonly services: ServiceStore;
  readonly releases: ReleaseStore;
  readonly git: GitStore;
  private readonly db: Database.Database;
  private readonly now: () => string;
  private readonly timeZone: () => string;
  private readonly onChanged: (event: TaskChangedEvent) => void;
  private readonly onOrganizationChanged: (event: OrganizationEvent) => void;
  private readonly onResourceChanged: (event: ResourceEvent) => void;
  private closed = false;
  readonly sqliteVersion: string;
  readonly schemaVersion = taskMigrations.length;

  constructor(options: { databasePath: string; now?: () => string; timeZone?: () => string; onChanged?: (event: TaskChangedEvent) => void;
    onOrganizationChanged?: (event: OrganizationEvent) => void; onResourceChanged?: (event: ResourceEvent) => void }) {
    if (!path.isAbsolute(options.databasePath)) throw new Error('Task database path must be absolute.');
    secureDatabaseStorage(options.databasePath, true);
    this.db = new Database(options.databasePath);
    this.now = () => instantSchema.parse((options.now ?? (() => new Date().toISOString()))());
    this.timeZone = options.timeZone ?? currentTimeZone;
    this.onChanged = options.onChanged ?? (() => {});
    this.onOrganizationChanged = options.onOrganizationChanged ?? (() => {});
    this.onResourceChanged = options.onResourceChanged ?? (() => {});
    const resources: ResourcePorts = { db: this.db, now: this.now,
      findProject: (id, revision) => this.findProject(id, revision), findTask: (id, revision) => this.find(id, revision),
      read: (work) => this.read(work), transaction: (work) => this.transaction(work) };
    this.projectContent = new ProjectContentStore(resources);
    this.milestones = new MilestoneStore(resources);
    this.holidays = new HolidayStore(resources);
    this.calendarEvents = new CalendarEventStore(resources, { timeZone: this.timeZone, holidays: this.holidays });
    this.schedule = new ScheduleStore(resources, this.holidays, { timeZone: this.timeZone,
      calendarSeries: () => this.calendarEvents.series() });
    this.todayOrdering = new TodayOrderingStore(resources, this.schedule);
    this.env = new EnvStore(resources, () => secureDatabaseStorage(options.databasePath));
    this.services = new ServiceStore(resources);
    this.git = new GitStore(resources);
    this.releases = new ReleaseStore(resources, this.releaseTaskPort(), randomUUID);
    this.notes = new TaskNotesStore(this.db, (id, revision) => this.find(id, revision),
      (work) => this.transaction((markWrite, events) => work(markWrite, events as TaskChangedEvent[])),
      (work) => this.read(work), this.now);
    try {
      this.db.pragma('busy_timeout = 2000');
      this.db.pragma('foreign_keys = ON');
      migrateTaskDatabase(this.db);
      if (this.db.pragma('journal_mode = WAL', { simple: true }) !== 'wal') throw new Error('WAL_UNAVAILABLE');
      this.db.pragma('synchronous = FULL');
      secureDatabaseStorage(options.databasePath);
      const seeded = this.holidays.seed();
      if (!seeded.ok) throw new Error('HOLIDAY_SEED_FAILED');
      this.sqliteVersion = (this.db.prepare('SELECT sqlite_version() AS version').get() as { version: string }).version;
    } catch (error) { this.db.close(); throw error; }
  }

  private find(id: string, expectedRevision?: number): Result<Task> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
    if (!row) return reject({ code: 'NOT_FOUND', writeOutcome: 'not_committed', message: '任务不存在。', taskId: id });
    const task = this.taskRows([row])[0]!;
    if (expectedRevision !== undefined && expectedRevision !== task.revision) return reject({ code: 'CONFLICT',
      writeOutcome: 'not_committed', message: '任务已发生变化，请重新读取后决定如何保存。', taskId: id, expectedRevision, currentRevision: task.revision });
    return success(task);
  }

  private taskRows(rows: TaskRow[]): Task[] {
    if (!rows.length) return [];
    const memberships = this.db.prepare('SELECT task_id, list_id FROM task_list_items WHERE task_id IN ('
      + rows.map(() => '?').join(',') + ') ORDER BY task_id, list_id').all(...rows.map((row) => row.id)) as { task_id: string; list_id: string }[];
    const groups = new Map<string, string[]>();
    for (const item of memberships) { const ids = groups.get(item.task_id) ?? []; ids.push(item.list_id); groups.set(item.task_id, ids); }
    const children = this.db.prepare('SELECT * FROM subtasks WHERE task_id IN ('
      + rows.map(() => '?').join(',') + ') ORDER BY task_id, position').all(...rows.map((row) => row.id)) as {
        id: string; task_id: string; title: string; created_at: string; updated_at: string; completed_at: string | null;
      }[];
    const childGroups = new Map<string, Subtask[]>();
    for (const child of children) {
      const items = childGroups.get(child.task_id) ?? [];
      items.push({ id: child.id, title: child.title, createdAt: child.created_at, updatedAt: child.updated_at,
        ...(child.completed_at === null ? { status: 'open', completedAt: null } : { status: 'completed', completedAt: child.completed_at }) });
      childGroups.set(child.task_id, items);
    }
    const recurrences = this.db.prepare('SELECT * FROM task_recurrences WHERE task_id IN ('
      + rows.map(() => '?').join(',') + ')').all(...rows.map((row) => row.id)) as { task_id: string; state_json: string; undo_json: string | null }[];
    const byTask = new Map(recurrences.map((item) => [item.task_id, item]));
    return rows.map((row) => fromRow(row, groups.get(row.id) ?? [], childGroups.get(row.id) ?? [], byTask.get(row.id)));
  }

  private read<T>(work: () => Result<T>): Result<T> {
    try { return this.db.transaction(work)(); } catch { return storageFailure(); }
  }

  // Explicit phases distinguish a confirmed rollback from an uncertain commit failure.
  private transaction<T>(work: (markWrite: () => void, events: ChangeEvent[]) => Result<T>): Result<T> {
    if (this.closed) return storageFailure();
    let attemptedWrite = false;
    let result: Result<T>;
    const events: ChangeEvent[] = [];
    try {
      this.db.exec('BEGIN IMMEDIATE');
      result = work(() => { attemptedWrite = true; }, events);
      this.db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
      let rolledBack = false;
      if (this.db.inTransaction) {
        try { this.db.exec('ROLLBACK'); rolledBack = true; } catch { /* Do not claim a failed rollback succeeded. */ }
      }
      console.error('Task transaction failed:', error instanceof Error ? error.message : 'unknown error');
      return storageFailure(attemptedWrite && !rolledBack);
    }
    // Never convert a committed write into a failed operation because notification delivery failed.
    if (result.ok) for (const event of events) {
      try {
        if (event.type === 'task.changed') this.onChanged(event);
        else if (event.type === 'project.changed' || event.type === 'task-list.changed') this.onOrganizationChanged(event);
        else this.onResourceChanged(event);
      }
      catch (error) { console.error('Task change notification failed:', error); }
    }
    return result;
  }

  private mutate(work: (markWrite: () => void, events: ChangeEvent[]) => { result: Result<Task>; reason?: TaskChangedEvent['reason'] }): Result<Task> {
    return this.transaction((markWrite, events) => {
      const outcome = work(markWrite, events);
      if (outcome.result.ok && outcome.reason) events.push({ type: 'task.changed', taskId: outcome.result.value.id,
        revision: outcome.result.value.revision, reason: outcome.reason });
      return outcome.result;
    });
  }

  create(input: unknown): Result<Task> {
    const parsed = validate(createTaskSchema, input);
    if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.mutate((markWrite, events) => {
      if (this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(value.id)) return { result: reject({ code: 'ALREADY_EXISTS',
        writeOutcome: 'not_committed', message: '此任务 ID 已存在，请读取现有任务。', taskId: value.id }) };
      const lists = this.resolveLists(value.listIds);
      if (!lists.ok) return { result: lists };
      const owners = [...new Set(lists.value.map((list) => list.projectId).filter((id) => id !== null))];
      if (owners.length > 1) return { result: invalid('listIds', '初始清单必须属于同一个项目。') };
      const projectId = owners[0] ?? value.projectId ?? null;
      if (owners.length && value.projectId !== undefined && value.projectId !== projectId)
        return { result: invalid('projectId', '显式项目必须与初始项目清单一致；也可以省略项目让核心推导。') };
      if (projectId !== null) { const project = this.findProject(projectId); if (!project.ok) return { result: project }; }
      const timestamp = this.now();
      const task: Task = { id: value.id, title: value.title, planned: value.planned ?? null, due: value.due ?? null,
        projectId, listIds: [...value.listIds].sort(), subtasks: [], recurrence: null, canUndoRecurrence: false, source: null,
        status: 'open', completedAt: null, createdAt: timestamp, updatedAt: timestamp, revision: 1 };
      markWrite();
      this.db.prepare(`INSERT INTO tasks (id, title, revision, planned_kind, planned_date, planned_instant, planned_time_zone,
        due_kind, due_date, due_instant, due_time_zone, created_at, updated_at, completed_at, project_id)
        VALUES (@id, @title, @revision, @planned_kind, @planned_date, @planned_instant, @planned_time_zone,
        @due_kind, @due_date, @due_instant, @due_time_zone, @created_at, @updated_at, @completed_at, @project_id)`).run(columns(task));
      for (const list of lists.value) this.db.prepare('INSERT INTO task_list_items (task_id, list_id) VALUES (?, ?)').run(task.id, list.id);
      this.touchLists(lists.value, timestamp, events);
      return { result: this.find(task.id), reason: 'created' };
    });
  }

  /** RSS-R28 / A9: generated release tasks are ordinary tasks with a read-only source. Runs inside ReleaseStore transactions. */
  private releaseTaskPort(): ReleaseTaskPort {
    const changed = (taskId: string, reason: TaskChangedEvent['reason'], events: ChangeEvent[]) => {
      const { revision } = this.db.prepare('SELECT revision FROM tasks WHERE id = ?').get(taskId) as { revision: number };
      events.push({ type: 'task.changed', taskId, revision, reason });
    };
    return {
      view: (taskIds) => {
        const views = new Map<string, ReleaseTaskView>();
        for (const id of taskIds) {
          const row = this.db.prepare('SELECT completed_at, planned_kind, planned_date, source_json FROM tasks WHERE id = ?').get(id) as
            { completed_at: string | null; planned_kind: string; planned_date: string | null; source_json: string | null } | undefined;
          if (row) views.set(id, { status: row.completed_at === null ? 'open' : 'completed',
            plannedDate: row.planned_kind === 'date' ? row.planned_date : null,
            canceled: row.source_json !== null && (JSON.parse(row.source_json) as { canceled?: boolean }).canceled === true });
        }
        return views;
      },
      ensureList: (listId, create, timestamp, events) => {
        if (!create) return listId !== null && this.db.prepare('SELECT 1 FROM task_lists WHERE id = ?').get(listId) ? listId : null;
        const id = randomUUID();
        this.db.prepare('INSERT INTO task_lists (id, name, project_id, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, '作品发售', timestamp, timestamp);
        events.push({ type: 'task-list.changed', listId: id, revision: 1, reason: 'created' });
        return id;
      },
      create: ({ title, date, volumeId, listId }, timestamp, events) => {
        const task: Task = { id: randomUUID(), title, planned: { kind: 'date', date }, due: null, projectId: null, listIds: listId ? [listId] : [],
          subtasks: [], recurrence: null, canUndoRecurrence: false, source: { kind: 'release', volumeId, canceled: false },
          status: 'open', completedAt: null, createdAt: timestamp, updatedAt: timestamp, revision: 1 };
        this.db.prepare(`INSERT INTO tasks (id, title, revision, planned_kind, planned_date, planned_instant, planned_time_zone,
          due_kind, due_date, due_instant, due_time_zone, created_at, updated_at, completed_at, project_id, source_json)
          VALUES (@id, @title, @revision, @planned_kind, @planned_date, @planned_instant, @planned_time_zone,
          @due_kind, @due_date, @due_instant, @due_time_zone, @created_at, @updated_at, @completed_at, @project_id, @source_json)`)
          .run({ ...columns(task), source_json: JSON.stringify(task.source) });
        if (listId) {
          this.db.prepare('INSERT INTO task_list_items (task_id, list_id) VALUES (?, ?)').run(task.id, listId);
          const list = this.findList(listId); if (list.ok) this.touchLists([list.value], timestamp, events);
        }
        events.push({ type: 'task.changed', taskId: task.id, revision: 1, reason: 'created' });
        return task.id;
      },
      reschedule: (taskId, date, timestamp, events) => {
        this.db.prepare(`UPDATE tasks SET planned_kind = 'date', planned_date = ?, planned_instant = NULL, planned_time_zone = NULL,
          updated_at = ?, revision = revision + 1 WHERE id = ?`).run(date, timestamp, taskId);
        changed(taskId, 'updated', events);
      },
      setCanceled: (taskId, volumeId, canceled, timestamp, events) => {
        this.db.prepare('UPDATE tasks SET source_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
          .run(JSON.stringify({ kind: 'release', volumeId, canceled }), timestamp, taskId);
        changed(taskId, 'updated', events);
      },
    };
  }

  get(input: unknown): Result<Task> {
    const parsed = validate(getTaskSchema, input);
    if (!parsed.ok) return parsed;
    return this.read(() => this.find(parsed.value.id));
  }

  list(input: unknown = {}): Result<TaskPage> {
    const parsed = validate(listTasksSchema, input);
    if (!parsed.ok) return parsed;
    const { status, cursor, limit, view, includeArchived } = parsed.value;
    const conditions: string[] = [];
    if (status !== 'all') conditions.push(status === 'open' ? 't.completed_at IS NULL' : 't.completed_at IS NOT NULL');
    if (cursor) conditions.push('(t.created_at, t.id) < (@cursorTime, @cursorId)');
    if (!includeArchived) conditions.push('(t.project_id IS NULL OR p.archived_at IS NULL)');
    if (view.kind === 'project' || view.kind === 'inbox') conditions.push('t.project_id IS @projectId');
    if (view.kind === 'inbox') conditions.push('NOT EXISTS (SELECT 1 FROM task_list_items i WHERE i.task_id = t.id)');
    if (view.kind === 'list') conditions.push('EXISTS (SELECT 1 FROM task_list_items i WHERE i.task_id = t.id AND i.list_id = @listId)');
    if (view.kind === 'milestone') conditions.push('EXISTS (SELECT 1 FROM milestone_tasks m WHERE m.task_id = t.id AND m.milestone_id = @milestoneId)');
    return this.read(() => {
      if ((view.kind === 'project' || view.kind === 'inbox') && view.projectId !== null) {
        const project = this.findProject(view.projectId); if (!project.ok) return project;
      }
      if (view.kind === 'list') { const list = this.findList(view.listId); if (!list.ok) return list; }
      if (view.kind === 'milestone') { const milestone = this.milestones.get({ id: view.milestoneId }); if (!milestone.ok) return milestone; }
      const rows = this.db.prepare(`SELECT t.* FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
        ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY t.created_at DESC, t.id DESC LIMIT @limit`)
        .all({ cursorTime: cursor?.createdAt ?? null, cursorId: cursor?.id ?? null, limit: limit + 1,
          projectId: view.kind === 'project' || view.kind === 'inbox' ? view.projectId : null, listId: view.kind === 'list' ? view.listId : null,
          milestoneId: view.kind === 'milestone' ? view.milestoneId : null }) as TaskRow[];
      const items = this.taskRows(rows.slice(0, limit));
      const last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last ? { filter: status, view, includeArchived, createdAt: last.createdAt, id: last.id } : null });
    });
  }

  update(input: unknown): Result<Task> {
    const parsed = validate(updateTaskSchema, input);
    if (!parsed.ok) return parsed;
    const { id, expectedRevision, changes } = parsed.value;
    return this.mutate((markWrite) => {
      const found = this.find(id, expectedRevision);
      if (!found.ok) return { result: found };
      const next = changeTaskDetails(found.value, changes, parsed.value.recurrenceScope, this.timeZone());
      if (!next.ok) return { result: next };
      return this.saveChecklist(found.value, next.value, this.now(), markWrite, 'updated');
    });
  }

  setCompleted(input: unknown): Result<Task> {
    const parsed = validate(setTaskCompletedSchema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite) => {
      const { id, expectedRevision, completed } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return { result: found };
      if ((found.value.status === 'completed') === completed) return { result: found };
      const timestamp = this.now();
      return this.saveChecklist(found.value, changeTaskCompletion(found.value, completed, timestamp),
        timestamp, markWrite, completed ? 'completed' : 'reopened');
    });
  }

  private saveChecklist(current: Task, next: Task, timestamp: string, markWrite: () => void,
    reason: TaskChangedEvent['reason']): { result: Result<Task>; reason?: TaskChangedEvent['reason'] } {
    if (JSON.stringify(current) === JSON.stringify(next)) return { result: success(current) };
    const transition = applyRecurrenceCompletion(current, next, timestamp, this.timeZone());
    if (!transition.ok) return { result: transition };
    next = { ...transition.value.task, canUndoRecurrence: transition.value.undo !== null };
    if (transition.value.undo) reason = 'recurrence';
    requireNextRevision(current.revision);
    markWrite();
    const saved = this.db.prepare(`UPDATE tasks SET title = @title, completed_at = @completed_at,
      updated_at = @updated_at, revision = revision + 1,
      planned_kind = @planned_kind, planned_date = @planned_date, planned_instant = @planned_instant, planned_time_zone = @planned_time_zone,
      due_kind = @due_kind, due_date = @due_date, due_instant = @due_instant, due_time_zone = @due_time_zone
      WHERE id = @id AND revision = @revision`).run(columns({ ...next, revision: current.revision, updatedAt: timestamp }));
    if (saved.changes !== 1) throw new Error('Parent revision guard failed.');
    const oldItems = new Map(current.subtasks.map((item) => [item.id, item]));
    const newIds = new Set(next.subtasks.map((item) => item.id));
    const orderChanged = JSON.stringify(current.subtasks.map((item) => item.id)) !== JSON.stringify(next.subtasks.map((item) => item.id));
    if (orderChanged && current.subtasks.length) {
      const { position } = this.db.prepare('SELECT max(position) AS position FROM subtasks WHERE task_id = ?').get(current.id) as { position: number };
      const offset = Math.max(position + 1, next.subtasks.length);
      if (!Number.isSafeInteger(position + offset)) throw new Error('SUBTASK_POSITION_LIMIT');
      // Move existing positions out of the final range to satisfy the unique index during swaps.
      this.db.prepare('UPDATE subtasks SET position = position + ? WHERE task_id = ?').run(offset, current.id);
    }
    for (const item of current.subtasks) if (!newIds.has(item.id))
      this.db.prepare('DELETE FROM subtasks WHERE id = ? AND task_id = ?').run(item.id, current.id);
    for (const [position, item] of next.subtasks.entries()) {
      const old = oldItems.get(item.id);
      if (!old) this.db.prepare('INSERT INTO subtasks (id, task_id, title, position, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(item.id, current.id, item.title, position, item.createdAt, item.updatedAt, item.completedAt);
      else if (orderChanged || JSON.stringify(old) !== JSON.stringify(item)) {
        const updated = this.db.prepare('UPDATE subtasks SET title = ?, position = ?, updated_at = ?, completed_at = ? WHERE id = ? AND task_id = ?')
          .run(item.title, position, item.updatedAt, item.completedAt, item.id, current.id);
        if (updated.changes !== 1) throw new Error('Subtask disappeared during transaction.');
      }
    }
    if (next.recurrence) this.db.prepare(`INSERT INTO task_recurrences (task_id, state_json, undo_json) VALUES (?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET state_json = excluded.state_json, undo_json = excluded.undo_json`)
      .run(current.id, JSON.stringify(next.recurrence), transition.value.undo ? JSON.stringify(transition.value.undo) : null);
    else this.db.prepare('DELETE FROM task_recurrences WHERE task_id = ?').run(current.id);
    return { result: this.find(current.id), reason };
  }

  setRecurrence(input: unknown): Result<Task> {
    const parsed = validate(setTaskRecurrenceSchema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite) => {
      const found = this.find(parsed.value.id, parsed.value.expectedRevision); if (!found.ok) return { result: found };
      const next = changeRecurrence(found.value, parsed.value.rule, this.timeZone()); if (!next.ok) return { result: next };
      return this.saveChecklist(found.value, next.value, this.now(), markWrite, 'recurrence');
    });
  }

  undoRecurrenceCompletion(input: unknown): Result<Task> {
    const parsed = validate(undoRecurrenceCompletionSchema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite) => {
      const found = this.find(parsed.value.id, parsed.value.expectedRevision); if (!found.ok) return { result: found };
      const row = this.db.prepare('SELECT undo_json FROM task_recurrences WHERE task_id = ?').get(found.value.id) as { undo_json: string | null } | undefined;
      if (!row?.undo_json) return { result: recurrenceError(found.value.id, 'RECURRENCE_UNDO_UNAVAILABLE') };
      const previous = taskSchema.parse(JSON.parse(row.undo_json));
      if (previous.id !== found.value.id || previous.revision + 1 !== found.value.revision)
        return { result: recurrenceError(found.value.id, 'RECURRENCE_UNDO_UNAVAILABLE') };
      for (const item of previous.subtasks) {
        const owner = this.db.prepare('SELECT task_id FROM subtasks WHERE id = ?').get(item.id) as { task_id: string } | undefined;
        if (owner && owner.task_id !== found.value.id) return { result: recurrenceError(found.value.id, 'RECURRENCE_UNDO_UNAVAILABLE') };
      }
      return this.saveChecklist(found.value, { ...previous, revision: found.value.revision }, this.now(), markWrite, 'recurrence');
    });
  }

  private mutateSubtask<I extends { id: string; expectedRevision: number }>(schema: z.ZodType<I>, input: unknown,
    actionFor: (value: I) => SubtaskAction): Result<Task> {
    const parsed = validate(schema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite) => {
      const found = this.find(parsed.value.id, parsed.value.expectedRevision); if (!found.ok) return { result: found };
      const action = actionFor(parsed.value);
      if (action.kind === 'create' && this.db.prepare('SELECT 1 FROM subtasks WHERE id = ?').get(action.subtaskId))
        return { result: subtaskError('SUBTASK_ALREADY_EXISTS', found.value.id, action.subtaskId) };
      const timestamp = this.now();
      const changed = changeSubtasks(found.value, action, timestamp); if (!changed.ok) return { result: changed };
      return this.saveChecklist(found.value, changed.value, timestamp, markWrite, 'subtasks');
    });
  }

  createSubtask(input: unknown): Result<Task> {
    return this.mutateSubtask(createSubtaskSchema, input, (value) => ({ kind: 'create', subtaskId: value.subtaskId, title: value.title }));
  }
  updateSubtask(input: unknown): Result<Task> {
    return this.mutateSubtask(updateSubtaskSchema, input, (value) => ({ kind: 'update', subtaskId: value.subtaskId, title: value.title }));
  }
  setSubtaskCompleted(input: unknown): Result<Task> {
    return this.mutateSubtask(setSubtaskCompletedSchema, input, (value) => ({ kind: 'complete', subtaskId: value.subtaskId, completed: value.completed }));
  }
  deleteSubtask(input: unknown): Result<Task> {
    return this.mutateSubtask(deleteSubtaskSchema, input, (value) => ({ kind: 'delete', subtaskId: value.subtaskId }));
  }
  reorderSubtasks(input: unknown): Result<Task> {
    return this.mutateSubtask(reorderSubtasksSchema, input, (value) => ({ kind: 'reorder', subtaskIds: value.subtaskIds }));
  }

  private findProject(id: string, expectedRevision?: number): Result<Project> {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
    if (!row) return reject({ code: 'PROJECT_NOT_FOUND', projectId: id, writeOutcome: 'not_committed', message: '项目不存在。' });
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return reject({ code: 'PROJECT_CONFLICT', projectId: id,
      expectedRevision, currentRevision: row.revision, writeOutcome: 'not_committed', message: '项目已发生变化，请重新读取。' });
    return success(fromProjectRow(row));
  }

  private findList(id: string, expectedRevision?: number): Result<TaskList> {
    const row = this.db.prepare('SELECT * FROM task_lists WHERE id = ?').get(id) as TaskListRow | undefined;
    if (!row) return reject({ code: 'LIST_NOT_FOUND', listId: id, writeOutcome: 'not_committed', message: '清单不存在。' });
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return reject({ code: 'LIST_CONFLICT', listId: id,
      expectedRevision, currentRevision: row.revision, writeOutcome: 'not_committed', message: '清单或其成员已发生变化，请重新读取。' });
    return success(fromListRow(row));
  }

  private resolveLists(ids: readonly string[]): Result<TaskList[]> {
    const lists: TaskList[] = [];
    for (const id of [...ids].sort()) { const found = this.findList(id); if (!found.ok) return found; lists.push(found.value); }
    return success(lists);
  }

  private touchLists(lists: readonly TaskList[], timestamp: string, events: ChangeEvent[]): void {
    for (const list of lists) requireNextRevision(list.revision);
    for (const list of lists) {
      const saved = this.db.prepare('UPDATE task_lists SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
        .run(timestamp, list.id, list.revision);
      if (saved.changes !== 1) throw new Error('List revision guard failed.');
      events.push({ type: 'task-list.changed', listId: list.id, revision: list.revision + 1, reason: 'membership' });
    }
  }

  private saveOrganization(current: Task, next: { projectId: string | null; listIds: string[] },
    markWrite: () => void, events: ChangeEvent[]): { result: Result<Task>; reason?: 'organized' } {
    if (current.projectId === next.projectId && JSON.stringify(current.listIds) === JSON.stringify(next.listIds)) return { result: success(current) };
    requireNextRevision(current.revision);
    const removed = current.listIds.filter((id) => !next.listIds.includes(id));
    const added = next.listIds.filter((id) => !current.listIds.includes(id));
    const changedLists = this.resolveLists([...removed, ...added]);
    if (!changedLists.ok) return { result: changedLists };
    const timestamp = this.now();
    markWrite();
    if (current.projectId !== next.projectId) this.milestones.unlinkTask(current.id, timestamp, events);
    // Remove old project memberships before changing project; the DB guards the invariant too.
    for (const listId of removed) this.db.prepare('DELETE FROM task_list_items WHERE task_id = ? AND list_id = ?').run(current.id, listId);
    const saved = this.db.prepare('UPDATE tasks SET project_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
      .run(next.projectId, timestamp, current.id, current.revision);
    if (saved.changes !== 1) throw new Error('Task revision guard failed.');
    for (const listId of added) this.db.prepare('INSERT INTO task_list_items (task_id, list_id) VALUES (?, ?)').run(current.id, listId);
    this.touchLists(changedLists.value, timestamp, events);
    return { result: this.find(current.id), reason: 'organized' };
  }

  setProject(input: unknown): Result<Task> {
    const parsed = validate(setTaskProjectSchema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite, events) => {
      const { id, expectedRevision, projectId } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return { result: found };
      if (projectId !== null) { const project = this.findProject(projectId); if (!project.ok) return { result: project }; }
      const lists = this.resolveLists(found.value.listIds); if (!lists.ok) return { result: lists };
      return this.saveOrganization(found.value, changeTaskProject(found.value, projectId, lists.value), markWrite, events);
    });
  }

  setListMembership(input: unknown): Result<Task> {
    const parsed = validate(setTaskListMembershipSchema, input); if (!parsed.ok) return parsed;
    return this.mutate((markWrite, events) => {
      const { id, expectedRevision, listId, member } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return { result: found };
      const target = this.findList(listId); if (!target.ok) return { result: target };
      const lists = this.resolveLists(found.value.listIds); if (!lists.ok) return { result: lists };
      return this.saveOrganization(found.value, changeTaskMembership(found.value, target.value, member, lists.value), markWrite, events);
    });
  }

  createProject(input: unknown): Result<Project> {
    const parsed = validate(createProjectSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const value = parsed.value;
      if (this.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(value.id)) return reject({ code: 'PROJECT_ALREADY_EXISTS',
        projectId: value.id, writeOutcome: 'not_committed', message: '项目 ID 已存在，请读取现有项目。' });
      const timestamp = this.now(); markWrite();
      this.db.prepare('INSERT INTO projects (id, name, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(value.id, value.name, value.category, timestamp, timestamp);
      events.push({ type: 'project.changed', projectId: value.id, revision: 1, reason: 'created' });
      return this.findProject(value.id);
    });
  }

  getProject(input: unknown): Result<Project> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => this.findProject(parsed.value.id));
  }

  listProjects(input: unknown = {}): Result<ProjectPage> {
    const parsed = validate(listProjectsSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => {
      const { status, category, cursor, limit } = parsed.value;
      const conditions: string[] = [];
      if (status !== 'all') conditions.push(status === 'active' ? 'archived_at IS NULL' : 'archived_at IS NOT NULL');
      if (category !== null) conditions.push('category = @category');
      if (cursor) conditions.push('(created_at, id) < (@cursorTime, @cursorId)');
      const rows = this.db.prepare('SELECT * FROM projects ' + (conditions.length ? 'WHERE ' + conditions.join(' AND ') : '')
        + ' ORDER BY created_at DESC, id DESC LIMIT @limit').all({ category, cursorTime: cursor?.createdAt ?? null,
          cursorId: cursor?.id ?? null, limit: limit + 1 }) as ProjectRow[];
      const items = rows.slice(0, limit).map(fromProjectRow); const last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last ? { status, category, createdAt: last.createdAt, id: last.id } : null });
    });
  }

  updateProject(input: unknown): Result<Project> {
    const parsed = validate(updateProjectSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, expectedRevision, changes } = parsed.value;
      const found = this.findProject(id, expectedRevision); if (!found.ok) return found;
      const name = changes.name ?? found.value.name; const category = changes.category ?? found.value.category;
      if (name === found.value.name && category === found.value.category) return found;
      requireNextRevision(found.value.revision); markWrite();
      const saved = this.db.prepare('UPDATE projects SET name = ?, category = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(name, category, this.now(), id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Project revision guard failed.');
      events.push({ type: 'project.changed', projectId: id, revision: expectedRevision + 1, reason: 'updated' });
      return this.findProject(id);
    });
  }

  setProjectArchived(input: unknown): Result<Project> {
    const parsed = validate(setProjectArchivedSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, expectedRevision, archived } = parsed.value;
      const found = this.findProject(id, expectedRevision); if (!found.ok) return found;
      if ((found.value.status === 'archived') === archived) return found;
      requireNextRevision(found.value.revision); const timestamp = this.now(); markWrite();
      const saved = this.db.prepare('UPDATE projects SET archived_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(archived ? timestamp : null, timestamp, id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Project revision guard failed.');
      events.push({ type: 'project.changed', projectId: id, revision: expectedRevision + 1, reason: archived ? 'archived' : 'restored' });
      return this.findProject(id);
    });
  }

  /** PROJECT-R31: the stored path only; main checks whether it still exists. */
  readProjectDirectory(input: unknown): Result<StoredProjectDirectory> {
    const parsed = validate(projectDirectoryCoreInputSchemas['projects.readDirectory'], input); if (!parsed.ok) return parsed;
    return this.read(() => {
      const row = this.db.prepare('SELECT id, directory FROM projects WHERE id = ?').get(parsed.value.id) as { id: string; directory: string | null } | undefined;
      return row ? success({ projectId: row.id, directory: row.directory })
        : reject({ code: 'PROJECT_NOT_FOUND', projectId: parsed.value.id, writeOutcome: 'not_committed', message: '项目不存在。' });
    });
  }

  storeProjectDirectory(input: unknown): Result<Project> {
    const parsed = validate(projectDirectoryCoreInputSchemas['projects.storeDirectory'], input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, expectedRevision, directory } = parsed.value;
      const found = this.findProject(id, expectedRevision); if (!found.ok) return found;
      const row = this.db.prepare('SELECT directory FROM projects WHERE id = ?').get(id) as { directory: string | null };
      if (row.directory === directory) return found;
      requireNextRevision(found.value.revision); markWrite();
      const saved = this.db.prepare('UPDATE projects SET directory = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(directory, this.now(), id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Project revision guard failed.');
      events.push({ type: 'project.changed', projectId: id, revision: expectedRevision + 1, reason: 'updated' });
      return this.findProject(id);
    });
  }

  /** PROJECT-R41: the list is stored whole, in display order. */
  readProjectLinks(input: unknown): Result<ProjectLinks> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => {
      const row = this.db.prepare('SELECT id, links_json FROM projects WHERE id = ?').get(parsed.value.id) as { id: string; links_json: string } | undefined;
      return row ? success({ projectId: row.id, items: projectLinkItemsSchema.parse(JSON.parse(row.links_json)) })
        : reject({ code: 'PROJECT_NOT_FOUND', projectId: parsed.value.id, writeOutcome: 'not_committed', message: '项目不存在。' });
    });
  }

  storeProjectLinks(input: unknown): Result<Project> {
    const parsed = validate(setProjectLinksSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, expectedRevision, items } = parsed.value;
      const found = this.findProject(id, expectedRevision); if (!found.ok) return found;
      const json = JSON.stringify(items);
      const row = this.db.prepare('SELECT links_json FROM projects WHERE id = ?').get(id) as { links_json: string };
      if (row.links_json === json) return found;
      requireNextRevision(found.value.revision); markWrite();
      const saved = this.db.prepare('UPDATE projects SET links_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(json, this.now(), id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Project revision guard failed.');
      events.push({ type: 'project.changed', projectId: id, revision: expectedRevision + 1, reason: 'updated' });
      return this.findProject(id);
    });
  }

  getProjectOverview(input: unknown): Result<ProjectOverview> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.milestones.overview(parsed.value.id);
  }

  createList(input: unknown): Result<TaskList> {
    const parsed = validate(createTaskListSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, name, projectId } = parsed.value;
      if (this.db.prepare('SELECT 1 FROM task_lists WHERE id = ?').get(id)) return reject({ code: 'LIST_ALREADY_EXISTS',
        listId: id, writeOutcome: 'not_committed', message: '清单 ID 已存在，请读取现有清单。' });
      if (projectId !== null) { const project = this.findProject(projectId); if (!project.ok) return project; }
      const timestamp = this.now(); markWrite();
      this.db.prepare('INSERT INTO task_lists (id, name, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, name, projectId, timestamp, timestamp);
      events.push({ type: 'task-list.changed', listId: id, revision: 1, reason: 'created' });
      return this.findList(id);
    });
  }

  getList(input: unknown): Result<TaskList> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => this.findList(parsed.value.id));
  }

  listLists(input: unknown = {}): Result<TaskListPage> {
    const parsed = validate(listTaskListsSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => {
      const { projectId, cursor, limit } = parsed.value;
      if (projectId !== null) { const project = this.findProject(projectId); if (!project.ok) return project; }
      const rows = this.db.prepare('SELECT * FROM task_lists WHERE project_id IS @projectId '
        + (cursor ? 'AND (created_at, id) < (@cursorTime, @cursorId) ' : '')
        + 'ORDER BY created_at DESC, id DESC LIMIT @limit').all({ projectId, cursorTime: cursor?.createdAt ?? null,
          cursorId: cursor?.id ?? null, limit: limit + 1 }) as TaskListRow[];
      const items = rows.slice(0, limit).map(fromListRow); const last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last ? { projectId, createdAt: last.createdAt, id: last.id } : null });
    });
  }

  updateList(input: unknown): Result<TaskList> {
    const parsed = validate(updateTaskListSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, name, expectedRevision } = parsed.value;
      const found = this.findList(id, expectedRevision); if (!found.ok) return found;
      if (found.value.name === name) return found;
      requireNextRevision(found.value.revision); markWrite();
      const saved = this.db.prepare('UPDATE task_lists SET name = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(name, this.now(), id, expectedRevision);
      if (saved.changes !== 1) throw new Error('List revision guard failed.');
      events.push({ type: 'task-list.changed', listId: id, revision: expectedRevision + 1, reason: 'renamed' });
      return this.findList(id);
    });
  }

  deleteList(input: unknown): Result<DeletedTaskList> {
    const parsed = validate(deleteTaskListSchema, input); if (!parsed.ok) return parsed;
    return this.transaction((markWrite, events) => {
      const { id, expectedRevision } = parsed.value;
      const found = this.findList(id, expectedRevision); if (!found.ok) return found;
      requireNextRevision(found.value.revision);
      const tasks = this.db.prepare('SELECT t.id, t.revision FROM tasks t JOIN task_list_items i ON i.task_id = t.id '
        + 'WHERE i.list_id = ? ORDER BY t.id').all(id) as { id: string; revision: number }[];
      for (const task of tasks) requireNextRevision(task.revision);
      const timestamp = this.now(); markWrite();
      const changed = this.db.prepare('UPDATE tasks SET revision = revision + 1, updated_at = ? WHERE id IN '
        + '(SELECT task_id FROM task_list_items WHERE list_id = ?)').run(timestamp, id);
      if (changed.changes !== tasks.length) throw new Error('Task membership revision guard failed.');
      const deleted = this.db.prepare('DELETE FROM task_lists WHERE id = ? AND revision = ?').run(id, expectedRevision);
      if (deleted.changes !== 1) throw new Error('List deletion revision guard failed.');
      for (const task of tasks) events.push({ type: 'task.changed', taskId: task.id, revision: task.revision + 1, reason: 'organized' });
      events.push({ type: 'task-list.changed', listId: id, revision: expectedRevision + 1, reason: 'deleted' });
      return success({ id, affectedTaskCount: tasks.length });
    });
  }

  close(): void { if (!this.closed) { this.closed = true; this.db.close(); } }
}
