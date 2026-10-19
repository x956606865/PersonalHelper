import type { Attachment } from '../contracts/task-notes';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import { AttachmentFiles, AttachmentFileError } from './attachment-files';
import type { SourceFingerprint } from './attachment-files';
import { fileFailure } from './task-notes-store';
import type { CleanupRecovery, TaskNotesStore } from './task-notes-store';

interface AttachmentImportInput {
  attachmentId: string; originalName: string; sourcePath: string; fingerprint?: SourceFingerprint;
}
interface AttachmentImportPort<T> {
  check(): Result<unknown>;
  stage(asset: Attachment): Result<Attachment>;
  publish(): Result<T>;
}

/** One queue owns the physical lifecycle for attachments from every content owner. */
export class AttachmentCoordinator {
  private queue: Promise<unknown> = Promise.resolve();
  private initialization?: Promise<void>;
  private readonly files: AttachmentFiles;
  constructor(private readonly cleanupStore: Pick<TaskNotesStore, 'cleanupCandidates' | 'finishCleanup'>,
    root: string, private readonly now = () => new Date().toISOString()) {
    this.files = new AttachmentFiles(root);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work); this.queue = result.catch(() => {}); return result;
  }
  initialize(): Promise<void> {
    return this.initialization ??= this.serial(async () => {
      await this.files.initialize();
      await this.cleanup('startup');
      await this.files.cleanAbandonedStaging();
    });
  }
  drain(): Promise<unknown> { return this.queue; }
  private async cleanup(recovery?: CleanupRecovery): Promise<boolean> {
    const candidates = this.cleanupStore.cleanupCandidates(recovery);
    if (!candidates.ok) return true;
    let pending = false;
    for (const id of candidates.value) {
      try { await this.files.remove(id); if (!this.cleanupStore.finishCleanup(id).ok) pending = true; }
      catch { pending = true; }
    }
    return pending;
  }
  write<T, U>(work: () => Result<T>, complete: (value: T, cleanupPending: boolean) => U): Promise<Result<U>> {
    return this.serial(async () => {
      const result = work(); if (!result.ok) return result;
      return success(complete(result.value, await this.cleanup()));
    });
  }
  importFile<T, U>(input: AttachmentImportInput, metadata: AttachmentImportPort<T>,
    complete: (value: T, cleanupPending: boolean) => U): Promise<Result<U>> {
    return this.serial(async () => {
      const checked = metadata.check(); if (!checked.ok) return checked;
      let staged = false, copiedStaging = false;
      let result: Result<T>;
      try {
        const copied = await this.files.stage(input.attachmentId, input.sourcePath, input.fingerprint);
        copiedStaging = true;
        const recorded = metadata.stage({ id: input.attachmentId, originalName: input.originalName, ...copied, createdAt: this.now() });
        if (!recorded.ok) result = recorded;
        else {
          staged = true;
          await this.files.publish(input.attachmentId);
          result = metadata.publish();
        }
      } catch (error) {
        result = error instanceof AttachmentFileError ? fileFailure(error.code, error.message)
          : fileFailure('FILE_OPERATION_FAILED', '附件复制失败，未完成的文件不会成为可用附件。');
      }
      let cleanupPending = false;
      if (staged) cleanupPending = await this.cleanup({ attachmentId: input.attachmentId });
      else if (copiedStaging) { try { await this.files.removeStaging(input.attachmentId); } catch { cleanupPending = true; } }
      return result.ok ? success(complete(result.value, cleanupPending)) : result;
    });
  }
  resolveFile(work: () => Result<Attachment>): Promise<Result<{ path: string; attachment: Attachment }>> {
    return this.serial(async () => {
      const asset = work(); if (!asset.ok) return asset;
      try { return success({ path: await this.files.resolve(asset.value), attachment: asset.value }); }
      catch (error) { return error instanceof AttachmentFileError ? fileFailure(error.code, error.message)
        : fileFailure('FILE_UNAVAILABLE', '内部附件副本不存在或无法读取。'); }
    });
  }
}
