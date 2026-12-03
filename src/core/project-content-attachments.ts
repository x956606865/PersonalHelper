import { contentAttachmentLookupSchema } from '../contracts/project-content';
import type { ContentWrite, DeletedProjectDocument, ProjectDocument, ProjectDocumentPage, ProjectNote } from '../contracts/project-content';
import { importContentAttachmentFileSchema } from '../contracts/project-content-wire';
import type { Attachment } from '../contracts/task-notes';
import { validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { AttachmentCoordinator } from './attachment-coordinator';
import type { ProjectContentStorePort } from './project-resource-ports';

export class ProjectContentAttachments {
  constructor(private readonly store: ProjectContentStorePort, private readonly coordinator: AttachmentCoordinator) {}
  getNote(input: unknown): Result<ProjectNote> { return this.store.getNote(input); }
  saveNote(input: unknown): Promise<Result<ContentWrite>> {
    return this.coordinator.write(() => this.store.saveNote(input), (content, cleanupPending) => ({ content, cleanupPending }));
  }
  createDocument(input: unknown): Result<ProjectDocument> { return this.store.createDocument(input); }
  listDocumentVersions(input: unknown) { return this.store.listDocumentVersions(input); }
  getDocumentVersion(input: unknown) { return this.store.getDocumentVersion(input); }
  restoreDocumentVersion(input: unknown) { return this.store.restoreDocumentVersion(input); }
  getDocument(input: unknown): Result<ProjectDocument> { return this.store.getDocument(input); }
  listDocuments(input: unknown): Result<ProjectDocumentPage> { return this.store.listDocuments(input); }
  updateDocument(input: unknown): Promise<Result<ContentWrite>> {
    return this.coordinator.write(() => this.store.updateDocument(input), (content, cleanupPending) => ({ content, cleanupPending }));
  }
  deleteDocument(input: unknown): Promise<Result<DeletedProjectDocument>> {
    return this.coordinator.write(() => this.store.deleteDocument(input), (document, cleanupPending) => ({ ...document, cleanupPending }));
  }
  importFile(input: unknown): Promise<Result<ContentWrite>> {
    const parsed = validate(importContentAttachmentFileSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    const value = parsed.value;
    return this.coordinator.importFile(value, {
      check: () => this.store.checkImport(value.owner, value.expectedRevision, value.attachmentId),
      stage: (asset) => this.store.stage(value.owner, value.expectedRevision, asset),
      publish: () => this.store.publish(value.owner, value.expectedRevision, value.attachmentId, value.source),
    }, (content, cleanupPending) => ({ content, cleanupPending }));
  }
  resolveFile(input: unknown): Promise<Result<{ path: string; attachment: Attachment }>> {
    const parsed = validate(contentAttachmentLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.coordinator.resolveFile(() => this.store.resolve(parsed.value));
  }
}
