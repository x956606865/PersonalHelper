import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ATTACHMENT_MAX_BYTES } from '../contracts/task-notes';
import type { Attachment } from '../contracts/task-notes';
import { taskIdSchema } from '../contracts/result';
import { detectAttachmentMediaType } from './attachment-content';

export class AttachmentFileError extends Error {
  constructor(readonly code: 'FILE_UNAVAILABLE' | 'FILE_CHANGED' | 'FILE_TOO_LARGE' | 'FILE_OPERATION_FAILED', message: string) { super(message); }
}
export interface SourceFingerprint { size: number; mtimeMs: number; ctimeMs: number; dev: number; ino: number }
export const fingerprint = (info: SourceFingerprint): SourceFingerprint =>
  ({ size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, dev: info.dev, ino: info.ino });
const sameFile = (a: SourceFingerprint, b: SourceFingerprint) => Object.keys(a).every((key) => a[key as keyof SourceFingerprint] === b[key as keyof SourceFingerprint]);
export async function inspectSource(sourcePath: string): Promise<SourceFingerprint> {
  if (!path.isAbsolute(sourcePath)) throw new AttachmentFileError('FILE_UNAVAILABLE', '请选择本机文件。');
  const info = await lstat(sourcePath);
  if (!info.isFile() || info.isSymbolicLink()) throw new AttachmentFileError('FILE_UNAVAILABLE', '只支持普通文件，不支持目录或符号链接。');
  if (info.size > ATTACHMENT_MAX_BYTES) throw new AttachmentFileError('FILE_TOO_LARGE', '单个附件不能超过 100 MiB。');
  return fingerprint(info);
}
export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function copyAttachment(sourcePath: string, destination: string, expected?: SourceFingerprint): Promise<{
  byteLength: number; sha256: string; mediaType: Attachment['mediaType'];
}> {
  let source: FileHandle | undefined; let output: FileHandle | undefined;
  try {
    const before = await inspectSource(sourcePath);
    if (expected && !sameFile(before, expected)) throw new AttachmentFileError('FILE_CHANGED', '文件在选择后已改变，请重新选择。');
    source = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = await source.stat();
    if (!opened.isFile() || !sameFile(before, fingerprint(opened))) throw new AttachmentFileError('FILE_CHANGED', '来源文件已改变，请重新选择。');
    output = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const hash = createHash('sha256'); let count = 0; let head = Buffer.alloc(0);
    for await (const chunk of source.createReadStream({ autoClose: false, highWaterMark: 64 * 1024 })) {
      const bytes = chunk as Buffer; count += bytes.length;
      if (count > ATTACHMENT_MAX_BYTES) throw new AttachmentFileError('FILE_TOO_LARGE', '单个附件不能超过 100 MiB。');
      if (head.length < 32) head = Buffer.concat([head, bytes.subarray(0, 32 - head.length)]);
      hash.update(bytes);
      await output.writeFile(bytes);
    }
    const after = await source.stat();
    const currentPath = await inspectSource(sourcePath);
    if (count !== before.size || !sameFile(before, fingerprint(after)) || !sameFile(before, currentPath))
      throw new AttachmentFileError('FILE_CHANGED', '复制期间来源文件已改变，请重新选择。');
    await output.sync();
    return { byteLength: count, sha256: hash.digest('hex'), mediaType: detectAttachmentMediaType(head) };
  } finally { await output?.close(); await source?.close(); }
}

export class AttachmentFiles {
  private root = '';
  constructor(private readonly configuredRoot: string) {
    if (!path.isAbsolute(configuredRoot)) throw new Error('Attachment root must be absolute.');
  }
  async initialize(): Promise<void> {
    await mkdir(this.configuredRoot, { recursive: true, mode: 0o700 });
    if ((await lstat(this.configuredRoot)).isSymbolicLink()) throw new Error('Attachment root cannot be a symlink.');
    this.root = await realpath(this.configuredRoot);
    await mkdir(path.join(this.root, '.staging'), { recursive: true, mode: 0o700 });
    await this.directory(path.join(this.root, '.staging'));
  }
  private id(value: string): string { return taskIdSchema.parse(value); }
  private location(id: string, staging = false): string {
    if (!this.root) throw new Error('Attachment files are not initialized.');
    return path.join(this.root, ...(staging ? ['.staging'] : []), this.id(id));
  }
  private async directory(directory: string): Promise<void> {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory)
      throw new AttachmentFileError('FILE_UNAVAILABLE', '附件目录不可用。');
  }
  async stage(id: string, sourcePath: string, expected?: SourceFingerprint) {
    const directory = this.location(id, true);
    await this.directory(path.dirname(directory));
    try { await lstat(this.location(id)); throw new AttachmentFileError('FILE_OPERATION_FAILED', '附件目标已存在。'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    await mkdir(directory, { mode: 0o700 });
    try { return await copyAttachment(sourcePath, path.join(directory, 'content'), expected); }
    catch (error) { await rm(directory, { recursive: true, force: true }).catch(() => {}); throw error; }
  }
  async publish(id: string): Promise<void> {
    const source = this.location(id, true), destination = this.location(id);
    await this.directory(source);
    try { await lstat(destination); throw new AttachmentFileError('FILE_OPERATION_FAILED', '附件目标已存在。'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    await rename(source, destination);
    await syncDirectory(this.root);
    await syncDirectory(path.join(this.root, '.staging'));
  }
  async resolve(asset: Attachment): Promise<string> {
    const directory = this.location(asset.id);
    await this.directory(directory);
    const filename = path.join(directory, 'content');
    const info = await inspectSource(filename);
    if (info.size !== asset.byteLength) throw new AttachmentFileError('FILE_CHANGED', '内部附件副本已改变。');
    return filename;
  }
  async remove(id: string): Promise<void> {
    await this.directory(this.root); await this.directory(path.join(this.root, '.staging'));
    // rm unlinks symlinks; it does not follow them into a user directory.
    await rm(this.location(id, true), { recursive: true, force: true });
    await rm(this.location(id), { recursive: true, force: true });
    await syncDirectory(this.root);
  }
  async removeStaging(id: string): Promise<void> {
    await this.directory(path.join(this.root, '.staging'));
    await rm(this.location(id, true), { recursive: true, force: true });
  }
  async cleanAbandonedStaging(): Promise<void> {
    const directory = path.join(this.root, '.staging');
    await this.directory(directory);
    for (const name of await readdir(directory)) if (taskIdSchema.safeParse(name).success) await this.removeStaging(name);
  }
}
