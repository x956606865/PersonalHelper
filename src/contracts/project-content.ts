import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';
import { organizationNameSchema } from './organization';
import { attachmentSchema, markdownSchema, NOTE_MAX_ATTACHMENTS } from './task-notes';
import type { AttachmentSelection, Attachment, TaskNotesClient } from './task-notes';

export const PROJECT_CONTENT_CONTRACT_VERSION = '0.1.0' as const;
export const contentOwnerSchema = z.strictObject({ kind: z.enum(['project', 'document']), id: taskIdSchema });
export type ContentOwner = z.infer<typeof contentOwnerSchema>;
const attachments = z.array(attachmentSchema).max(NOTE_MAX_ATTACHMENTS)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '附件 ID 不能重复。');
const removeIds = z.array(taskIdSchema).max(NOTE_MAX_ATTACHMENTS)
  .refine((ids) => new Set(ids).size === ids.length, '移除列表不能重复。');
export const projectNoteSchema = z.strictObject({ kind: z.literal('project'), projectId: taskIdSchema,
  revision: revisionSchema, markdown: markdownSchema, attachments });
export type ProjectNote = z.infer<typeof projectNoteSchema>;
export const documentSummarySchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema,
  title: organizationNameSchema, revision: revisionSchema, createdAt: instantSchema, updatedAt: instantSchema });
export type ProjectDocumentSummary = z.infer<typeof documentSummarySchema>;
export const projectDocumentSchema = documentSummarySchema.extend({ kind: z.literal('document'), markdown: markdownSchema, attachments });
export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export const projectContentSchema = z.discriminatedUnion('kind', [projectNoteSchema, projectDocumentSchema]);
export type ProjectContent = z.infer<typeof projectContentSchema>;
export const contentWriteSchema = z.strictObject({ content: projectContentSchema, cleanupPending: z.boolean() });
export type ContentWrite = z.infer<typeof contentWriteSchema>;
export const getProjectNoteSchema = z.strictObject({ projectId: taskIdSchema });
export const saveProjectNoteSchema = z.strictObject({ projectId: taskIdSchema, expectedRevision: revisionSchema,
  markdown: markdownSchema, removeAttachmentIds: removeIds.default([]) });
export const createProjectDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema,
  title: organizationNameSchema, markdown: markdownSchema.default('') });
export const updateProjectDocumentSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  changes: z.strictObject({ title: organizationNameSchema.optional(), markdown: markdownSchema.optional(),
    removeAttachmentIds: removeIds.optional() }).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请提供待修改字段。') });
export const deleteProjectDocumentSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const deletedProjectDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema, cleanupPending: z.boolean() });
export type DeletedProjectDocument = z.infer<typeof deletedProjectDocumentSchema>;
export const normalizeDocumentQuery = (value: string): string => value.normalize('NFKC').toLowerCase().normalize('NFKC');
const querySchema = z.string().transform(normalizeDocumentQuery);
export const documentCursorSchema = z.strictObject({ projectId: taskIdSchema, query: querySchema,
  updatedAt: instantSchema, id: taskIdSchema });
export const listProjectDocumentsSchema = z.strictObject({ projectId: taskIdSchema, query: querySchema.default(''),
  limit: z.number().int().min(1).max(200).default(50), cursor: documentCursorSchema.nullable().optional(),
}).refine((value) => !value.cursor || (value.cursor.projectId === value.projectId && value.cursor.query === value.query),
  '切换项目或搜索条件后请从第一页查询。');
export const projectDocumentPageSchema = z.strictObject({ items: z.array(documentSummarySchema).max(200), nextCursor: documentCursorSchema.nullable() });
export type ProjectDocumentPage = z.infer<typeof projectDocumentPageSchema>;
export const contentAttachmentLookupSchema = z.strictObject({ owner: contentOwnerSchema, attachmentId: taskIdSchema });
export const importContentAttachmentSchema = z.strictObject({ owner: contentOwnerSchema, expectedRevision: revisionSchema,
  attachmentId: taskIdSchema, selectionId: taskIdSchema });
export const documentChangedEventSchema = z.strictObject({ type: z.literal('project-document.changed'), documentId: taskIdSchema,
  projectId: taskIdSchema, revision: revisionSchema, reason: z.enum(['created', 'updated', 'attachment', 'deleted']) });
export type DocumentChangedEvent = z.infer<typeof documentChangedEventSchema>;

export interface ProjectContentClient {
  getNote(input: z.input<typeof getProjectNoteSchema>): Promise<Result<ProjectNote>>;
  saveNote(input: z.input<typeof saveProjectNoteSchema>): Promise<Result<ContentWrite>>;
  createDocument(input: z.input<typeof createProjectDocumentSchema>): Promise<Result<ProjectDocument>>;
  getDocument(input: { id: string }): Promise<Result<ProjectDocument>>;
  listDocuments(input: z.input<typeof listProjectDocumentsSchema>): Promise<Result<ProjectDocumentPage>>;
  updateDocument(input: z.input<typeof updateProjectDocumentSchema>): Promise<Result<ContentWrite>>;
  deleteDocument(input: z.input<typeof deleteProjectDocumentSchema>): Promise<Result<DeletedProjectDocument>>;
  chooseFiles(): Promise<Result<AttachmentSelection>>;
  importAttachment(input: z.input<typeof importContentAttachmentSchema>): Promise<Result<ContentWrite>>;
  getPreview(input: z.input<typeof contentAttachmentLookupSchema>): Promise<Result<{ url: string; mediaType: Attachment['mediaType'] }>>;
  revealAttachment(input: z.input<typeof contentAttachmentLookupSchema>): Promise<Result<{ done: true }>>;
  exportAttachment(input: z.input<typeof contentAttachmentLookupSchema>): Promise<Result<{ canceled: boolean }>>;
  openLink: TaskNotesClient['openLink'];
  subscribe(listener: (event: DocumentChangedEvent) => void): () => void;
}
export const newProjectDocumentId = (): string => crypto.randomUUID();
