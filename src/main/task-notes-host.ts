import { constants } from 'node:fs';
import { PRODUCT_NAME } from '../contracts/product';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import { attachmentLookupSchema, ATTACHMENT_MAX_BYTES, externalLinkSchema, importAttachmentSchema, NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import type { AttachmentSelection } from '../contracts/task-notes';
import { parseNotesCoreReply, resolvedAttachmentSchema, validateTaskNotesInput } from '../contracts/task-notes-wire';
import type { NotesCoreOperation, TaskNotesOperation, TaskNotesReply } from '../contracts/task-notes-wire';
import { contentAttachmentLookupSchema, importContentAttachmentSchema } from '../contracts/project-content';
import { parseProjectContentCoreReply, validateProjectContentInput } from '../contracts/project-content-wire';
import type { ProjectContentCoreOperation, ProjectContentOperation, ProjectContentReply } from '../contracts/project-content-wire';
import { calendarImageLookupSchema, importCalendarImageSchema } from '../contracts/calendar-events';
import { parseCalendarEventsCoreReply, validateCalendarEventsInput } from '../contracts/calendar-events-wire';
import type { CalendarEventsCoreOperation, CalendarEventsOperation, CalendarEventsReply } from '../contracts/calendar-events-wire';
import { resultSchema, success, taskIdSchema } from '../contracts/result';
import { unavailable } from '../contracts/task-wire';
import { fileFailure } from '../core/task-notes-store';
import { AttachmentFileError, copyAttachment, fingerprint, inspectSource, syncDirectory } from '../core/attachment-files';
import type { SourceFingerprint } from '../core/attachment-files';

export const ATTACHMENT_SCHEME = 'reipanel-asset';
const SELECTION_LIFETIME_MS = 30 * 60 * 1000;
interface Selection { windowId: number; path: string; originalName: string; fingerprint: SourceFingerprint; expiresAt: number; busy: boolean }
export interface AttachmentHostPorts {
  request(operation: NotesCoreOperation | ProjectContentCoreOperation | CalendarEventsCoreOperation, input: unknown): Promise<unknown>;
  chooseFiles(windowId: number): Promise<string[] | null>;
  chooseExport(windowId: number, originalName: string): Promise<string | null>;
  reveal(path: string): void;
  openLink(url: string): Promise<void>;
  isWindowAlive(windowId: number): boolean;
}

export class TaskNotesHost {
  private closing = false;
  private readonly pendingExports = new Set<Promise<void>>();
  private readonly selections = new Map<string, Selection>();
  private readonly imageTokens = new Map<number, string>();
  constructor(private readonly ports: AttachmentHostPorts, private readonly managedRoot: string,
    private readonly now = () => Date.now()) {}
  async close(): Promise<void> {
    this.closing = true;
    this.selections.clear(); this.imageTokens.clear();
    await Promise.all(this.pendingExports);
  }
  releaseWindow(windowId: number): void {
    for (const [id, entry] of this.selections) if (entry.windowId === windowId) this.selections.delete(id);
    this.imageTokens.delete(windowId);
  }
  private async core(operation: NotesCoreOperation | ProjectContentCoreOperation | CalendarEventsCoreOperation, input: unknown) {
    let reply: unknown;
    try { reply = await this.ports.request(operation, operation.startsWith('calendarEvents.') ? structuredClone(input) : input); } catch { /* A missing write reply cannot prove rollback. */ }
    const parsed = operation.startsWith('calendarEvents.')
      ? parseCalendarEventsCoreReply(operation as CalendarEventsCoreOperation, reply, input)
      : operation.startsWith('projectContent.')
      ? parseProjectContentCoreReply(operation as ProjectContentCoreOperation, reply)
      : parseNotesCoreReply(operation as NotesCoreOperation, reply);
    if (parsed) return parsed;
    if (['taskNotes.save', 'taskNotes.importFile', 'projectContent.saveNote', 'projectContent.createDocument',
      'projectContent.updateDocument', 'projectContent.restoreDocumentVersion', 'projectContent.deleteDocument', 'projectContent.importFile',
      'calendarEvents.create', 'calendarEvents.update', 'calendarEvents.delete', 'calendarEvents.importFile'].includes(operation))
      return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认内容操作结果，请重新读取内容。' } } as const;
    return unavailable<never>();
  }
  private pruneSelections(): void {
    for (const [id, entry] of this.selections) if (entry.expiresAt <= this.now() || !this.ports.isWindowAlive(entry.windowId)) this.selections.delete(id);
  }
  request(windowId: number, operation: TaskNotesOperation, input: unknown): Promise<TaskNotesReply> {
    return this.handle(windowId, operation, input, 'notes') as Promise<TaskNotesReply>;
  }
  requestContent(windowId: number, operation: ProjectContentOperation, input: unknown): Promise<ProjectContentReply> {
    return this.handle(windowId, operation, input, 'content') as Promise<ProjectContentReply>;
  }
  requestCalendarEvents(windowId: number, operation: CalendarEventsOperation, input: unknown): Promise<CalendarEventsReply> {
    return this.handle(windowId, operation, input, 'calendar') as Promise<CalendarEventsReply>;
  }
  private async handle(windowId: number, operation: TaskNotesOperation | ProjectContentOperation | CalendarEventsOperation, input: unknown,
    domain: 'notes' | 'content' | 'calendar'): Promise<TaskNotesReply | ProjectContentReply | CalendarEventsReply> {
    const content = domain === 'content', calendar = domain === 'calendar';
    const validated = calendar ? validateCalendarEventsInput(operation as CalendarEventsOperation, input)
      : content ? validateProjectContentInput(operation as ProjectContentOperation, input)
      : validateTaskNotesInput(operation as TaskNotesOperation, input);
    if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId)) return unavailable<never>();
    this.pruneSelections();
    try {
      switch (operation) {
        case 'get': return await this.core(calendar ? 'calendarEvents.get' : 'taskNotes.get', validated.value) as TaskNotesReply | CalendarEventsReply;
        case 'save': return await this.core('taskNotes.save', validated.value) as TaskNotesReply;
        case 'create': case 'list': case 'update': case 'delete':
          return await this.core(`calendarEvents.${operation}`, validated.value) as CalendarEventsReply;
        case 'getNote': case 'saveNote': case 'createDocument': case 'getDocument': case 'listDocuments':
        case 'listDocumentVersions': case 'getDocumentVersion': case 'restoreDocumentVersion':
        case 'updateDocument': case 'deleteDocument':
          return await this.core(`projectContent.${operation}`, validated.value) as ProjectContentReply;
        case 'chooseFiles': case 'chooseImages': {
          const chosen = await this.ports.chooseFiles(windowId);
          if (this.closing || !chosen?.length || !this.ports.isWindowAlive(windowId)) return success({ canceled: true, files: [] });
          if (chosen.length > NOTE_MAX_ATTACHMENTS) return fileFailure<never>('FILE_OPERATION_FAILED', '一次最多选择 50 个文件。');
          const inspected = await Promise.all(chosen.map(async (filename) => ({ filename, info: await inspectSource(filename) })));
          for (const [id, entry] of this.selections) if (entry.windowId === windowId && !entry.busy) this.selections.delete(id);
          if (this.closing || !this.ports.isWindowAlive(windowId)) return success({ canceled: true, files: [] });
          const files: AttachmentSelection['files'] = [];
          for (const { filename, info } of inspected) {
            const selectionId = randomUUID(), originalName = path.basename(filename);
            this.selections.set(selectionId, { windowId, path: filename, originalName, fingerprint: info, expiresAt: this.now() + SELECTION_LIFETIME_MS, busy: false });
            files.push({ selectionId, originalName, byteLength: info.size });
          }
          return success({ canceled: false, files });
        }
        case 'importAttachment': case 'importImage': {
          const value = calendar ? importCalendarImageSchema.parse(validated.value)
            : content ? importContentAttachmentSchema.parse(validated.value) : importAttachmentSchema.parse(validated.value);
          const selected = this.selections.get(value.selectionId);
          if (!selected || selected.windowId !== windowId || selected.busy) return fileFailure<never>('SELECTION_EXPIRED', '文件选择已失效，请在当前窗口重新选择。');
          selected.busy = true;
          try {
            const owner = 'eventId' in value ? { eventId: value.eventId, imageId: value.imageId,
              ...(value.target === undefined ? {} : { target: value.target }) }
              : { ...('owner' in value ? { owner: value.owner } : { taskId: value.taskId }), attachmentId: value.attachmentId };
            const result = await this.core(calendar ? 'calendarEvents.importFile' : content ? 'projectContent.importFile' : 'taskNotes.importFile',
              { ...owner, expectedRevision: value.expectedRevision,
                originalName: selected.originalName, sourcePath: selected.path, fingerprint: selected.fingerprint });
            if (result.ok || result.error.code === 'OUTCOME_UNKNOWN') this.selections.delete(value.selectionId);
            return result as TaskNotesReply | ProjectContentReply | CalendarEventsReply;
          } finally { selected.busy = false; }
        }
        case 'getPreview': case 'revealAttachment': case 'exportAttachment': case 'revealImage': case 'exportImage': {
          const lookup = calendar ? calendarImageLookupSchema.parse(validated.value)
            : content ? contentAttachmentLookupSchema.parse(validated.value) : attachmentLookupSchema.parse(validated.value);
          const parsed = resultSchema(resolvedAttachmentSchema).safeParse(await this.core(calendar ? 'calendarEvents.resolveFile'
            : content ? 'projectContent.resolveFile' : 'taskNotes.resolveFile', lookup));
          if (!parsed.success) return unavailable<never>();
          const resolved = parsed.data; if (!resolved.ok) return resolved;
          if (this.closing || !this.ports.isWindowAlive(windowId))
            return operation === 'exportAttachment' || operation === 'exportImage' ? success({ canceled: true }) : unavailable<never>();
          const { attachment, path: filename } = resolved.value;
          if (operation === 'getPreview') {
            if (!attachment.mediaType.startsWith('image/')) return fileFailure<never>('ATTACHMENT_PREVIEW_UNAVAILABLE', '此格式请在 Finder 中查看或另存副本。');
            let token = this.imageTokens.get(windowId);
            if (!token) { token = randomUUID(); this.imageTokens.set(windowId, token); }
            const ownerPath = 'eventId' in lookup ? `calendar-event/${lookup.eventId}`
              : 'owner' in lookup ? `${lookup.owner.kind}/${lookup.owner.id}` : lookup.taskId;
            const attachmentId = 'imageId' in lookup ? lookup.imageId : lookup.attachmentId;
            return success({ url: `${ATTACHMENT_SCHEME}://image/${ownerPath}/${attachmentId}?token=${token}`, mediaType: attachment.mediaType });
          }
          if (operation === 'revealAttachment' || operation === 'revealImage') { this.ports.reveal(filename); return success({ done: true }); }
          const destination = await this.ports.chooseExport(windowId, attachment.originalName);
          if (this.closing || !destination || !this.ports.isWindowAlive(windowId)) return success({ canceled: true });
          if (!path.isAbsolute(destination)) return fileFailure<never>('FILE_OPERATION_FAILED', '请选择有效的另存位置。');
          const canonicalTarget = path.join(await realpath(path.dirname(destination)), path.basename(destination));
          const relative = path.relative(await realpath(this.managedRoot), canonicalTarget);
          if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)))
            return fileFailure<never>('FILE_OPERATION_FAILED', `请将副本保存在 ${PRODUCT_NAME} 管理目录之外。`);
          if (this.closing || !this.ports.isWindowAlive(windowId)) return success({ canceled: true });
          const temporary = path.join(path.dirname(destination), '.reipanel-export-' + randomUUID() + '.tmp');
          let published = false;
          let finish!: () => void;
          const finished = new Promise<void>((resolve) => { finish = resolve; });
          this.pendingExports.add(finished);
          try {
            const before = await targetFingerprint(destination);
            const copied = await copyAttachment(filename, temporary);
            if (copied.sha256 !== attachment.sha256 || copied.byteLength !== attachment.byteLength)
              return fileFailure<never>('FILE_CHANGED', '内部附件副本已改变，未覆盖另存目标。');
            if (JSON.stringify(before) !== JSON.stringify(await targetFingerprint(destination)))
              return fileFailure<never>('FILE_CHANGED', '另存目标在复制期间改变，请重新选择。');
            await rename(temporary, destination); published = true;
            await syncDirectory(path.dirname(destination));
            return success({ canceled: false });
          } catch (error) {
            if (published) return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '文件已写入，但无法确认完整落盘，请检查另存目标。' } };
            throw error;
          } finally {
            await rm(temporary, { force: true }).catch(() => {});
            finish(); this.pendingExports.delete(finished);
          }
        }
        case 'openLink': {
          const { url } = externalLinkSchema.parse(validated.value); await this.ports.openLink(url); return success({ done: true });
        }
      }
    } catch (error) {
      if (error instanceof AttachmentFileError) return fileFailure<never>(error.code, error.message);
      if (['save', 'saveNote', 'createDocument', 'updateDocument', 'deleteDocument', 'importAttachment', 'create', 'update', 'delete', 'importImage'].includes(operation)) return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认附件操作结果，请重新读取内容。' } };
      return fileFailure<never>('FILE_OPERATION_FAILED', '文件操作未完成，请重新选择或检查文件是否可用。');
    }
  }

  async imageResponse(request: Request & { initiatorOrigin?: string }): Promise<Response> {
    try {
      if (this.closing || request.method !== 'GET' || (request.initiatorOrigin && !['null', 'file://'].includes(request.initiatorOrigin))) return new Response(null, { status: 403 });
      const url = new URL(request.url), pieces = url.pathname.split('/');
      const token = url.searchParams.get('token');
      if (url.protocol !== ATTACHMENT_SCHEME + ':' || url.hostname !== 'image' || url.port || url.username || url.password
        || (pieces.length !== 3 && pieces.length !== 4) || url.hash || [...url.searchParams.keys()].join(',') !== 'token' || !token) return new Response(null, { status: 400 });
      const windowId = [...this.imageTokens.entries()].find(([windowId, value]) => value === token && this.ports.isWindowAlive(windowId))?.[0];
      const namedOwner = pieces.length === 4, calendar = namedOwner && pieces[1] === 'calendar-event';
      const ownerId = pieces[namedOwner ? 2 : 1], attachmentId = pieces[namedOwner ? 3 : 2];
      if (windowId === undefined || (namedOwner && !calendar && pieces[1] !== 'project' && pieces[1] !== 'document')
        || !taskIdSchema.safeParse(ownerId).success || !taskIdSchema.safeParse(attachmentId).success) return new Response(null, { status: 403 });
      const lookup = calendar ? { eventId: ownerId, imageId: attachmentId }
        : namedOwner ? { owner: { kind: pieces[1], id: ownerId }, attachmentId } : { taskId: ownerId, attachmentId };
      const parsed = resultSchema(resolvedAttachmentSchema).safeParse(await this.core(calendar ? 'calendarEvents.resolveFile'
        : namedOwner ? 'projectContent.resolveFile' : 'taskNotes.resolveFile', lookup));
      if (this.closing || this.imageTokens.get(windowId) !== token || !this.ports.isWindowAlive(windowId)) return new Response(null, { status: 403 });
      if (!parsed.success || !parsed.data.ok || !parsed.data.value.attachment.mediaType.startsWith('image/')) return new Response(null, { status: 404 });
      const { path: filename, attachment } = parsed.data.value;
      const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (this.closing || this.imageTokens.get(windowId) !== token || !this.ports.isWindowAlive(windowId)) { await file.close(); return new Response(null, { status: 403 }); }
        if (!info.isFile() || info.size !== attachment.byteLength || info.size > ATTACHMENT_MAX_BYTES) { await file.close(); return new Response(null, { status: 404 }); }
        const body = Readable.toWeb(file.createReadStream({ autoClose: true }));
        return new Response(body as ReadableStream<Uint8Array>, { headers: { 'Content-Type': attachment.mediaType,
          'Content-Length': String(attachment.byteLength), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': 'inline' } });
      } catch (error) { await file.close(); throw error; }
    } catch { return new Response(null, { status: 404 }); }
  }
}
async function targetFingerprint(filename: string): Promise<SourceFingerprint | null> {
  try { const info = await lstat(filename); if (!info.isFile() || info.isSymbolicLink()) throw new AttachmentFileError('FILE_UNAVAILABLE', '另存目标必须是普通文件。'); return fingerprint(info); }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null; throw error; }
}
