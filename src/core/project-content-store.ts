import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { entityLookupSchema } from '../contracts/organization';
import { attachmentSchema, NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import type { Attachment } from '../contracts/task-notes';
import { contentOwnerSchema, getProjectNoteSchema, saveProjectNoteSchema, createProjectDocumentSchema,
  updateProjectDocumentSchema, deleteProjectDocumentSchema, listProjectDocumentsSchema, documentSummarySchema,
  projectDocumentSchema, projectNoteSchema, normalizeDocumentQuery, contentAttachmentLookupSchema,
  importContentAttachmentSchema } from '../contracts/project-content';
import type { ContentOwner, ProjectContent, ProjectNote, ProjectDocument, ProjectDocumentSummary,
  ProjectDocumentPage } from '../contracts/project-content';
import type { ResourcePorts, ProjectContentStorePort, CoreChangeEvent } from './project-resource-ports';
import { fromAsset } from './task-notes-store';
import type { AssetRow } from './task-notes-store';

interface DocumentSummaryRow {
  id: string; project_id: string; title: string; revision: number; created_at: string; updated_at: string;
}
interface DocumentRow extends DocumentSummaryRow { markdown: string }
const fromSummary = (row: DocumentSummaryRow): ProjectDocumentSummary => documentSummarySchema.parse({
  id: row.id, projectId: row.project_id, title: row.title, revision: row.revision,
  createdAt: row.created_at, updatedAt: row.updated_at,
});
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const importGuardSchema = importContentAttachmentSchema.omit({ selectionId: true });
const stageSchema = importContentAttachmentSchema.omit({ attachmentId: true, selectionId: true }).extend({ candidate: attachmentSchema });
const attachmentOwners = {
  project: { table: 'project_note_attachments', column: 'project_id' },
  document: { table: 'document_attachments', column: 'document_id' },
} as const;
function requireNextRevision(revision: number): void {
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
}

export class ProjectContentStore implements ProjectContentStorePort {
  constructor(private readonly ports: ResourcePorts) {}

  private attachments(owner: ContentOwner): Attachment[] {
    const { table, column } = attachmentOwners[owner.kind];
    const rows = this.ports.db.prepare(`SELECT a.* FROM assets a JOIN ${table} r ON r.asset_id = a.id
      WHERE r.${column} = ? AND a.state = 'ready' ORDER BY a.created_at, a.id`).all(owner.id) as AssetRow[];
    return rows.map(fromAsset);
  }
  private findNote(projectId: string, revision?: number): Result<ProjectNote> {
    const project = this.ports.findProject(projectId, revision); if (!project.ok) return project;
    const row = this.ports.db.prepare('SELECT markdown FROM project_notes WHERE project_id = ?').get(projectId) as { markdown: string } | undefined;
    return success(projectNoteSchema.parse({ kind: 'project', projectId, revision: project.value.revision,
      markdown: row?.markdown ?? '', attachments: this.attachments({ kind: 'project', id: projectId }) }));
  }
  private findDocument(id: string, revision?: number): Result<ProjectDocument> {
    const row = this.ports.db.prepare('SELECT * FROM project_documents WHERE id = ?').get(id) as DocumentRow | undefined;
    if (!row) return reject({ code: 'DOCUMENT_NOT_FOUND', documentId: id, writeOutcome: 'not_committed', message: '文档不存在。' });
    if (revision !== undefined && row.revision !== revision) return reject({ code: 'DOCUMENT_CONFLICT', documentId: id,
      expectedRevision: revision, currentRevision: row.revision, writeOutcome: 'not_committed', message: '文档已发生变化，请重新读取。' });
    return success(projectDocumentSchema.parse({ ...fromSummary(row), kind: 'document', markdown: row.markdown,
      attachments: this.attachments({ kind: 'document', id }) }));
  }
  private find(owner: ContentOwner, revision?: number): Result<ProjectContent> {
    return owner.kind === 'project' ? this.findNote(owner.id, revision) : this.findDocument(owner.id, revision);
  }
  getNote(input: unknown): Result<ProjectNote> {
    const parsed = validate(getProjectNoteSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.findNote(parsed.value.projectId));
  }
  getDocument(input: unknown): Result<ProjectDocument> {
    const parsed = validate(entityLookupSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.findDocument(parsed.value.id));
  }
  get(owner: ContentOwner): Result<ProjectContent> {
    const parsed = validate(contentOwnerSchema, owner); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value));
  }
  private touch(content: ProjectContent, events: CoreChangeEvent[], reason: 'updated' | 'attachment'): void {
    requireNextRevision(content.revision);
    const table = content.kind === 'project' ? 'projects' : 'project_documents';
    const id = content.kind === 'project' ? content.projectId : content.id;
    const saved = this.ports.db.prepare(`UPDATE ${table} SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?`)
      .run(this.ports.now(), id, content.revision);
    if (saved.changes !== 1) throw new Error('Project content revision guard failed.');
    if (content.kind === 'project') events.push({ type: 'project.changed', projectId: id, revision: content.revision + 1, reason: 'notes' });
    else events.push({ type: 'project-document.changed', documentId: id, projectId: content.projectId, revision: content.revision + 1, reason });
  }
  private missing<T>(owner: ContentOwner, attachmentId: string): Result<T> {
    return reject({ code: 'CONTENT_ATTACHMENT_NOT_FOUND', owner, attachmentId, writeOutcome: 'not_committed', message: '此内容没有该附件。' });
  }
  private checkRemovals(owner: ContentOwner, content: ProjectContent, ids: string[]): Result<true> {
    for (const attachmentId of ids) if (!content.attachments.some((asset) => asset.id === attachmentId)) return this.missing(owner, attachmentId);
    return success(true);
  }
  private removeAttachments(owner: ContentOwner, ids: string[]): void {
    const { table, column } = attachmentOwners[owner.kind];
    for (const assetId of ids) {
      this.ports.db.prepare(`DELETE FROM ${table} WHERE ${column} = ? AND asset_id = ?`).run(owner.id, assetId);
      this.ports.db.prepare("UPDATE assets SET state = 'deleting' WHERE id = ?").run(assetId);
    }
  }
  saveNote(input: unknown): Result<ProjectNote> {
    const parsed = validate(saveProjectNoteSchema, input); if (!parsed.ok) return parsed;
    const { projectId, expectedRevision, markdown, removeAttachmentIds } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.findNote(projectId, expectedRevision); if (!current.ok) return current;
      const owner: ContentOwner = { kind: 'project', id: projectId };
      const checked = this.checkRemovals(owner, current.value, removeAttachmentIds); if (!checked.ok) return checked;
      if (markdown === current.value.markdown && !removeAttachmentIds.length) return current;
      markWrite();
      this.ports.db.prepare('INSERT INTO project_notes (project_id, markdown) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET markdown = excluded.markdown')
        .run(projectId, markdown);
      this.removeAttachments(owner, removeAttachmentIds);
      this.touch(current.value, events, 'updated');
      return this.findNote(projectId);
    });
  }
  createDocument(input: unknown): Result<ProjectDocument> {
    const parsed = validate(createProjectDocumentSchema, input); if (!parsed.ok) return parsed;
    const { id, projectId, title, markdown } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      if (this.ports.db.prepare('SELECT 1 FROM project_documents WHERE id = ?').get(id)) return reject({ code: 'DOCUMENT_ALREADY_EXISTS',
        documentId: id, writeOutcome: 'not_committed', message: '文档 ID 已存在，请读取现有文档。' });
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const timestamp = this.ports.now(); markWrite();
      this.ports.db.prepare(`INSERT INTO project_documents (id, project_id, title, title_search, markdown, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, projectId, title, normalizeDocumentQuery(title), markdown, timestamp, timestamp);
      events.push({ type: 'project-document.changed', documentId: id, projectId, revision: 1, reason: 'created' });
      return this.findDocument(id);
    });
  }
  listDocuments(input: unknown): Result<ProjectDocumentPage> {
    const parsed = validate(listProjectDocumentsSchema, input); if (!parsed.ok) return parsed;
    const { projectId, query, limit, cursor } = parsed.value;
    return this.ports.read(() => {
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const rows = this.ports.db.prepare(`SELECT id, project_id, title, revision, created_at, updated_at FROM project_documents
        WHERE project_id = @projectId AND instr(title_search, @query) > 0
        ${cursor ? 'AND (updated_at, id) < (@cursorTime, @cursorId)' : ''}
        ORDER BY updated_at DESC, id DESC LIMIT @limit`).all({ projectId, query, cursorTime: cursor?.updatedAt ?? null,
          cursorId: cursor?.id ?? null, limit: limit + 1 }) as DocumentSummaryRow[];
      const items = rows.slice(0, limit).map(fromSummary), last = items.at(-1);
      return success({ items, nextCursor: rows.length > limit && last ? { projectId, query, updatedAt: last.updatedAt, id: last.id } : null });
    });
  }
  updateDocument(input: unknown): Result<ProjectDocument> {
    const parsed = validate(updateProjectDocumentSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision, changes } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.findDocument(id, expectedRevision); if (!current.ok) return current;
      const owner: ContentOwner = { kind: 'document', id }, removeIds = changes.removeAttachmentIds ?? [];
      const checked = this.checkRemovals(owner, current.value, removeIds); if (!checked.ok) return checked;
      const title = changes.title ?? current.value.title, markdown = changes.markdown ?? current.value.markdown;
      if (title === current.value.title && markdown === current.value.markdown && !removeIds.length) return current;
      markWrite();
      this.ports.db.prepare('UPDATE project_documents SET title = ?, title_search = ?, markdown = ? WHERE id = ?')
        .run(title, normalizeDocumentQuery(title), markdown, id);
      this.removeAttachments(owner, removeIds);
      this.touch(current.value, events, 'updated');
      return this.findDocument(id);
    });
  }
  deleteDocument(input: unknown): Result<{ id: string; projectId: string }> {
    const parsed = validate(deleteProjectDocumentSchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const current = this.findDocument(id, expectedRevision); if (!current.ok) return current;
      requireNextRevision(expectedRevision); markWrite();
      this.removeAttachments({ kind: 'document', id }, current.value.attachments.map((asset) => asset.id));
      const deleted = this.ports.db.prepare('DELETE FROM project_documents WHERE id = ? AND revision = ?').run(id, expectedRevision);
      if (deleted.changes !== 1) throw new Error('Document deletion revision guard failed.');
      events.push({ type: 'project-document.changed', documentId: id, projectId: current.value.projectId,
        revision: expectedRevision + 1, reason: 'deleted' });
      return success({ id, projectId: current.value.projectId });
    });
  }
  private checkImportInside(owner: ContentOwner, revision: number, attachmentId: string, allowStaged = false): Result<ProjectContent> {
    const current = this.find(owner, revision); if (!current.ok) return current;
    const existing = this.ports.db.prepare('SELECT state FROM assets WHERE id = ?').get(attachmentId) as { state: string } | undefined;
    if (existing && !(allowStaged && existing.state === 'staging')) return reject({ code: 'CONTENT_ATTACHMENT_ALREADY_EXISTS',
      owner, attachmentId, writeOutcome: 'not_committed', message: '附件 ID 已存在，请重新读取内容确认结果。' });
    if (current.value.attachments.length >= NOTE_MAX_ATTACHMENTS) return reject({ code: 'CONTENT_ATTACHMENT_LIMIT', owner,
      writeOutcome: 'not_committed', message: '每篇内容最多 50 个附件。' });
    return current;
  }
  checkImport(owner: ContentOwner, revision: number, attachmentId: string): Result<ProjectContent> {
    const parsed = validate(importGuardSchema, { owner, expectedRevision: revision, attachmentId }); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.checkImportInside(parsed.value.owner, parsed.value.expectedRevision, parsed.value.attachmentId));
  }
  stage(owner: ContentOwner, revision: number, candidate: Attachment): Result<Attachment> {
    const parsed = validate(stageSchema, { owner, expectedRevision: revision, candidate }); if (!parsed.ok) return parsed;
    const value = parsed.value, asset = value.candidate;
    return this.ports.transaction((markWrite) => {
      const checked = this.checkImportInside(value.owner, value.expectedRevision, asset.id); if (!checked.ok) return checked;
      markWrite();
      this.ports.db.prepare(`INSERT INTO assets (id, original_name, byte_length, media_type, sha256, created_at, state)
        VALUES (?, ?, ?, ?, ?, ?, 'staging')`).run(asset.id, asset.originalName, asset.byteLength, asset.mediaType, asset.sha256, asset.createdAt);
      return success(asset);
    });
  }
  publish(owner: ContentOwner, revision: number, attachmentId: string): Result<ProjectContent> {
    const parsed = validate(importGuardSchema, { owner, expectedRevision: revision, attachmentId }); if (!parsed.ok) return parsed;
    const value = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const checked = this.checkImportInside(value.owner, value.expectedRevision, value.attachmentId, true); if (!checked.ok) return checked;
      markWrite();
      if (this.ports.db.prepare("UPDATE assets SET state = 'ready' WHERE id = ? AND state = 'staging'").run(value.attachmentId).changes !== 1)
        throw new Error('Missing staged attachment.');
      const { table, column } = attachmentOwners[value.owner.kind];
      this.ports.db.prepare(`INSERT INTO ${table} (${column}, asset_id) VALUES (?, ?)`).run(value.owner.id, value.attachmentId);
      this.touch(checked.value, events, 'attachment');
      return this.find(value.owner);
    });
  }
  resolve(input: unknown): Result<Attachment> {
    const parsed = validate(contentAttachmentLookupSchema, input); if (!parsed.ok) return parsed;
    const { owner, attachmentId } = parsed.value;
    return this.ports.read(() => {
      const current = this.find(owner); if (!current.ok) return current;
      const asset = current.value.attachments.find((item) => item.id === attachmentId);
      return asset ? success(asset) : this.missing(owner, attachmentId);
    });
  }
}
