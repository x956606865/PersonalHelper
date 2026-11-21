import { constants, watch } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { lstat, realpath, open, mkdir, link, unlink, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { envTextSchema } from '../contracts/env';
import type { EnvSnapshot } from '../contracts/env';
import { taskIdSchema } from '../contracts/result';
import type { EnvOriginal, EnvTargetLocation, EnvTargetRecord, EnvTemporary } from './env-store';
import { sameEnvSnapshot } from './env-store';

export type EnvFilePoint = 'after-initial-read' | 'original-stage-written' | 'before-original-publish' | 'after-original-publish'
  | 'before-target-stage' | 'target-stage-created' | 'target-stage-written' | 'target-stage-synced'
  | 'before-target-rename' | 'after-target-rename' | 'before-target-directory-sync' | 'after-target-directory-sync';
export class EnvFileError extends Error {
  constructor(readonly code: 'ENV_PATH_UNSUPPORTED' | 'ENV_PATH_CHANGED' | 'ENV_ENCODING'
    | 'ENV_ORIGINAL_UNAVAILABLE' | 'FILE_CHANGED' | 'FILE_UNAVAILABLE' | 'FILE_OPERATION_FAILED', message: string) { super(message); }
}
export type EnvLocation = Omit<EnvTargetLocation, 'id' | 'projectId'>;
export interface EnvRead { snapshot: EnvSnapshot; bytes: Buffer | null; text: string | null }
export interface EnvWatch { close(): void; degraded?: boolean }
export const envDigest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const identity = (info: BigIntStats) => `${info.dev}:${info.ino}`;
const sameFile = (a: BigIntStats, b: BigIntStats) => identity(a) === identity(b) && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode && a.uid === b.uid && a.nlink === b.nlink;
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const within = (root: string, filename: string) => { const relative = path.relative(root, filename); return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); };
export function decodeEnv(bytes: Uint8Array): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!envTextSchema.safeParse(text).success) throw new Error('encoding');
    return text;
  } catch { throw new EnvFileError('ENV_ENCODING', 'ENV encoding: 需要有效 UTF-8 且不含 NUL。'); }
}

export class EnvFiles {
  private root = '';
  private originals = '';
  private originalsIdentity = '';
  constructor(private readonly dataDirectory: string, private readonly options: {
    fault?: (point: EnvFilePoint) => void | Promise<void>;
    watch?: (directory: string, changed: (filename?: string | null) => void, failed: () => void) => EnvWatch;
  } = {}) {}
  async initialize(): Promise<void> {
    if (!path.isAbsolute(this.dataDirectory)) throw new EnvFileError('ENV_PATH_UNSUPPORTED', '数据目录必须是绝对路径。');
    await this.privateDirectory(this.dataDirectory);
    this.root = await realpath(this.dataDirectory);
    this.originals = path.join(this.root, 'env-originals');
    await this.privateDirectory(this.originals);
    this.originalsIdentity = identity(await lstat(this.originals, { bigint: true }));
  }
  private async privateDirectory(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== 'win32' && info.uid !== BigInt(process.getuid!())))
      throw new EnvFileError('ENV_PATH_UNSUPPORTED', '备份目录必须由当前用户拥有且不能为链接。');
    // The app-data backup directory inherits the current profile's ACL on Windows.
    if (process.platform === 'win32') return;
    const handle = await open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (identity(await handle.stat({ bigint: true })) !== identity(info)) throw new EnvFileError('ENV_PATH_CHANGED', '备份目录已改变。');
      await handle.chmod(0o700);
    } finally { await handle.close(); }
  }
  private regular(info: BigIntStats): void {
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.uid !== BigInt(process.getuid!()))
      throw new EnvFileError('ENV_PATH_UNSUPPORTED', '只支持当前用户拥有的普通单链接文件。');
  }
  private async caseInsensitive(directory: string): Promise<boolean> {
    // A case alias of an existing directory identifies this volume without creating probe files.
    let probe = directory;
    while (probe !== path.dirname(probe)) {
      const base = path.basename(probe);
      const changed = base.replace(/[a-zA-Z]/, c => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
      if (changed !== base) {
        try {
          const [original, alternate] = await Promise.all([lstat(probe, { bigint: true }),
            lstat(path.join(path.dirname(probe), changed), { bigint: true })]);
          return identity(original) === identity(alternate);
        } catch (error) { if (errorCode(error) === 'ENOENT') return false; throw error; }
      }
      const up = path.dirname(probe);
      if ((await lstat(up, { bigint: true })).dev !== (await lstat(probe, { bigint: true })).dev) return false;
      probe = up;
    }
    return false;
  }
  async inspectLocation(sourcePath: string): Promise<EnvLocation> {
    if (!this.root || !path.isAbsolute(sourcePath) || sourcePath.includes('\0') || path.basename(sourcePath) === '')
      throw new EnvFileError('ENV_PATH_UNSUPPORTED', '请选择绝对文件位置。');
    const parentPath = await realpath(path.dirname(sourcePath));
    const parent = await lstat(parentPath, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw new EnvFileError('ENV_PATH_UNSUPPORTED', '父目录不可用。');
    let canonicalPath = path.join(parentPath, path.basename(sourcePath));
    if (within(this.root, canonicalPath)) throw new EnvFileError('ENV_PATH_UNSUPPORTED', '不能接管工作台内部数据文件。');
    try { const info = await lstat(canonicalPath, { bigint: true }); this.regular(info); canonicalPath = await realpath(canonicalPath); }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
    const insensitive = await this.caseInsensitive(parentPath);
    const basename = path.basename(canonicalPath).normalize('NFC');
    return { canonicalPath, parentPath, parentIdentity: identity(parent),
      locationKey: `${identity(parent)}:${insensitive ? basename.toLowerCase() : basename}` };
  }
  /** A published original and its staging hard link have the same inode. Together with
   * its directory, this identifies the registered volume when macOS renumbers devices. */
  async remountedDevice(record: EnvTargetRecord): Promise<string | null> {
    const staged = record.originalStaging;
    if (!staged || record.target.initialization !== 'ready') return null;
    const [oldDevice, parentInode] = record.parentIdentity.split(':');
    try {
      const parent = await lstat(record.parentPath, { bigint: true });
      if (String(parent.dev) === oldDevice || String(parent.ino) !== parentInode || !parent.isDirectory()
        || await realpath(record.parentPath) !== record.parentPath) return null;
      const directory = await this.originalDirectory(record.id);
      if (path.dirname(staged.path) !== directory || await realpath(directory) !== directory) return null;
      const backupDir = await lstat(directory, { bigint: true });
      const original = await lstat(path.join(directory, 'original'), { bigint: true });
      if (!original.isFile() || parent.dev !== backupDir.dev || parent.dev !== original.dev
        || staged.parentIdentity !== `${oldDevice}:${backupDir.ino}` || staged.identity !== `${oldDevice}:${original.ino}`) return null;
      return String(parent.dev);
    } catch { return null; }
  }
  async checkParent(location: EnvLocation): Promise<void> {
    try {
      const info = await lstat(location.parentPath, { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink() || identity(info) !== location.parentIdentity
        || await realpath(location.parentPath) !== location.parentPath
        || path.dirname(location.canonicalPath) !== location.parentPath)
        throw new Error('changed');
    } catch { throw new EnvFileError('ENV_PATH_CHANGED', '目标父目录已改变，请检查原位置。'); }
  }
  async readStrict(location: EnvLocation): Promise<EnvRead> {
    await this.checkParent(location);
    let before: BigIntStats;
    try { before = await lstat(location.canonicalPath, { bigint: true }); }
    catch (error) { if (errorCode(error) === 'ENOENT') return { snapshot: { state: 'missing' }, bytes: null, text: null }; throw error; }
    this.regular(before);
    let handle: FileHandle | undefined;
    try {
      handle = await open(location.canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await handle.stat({ bigint: true });
      this.regular(opened);
      if (!sameFile(before, opened)) throw new EnvFileError('FILE_CHANGED', '读取前文件已改变。');
      const bytes = await handle.readFile();
      const after = await handle.stat({ bigint: true });
      const named = await lstat(location.canonicalPath, { bigint: true });
      await this.checkParent(location);
      if (!sameFile(before, after) || !sameFile(before, named) || BigInt(bytes.length) !== before.size)
        throw new EnvFileError('FILE_CHANGED', '读取期间文件已改变，请刷新。');
      return { snapshot: { state: 'present', digest: envDigest(bytes), bytes: bytes.length, identity: identity(after),
        mode: Number(after.mode & 0o777n) }, bytes, text: decodeEnv(bytes) };
    } finally { await handle?.close(); }
  }
  async read(location: EnvLocation): Promise<EnvRead> {
    try { return await this.readStrict(location); }
    catch (error) {
      const reason = error instanceof EnvFileError ? error.code === 'ENV_PATH_CHANGED' ? 'path_changed'
        : error.code === 'ENV_ENCODING' ? 'encoding' : error.code === 'ENV_PATH_UNSUPPORTED' ? 'unsupported' : 'io'
        : ['EACCES', 'EPERM'].includes(errorCode(error) ?? '') ? 'permission' : 'io';
      return { snapshot: { state: 'unavailable', reason }, bytes: null, text: null };
    }
  }
  async initialRead(location: EnvLocation): Promise<EnvRead> {
    const read = await this.readStrict(location);
    await this.options.fault?.('after-initial-read');
    return read;
  }
  private async originalDirectory(id: string): Promise<string> {
    taskIdSchema.parse(id);
    const info = await lstat(this.originals, { bigint: true });
    if (info.isSymbolicLink() || identity(info) !== this.originalsIdentity || await realpath(this.originals) !== this.originals)
      throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '原始备份根目录已改变。');
    return path.join(this.originals, id);
  }
  async hasOriginal(id: string): Promise<boolean> {
    try {
      const directory = await this.originalDirectory(id);
      const info = await lstat(directory, { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink()) throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '原始目录不可用。');
      await lstat(path.join(directory, 'original'));
      return true;
    } catch (error) { if (errorCode(error) === 'ENOENT') return false; throw error; }
  }
  async stageOriginal(id: string, bytes: Buffer): Promise<EnvTemporary> {
    const directory = await this.originalDirectory(id); await this.privateDirectory(directory);
    const parentIdentity = identity(await lstat(directory, { bigint: true }));
    const filename = path.join(directory, `.original-${randomUUID()}`);
    const handle = await open(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let temp: EnvTemporary | undefined;
    try {
      temp = { path: filename, identity: identity(await handle.stat({ bigint: true })), parentIdentity };
      await handle.writeFile(bytes); await handle.chmod(0o600); await handle.sync();
      await this.options.fault?.('original-stage-written');
      await this.syncDirectory(directory);
      return temp;
    } catch (error) { if (temp) await this.removeTemporary(temp).catch(() => {}); throw error; }
    finally { await handle.close(); }
  }
  async publishStagedOriginal(id: string, temp: EnvTemporary, expected: EnvOriginal): Promise<void> {
    const directory = await this.originalDirectory(id);
    if (path.dirname(temp.path) !== directory || !path.basename(temp.path).startsWith('.original-'))
      throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '备份临时记录不合法。');
    await this.checkTemporary(temp);
    const handle = await open(temp.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await handle.readFile();
      if (identity(await handle.stat({ bigint: true })) !== temp.identity || expected.state !== 'present'
        || bytes.length !== expected.bytes || envDigest(bytes) !== expected.digest)
        throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '首次备份临时文件不符，不能重新捕获。');
    } finally { await handle.close(); }
    await this.options.fault?.('before-original-publish');
    // link is exclusive: unlike rename, it never replaces an existing immutable original.
    await link(temp.path, path.join(directory, 'original'));
    await this.syncDirectory(directory);
    await this.options.fault?.('after-original-publish');
  }
  async publishOriginal(id: string, bytes: Buffer): Promise<void> {
    const temp = await this.stageOriginal(id, bytes);
    try { await this.publishStagedOriginal(id, temp, { state: 'present', digest: envDigest(bytes), bytes: bytes.length }); }
    finally { await this.removeTemporary(temp); }
  }
  async readOriginal(id: string, expected: EnvOriginal): Promise<Buffer> {
    if (expected.state !== 'present') throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '目标没有原始文件备份。');
    const directory = await this.originalDirectory(id);
    const info = await lstat(directory, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory)
      throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '原始备份目录不可用。');
    const filename = path.join(directory, 'original');
    const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat({ bigint: true });
      // During publication recovery this may still have its own staged hard link.
      if (!before.isFile() || before.uid !== BigInt(process.getuid!())) throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '原始备份不可用。');
      const bytes = await handle.readFile(), after = await handle.stat({ bigint: true });
      if (!sameFile(before, after) || bytes.length !== expected.bytes || envDigest(bytes) !== expected.digest)
        throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '首次备份缺失或摘要不符，不能重新捕获。');
      decodeEnv(bytes);
      return bytes;
    } catch (error) {
      if (error instanceof EnvFileError) throw error;
      throw new EnvFileError('ENV_ORIGINAL_UNAVAILABLE', '首次备份读取失败。');
    } finally { await handle.close(); }
  }
  async checkTemporary(temp: EnvTemporary): Promise<void> {
    const directory = path.dirname(temp.path), parent = await lstat(directory, { bigint: true });
    const file = await lstat(temp.path, { bigint: true });
    if (!parent.isDirectory() || parent.isSymbolicLink() || await realpath(directory) !== directory
      || identity(parent) !== temp.parentIdentity || !file.isFile() || file.isSymbolicLink() || identity(file) !== temp.identity)
      throw new EnvFileError('ENV_PATH_CHANGED', '临时文件身份已改变，保留该文件。');
  }
  async removeTemporary(temp: EnvTemporary): Promise<boolean> {
    try { await this.checkTemporary(temp); await unlink(temp.path); return true; }
    catch (error) { if (errorCode(error) === 'ENOENT') return true; throw error; }
  }
  async stageTarget(location: EnvLocation, operationId: string, bytes: Buffer, mode: number,
    created: (temporary: EnvTemporary) => void): Promise<EnvTemporary> {
    taskIdSchema.parse(operationId);
    await this.options.fault?.('before-target-stage');
    await this.checkParent(location);
    const filename = path.join(location.parentPath, `.reipanel-env-${operationId}-${randomUUID()}`);
    const handle = await open(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let temp: EnvTemporary | undefined;
    try {
      temp = { path: filename, identity: identity(await handle.stat({ bigint: true })), parentIdentity: location.parentIdentity };
      created(temp);
      await this.options.fault?.('target-stage-created');
      await handle.writeFile(bytes);
      await this.options.fault?.('target-stage-written');
      await handle.chmod(mode); await handle.sync();
      await this.options.fault?.('target-stage-synced');
      return temp;
    } catch (error) {
      if (temp) await this.removeTemporary(temp).catch(() => {});
      throw error;
    } finally { await handle.close(); }
  }
  async publishTarget(location: EnvLocation, temp: EnvTemporary, before: EnvSnapshot, intendedDigest: string,
    publishing: () => void): Promise<void> {
    await this.options.fault?.('before-target-rename');
    await this.checkTemporary(temp);
    const staged = await this.readStrict({ ...location, canonicalPath: temp.path });
    if (staged.snapshot.state !== 'present' || staged.snapshot.identity !== temp.identity || staged.snapshot.digest !== intendedDigest)
      throw new EnvFileError('FILE_CHANGED', '准备写入的临时内容已改变。');
    const current = await this.readStrict(location);
    if (!sameEnvSnapshot(before, current.snapshot)) throw new EnvFileError('FILE_CHANGED', '发布前目标已改变。');
    publishing();
    await rename(temp.path, location.canonicalPath);
    await this.options.fault?.('after-target-rename');
    await this.options.fault?.('before-target-directory-sync');
    await this.checkParent(location);
    await this.syncDirectory(location.parentPath);
    await this.options.fault?.('after-target-directory-sync');
  }
  async syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
  }
  async watchDirectory(location: EnvLocation, changed: (filename?: string | null) => void, failed: () => void): Promise<EnvWatch> {
    await this.checkParent(location);
    if (this.options.watch) return this.options.watch(location.parentPath, changed, failed);
    // FSEvents can silently miss notifications and block close on the supported macOS runtime.
    if (process.platform === 'darwin') {
      const timer = setInterval(changed, 1000);
      timer.unref();
      return { close: () => clearInterval(timer), degraded: true };
    }
    const watcher = watch(location.parentPath, { persistent: false }, (_event, filename) => changed(filename));
    watcher.on('error', failed);
    return watcher;
  }
}
