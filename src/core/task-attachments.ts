import { attachmentLookupSchema, noteWriteSchema } from '../contracts/task-notes';
import type { NoteWrite, Attachment, TaskNote } from '../contracts/task-notes';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { AttachmentFiles, AttachmentFileError } from './attachment-files';
import { TaskNotesStore, fileFailure } from './task-notes-store';
import type { CleanupRecovery } from './task-notes-store';
import { importAttachmentFileSchema } from '../contracts/task-notes-wire';

export class TaskAttachments {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly files: AttachmentFiles;
  constructor(private readonly notes: TaskNotesStore, root: string, private readonly now = () => new Date().toISOString()) {
    this.files = new AttachmentFiles(root);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work); this.queue = result.catch(() => {}); return result;
  }
  async initialize(): Promise<void> {
    await this.files.initialize();
    await this.cleanup('startup');
    await this.files.cleanAbandonedStaging();
  }
  drain(): Promise<unknown> { return this.queue; }
  private async cleanup(recovery?: CleanupRecovery): Promise<boolean> {
    const candidates = this.notes.cleanupCandidates(recovery);
    if (!candidates.ok) return true;
    let pending = false;
    for (const id of candidates.value) {
      try { await this.files.remove(id); if (!this.notes.finishCleanup(id).ok) pending = true; }
      catch { pending = true; }
    }
    return pending;
  }
  save(input: unknown): Promise<Result<NoteWrite>> {
    return this.serial(async () => {
      const result = this.notes.save(input); if (!result.ok) return result;
      return success(noteWriteSchema.parse({ note: result.value, cleanupPending: await this.cleanup() }));
    });
  }
  importFile(input: unknown): Promise<Result<NoteWrite>> {
    const parsed = validate(importAttachmentFileSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.serial(async () => {
      const value = parsed.value;
      const checked = this.notes.checkImport(value.taskId, value.expectedRevision, value.attachmentId);
      if (!checked.ok) return checked;
      let staged = false; let copiedStaging = false;
      try {
        const copied = await this.files.stage(value.attachmentId, value.sourcePath, value.fingerprint);
        copiedStaging = true;
        const asset: Attachment = { id: value.attachmentId, originalName: value.originalName, ...copied, createdAt: this.now() };
        const recorded = this.notes.stage(value.taskId, value.expectedRevision, asset);
        if (!recorded.ok) return recorded;
        staged = true;
        await this.files.publish(value.attachmentId);
        const result = this.notes.publish(value.taskId, value.expectedRevision, value.attachmentId);
        if (!result.ok) return result;
        return success({ note: result.value, cleanupPending: false });
      } catch (error) {
        return error instanceof AttachmentFileError ? fileFailure(error.code, error.message)
          : fileFailure('FILE_OPERATION_FAILED', '附件复制失败，未完成的文件不会成为可用附件。');
      } finally {
        if (staged) await this.cleanup({ attachmentId: value.attachmentId });
        else if (copiedStaging) { try { await this.files.removeStaging(value.attachmentId); } catch {  } }
      }
    });
  }
  resolveFile(input: unknown): Promise<Result<{ path: string; attachment: Attachment }>> {
    const parsed = validate(attachmentLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.serial(async () => {
      const asset = this.notes.resolve(parsed.value); if (!asset.ok) return asset;
      try { return success({ path: await this.files.resolve(asset.value), attachment: asset.value }); }
      catch (error) { return error instanceof AttachmentFileError ? fileFailure(error.code, error.message)
        : fileFailure('FILE_UNAVAILABLE', '内部附件副本不存在或无法读取。'); }
    });
  }
  get(input: unknown): Result<TaskNote> {
    return this.notes.get(input);
  }
}
