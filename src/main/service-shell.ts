import { execFile, spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { userInfo } from 'node:os';
import path from 'node:path';

// SERVICE-R18 / A6: the user's own zsh or bash, interactive + login so `.zshrc` PATH changes apply.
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
 * the group reaches every descendant. Without a terminal, interactive zsh cannot enable job control,
 * which keeps pipelines and background jobs in this group (verified in the U3 probe).
 */
export function spawnShellCommand(shell: string, command: string, cwd: string, env: NodeJS.ProcessEnv): ShellProcess {
  return spawn(shell, ['-i', '-l', '-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
