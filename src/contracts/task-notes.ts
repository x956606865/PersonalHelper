import { ATTACHMENT_MAX_BYTES } from './attachment-limit';
import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const TASK_NOTES_CONTRACT_VERSION = '0.1.0' as const;
export { ATTACHMENT_MAX_BYTES };
export const NOTE_MAX_ATTACHMENTS = 50;
export const NOTE_MAX_CODE_UNITS = 1_000_000;
export const markdownSchema = z.string().max(NOTE_MAX_CODE_UNITS)
  .refine((value) => !value.includes('\0'), '备注不能包含 NUL。');
export const attachmentMediaTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream']);
export const attachmentNameSchema = z.string().min(1).max(1024)
  .refine((value) => !value.includes('\0') && !value.includes('/'), '文件名不合法。');
export const attachmentSchema = z.strictObject({
  id: taskIdSchema, originalName: attachmentNameSchema, byteLength: z.number().int().min(0).max(ATTACHMENT_MAX_BYTES),
  mediaType: attachmentMediaTypeSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/), createdAt: instantSchema,
});
export type Attachment = z.infer<typeof attachmentSchema>;
export const taskNoteSchema = z.strictObject({ taskId: taskIdSchema, revision: revisionSchema, markdown: markdownSchema,
  attachments: z.array(attachmentSchema).max(NOTE_MAX_ATTACHMENTS)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '附件 ID 不能重复。') });
export type TaskNote = z.infer<typeof taskNoteSchema>;
export const getTaskNoteSchema = z.strictObject({ taskId: taskIdSchema });
export const saveTaskNoteSchema = z.strictObject({ taskId: taskIdSchema, expectedRevision: revisionSchema, markdown: markdownSchema,
  removeAttachmentIds: z.array(taskIdSchema).max(NOTE_MAX_ATTACHMENTS).default([])
    .refine((ids) => new Set(ids).size === ids.length, '移除列表不能重复。') });
export const attachmentLookupSchema = z.strictObject({ taskId: taskIdSchema, attachmentId: taskIdSchema });
export const importAttachmentSchema = z.strictObject({ taskId: taskIdSchema, expectedRevision: revisionSchema,
  attachmentId: taskIdSchema, selectionId: taskIdSchema });
export const selectedAttachmentSchema = z.strictObject({ selectionId: taskIdSchema, originalName: attachmentNameSchema,
  byteLength: z.number().int().min(0).max(ATTACHMENT_MAX_BYTES) });
export const attachmentSelectionSchema = z.strictObject({ canceled: z.boolean(),
  files: z.array(selectedAttachmentSchema).max(NOTE_MAX_ATTACHMENTS) })
  .refine((value) => value.canceled ? value.files.length === 0 : value.files.length > 0, '选择结果不合法。');
export type AttachmentSelection = z.infer<typeof attachmentSelectionSchema>;
export const noteWriteSchema = z.strictObject({ note: taskNoteSchema, cleanupPending: z.boolean() });
export type NoteWrite = z.infer<typeof noteWriteSchema>;
export const previewSchema = z.strictObject({ url: z.string().min(1), mediaType: attachmentMediaTypeSchema });
export const completedFileActionSchema = z.strictObject({ done: z.literal(true) });
export const exportedAttachmentSchema = z.strictObject({ canceled: z.boolean() });
export const externalLinkSchema = z.strictObject({ url: z.string().max(8192).refine((value) => {
  try { const url = new URL(value); return ['https:', 'http:', 'mailto:'].includes(url.protocol); } catch { return false; }
}, '仅支持 HTTP、HTTPS 和邮件链接。') });

export interface TaskNotesClient {
  get(input: z.input<typeof getTaskNoteSchema>): Promise<Result<TaskNote>>;
  save(input: z.input<typeof saveTaskNoteSchema>): Promise<Result<NoteWrite>>;
  chooseFiles(): Promise<Result<AttachmentSelection>>;
  importAttachment(input: z.input<typeof importAttachmentSchema>): Promise<Result<NoteWrite>>;
  getPreview(input: z.input<typeof attachmentLookupSchema>): Promise<Result<z.infer<typeof previewSchema>>>;
  revealAttachment(input: z.input<typeof attachmentLookupSchema>): Promise<Result<{ done: true }>>;
  exportAttachment(input: z.input<typeof attachmentLookupSchema>): Promise<Result<{ canceled: boolean }>>;
  openLink(input: z.input<typeof externalLinkSchema>): Promise<Result<{ done: true }>>;
}
export const newAttachmentId = (): string => crypto.randomUUID();
/** The Markdown renderer resolves attachment: URLs through getPreview/reveal/export, never as network URLs. */
export function attachmentMarkdown(attachment: Attachment): string {
  const label = attachment.originalName.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&');
  return `${attachment.mediaType.startsWith('image/') ? '!' : ''}[${label}](attachment:${attachment.id})`;
}
