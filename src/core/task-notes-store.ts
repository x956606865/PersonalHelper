import type Database from 'better-sqlite3';
import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { attachmentLookupSchema, attachmentSchema, getTaskNoteSchema, NOTE_MAX_ATTACHMENTS, saveTaskNoteSchema, taskNoteSchema } from '../contracts/task-notes';
import type { Attachment, TaskNote } from '../contracts/task-notes';
import type { Task, TaskChangedEvent } from '../contracts/tasks';

type FileErrorCode = 'FILE_UNAVAILABLE' | 'FILE_CHANGED' | 'FILE_TOO_LARGE' | 'FILE_OPERATION_FAILED'
  | 'SELECTION_EXPIRED' | 'ATTACHMENT_PREVIEW_UNAVAILABLE';
export const fileFailure = <T = never>(code: FileErrorCode, message: string): Result<T> =>
  ({ ok: false, error: { code, message, writeOutcome: 'not_committed' } });
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
export interface AssetRow {
  id: string; original_name: string; byte_length: number; media_type: Attachment['mediaType']; sha256: string;
  created_at: string; state: 'staging' | 'ready' | 'deleting';
}
export const fromAsset = (row: AssetRow): Attachment => attachmentSchema.parse({ id: row.id, originalName: row.original_name,
  byteLength: row.byte_length, mediaType: row.media_type, sha256: row.sha256, createdAt: row.created_at });
export type CleanupRecovery = 'startup' | { attachmentId: string };
type Transaction = <T>(work: (markWrite: () => void, events: TaskChangedEvent[]) => Result<T>) => Result<T>;

export class TaskNotesStore {
  constructor(private readonly db: Database.Database, private readonly findTask: (id: string, revision?: number) => Result<Task>,
    private readonly transaction: Transaction, private readonly read: <T>(work: () => Result<T>) => Result<T>,
    private readonly now: () => string) {}

  private find(taskId: string, revision?: number): Result<TaskNote> {
    const task = this.findTask(taskId, revision); if (!task.ok) return task;
    const body = this.db.prepare('SELECT markdown FROM task_notes WHERE task_id = ?').get(taskId) as { markdown: string } | undefined;
    const assets = this.db.prepare(`SELECT a.* FROM assets a JOIN task_attachments t ON t.asset_id = a.id
      WHERE t.task_id = ? AND a.state = 'ready' ORDER BY a.created_at, a.id`).all(taskId) as AssetRow[];
    return success(taskNoteSchema.parse({ taskId, revision: task.value.revision, markdown: body?.markdown ?? '', attachments: assets.map(fromAsset) }));
  }
  get(input: unknown): Result<TaskNote> {
    const parsed = validate(getTaskNoteSchema, input); if (!parsed.ok) return parsed;
    return this.read(() => this.find(parsed.value.taskId));
  }
  private touch(taskId: string, revision: number, events: TaskChangedEvent[]): void {
    if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
    const result = this.db.prepare('UPDATE tasks SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?')
      .run(this.now(), taskId, revision);
    if (result.changes !== 1) throw new Error('Task note revision guard failed.');
    events.push({ type: 'task.changed', taskId, revision: revision + 1, reason: 'notes' });
  }
  save(input: unknown): Result<TaskNote> {
    const parsed = validate(saveTaskNoteSchema, input); if (!parsed.ok) return parsed;
    const { taskId, expectedRevision, markdown, removeAttachmentIds } = parsed.value;
    return this.transaction((markWrite, events) => {
      const current = this.find(taskId, expectedRevision); if (!current.ok) return current;
      for (const attachmentId of removeAttachmentIds) if (!current.value.attachments.some((item) => item.id === attachmentId))
        return this.missing(taskId, attachmentId);
      if (markdown === current.value.markdown && !removeAttachmentIds.length) return current;
      markWrite();
      this.db.prepare('INSERT INTO task_notes (task_id, markdown) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET markdown = excluded.markdown')
        .run(taskId, markdown);
      for (const assetId of removeAttachmentIds) {
        this.db.prepare('DELETE FROM task_attachments WHERE task_id = ? AND asset_id = ?').run(taskId, assetId);
        this.db.prepare("UPDATE assets SET state = 'deleting' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = ?)")
          .run(assetId, assetId);
      }
      this.touch(taskId, expectedRevision, events);
      return this.find(taskId);
    });
  }
  private missing<T>(taskId: string, attachmentId: string): Result<T> {
    return reject({ code: 'ATTACHMENT_NOT_FOUND', taskId, attachmentId, writeOutcome: 'not_committed', message: '此任务没有该附件。' });
  }
  checkImport(taskId: string, revision: number, attachmentId: string): Result<TaskNote> {
    return this.read(() => this.checkImportInside(taskId, revision, attachmentId));
  }
  private checkImportInside(taskId: string, revision: number, attachmentId: string, allowStaged = false): Result<TaskNote> {
    const current = this.find(taskId, revision); if (!current.ok) return current;
    const existing = this.db.prepare('SELECT state FROM assets WHERE id = ?').get(attachmentId) as { state: string } | undefined;
    if (existing && !(allowStaged && existing.state === 'staging')) return reject({ code: 'ATTACHMENT_ALREADY_EXISTS',
      taskId, attachmentId, writeOutcome: 'not_committed', message: '附件 ID 已存在，请重新读取备注确认结果。' });
    if (current.value.attachments.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'ATTACHMENT_LIMIT', taskId,
      writeOutcome: 'not_committed', message: '每条备注最多 50 个附件。' });
    return current;
  }
  stage(taskId: string, revision: number, candidate: Attachment): Result<Attachment> {
    const parsed = validate(attachmentSchema, candidate); if (!parsed.ok) return parsed;
    const asset = parsed.value;
    return this.transaction((markWrite) => {
      const checked = this.checkImportInside(taskId, revision, asset.id); if (!checked.ok) return checked;
      markWrite();
      this.db.prepare(`INSERT INTO assets (id, original_name, byte_length, media_type, sha256, created_at, state)
        VALUES (?, ?, ?, ?, ?, ?, 'staging')`).run(asset.id, asset.originalName, asset.byteLength, asset.mediaType, asset.sha256, asset.createdAt);
      return success(asset);
    });
  }
  publish(taskId: string, revision: number, attachmentId: string): Result<TaskNote> {
    return this.transaction((markWrite, events) => {
      const checked = this.checkImportInside(taskId, revision, attachmentId, true); if (!checked.ok) return checked;
      markWrite();
      if (this.db.prepare("UPDATE assets SET state = 'ready' WHERE id = ? AND state = 'staging'").run(attachmentId).changes !== 1)
        throw new Error('Missing staged attachment.');
      this.db.prepare('INSERT INTO task_attachments (task_id, asset_id) VALUES (?, ?)').run(taskId, attachmentId);
      this.touch(taskId, revision, events);
      return this.find(taskId);
    });
  }
  resolve(input: unknown): Result<Attachment> {
    const parsed = validate(attachmentLookupSchema, input); if (!parsed.ok) return parsed;
    const { taskId, attachmentId } = parsed.value;
    return this.read(() => {
      const task = this.findTask(taskId); if (!task.ok) return task;
      const asset = this.db.prepare(`SELECT a.* FROM assets a JOIN task_attachments t ON t.asset_id = a.id
        WHERE t.task_id = ? AND a.id = ? AND a.state = 'ready'`).get(taskId, attachmentId) as AssetRow | undefined;
      return asset ? success(fromAsset(asset)) : this.missing(taskId, attachmentId);
    });
  }
  /** Called only while file operations are serialized or during startup recovery. */
  cleanupCandidates(recovery?: CleanupRecovery): Result<string[]> {
    const candidates = () => success((this.db.prepare("SELECT id FROM assets WHERE state = 'deleting'").all() as { id: string }[]).map((row) => row.id));
    if (!recovery) return this.read(candidates);
    return this.transaction((markWrite) => {
      markWrite();
      const filter = recovery === 'startup' ? '' : ' AND id = ?';
      const statement = this.db.prepare(`UPDATE assets SET state = 'deleting' WHERE state <> 'deleting'
        AND NOT EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM project_document_version_assets WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = assets.id)${filter}`);
      if (recovery === 'startup') statement.run(); else statement.run(recovery.attachmentId);
      return candidates();
    });
  }
  finishCleanup(id: string): Result<true> {
    return this.transaction((markWrite) => {
      markWrite();
      this.db.prepare(`DELETE FROM assets WHERE id = ? AND state = 'deleting'
        AND NOT EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM project_document_version_assets WHERE asset_id = assets.id)
        AND NOT EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = assets.id)`).run(id);
      return success(true);
    });
  }

}
