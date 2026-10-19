import { constants } from 'node:fs';
import { lstat, open, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import { attachmentLookupSchema, ATTACHMENT_MAX_BYTES, externalLinkSchema, importAttachmentSchema, NOTE_MAX_ATTACHMENTS } from '../contracts/task-notes';
import type { AttachmentSelection } from '../contracts/task-notes';
import { parseNotesCoreReply, resolvedAttachmentSchema, validateTaskNotesInput } from '../contracts/task-notes-wire';
import type { NotesCoreOperation, TaskNotesOperation, TaskNotesReply } from '../contracts/task-notes-wire';
import { resultSchema, success, taskIdSchema } from '../contracts/result';
import { unavailable } from '../contracts/task-wire';
import { fileFailure } from '../core/task-notes-store';
import { AttachmentFileError, copyAttachment, fingerprint, inspectSource, syncDirectory } from '../core/attachment-files';
import type { SourceFingerprint } from '../core/attachment-files';

export const ATTACHMENT_SCHEME = 'reipanel-asset';
const SELECTION_LIFETIME_MS = 30 * 60 * 1000;
interface Selection { windowId: number; path: string; originalName: string; fingerprint: SourceFingerprint; expiresAt: number; busy: boolean }
export interface AttachmentHostPorts {
  request(operation: NotesCoreOperation, input: unknown): Promise<unknown>;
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
  private async core(operation: NotesCoreOperation, input: unknown) {
    return parseNotesCoreReply(operation, await this.ports.request(operation, input)) ?? unavailable();
  }
  private pruneSelections(): void {
    for (const [id, entry] of this.selections) if (entry.expiresAt <= this.now() || !this.ports.isWindowAlive(entry.windowId)) this.selections.delete(id);
  }
  async request(windowId: number, operation: TaskNotesOperation, input: unknown): Promise<TaskNotesReply> {
    const validated = validateTaskNotesInput(operation, input); if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId)) return unavailable();
    this.pruneSelections();
    try {
      switch (operation) {
        case 'get': return this.core('taskNotes.get', validated.value) as Promise<TaskNotesReply>;
        case 'save': return this.core('taskNotes.save', validated.value) as Promise<TaskNotesReply>;
        case 'chooseFiles': {
          const chosen = await this.ports.chooseFiles(windowId);
          if (this.closing || !chosen?.length || !this.ports.isWindowAlive(windowId)) return success({ canceled: true, files: [] });
          if (chosen.length > NOTE_MAX_ATTACHMENTS) return fileFailure('FILE_OPERATION_FAILED', '一次最多选择 50 个文件。');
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
        case 'importAttachment': {
          const value = importAttachmentSchema.parse(validated.value), selected = this.selections.get(value.selectionId);
          if (!selected || selected.windowId !== windowId || selected.busy) return fileFailure('SELECTION_EXPIRED', '文件选择已失效，请在当前窗口重新选择。');
          selected.busy = true;
          try {
            const result = await this.core('taskNotes.importFile', { taskId: value.taskId, expectedRevision: value.expectedRevision,
              attachmentId: value.attachmentId, originalName: selected.originalName, sourcePath: selected.path, fingerprint: selected.fingerprint });
            if (result.ok || result.error.code === 'OUTCOME_UNKNOWN') this.selections.delete(value.selectionId);
            return result as TaskNotesReply;
          } finally { selected.busy = false; }
        }
        case 'getPreview': case 'revealAttachment': case 'exportAttachment': {
          const lookup = attachmentLookupSchema.parse(validated.value);
          const parsed = resultSchema(resolvedAttachmentSchema).safeParse(await this.core('taskNotes.resolveFile', lookup));
          if (!parsed.success) return unavailable();
          const resolved = parsed.data; if (!resolved.ok) return resolved;
          if (this.closing || !this.ports.isWindowAlive(windowId))
            return operation === 'exportAttachment' ? success({ canceled: true }) : unavailable();
          const { attachment, path: filename } = resolved.value;
          if (operation === 'getPreview') {
            if (!attachment.mediaType.startsWith('image/')) return fileFailure('ATTACHMENT_PREVIEW_UNAVAILABLE', '此格式请在 Finder 中查看或另存副本。');
            let token = this.imageTokens.get(windowId);
            if (!token) { token = randomUUID(); this.imageTokens.set(windowId, token); }
            return success({ url: `${ATTACHMENT_SCHEME}://image/${lookup.taskId}/${lookup.attachmentId}?token=${token}`, mediaType: attachment.mediaType });
          }
          if (operation === 'revealAttachment') { this.ports.reveal(filename); return success({ done: true }); }
          const destination = await this.ports.chooseExport(windowId, attachment.originalName);
          if (this.closing || !destination || !this.ports.isWindowAlive(windowId)) return success({ canceled: true });
          if (!path.isAbsolute(destination)) return fileFailure('FILE_OPERATION_FAILED', '请选择有效的另存位置。');
          const canonicalTarget = path.join(await realpath(path.dirname(destination)), path.basename(destination));
          const relative = path.relative(await realpath(this.managedRoot), canonicalTarget);
          if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)))
            return fileFailure('FILE_OPERATION_FAILED', '请将副本保存在 reiPanel 管理目录之外。');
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
              return fileFailure('FILE_CHANGED', '内部附件副本已改变，未覆盖另存目标。');
            if (JSON.stringify(before) !== JSON.stringify(await targetFingerprint(destination)))
              return fileFailure('FILE_CHANGED', '另存目标在复制期间改变，请重新选择。');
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
      if (error instanceof AttachmentFileError) return fileFailure(error.code, error.message);
      if (operation === 'save' || operation === 'importAttachment') return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认附件操作结果，请重新读取备注。' } };
      return fileFailure('FILE_OPERATION_FAILED', '文件操作未完成，请重新选择或检查文件是否可用。');
    }
  }

  async imageResponse(request: Request & { initiatorOrigin?: string }): Promise<Response> {
    try {
      if (this.closing || request.method !== 'GET' || (request.initiatorOrigin && !['null', 'file://'].includes(request.initiatorOrigin))) return new Response(null, { status: 403 });
      const url = new URL(request.url), pieces = url.pathname.split('/');
      const token = url.searchParams.get('token');
      if (url.protocol !== ATTACHMENT_SCHEME + ':' || url.hostname !== 'image' || url.port || url.username || url.password
        || pieces.length !== 3 || url.hash || [...url.searchParams.keys()].join(',') !== 'token' || !token) return new Response(null, { status: 400 });
      const windowId = [...this.imageTokens.entries()].find(([windowId, value]) => value === token && this.ports.isWindowAlive(windowId))?.[0];
      if (windowId === undefined || !taskIdSchema.safeParse(pieces[1]).success || !taskIdSchema.safeParse(pieces[2]).success) return new Response(null, { status: 403 });
      const parsed = resultSchema(resolvedAttachmentSchema).safeParse(await this.core('taskNotes.resolveFile', { taskId: pieces[1], attachmentId: pieces[2] }));
      if (!parsed.success || !parsed.data.ok || !parsed.data.value.attachment.mediaType.startsWith('image/')) return new Response(null, { status: 404 });
      const { path: filename, attachment } = parsed.data.value;
      const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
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
