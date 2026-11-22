import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { app, shell } from 'electron';
import type { DiagnosticLocation } from '../contracts/terminal';

const run = promisify(execFile);

export async function openTerminalDiagnostic(cwd: string, location: DiagnosticLocation) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !location || typeof location.file !== 'string' || !location.file ||
      ![location.line, location.column].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('无效的报错位置。');
  const file = resolve(cwd, location.file);
  if (!(await stat(file).catch(() => undefined))?.isFile()) throw new Error('找不到报错文件：' + file);

  // Pass the full file URL: Launch Services resolves the actual document's Finder association.
  const handler = await app.getApplicationInfoForProtocol(pathToFileURL(file).href).catch(() => undefined);
  const cli = handler?.name === 'Cursor' ? 'cursor' : handler?.name === 'Visual Studio Code' ? 'code' : undefined;
  if (handler && cli) {
    const executable = join(handler.path, 'Contents/Resources/app/bin', cli);
    if ((await stat(executable).catch(() => undefined))?.isFile()) {
      await run(executable, ['--goto', file + ':' + location.line + ':' + location.column]);
      return;
    }
  }
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
}
