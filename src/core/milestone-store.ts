import { entityLookupSchema } from '../contracts/organization';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { createMilestoneSchema, deleteMilestoneSchema, listMilestonesSchema, milestoneSchema,
  projectOverviewSchema, setMilestoneAchievedSchema, setMilestoneTasksSchema, updateMilestoneSchema } from '../contracts/milestones';
import type { DeletedMilestone, Milestone, MilestonePage, ProjectOverview } from '../contracts/milestones';
import type { CoreChangeEvent, ResourcePorts } from './project-resource-ports';

interface MilestoneRow {
  id: string; project_id: string; title: string; target_date: string | null; achieved_at: string | null;
  revision: number; created_at: string; updated_at: string;
}
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
function requireNextRevision(revision: number): void {
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
}

export class MilestoneStore {
  constructor(private readonly ports: ResourcePorts) {}

  private rows(rows: MilestoneRow[]): Milestone[] {
    if (!rows.length) return [];
    const memberships = this.ports.db.prepare('SELECT milestone_id, task_id FROM milestone_tasks WHERE milestone_id IN ('
      + rows.map(() => '?').join(',') + ') ORDER BY milestone_id, task_id').all(...rows.map((row) => row.id)) as {
        milestone_id: string; task_id: string;
      }[];
    const groups = new Map<string, string[]>();
    for (const item of memberships) {
      const ids = groups.get(item.milestone_id) ?? []; ids.push(item.task_id); groups.set(item.milestone_id, ids);
    }
    return rows.map((row) => milestoneSchema.parse({ id: row.id, projectId: row.project_id, title: row.title,
      targetDate: row.target_date, taskIds: groups.get(row.id) ?? [], revision: row.revision,
      createdAt: row.created_at, updatedAt: row.updated_at,
      ...(row.achieved_at === null ? { status: 'open', achievedAt: null } : { status: 'achieved', achievedAt: row.achieved_at }) }));
  }

  private find(id: string, expectedRevision?: number): Result<Milestone> {
    const row = this.ports.db.prepare('SELECT * FROM milestones WHERE id = ?').get(id) as MilestoneRow | undefined;
    if (!row) return reject({ code: 'MILESTONE_NOT_FOUND', milestoneId: id, writeOutcome: 'not_committed', message: '里程碑不存在。' });
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return reject({ code: 'MILESTONE_CONFLICT',
      milestoneId: id, expectedRevision, currentRevision: row.revision, writeOutcome: 'not_committed',
      message: '里程碑或其关联任务已发生变化，请重新读取。' });
    return success(this.rows([row])[0]!);
  }

  private resolveTasks(projectId: string, taskIds: readonly string[]): Result<string[]> {
    const sorted = [...taskIds].sort();
    for (const id of sorted) {
      const found = this.ports.findTask(id); if (!found.ok) return found;
      if (found.value.projectId !== projectId) return reject({ code: 'VALIDATION_ERROR', writeOutcome: 'not_committed',
        message: '请检查输入内容。', issues: [{ field: 'taskIds', message: '里程碑只能关联同项目的父任务。' }] });
    }
    return success(sorted);
  }

  create(input: unknown): Result<Milestone> {
    const parsed = validate(createMilestoneSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const { id, projectId, title, targetDate, taskIds } = parsed.value;
      if (this.ports.db.prepare('SELECT 1 FROM milestones WHERE id = ?').get(id)) return reject({
        code: 'MILESTONE_ALREADY_EXISTS', milestoneId: id, writeOutcome: 'not_committed', message: '里程碑 ID 已存在，请读取现有里程碑。' });
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const tasks = this.resolveTasks(projectId, taskIds); if (!tasks.ok) return tasks;
      const timestamp = this.ports.now(); markWrite();
      this.ports.db.prepare('INSERT INTO milestones (id, project_id, title, target_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, projectId, title, targetDate, timestamp, timestamp);
      const insert = this.ports.db.prepare('INSERT INTO milestone_tasks (milestone_id, task_id) VALUES (?, ?)');
      for (const taskId of tasks.value) insert.run(id, taskId);
      events.push({ type: 'milestone.changed', milestoneId: id, projectId, revision: 1, reason: 'created' });
      return this.find(id);
    });
  }

  get(input: unknown): Result<Milestone> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value.id));
  }

  list(input: unknown): Result<MilestonePage> {
    const parsed = validate(listMilestonesSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      const { projectId, status, taskId, cursor, limit } = parsed.value;
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const conditions = ['m.project_id = @projectId'];
      if (status !== 'all') conditions.push(status === 'open' ? 'm.achieved_at IS NULL' : 'm.achieved_at IS NOT NULL');
      if (taskId !== null) conditions.push('EXISTS (SELECT 1 FROM milestone_tasks mt WHERE mt.milestone_id = m.id AND mt.task_id = @taskId)');
      if (cursor) conditions.push('(m.created_at, m.id) < (@cursorTime, @cursorId)');
      const rows = this.ports.db.prepare('SELECT m.* FROM milestones m WHERE ' + conditions.join(' AND ')
        + ' ORDER BY m.created_at DESC, m.id DESC LIMIT @limit').all({ projectId, taskId,
          cursorTime: cursor?.createdAt ?? null, cursorId: cursor?.id ?? null, limit: limit + 1 }) as MilestoneRow[];
      const items = this.rows(rows.slice(0, limit)); const last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last
        ? { projectId, status, taskId, createdAt: last.createdAt, id: last.id } : null });
    });
  }

  update(input: unknown): Result<Milestone> {
    const parsed = validate(updateMilestoneSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const { id, expectedRevision, changes } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      const title = changes.title ?? found.value.title;
      const targetDate = changes.targetDate === undefined ? found.value.targetDate : changes.targetDate;
      if (title === found.value.title && targetDate === found.value.targetDate) return found;
      requireNextRevision(found.value.revision); const timestamp = this.ports.now(); markWrite();
      const saved = this.ports.db.prepare('UPDATE milestones SET title = ?, target_date = ?, updated_at = ?, revision = revision + 1 '
        + 'WHERE id = ? AND revision = ?').run(title, targetDate, timestamp, id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Milestone revision guard failed.');
      events.push({ type: 'milestone.changed', milestoneId: id, projectId: found.value.projectId, revision: expectedRevision + 1, reason: 'updated' });
      return this.find(id);
    });
  }

  setTasks(input: unknown): Result<Milestone> {
    const parsed = validate(setMilestoneTasksSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const { id, expectedRevision, taskIds } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      const tasks = this.resolveTasks(found.value.projectId, taskIds); if (!tasks.ok) return tasks;
      if (JSON.stringify(tasks.value) === JSON.stringify(found.value.taskIds)) return found;
      requireNextRevision(found.value.revision); const timestamp = this.ports.now(); markWrite();
      this.ports.db.prepare('DELETE FROM milestone_tasks WHERE milestone_id = ?').run(id);
      const insert = this.ports.db.prepare('INSERT INTO milestone_tasks (milestone_id, task_id) VALUES (?, ?)');
      for (const taskId of tasks.value) insert.run(id, taskId);
      const saved = this.ports.db.prepare('UPDATE milestones SET updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(timestamp, id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Milestone revision guard failed.');
      events.push({ type: 'milestone.changed', milestoneId: id, projectId: found.value.projectId, revision: expectedRevision + 1, reason: 'membership' });
      return this.find(id);
    });
  }

  setAchieved(input: unknown): Result<Milestone> {
    const parsed = validate(setMilestoneAchievedSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const { id, expectedRevision, achieved } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      if ((found.value.status === 'achieved') === achieved) return found;
      requireNextRevision(found.value.revision); const timestamp = this.ports.now(); markWrite();
      const saved = this.ports.db.prepare('UPDATE milestones SET achieved_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(achieved ? timestamp : null, timestamp, id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Milestone revision guard failed.');
      events.push({ type: 'milestone.changed', milestoneId: id, projectId: found.value.projectId,
        revision: expectedRevision + 1, reason: achieved ? 'achieved' : 'reopened' });
      return this.find(id);
    });
  }

  delete(input: unknown): Result<DeletedMilestone> {
    const parsed = validate(deleteMilestoneSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite, events) => {
      const { id, expectedRevision } = parsed.value;
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      requireNextRevision(found.value.revision); markWrite();
      const deleted = this.ports.db.prepare('DELETE FROM milestones WHERE id = ? AND revision = ?').run(id, expectedRevision);
      if (deleted.changes !== 1) throw new Error('Milestone deletion revision guard failed.');
      events.push({ type: 'milestone.changed', milestoneId: id, projectId: found.value.projectId, revision: expectedRevision + 1, reason: 'deleted' });
      return success({ id, projectId: found.value.projectId });
    });
  }

  /** Called inside the task move transaction, after markWrite and before changing project_id. */
  unlinkTask(taskId: string, timestamp: string, events: CoreChangeEvent[]): void {
    const affected = this.ports.db.prepare('SELECT m.id, m.project_id, m.revision FROM milestones m '
      + 'JOIN milestone_tasks mt ON mt.milestone_id = m.id WHERE mt.task_id = ? ORDER BY m.id').all(taskId) as {
        id: string; project_id: string; revision: number;
      }[];
    for (const milestone of affected) requireNextRevision(milestone.revision);
    this.ports.db.prepare('DELETE FROM milestone_tasks WHERE task_id = ?').run(taskId);
    const update = this.ports.db.prepare('UPDATE milestones SET updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
    for (const milestone of affected) {
      const saved = update.run(timestamp, milestone.id, milestone.revision);
      if (saved.changes !== 1) throw new Error('Milestone membership revision guard failed.');
      events.push({ type: 'milestone.changed', milestoneId: milestone.id, projectId: milestone.project_id,
        revision: milestone.revision + 1, reason: 'membership' });
    }
  }

  overview(projectId: string): Result<ProjectOverview> {
    return this.ports.read(() => {
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const tasks = this.ports.db.prepare('SELECT count(*) AS total, count(completed_at) AS completed FROM tasks WHERE project_id = ?')
        .get(projectId) as { total: number; completed: number };
      const milestones = this.ports.db.prepare('SELECT count(*) AS total, count(achieved_at) AS achieved FROM milestones WHERE project_id = ?')
        .get(projectId) as { total: number; achieved: number };
      return success(projectOverviewSchema.parse({ projectId, tasks: { ...tasks, open: tasks.total - tasks.completed },
        milestones: { ...milestones, open: milestones.total - milestones.achieved } }));
    });
  }
}
