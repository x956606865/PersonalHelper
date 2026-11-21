import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';

/** Protect only the configured app directory and its SQLite files, never project trees. */
export function secureDatabaseStorage(databasePath: string, create = false): void {
  const directory = path.dirname(databasePath);
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  protect(directory, true);
  if (create) {
    try { const fd = openSync(databasePath, 'wx', 0o600); closeSync(fd); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  for (const filename of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
    try { protect(filename, false); }
    catch (error) {
      if (filename === databasePath || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
function protect(filename: string, directory: boolean): void {
  const before = lstatSync(filename);
  if (before.isSymbolicLink() || (directory ? !before.isDirectory() : !before.isFile() || before.nlink !== 1)) throw new Error('PRIVATE_STORAGE_UNSUPPORTED');
  // Files created under the Windows user profile inherit its ACL. Unix UID and
  // mode bits are not available there, and directories cannot be opened this way.
  if (process.platform === 'win32') return;
  if (before.uid !== process.getuid!()) throw new Error('PRIVATE_STORAGE_UNSUPPORTED');
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('PRIVATE_STORAGE_CHANGED');
    fchmodSync(fd, directory ? 0o700 : 0o600);
    if ((fstatSync(fd).mode & 0o777) !== (directory ? 0o700 : 0o600)) throw new Error('PRIVATE_STORAGE_PERMISSIONS');
  } finally { closeSync(fd); }
}
