import { serviceTunnelSchema, tunnelLaunch } from '../contracts/service-tunnel';
import { z } from 'zod';
import { success, taskIdSchema, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { deleteServiceSchema, listServicesSchema, reorderServicesSchema, serviceBackgroundRules, serviceDefinitionSchema, serviceRefSchema } from '../contracts/services';
import type { ServiceAction, ServiceDefinition } from '../contracts/services';
import { createServiceCoreSchema, prepareServiceRunSchema, serviceRunRecordSchema, updateServiceCoreSchema } from '../contracts/services-wire';
import type { ServiceRunPlan, ServiceRunRecord } from '../contracts/services-wire';
import type { ResourcePorts } from './project-resource-ports';

interface ServiceRow {
  tunnel_json: string | null; id: string; project_id: string | null; linked_project_id: string | null; name: string; start_command: string; stop_command: string | null;
  directory: string; ports_json: string; position: number; revision: number;
  auto_start: number; kind: string; status_command: string | null; env_json: string;
}
interface ActionRow { id: string; service_id: string; name: string; command: string }
interface RunRow {
  run_id: string; service_id: string; action_id: string | null; session_id: string; pid: number; pgid: number;
  start_marker: string; stop_command: string | null; started_at: string;
}
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const rejected = { writeOutcome: 'not_committed' as const };
const notFound = <T>(serviceId: string): Result<T> => reject({ ...rejected, code: 'SERVICE_NOT_FOUND', serviceId, message: '服务不存在。' });
const busy = <T>(serviceId: string, reason: 'running' | 'action_running' | 'orphaned', message: string): Result<T> =>
  reject({ ...rejected, code: 'SERVICE_BUSY', serviceId, reason, message });
const invalid = <T>(field: string, message: string): Result<T> =>
  reject({ ...rejected, code: 'VALIDATION_ERROR', message: '请检查输入内容。', issues: [{ field, message }] });
function requireNextRevision(revision: number): void {
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
}
const runRefSchema = z.strictObject({ runId: taskIdSchema });

/** Definitions and spawned-process identities. Process control stays in the main process (ARCH-002). */
export class ServiceStore {
  constructor(private readonly ports: ResourcePorts) {}

  private definitions(rows: ServiceRow[]): ServiceDefinition[] {
    if (!rows.length) return [];
    const actions = this.ports.db.prepare('SELECT id, service_id, name, command FROM service_actions WHERE service_id IN ('
      + rows.map(() => '?').join(',') + ') ORDER BY service_id, position, id').all(...rows.map(row => row.id)) as ActionRow[];
    const groups = new Map<string, ServiceAction[]>();
    for (const action of actions) {
      const list = groups.get(action.service_id) ?? []; list.push({ id: action.id, name: action.name, command: action.command });
      groups.set(action.service_id, list);
    }
    return rows.map(row => {
      const tunnel = row.tunnel_json ? serviceTunnelSchema.parse(JSON.parse(row.tunnel_json)) : undefined;
      return serviceDefinitionSchema.parse({ id: row.id, projectId: row.project_id, ...(row.linked_project_id ? {linkedProjectId: row.linked_project_id} : {}), ...(tunnel ? {tunnel} : {}),
        name: row.name, kind: row.kind, autoStart: Boolean(row.auto_start),
        startCommand: tunnel ? tunnelLaunch(tunnel).startCommand : row.start_command,
        stopCommand: row.stop_command, statusCommand: row.status_command, directory: row.directory,
        ports: JSON.parse(row.ports_json), environment: JSON.parse(row.env_json), actions: groups.get(row.id) ?? [],
        position: row.position, revision: row.revision });
    });
  }

  private find(id: string, expectedRevision?: number): Result<ServiceDefinition> {
    const row = this.ports.db.prepare('SELECT * FROM services WHERE id = ?').get(id) as ServiceRow | undefined;
    if (!row) return notFound(id);
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return reject({ ...rejected, code: 'SERVICE_CONFLICT',
      serviceId: id, expectedRevision, currentRevision: row.revision, message: '服务配置已发生变化，请重新读取。' });
    return success(this.definitions([row])[0]!);
  }

  private projectRows(projectId: string | null): ServiceRow[] {
    return this.ports.db.prepare('SELECT * FROM services WHERE project_id IS ? ORDER BY position, id').all(projectId) as ServiceRow[];
  }

  private runs(serviceId: string): RunRow[] {
    return this.ports.db.prepare('SELECT * FROM service_runs WHERE service_id = ?').all(serviceId) as RunRow[];
  }

  /** Action IDs are global; a reused ID must already belong to this service. */
  private checkActionOwnership(serviceId: string, actions: readonly ServiceAction[]): Result<null> {
    const owner = this.ports.db.prepare('SELECT service_id FROM service_actions WHERE id = ?');
    for (const action of actions) {
      const row = owner.get(action.id) as { service_id: string } | undefined;
      if (row && row.service_id !== serviceId) return invalid('actions', '操作 ID 已属于其他服务。');
    }
    return success(null);
  }

  private writeActions(serviceId: string, actions: readonly ServiceAction[]): void {
    const db = this.ports.db, keep = new Set(actions.map(action => action.id));
    for (const { id } of db.prepare('SELECT id FROM service_actions WHERE service_id = ?').all(serviceId) as { id: string }[])
      if (!keep.has(id)) db.prepare('DELETE FROM service_actions WHERE id = ?').run(id);
    const upsert = db.prepare(`INSERT INTO service_actions (id, service_id, name, command, position) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command, position = excluded.position`);
    actions.forEach((action, position) => upsert.run(action.id, serviceId, action.name, action.command, position));
  }

  list(input: unknown): Result<ServiceDefinition[]> {
    const parsed = validate(listServicesSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      if (parsed.value.projectId) { const project = this.ports.findProject(parsed.value.projectId); if (!project.ok) return project; }
      return success(this.definitions(this.projectRows(parsed.value.projectId)));
    });
  }

  listAutoStart(): Result<ServiceDefinition[]> {
    return this.ports.read(() => {
      const rows = this.ports.db.prepare(`SELECT s.* FROM services s LEFT JOIN projects p ON p.id = coalesce(s.project_id, s.linked_project_id)
        WHERE s.auto_start = 1 AND p.archived_at IS NULL ORDER BY s.project_id, s.position, s.id`).all() as ServiceRow[];
      return success(this.definitions(rows));
    });
  }

  get(input: unknown): Result<ServiceDefinition> {
    const parsed = validate(serviceRefSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value.serviceId));
  }

  create(input: unknown): Result<ServiceDefinition> {
    const parsed = validate(createServiceCoreSchema, input); if (!parsed.ok) return parsed;
    const value = parsed.value.tunnel ? { ...parsed.value, ...tunnelLaunch(parsed.value.tunnel) } : parsed.value;
    return this.ports.transaction((markWrite, events) => {
      if (this.ports.db.prepare('SELECT 1 FROM services WHERE id = ?').get(value.id)) return reject({ ...rejected,
        code: 'SERVICE_ALREADY_EXISTS', serviceId: value.id, message: '服务 ID 已存在，请读取现有服务。' });
      if (value.projectId && value.linkedProjectId) return invalid('linkedProjectId', '只有独立后台服务可以关联项目。');
      const owner = value.projectId ?? value.linkedProjectId;
      if (owner) { const project = this.ports.findProject(owner); if (!project.ok) return project; }
      const owned = this.checkActionOwnership(value.id, value.actions); if (!owned.ok) return owned;
      const { next } = this.ports.db.prepare('SELECT coalesce(max(position) + 1, 0) AS next FROM services WHERE project_id IS ?')
        .get(value.projectId) as { next: number };
      markWrite();
      this.ports.db.prepare(`INSERT INTO services (id, project_id, name, kind, start_command, stop_command, status_command, directory,
        ports_json, env_json, auto_start, position, linked_project_id, tunnel_json, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(value.id, value.projectId, value.name,
        value.kind, value.startCommand, value.stopCommand, value.statusCommand, value.directory, JSON.stringify(value.ports),
        JSON.stringify(value.environment), Number(value.autoStart), next, value.linkedProjectId ?? null, value.tunnel ? JSON.stringify(value.tunnel) : null);
      this.writeActions(value.id, value.actions);
      events.push({ type: 'services.changed', projectId: value.projectId, serviceId: value.id, reason: 'created' });
      return this.find(value.id);
    });
  }

  update(input: unknown): Result<ServiceDefinition> {
    const parsed = validate(updateServiceCoreSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision, changes } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      const current = found.value;
      const linkedProjectId = changes.linkedProjectId === undefined ? current.linkedProjectId ?? null : changes.linkedProjectId;
      if (linkedProjectId && current.projectId) return invalid('linkedProjectId', '只有独立后台服务可以关联项目。');
      if (linkedProjectId) { const project = this.ports.findProject(linkedProjectId); if (!project.ok) return project; }
      const tunnel = changes.tunnel ?? current.tunnel;
      const next = {
        autoStart: changes.autoStart ?? current.autoStart, name: changes.name ?? current.name, kind: changes.kind ?? current.kind, startCommand: changes.startCommand ?? current.startCommand,
        stopCommand: changes.stopCommand === undefined ? current.stopCommand : changes.stopCommand,
        statusCommand: changes.statusCommand === undefined ? current.statusCommand : changes.statusCommand,
        directory: changes.directory ?? current.directory, ports: changes.ports ?? current.ports,
        environment: changes.environment ?? current.environment, actions: changes.actions ?? current.actions,
        ...(tunnel ? tunnelLaunch(tunnel) : {}),
      };
      const { id: _id, projectId: _project, position: _position, revision: _revision, ...unchanged } = current;
      if (JSON.stringify(tunnel) === JSON.stringify(current.tunnel) && linkedProjectId === (current.linkedProjectId ?? null) && JSON.stringify(next) === JSON.stringify({ autoStart: unchanged.autoStart, name: unchanged.name, kind: unchanged.kind, startCommand: unchanged.startCommand,
        stopCommand: unchanged.stopCommand, statusCommand: unchanged.statusCommand, directory: unchanged.directory, ports: unchanged.ports,
        environment: unchanged.environment, actions: unchanged.actions })) return found;
      // SERVICE-R39 applies to the merged definition, not just the fields that changed.
      const rules = validate(serviceBackgroundRules(z.custom<typeof next>()), next); if (!rules.ok) return rules;
      // A running foreground service cannot switch kind: its process group would lose its owner.
      if (next.kind !== current.kind && this.runs(id).some(run => run.action_id === null))
        return busy(id, 'running', '服务正在运行或有遗留进程，请先停止后再切换类型。');
      const owned = this.checkActionOwnership(id, next.actions); if (!owned.ok) return owned;
      // SERVICE-R20 / A4: definitions may change while running, but an action with a live or orphaned run cannot be removed.
      const kept = new Set(next.actions.map(action => action.id));
      if (this.runs(id).some(run => run.action_id !== null && !kept.has(run.action_id)))
        return busy(id, 'action_running', '自定义操作仍在运行或有遗留进程，请先停止后再删除。');
      requireNextRevision(current.revision); markWrite();
      const saved = this.ports.db.prepare(`UPDATE services SET name = ?, kind = ?, start_command = ?, stop_command = ?, status_command = ?,
        directory = ?, ports_json = ?, env_json = ?, auto_start = ?, linked_project_id = ?, tunnel_json = ?, revision = revision + 1 WHERE id = ? AND revision = ?`).run(next.name, next.kind,
        next.startCommand, next.stopCommand, next.statusCommand, next.directory, JSON.stringify(next.ports), JSON.stringify(next.environment), Number(next.autoStart), linkedProjectId, tunnel ? JSON.stringify(tunnel) : null,
        id, expectedRevision);
      if (saved.changes !== 1) throw new Error('Service revision guard failed.');
      this.writeActions(id, next.actions);
      events.push({ type: 'services.changed', projectId: current.projectId, serviceId: id, reason: 'updated' });
      return this.find(id);
    });
  }

  delete(input: unknown): Result<{ id: string; projectId: string | null }> {
    const parsed = validate(deleteServiceSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      const runs = this.runs(id);
      if (runs.length) return busy(id, runs.some(run => run.action_id === null) ? 'running' : 'action_running',
        '服务或其自定义操作仍在运行或有遗留进程，请先停止后再删除。');
      markWrite();
      this.ports.db.prepare('DELETE FROM service_actions WHERE service_id = ?').run(id);
      this.ports.db.prepare('DELETE FROM services WHERE id = ?').run(id);
      events.push({ type: 'services.changed', projectId: found.value.projectId, serviceId: id, reason: 'deleted' });
      return success({ id, projectId: found.value.projectId });
    });
  }

  reorder(input: unknown): Result<ServiceDefinition[]> {
    const parsed = validate(reorderServicesSchema, input); if (!parsed.ok) return parsed;
    const { projectId, services } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      if (projectId) { const project = this.ports.findProject(projectId); if (!project.ok) return project; }
      const rows = this.projectRows(projectId), byId = new Map(rows.map(row => [row.id, row]));
      if (rows.length !== services.length || services.some(item => byId.get(item.id)?.revision !== item.expectedRevision))
        return reject({ ...rejected, code: 'SERVICE_ORDER_CONFLICT', projectId, message: '服务列表已发生变化，请重新读取后排序。' });
      if (services.every((item, index) => rows[index]!.id === item.id)) return success(this.definitions(rows));
      for (const row of rows) requireNextRevision(row.revision);
      markWrite();
      const move = this.ports.db.prepare('UPDATE services SET position = ?, revision = revision + 1 WHERE id = ?');
      services.forEach((item, position) => move.run(position, item.id));
      events.push({ type: 'services.changed', projectId, serviceId: null, reason: 'reordered' });
      return success(this.definitions(this.projectRows(projectId)));
    });
  }

  /** Snapshot for one spawn. Live runs of this session are tracked by main; persisted runs of earlier sessions are orphans. */
  prepareRun(input: unknown): Result<ServiceRunPlan> {
    const parsed = validate(prepareServiceRunSchema, input); if (!parsed.ok) return parsed;
    const { serviceId, actionId, sessionId } = parsed.value;
    return this.ports.read(() => {
      const found = this.find(serviceId); if (!found.ok) return found;
      const service = found.value;
      const owner = service.projectId ?? service.linkedProjectId;
      const project = owner ? this.ports.findProject(owner) : null; if (project && !project.ok) return project;
      if (project?.value.status === 'archived') return reject({ ...rejected, code: 'SERVICE_PROJECT_ARCHIVED', serviceId,
        message: '项目已归档，不能启动其中的服务。' });
      if (this.runs(serviceId).some(run => run.session_id !== sessionId))
        return busy(serviceId, 'orphaned', '上次运行遗留的进程尚未处理，请先停止或不再管理。');
      if (actionId === null) return success({ serviceId, projectId: service.projectId, actionId, kind: service.kind, command: service.startCommand,
        stopCommand: service.stopCommand, directory: service.directory, environment: service.environment, ...(service.tunnel ? { tunnel: service.tunnel } : {}) });
      const action = service.actions.find(item => item.id === actionId);
      if (!action) return reject({ ...rejected, code: 'SERVICE_ACTION_NOT_FOUND', serviceId, actionId, message: '自定义操作不存在。' });
      return success({ serviceId, projectId: service.projectId, actionId, kind: service.kind, command: action.command, stopCommand: null,
        directory: service.directory, environment: service.environment });
    });
  }

  recordRun(input: unknown): Result<{ runId: string }> {
    const parsed = validate(serviceRunRecordSchema, input); if (!parsed.ok) return parsed;
    const run: ServiceRunRecord = parsed.value;
    return this.ports.transaction((markWrite) => {
      const found = this.find(run.serviceId); if (!found.ok) return found;
      if (run.actionId !== null && !found.value.actions.some(action => action.id === run.actionId))
        return reject({ ...rejected, code: 'SERVICE_ACTION_NOT_FOUND', serviceId: run.serviceId, actionId: run.actionId, message: '自定义操作不存在。' });
      markWrite();
      this.ports.db.prepare(`INSERT INTO service_runs (run_id, service_id, action_id, session_id, pid, pgid, start_marker, stop_command, started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id) DO NOTHING`).run(run.runId, run.serviceId, run.actionId, run.sessionId,
        run.pid, run.pgid, run.startMarker, run.stopCommand, run.startedAt);
      return success({ runId: run.runId });
    });
  }

  /** Idempotent: deleting a record that is already gone succeeds. */
  deleteRun(input: unknown): Result<{ runId: string }> {
    const parsed = validate(runRefSchema, input); if (!parsed.ok) return parsed;
    return this.ports.transaction((markWrite) => {
      markWrite();
      this.ports.db.prepare('DELETE FROM service_runs WHERE run_id = ?').run(parsed.value.runId);
      return success(parsed.value);
    });
  }

  listRuns(input: unknown): Result<ServiceRunRecord[]> {
    const parsed = validate(z.strictObject({}), input); if (!parsed.ok) return parsed;
    return this.ports.read(() => success((this.ports.db.prepare('SELECT * FROM service_runs ORDER BY started_at, run_id').all() as RunRow[])
      .map(row => serviceRunRecordSchema.parse({ runId: row.run_id, serviceId: row.service_id, actionId: row.action_id,
        sessionId: row.session_id, pid: row.pid, pgid: row.pgid, startMarker: row.start_marker, stopCommand: row.stop_command,
        startedAt: row.started_at }))));
  }
}
