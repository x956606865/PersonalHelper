import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { PackageScript } from '../contracts/services';

async function packageManager(directory: string, declared: unknown): Promise<string> {
  const match = typeof declared === 'string' && /^(npm|pnpm|yarn|bun)(?:@|$)/.exec(declared);
  if (match) return match[1]!;
  const entries = new Set(await readdir(directory));
  if (entries.has('pnpm-lock.yaml')) return 'pnpm';
  if (entries.has('yarn.lock')) return 'yarn';
  if (entries.has('bun.lock') || entries.has('bun.lockb')) return 'bun';
  return 'npm';
}

export async function readPackageScripts(directory: string): Promise<Result<PackageScript[]>> {
  const filename = path.join(directory, 'package.json');
  try {
    if (!(await stat(filename)).isFile()) return success([]);
    const manifest = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    const scripts = manifest?.scripts;
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return success([]);
    const manager = await packageManager(directory, manifest.packageManager);
    const result: PackageScript[] = [];
    for (const [name, body] of Object.entries(scripts)) {
      if (!name.trim() || name.includes('\0') || typeof body !== 'string' || !body.trim()) continue;
      const word = /^[a-zA-Z0-9_:@./-]+$/.test(name) ? name : "'" + name.replaceAll("'", "'\\''") + "'";
      result.push({ name, command: `${manager} run ${name.startsWith('-') ? '-- ' : ''}${word}` });
    }
    return success(result);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return success([]);
    return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed',
      message: error instanceof SyntaxError ? 'package.json 格式有误，仍可手动填写启动命令。' : '无法读取 package.json，仍可手动填写启动命令。' } };
  }
}
