import { execFile, spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { userInfo } from 'node:os';
import path from 'node:path';

// SERVICE-R18 / A6: the user's own zsh or bash. Its interactive login environment (so `.zshrc` PATH changes apply) is read
// once; commands then run non-interactively, because interactive zsh without a terminal makes prompt frameworks print errors.
const SUPPORTED_SHELLS = new Set(['zsh', 'bash']);

/** Finder-launched apps may lack SHELL, so read the account record instead of the environment. */
export function resolveUserShell(shell = userInfo().shell): string | null {
  return shell && path.isAbsolute(shell) && SUPPORTED_SHELLS.has(path.basename(shell)) ? shell : null;
}

/** Electron's own switches must not leak into user commands (ELECTRON_RUN_AS_NODE would turn apps into Node). */
export function shellEnvironment(base: NodeJS.ProcessEnv, shell: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) if (!key.startsWith('ELECTRON_') && value !== undefined) env[key] = value;
  env.SHELL = shell;
  return env;
}

export type ShellProcess = ChildProcessByStdio<null, Readable, Readable>;

/**
 * Spawns the command as the leader of a new process group (detached = setsid on macOS), so stopping
 * the group reaches every descendant. A non-interactive shell never enables job control, which keeps
 * pipelines and background jobs in this group. `env` is the login environment from `readLoginEnvironment`.
 */
export function spawnShellCommand(shell: string, command: string, cwd: string, env: NodeJS.ProcessEnv): ShellProcess {
  return spawn(shell, ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** `ps` start time of one process (1 s resolution), or null when it is already gone. */
export function readStartMarker(pid: number): Promise<string | null> {
  return new Promise(resolve => {
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { LC_ALL: 'C', PATH: '/bin:/usr/bin' }, timeout: 5000 },
      (error, stdout) => resolve(error || !stdout.trim() ? null : stdout.trim()));
  });
}

/**
 * Whole-system `pid pgid lstart` snapshot for orphan checks. Only these columns: with the command column
 * the output exceeds 1 MB on a normal Mac (U3 probe), so the buffer is sized well above that.
 */
export function readProcessSnapshot(): Promise<string | null> {
  return new Promise(resolve => {
    execFile('ps', ['-A', '-o', 'pid=,pgid=,lstart='], { env: { LC_ALL: 'C', PATH: '/bin:/usr/bin' }, timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error ? null : stdout));
  });
}

/** True while any member of the group exists; EPERM still means it exists. */
export function processGroupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function signalProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pgid, signal); } catch { /* Already gone. */ }
}

const ENV_MARKER = '__REIPANEL_ENV__';
/**
 * The login shell's exported environment (Git KTD2), read once by the caller. `.zshrc` may print to stdout,
 * so the `env -0` dump starts after a NUL-delimited marker. Falls back to the app's own environment.
 */
export function readLoginEnvironment(shell: string, base: NodeJS.ProcessEnv, timeoutMs = 10_000): Promise<NodeJS.ProcessEnv> {
  const fallback = shellEnvironment(base, shell);
  return new Promise(resolve => {
    execFile(shell, ['-i', '-l', '-c', `printf '\\0${ENV_MARKER}\\0'; env -0`], { env: fallback, timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      const start = stdout?.indexOf(`\0${ENV_MARKER}\0`) ?? -1;
      if (error || start < 0) { resolve(fallback); return; }
      const read: NodeJS.ProcessEnv = {};
      for (const entry of stdout.slice(start + ENV_MARKER.length + 2).split('\0')) {
        const equals = entry.indexOf('=');
        if (equals > 0) read[entry.slice(0, equals)] = entry.slice(equals + 1);
      }
      resolve(shellEnvironment(read, shell));
    });
  });
}
