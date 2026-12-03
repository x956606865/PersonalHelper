import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { contentWriteSchema, documentCategorySchema, documentCursorSchema, documentModuleSchema,
  projectDocumentPageSchema, projectDocumentSchema } from '../contracts/project-content';
import type { ProjectDocument } from '../contracts/project-content';
import { organizationNameSchema } from '../contracts/organization';
import { revisionSchema, taskIdSchema, type Result } from '../contracts/result';
import { attachmentNameSchema, markdownSchema } from '../contracts/task-notes';
import { resolvedAttachmentSchema } from '../contracts/task-notes-wire';
import { detectAttachmentMediaType } from '../core/attachment-content';

import { knowledgeSourcePathSchema } from '../contracts/project-knowledge-import';
import { knowledgeDocumentId } from './project-knowledge-import';

const documentKey = { id: taskIdSchema.optional(), sourcePath: knowledgeSourcePathSchema.optional() };
function resolveDocumentId(projectId: string, key: {id?: string; sourcePath?: string}) {
  if (key.sourcePath === undefined) {
    if (key.id) return key.id;
    throw new Error('请提供文档 ID 或来源路径 sourcePath。');
  }
  const id = knowledgeDocumentId(projectId, key.sourcePath);
  if (key.id && key.id !== id) throw new Error('文档 ID 与来源路径不一致。');
  return id;
}

type DocumentOperation = 'projectContent.listDocuments' | 'projectContent.getDocument' | 'projectContent.updateDocument' |
  'projectContent.createDocument' | 'projectContent.importFile' | 'projectContent.resolveFile';
type DocumentInvoke = (operation: DocumentOperation, input: unknown) => Promise<Result<unknown>>;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const reply = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
function valueOf(result: Result<unknown>) {
  if (!result.ok) throw new Error(result.error.code + ' ' + result.error.message);
  return result.value;
}
function writeReceipt(doc: ProjectDocument) {
  return { id: doc.id, projectId: doc.projectId, title: doc.title, category: doc.category ?? 'general',
    module: doc.module ?? '', revision: doc.revision };
}

export async function readDocumentImage(projectId:string, id:string, attachmentId:string,
  invoke:(operation:'projectContent.resolveFile',input:unknown)=>Promise<Result<unknown>>) {
  const file = resolvedAttachmentSchema.parse(valueOf(await invoke('projectContent.resolveFile', { owner: { kind: 'document', id, projectId }, attachmentId })));
  if (!['image/png', 'image/jpeg'].includes(file.attachment.mediaType) || file.attachment.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('仅支持 2 MiB 以内的 PNG 或 JPEG 图片。');
  }
  const bytes = await readFile(file.path).catch(() => { throw new Error('文档图片副本不可用。'); });
  return { content: [{ type: 'image' as const, data: bytes.toString('base64'), mimeType: file.attachment.mediaType }] };
}

export function registerKnowledgeDocs(server: McpServer, projectId: string, invoke: DocumentInvoke,
  recordMirror?: (sourcePath: string, markdown: string) => Promise<void>) {
  const get = (id: string) => invoke('projectContent.getDocument', { projectId, id });
  server.registerTool('search_documents', {
    description: 'Search this project by title, Markdown body and module. Use space-separated substring keywords, category and/or exact module. Omit query to browse. Returns summaries with snippets and a pagination cursor.',
    inputSchema: z.strictObject({ query: z.string().max(200).optional(), category: documentCategorySchema.optional(),
      module: documentModuleSchema.optional(), limit: z.number().int().min(1).max(100).default(30),
      cursor: documentCursorSchema.nullable().optional() }),
  }, async input => {
    const page = projectDocumentPageSchema.parse(valueOf(await invoke('projectContent.listDocuments', { ...input, projectId, scope: 'content' })));
    return reply({ ...page, items: page.items.map(item => ({ ...item, category: item.category ?? 'general' })) });
  });

  server.registerTool('get_document', {
    description: 'Read the current project document, by ID or by its repository-relative sourcePath under ai-wiki/, aiwiki/, doc/ or docs/, including Markdown, revision and attachments. Use revision for subsequent writes.',
    inputSchema: z.strictObject(documentKey),
  }, async key => {
    const id = resolveDocumentId(projectId, key);
    const doc = projectDocumentSchema.parse(valueOf(await get(id)));
    return reply({ ...doc, category: doc.category ?? 'general' });
  });

  server.registerTool('save_document', {
    description: 'Write a categorized Markdown document in this project. Search first. For repository documents provide sourcePath instead of a UUID to update the same document as the importer. For other documents use a stable lowercase UUID v4. Create with expectedRevision 0. Update with the revision from get_document. Reuse the same ID and content on retry. Diagrams may use fenced Mermaid source or attachment image Markdown. If module is omitted, preserve its current value.',
    inputSchema: z.strictObject({ ...documentKey, expectedRevision: z.number().int().nonnegative(), title: organizationNameSchema,
      markdown: markdownSchema, category: documentCategorySchema, module: documentModuleSchema.optional() }),
  }, async ({ id: explicitId, sourcePath, expectedRevision, ...fields }) => {
    const id = resolveDocumentId(projectId, {id:explicitId, sourcePath});
    const savedReply = async (doc: ProjectDocument) => {
      if (sourcePath) await recordMirror?.(sourcePath, doc.markdown);
      return reply(writeReceipt(doc));
    };
    const lookup = await get(id);
    if (!lookup.ok && lookup.error.code !== 'DOCUMENT_NOT_FOUND') valueOf(lookup);
    if (!lookup.ok && expectedRevision === 0) {
      const created = await invoke('projectContent.createDocument', { source: 'mcp', projectId, id, ...fields });
      if (created.ok) return savedReply(projectDocumentSchema.parse(created.value));
      if (created.error.code !== 'DOCUMENT_ALREADY_EXISTS') valueOf(created);
    }
    const doc = projectDocumentSchema.parse(valueOf(lookup.ok ? lookup : await get(id)));
    if (doc.title === fields.title && doc.markdown === fields.markdown && (doc.category ?? 'general') === fields.category &&
        (fields.module === undefined || (doc.module ?? '') === fields.module)) return savedReply(doc);
    if (expectedRevision !== doc.revision) throw new Error('DOCUMENT_CONFLICT 请重新读取文档并合并改动。');
    const saved = contentWriteSchema.parse(valueOf(await invoke('projectContent.updateDocument', { source: 'mcp', id, projectId, expectedRevision, changes: fields })));
    return savedReply(projectDocumentSchema.parse(saved.content));
  });

  server.registerTool('get_document_image', {
    description: 'Read a PNG or JPEG diagram attached to this project document (up to 2 MiB). Returns the image itself.',
    inputSchema: z.strictObject({ id: taskIdSchema, attachmentId: taskIdSchema }),
  }, async ({ id, attachmentId }) => {
    return readDocumentImage(projectId,id,attachmentId,invoke);
  });

  server.registerTool('attach_document_image', {
    description: 'Upload a PNG or JPEG (up to 2 MiB) to an existing document using base64. Supply a stable attachment UUID v4. Returns the revision and Markdown image reference for save_document.',
    inputSchema: z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, attachmentId: taskIdSchema,
      fileName: attachmentNameSchema.refine(name => !name.includes('\\')), base64: z.base64().min(1).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4) }),
  }, async ({ id, expectedRevision, attachmentId, fileName, base64 }) => {
    const doc = projectDocumentSchema.parse(valueOf(await get(id)));
    const data = Buffer.from(base64, 'base64');
    const mediaType = detectAttachmentMediaType(data.subarray(0, 64));
    if (data.length > MAX_IMAGE_BYTES || !['image/png', 'image/jpeg'].includes(mediaType)) throw new Error('请提供 2 MiB 以内的 PNG 或 JPEG 图片。');
    const markdown = '![图例](attachment:' + attachmentId + ')';
    const existing = doc.attachments.find(image => image.id === attachmentId);
    if (existing) {
      if (existing.originalName !== fileName || existing.sha256 !== createHash('sha256').update(data).digest('hex')) {
        throw new Error('这个附件 ID 已用于其他图片。');
      }
      return reply({ id, revision: doc.revision, attachmentId, markdown });
    }
    const directory = await mkdtemp(join(tmpdir(), 'rei-document-image-'));
    try {
      const sourcePath = join(directory, 'image');
      await writeFile(sourcePath, data, { mode: 0o600 });
      const saved = contentWriteSchema.parse(valueOf(await invoke('projectContent.importFile', { source: 'mcp', owner: { kind: 'document', id, projectId },
        expectedRevision, attachmentId, originalName: fileName, sourcePath })));
      return reply({ id, revision: saved.content.revision, attachmentId, markdown });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
