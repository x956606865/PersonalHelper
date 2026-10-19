import { z } from 'zod';
import { resultSchema, revisionSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import { attachmentLookupSchema, attachmentNameSchema, attachmentSchema, attachmentSelectionSchema,
  completedFileActionSchema, exportedAttachmentSchema, externalLinkSchema, getTaskNoteSchema, importAttachmentSchema,
  noteWriteSchema, previewSchema, saveTaskNoteSchema, taskNoteSchema } from './task-notes';
import type { Attachment, AttachmentSelection, NoteWrite, TaskNote } from './task-notes';

export const taskNotesOperationSchema = z.enum(['get', 'save', 'chooseFiles', 'importAttachment', 'getPreview', 'revealAttachment', 'exportAttachment', 'openLink']);
export type TaskNotesOperation = z.infer<typeof taskNotesOperationSchema>;
export const taskNotesChannels = {
  get: 'task-notes:get', save: 'task-notes:save', chooseFiles: 'task-notes:choose-files', importAttachment: 'task-notes:import',
  getPreview: 'task-notes:preview', revealAttachment: 'task-notes:reveal', exportAttachment: 'task-notes:export', openLink: 'task-notes:open-link',
} as const;
const emptySchema = z.strictObject({});
export type TaskNotesReply = Result<TaskNote | NoteWrite | AttachmentSelection | { url: string; mediaType: Attachment['mediaType'] } | { done: true } | { canceled: boolean }>;
export function validateTaskNotesInput(operation: TaskNotesOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'get': return validate(getTaskNoteSchema, input);
    case 'save': return validate(saveTaskNoteSchema, input);
    case 'chooseFiles': return validate(emptySchema, input);
    case 'importAttachment': return validate(importAttachmentSchema, input);
    case 'getPreview': case 'revealAttachment': case 'exportAttachment': return validate(attachmentLookupSchema, input);
    case 'openLink': return validate(externalLinkSchema, input);
  }
}
const replySchemas = { get: resultSchema(taskNoteSchema), save: resultSchema(noteWriteSchema), chooseFiles: resultSchema(attachmentSelectionSchema),
  importAttachment: resultSchema(noteWriteSchema), getPreview: resultSchema(previewSchema), revealAttachment: resultSchema(completedFileActionSchema),
  exportAttachment: resultSchema(exportedAttachmentSchema), openLink: resultSchema(completedFileActionSchema) };
export function parseTaskNotesReply(operation: TaskNotesOperation, input: unknown): TaskNotesReply | undefined {
  const parsed = replySchemas[operation].safeParse(input); return parsed.success ? parsed.data : undefined;
}

export const sourceFingerprintSchema = z.strictObject({ size: z.number().int().min(0), mtimeMs: z.number(), ctimeMs: z.number(), dev: z.number(), ino: z.number() });
export const importAttachmentFileSchema = z.strictObject({ taskId: taskIdSchema, expectedRevision: revisionSchema,
  attachmentId: taskIdSchema, originalName: attachmentNameSchema, sourcePath: z.string().startsWith('/'), fingerprint: sourceFingerprintSchema.optional() });
export const resolvedAttachmentSchema = z.strictObject({ path: z.string().startsWith('/'), attachment: attachmentSchema });
export const notesCoreOperationSchema = z.enum(['taskNotes.get', 'taskNotes.save', 'taskNotes.importFile', 'taskNotes.resolveFile']);
export type NotesCoreOperation = z.infer<typeof notesCoreOperationSchema>;
export type NotesCoreReply = Result<TaskNote | NoteWrite | z.infer<typeof resolvedAttachmentSchema>>;
export function validateNotesCoreInput(operation: NotesCoreOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'taskNotes.get': return validate(getTaskNoteSchema, input);
    case 'taskNotes.save': return validate(saveTaskNoteSchema, input);
    case 'taskNotes.importFile': return validate(importAttachmentFileSchema, input);
    case 'taskNotes.resolveFile': return validate(attachmentLookupSchema, input);
  }
}
const coreReplySchemas = { 'taskNotes.get': resultSchema(taskNoteSchema), 'taskNotes.save': resultSchema(noteWriteSchema),
  'taskNotes.importFile': resultSchema(noteWriteSchema), 'taskNotes.resolveFile': resultSchema(resolvedAttachmentSchema) };
export function parseNotesCoreReply(operation: NotesCoreOperation, input: unknown): NotesCoreReply | undefined {
  const parsed = coreReplySchemas[operation].safeParse(input); return parsed.success ? parsed.data : undefined;
}
