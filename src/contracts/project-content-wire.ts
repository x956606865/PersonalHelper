import { z } from 'zod';
import { resultSchema, revisionSchema, taskIdSchema, validate } from './result';
import { getProjectDocumentSchema, listDocumentVersionsSchema, getDocumentVersionSchema, restoreDocumentVersionSchema, documentVersionPageSchema, documentVersionSchema, type DocumentVersion, type DocumentVersionPage } from './project-content';
import type { Result } from './result';
import { contentAttachmentLookupSchema, contentOwnerSchema, contentWriteSchema, createProjectDocumentSchema,
  deletedProjectDocumentSchema, deleteProjectDocumentSchema, getProjectNoteSchema, importContentAttachmentSchema,
  listProjectDocumentsSchema, projectDocumentPageSchema, projectDocumentSchema, projectNoteSchema,
  saveProjectNoteSchema, updateProjectDocumentSchema } from './project-content';
import type { ContentWrite, DeletedProjectDocument, ProjectDocument, ProjectDocumentPage, ProjectNote } from './project-content';
import { attachmentNameSchema, attachmentSelectionSchema, completedFileActionSchema, exportedAttachmentSchema,
  externalLinkSchema, previewSchema } from './task-notes';
import type { Attachment, AttachmentSelection } from './task-notes';
import { resolvedAttachmentSchema, sourceFingerprintSchema } from './task-notes-wire';

export const projectContentOperationSchema = z.enum(['getNote', 'saveNote', 'createDocument', 'getDocument', 'listDocuments',
  'listDocumentVersions', 'getDocumentVersion', 'restoreDocumentVersion', 'updateDocument', 'deleteDocument', 'chooseFiles', 'importAttachment', 'getPreview', 'revealAttachment', 'exportAttachment', 'openLink']);
export type ProjectContentOperation = z.infer<typeof projectContentOperationSchema>;
export const projectContentChannels = {
  getNote: 'project-content:get-note', saveNote: 'project-content:save-note', createDocument: 'project-content:create-document',
  getDocument: 'project-content:get-document', listDocuments: 'project-content:list-documents', updateDocument: 'project-content:update-document',
  listDocumentVersions: 'project-content:list-document-versions', getDocumentVersion: 'project-content:get-document-version',
  restoreDocumentVersion: 'project-content:restore-document-version', deleteDocument: 'project-content:delete-document', chooseFiles: 'project-content:choose-files', importAttachment: 'project-content:import',
  getPreview: 'project-content:preview', revealAttachment: 'project-content:reveal', exportAttachment: 'project-content:export',
  openLink: 'project-content:open-link', changed: 'project-content:changed',
} as const;
const emptySchema = z.strictObject({});
const projectNoteWriteSchema = contentWriteSchema.extend({ content: projectNoteSchema });
const documentWriteSchema = contentWriteSchema.extend({ content: projectDocumentSchema });
export type ProjectContentReply = Result<ProjectNote | ContentWrite | ProjectDocument | ProjectDocumentPage | DocumentVersion | DocumentVersionPage | DeletedProjectDocument
  | AttachmentSelection | { url: string; mediaType: Attachment['mediaType'] } | { done: true } | { canceled: boolean }>;
export function validateProjectContentInput(operation: ProjectContentOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'getNote': return validate(getProjectNoteSchema, input);
    case 'saveNote': return validate(saveProjectNoteSchema, input);
    case 'createDocument': return validate(createProjectDocumentSchema, input);
    case 'getDocument': return validate(getProjectDocumentSchema, input);
    case 'listDocumentVersions': return validate(listDocumentVersionsSchema, input);
    case 'getDocumentVersion': return validate(getDocumentVersionSchema, input);
    case 'restoreDocumentVersion': return validate(restoreDocumentVersionSchema, input);
    case 'listDocuments': return validate(listProjectDocumentsSchema, input);
    case 'updateDocument': return validate(updateProjectDocumentSchema, input);
    case 'deleteDocument': return validate(deleteProjectDocumentSchema, input);
    case 'chooseFiles': return validate(emptySchema, input);
    case 'importAttachment': return validate(importContentAttachmentSchema, input);
    case 'getPreview': case 'revealAttachment': case 'exportAttachment': return validate(contentAttachmentLookupSchema, input);
    case 'openLink': return validate(externalLinkSchema, input);
  }
}
const replySchemas = {
  listDocumentVersions: resultSchema(documentVersionPageSchema), getDocumentVersion: resultSchema(documentVersionSchema), restoreDocumentVersion: resultSchema(projectDocumentSchema),
  getNote: resultSchema(projectNoteSchema), saveNote: resultSchema(projectNoteWriteSchema), createDocument: resultSchema(projectDocumentSchema),
  getDocument: resultSchema(projectDocumentSchema), listDocuments: resultSchema(projectDocumentPageSchema),
  updateDocument: resultSchema(documentWriteSchema), deleteDocument: resultSchema(deletedProjectDocumentSchema),
  chooseFiles: resultSchema(attachmentSelectionSchema), importAttachment: resultSchema(contentWriteSchema), getPreview: resultSchema(previewSchema),
  revealAttachment: resultSchema(completedFileActionSchema), exportAttachment: resultSchema(exportedAttachmentSchema), openLink: resultSchema(completedFileActionSchema),
};
export function parseProjectContentReply(operation: ProjectContentOperation, input: unknown): ProjectContentReply | undefined {
  const parsed = replySchemas[operation].safeParse(input); return parsed.success ? parsed.data : undefined;
}

const source = z.literal('mcp').optional();
export const createCoreDocumentSchema = createProjectDocumentSchema.extend({ source });
export const updateCoreDocumentSchema = updateProjectDocumentSchema.extend({ source });
export const importContentAttachmentFileSchema = z.strictObject({ source, owner: contentOwnerSchema, expectedRevision: revisionSchema,
  attachmentId: taskIdSchema, originalName: attachmentNameSchema, sourcePath: z.string().startsWith('/'), fingerprint: sourceFingerprintSchema.optional() });
export const projectContentCoreOperationSchema = z.enum(['projectContent.getNote', 'projectContent.saveNote', 'projectContent.createDocument',
  'projectContent.getDocument', 'projectContent.listDocuments', 'projectContent.updateDocument', 'projectContent.deleteDocument',
  'projectContent.listDocumentVersions', 'projectContent.getDocumentVersion', 'projectContent.restoreDocumentVersion', 'projectContent.importFile', 'projectContent.resolveFile']);
export type ProjectContentCoreOperation = z.infer<typeof projectContentCoreOperationSchema>;
export type ProjectContentCoreReply = Result<ProjectNote | ContentWrite | ProjectDocument | ProjectDocumentPage | DocumentVersion | DocumentVersionPage | DeletedProjectDocument
  | z.infer<typeof resolvedAttachmentSchema>>;
export function validateProjectContentCoreInput(operation: ProjectContentCoreOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'projectContent.getNote': return validate(getProjectNoteSchema, input);
    case 'projectContent.saveNote': return validate(saveProjectNoteSchema, input);
    case 'projectContent.createDocument': return validate(createCoreDocumentSchema, input);
    case 'projectContent.getDocument': return validate(getProjectDocumentSchema, input);
    case 'projectContent.listDocumentVersions': return validate(listDocumentVersionsSchema, input);
    case 'projectContent.getDocumentVersion': return validate(getDocumentVersionSchema, input);
    case 'projectContent.restoreDocumentVersion': return validate(restoreDocumentVersionSchema, input);
    case 'projectContent.listDocuments': return validate(listProjectDocumentsSchema, input);
    case 'projectContent.updateDocument': return validate(updateCoreDocumentSchema, input);
    case 'projectContent.deleteDocument': return validate(deleteProjectDocumentSchema, input);
    case 'projectContent.importFile': return validate(importContentAttachmentFileSchema, input);
    case 'projectContent.resolveFile': return validate(contentAttachmentLookupSchema, input);
  }
}
const coreReplySchemas = {
  'projectContent.listDocumentVersions': replySchemas.listDocumentVersions, 'projectContent.getDocumentVersion': replySchemas.getDocumentVersion,
  'projectContent.restoreDocumentVersion': replySchemas.restoreDocumentVersion,
  'projectContent.getNote': resultSchema(projectNoteSchema), 'projectContent.saveNote': resultSchema(projectNoteWriteSchema),
  'projectContent.createDocument': resultSchema(projectDocumentSchema), 'projectContent.getDocument': resultSchema(projectDocumentSchema),
  'projectContent.listDocuments': resultSchema(projectDocumentPageSchema), 'projectContent.updateDocument': resultSchema(documentWriteSchema),
  'projectContent.deleteDocument': resultSchema(deletedProjectDocumentSchema), 'projectContent.importFile': resultSchema(contentWriteSchema),
  'projectContent.resolveFile': resultSchema(resolvedAttachmentSchema),
};
export function parseProjectContentCoreReply(operation: ProjectContentCoreOperation, input: unknown): ProjectContentCoreReply | undefined {
  const parsed = coreReplySchemas[operation].safeParse(input); return parsed.success ? parsed.data : undefined;
}
