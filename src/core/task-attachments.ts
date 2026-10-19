import { attachmentLookupSchema } from '../contracts/task-notes';
import type { NoteWrite, Attachment, TaskNote } from '../contracts/task-notes';
import { validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { TaskNotesStore } from './task-notes-store';
import type { AttachmentCoordinator } from './attachment-coordinator';
import { importAttachmentFileSchema } from '../contracts/task-notes-wire';

export class TaskAttachments {
  constructor(private readonly notes: TaskNotesStore, private readonly coordinator: AttachmentCoordinator) {}
  get(input: unknown): Result<TaskNote> { return this.notes.get(input); }
  save(input: unknown): Promise<Result<NoteWrite>> {
    return this.coordinator.write(() => this.notes.save(input), (note, cleanupPending) => ({ note, cleanupPending }));
  }
  importFile(input: unknown): Promise<Result<NoteWrite>> {
    const parsed = validate(importAttachmentFileSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    const value = parsed.value;
    return this.coordinator.importFile(value, {
      check: () => this.notes.checkImport(value.taskId, value.expectedRevision, value.attachmentId),
      stage: (asset) => this.notes.stage(value.taskId, value.expectedRevision, asset),
      publish: () => this.notes.publish(value.taskId, value.expectedRevision, value.attachmentId),
    }, (note, cleanupPending) => ({ note, cleanupPending }));
  }
  resolveFile(input: unknown): Promise<Result<{ path: string; attachment: Attachment }>> {
    const parsed = validate(attachmentLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.coordinator.resolveFile(() => this.notes.resolve(parsed.value));
  }
}
