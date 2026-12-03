import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';
import { organizationNameSchema } from './organization';
import { attachmentSchema, markdownSchema, NOTE_MAX_ATTACHMENTS } from './task-notes';
import type { AttachmentSelection, Attachment, TaskNotesClient } from './task-notes';

export const PROJECT_CONTENT_CONTRACT_VERSION = '0.1.0' as const;
export const contentOwnerSchema = z.strictObject({ kind: z.enum(['project', 'document']), id: taskIdSchema, projectId: taskIdSchema.optional() });
export type ContentOwner = z.infer<typeof contentOwnerSchema>;
const attachments = z.array(attachmentSchema).max(NOTE_MAX_ATTACHMENTS)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '附件 ID 不能重复。');
const removeIds = z.array(taskIdSchema).max(NOTE_MAX_ATTACHMENTS)
  .refine((ids) => new Set(ids).size === ids.length, '移除列表不能重复。');
export const projectNoteSchema = z.strictObject({ kind: z.literal('project'), projectId: taskIdSchema,
  revision: revisionSchema, markdown: markdownSchema, attachments });
export type ProjectNote = z.infer<typeof projectNoteSchema>;
export const documentCategorySchema = z.enum(['general', 'requirement', 'design', 'diagram', 'api_change', 'bugfix']);
export type DocumentCategory = z.infer<typeof documentCategorySchema>;
export const documentCategoryLabels: Record<DocumentCategory, string> = {
  general: '常规文档', requirement: '需求', design: '设计', diagram: '图例', api_change: '接口变更', bugfix: 'Bug 复盘',
};
export const documentModuleSchema = z.string().trim().max(120).refine(value => !value.includes('\0'));
const documentMetadata = { category: documentCategorySchema.optional(), module: documentModuleSchema.optional() };
export const getProjectDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema.optional() });
export const documentSummarySchema = z.strictObject({ ...documentMetadata, snippet: z.string().optional(), id: taskIdSchema, projectId: taskIdSchema,
  title: organizationNameSchema, revision: revisionSchema, createdAt: instantSchema, updatedAt: instantSchema });
export type ProjectDocumentSummary = z.infer<typeof documentSummarySchema>;
export const projectDocumentSchema = documentSummarySchema.extend({ kind: z.literal('document'), markdown: markdownSchema, attachments });
export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
export const documentVersionSummarySchema = z.strictObject({
  revision: revisionSchema, updatedAt: instantSchema, source: z.enum(['workbench', 'mcp', 'legacy']), restoredFrom: revisionSchema.nullable(),
});
export type DocumentVersionSummary = z.infer<typeof documentVersionSummarySchema>;
export const documentVersionSchema = documentVersionSummarySchema.extend({ title: organizationNameSchema, category: documentCategorySchema,
  module: documentModuleSchema, markdown: markdownSchema, attachments });
export type DocumentVersion = z.infer<typeof documentVersionSchema>;
export const documentVersionPageSchema = z.strictObject({ items: z.array(documentVersionSummarySchema), nextBefore: revisionSchema.nullable() });
export type DocumentVersionPage = z.infer<typeof documentVersionPageSchema>;
const scopedDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema });
export const listDocumentVersionsSchema = scopedDocumentSchema.extend({ beforeRevision: revisionSchema.optional(), limit: z.number().int().min(1).max(100).default(30) });
export const getDocumentVersionSchema = scopedDocumentSchema.extend({ revision: revisionSchema });
export const restoreDocumentVersionSchema = getDocumentVersionSchema.extend({ expectedRevision: revisionSchema });
export const projectContentSchema = z.discriminatedUnion('kind', [projectNoteSchema, projectDocumentSchema]);
export type ProjectContent = z.infer<typeof projectContentSchema>;
export const contentWriteSchema = z.strictObject({ content: projectContentSchema, cleanupPending: z.boolean() });
export type ContentWrite = z.infer<typeof contentWriteSchema>;
export const getProjectNoteSchema = z.strictObject({ projectId: taskIdSchema });
export const saveProjectNoteSchema = z.strictObject({ projectId: taskIdSchema, expectedRevision: revisionSchema,
  markdown: markdownSchema, removeAttachmentIds: removeIds.default([]) });
export const createProjectDocumentSchema = z.strictObject({ ...documentMetadata, id: taskIdSchema, projectId: taskIdSchema,
  title: organizationNameSchema, markdown: markdownSchema.default('') });
export const updateProjectDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema.optional(), expectedRevision: revisionSchema,
  changes: z.strictObject({ ...documentMetadata, title: organizationNameSchema.optional(), markdown: markdownSchema.optional(),
    removeAttachmentIds: removeIds.optional() }).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请提供待修改字段。') });
export const deleteProjectDocumentSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const deletedProjectDocumentSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema, cleanupPending: z.boolean() });
export type DeletedProjectDocument = z.infer<typeof deletedProjectDocumentSchema>;
export const normalizeDocumentQuery = (value: string): string => value.normalize('NFKC').toLowerCase().normalize('NFKC');
const querySchema = z.string().refine(value => !value.includes('\0'), '搜索词不能包含 NUL。').transform(normalizeDocumentQuery);
const searchFilters = { ...documentMetadata, scope: z.literal('content').optional() };
export const documentCursorSchema = z.strictObject({ ...searchFilters, projectId: taskIdSchema, query: querySchema,
  updatedAt: instantSchema, id: taskIdSchema });
export const listProjectDocumentsSchema = z.strictObject({ ...searchFilters, projectId: taskIdSchema, query: querySchema.default(''),
  limit: z.number().int().min(1).max(200).default(50), cursor: documentCursorSchema.nullable().optional(),
}).refine(value => value.scope !== 'content' || value.query.length <= 200, '全文搜索词最多 200 个字符。').refine((value) => !value.cursor || (value.cursor.projectId === value.projectId && value.cursor.query === value.query &&
  value.cursor.scope === value.scope && value.cursor.category === value.category && value.cursor.module === value.module),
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
  getDocument(input: z.input<typeof getProjectDocumentSchema>): Promise<Result<ProjectDocument>>;
  listDocumentVersions(input: z.input<typeof listDocumentVersionsSchema>): Promise<Result<DocumentVersionPage>>;
  getDocumentVersion(input: z.input<typeof getDocumentVersionSchema>): Promise<Result<DocumentVersion>>;
  restoreDocumentVersion(input: z.input<typeof restoreDocumentVersionSchema>): Promise<Result<ProjectDocument>>;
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
