import { execFile } from 'node:child_process';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import { LOCAL_TOOLS_LIMITS } from '../contracts/local-tools';
import type { BrewService, BrewSnapshot, CommandRun, PortUsage } from '../contracts/local-tools';
import { validateLocalToolsInput } from '../contracts/local-tools-wire';
import type { LocalToolsOperation, LocalToolsValue } from '../contracts/local-tools-wire';

export interface ExecOutcome { code: number | 'missing' | 'timeout'; stdout: string; stderr: string }
export type LocalExec = (file: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number }) => Promise<ExecOutcome>;

/** No shell of its own: `file` runs with exactly `args`. The user's shell is only ever the `file` of a custom command. */
const run: LocalExec = (file, args, { env, cwd, timeoutMs }) => new Promise(resolve => {
  execFile(file, args, { env, cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
    if (!error) { resolve({ code: 0, stdout, stderr }); return; }
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    resolve({ code: failure.code === 'ENOENT' ? 'missing' : failure.killed ? 'timeout' : typeof failure.code === 'number' ? failure.code : 1,
      stdout: stdout ?? '', stderr: stderr || (failure.killed ? '' : failure.message) });
  });
});

/**
 * `lsof -nP -iTCP -sTCP:LISTEN -F pcLn`: one field per line, grouped by process (`p` pid, `c` command, `L` user), then one
 * `n` line per listening socket (`*:3000`, `127.0.0.1:3000`, `[::1]:3000`).
 */
export function parseListeners(stdout: string): Map<number, PortUsage['listeners']> {
  const byPort = new Map<number, PortUsage['listeners']>();
  let pid = 0, command = '', user = '';
  for (const line of stdout.split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') { pid = Number(value); command = ''; user = ''; }
    else if (line[0] === 'c') command = value;
    else if (line[0] === 'L') user = value;
    else if (line[0] === 'n') {
      const port = Number(value.slice(value.lastIndexOf(':') + 1));
      if (!Number.isInteger(port) || port < 1 || !Number.isInteger(pid) || pid < 1) continue;
      const listeners = byPort.get(port) ?? [];
      // A process listening on IPv4 and IPv6 shows up once per socket.
      if (!listeners.some(item => item.pid === pid)) listeners.push({ pid, command, user });
      byPort.set(port, listeners);
    }
  }
  return byPort;
}

/** `brew services list --json`: an array of `{ name, status, … }`. */
export function parseBrewServices(stdout: string): BrewService[] {
  let rows: unknown;
  try { rows = JSON.parse(stdout); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: { name?: unknown; status?: unknown }) =>
    typeof row?.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}$/.test(row.name) ? [{ name: row.name, status: typeof row.status === 'string' ? row.status : 'unknown' }] : [])
    .sort((a, b) => a.name.localeCompare(b.name));
}

const LIST_TIMEOUT_MS = 10_000, BREW_ACTION_TIMEOUT_MS = 60_000, REUSE_MS = 2000, AFTER_END_MS = 400;
const SYSTEM_ENV = { LC_ALL: 'C', PATH: '/usr/sbin:/usr/bin:/bin' };
const firstLine = (output: string) => output.trim().split('\n')[0]?.slice(0, 300) || '没有返回说明。';
const failed = (message: string): Result<never> => ({ ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message } });

export interface LocalToolsPorts {
  /** The login shell's environment, where brew and the user's own tools are on PATH. */
  environment(): Promise<NodeJS.ProcessEnv>;
  /** The user's zsh or bash, or null when their login shell is something else. */
  shell(): string | null;
  home(): string;
  /** The project's home directory when it is set and still exists. */
  projectDirectory(projectId: string): Promise<string | undefined>;
  exec?: LocalExec; kill?: (pid: number) => void; now?: () => number; wait?: (ms: number) => Promise<void>;
}

/** DASH-R11—R13: port listeners, Homebrew services and user-written commands for the board. */
export class LocalToolsHost {
  private listeners: { at: number; value: Promise<Map<number, PortUsage['listeners']>> } | undefined;
  private brew: { at: number; value: Promise<BrewSnapshot> } | undefined;

  constructor(private readonly ports: LocalToolsPorts) {}

  async request(operation: LocalToolsOperation, input: unknown): Promise<Result<LocalToolsValue>> {
    const validated = validateLocalToolsInput(operation, input); if (!validated.ok) return validated as Result<never>;
    const value = validated.value as { ports: number[]; port: number; pid: number; name: string; action: string; command: string; projectId: string | null };
    switch (operation) {
      case 'localTools.listPorts': return success(await this.usage(value.ports));
      case 'localTools.endPortProcess': return this.endPortProcess(value.port, value.pid);
      case 'localTools.listBrewServices': return success(await this.brewServices());
      case 'localTools.brewAction': return this.brewAction(value.name, value.action);
      case 'localTools.runCommand': return this.runCommand(value.command, value.projectId);
    }
  }

  private now(): number { return (this.ports.now ?? Date.now)(); }
  private exec(file: string, args: string[], options: Parameters<LocalExec>[2]) { return (this.ports.exec ?? run)(file, args, options); }

  private async usage(ports: number[], fresh = false): Promise<PortUsage[]> {
    if (fresh || !this.listeners || this.now() - this.listeners.at >= REUSE_MS) {
      // lsof exits 1 when nothing listens, so the output is read whatever the exit code.
      this.listeners = { at: this.now(), value: this.exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcLn'], { env: SYSTEM_ENV, timeoutMs: LIST_TIMEOUT_MS })
        .then(done => parseListeners(done.stdout)) };
    }
    const all = await this.listeners.value;
    return ports.map(port => ({ port, listeners: all.get(port) ?? [] }));
  }

  /** DASH-R11: SIGTERM only, and only for a pid that listens on that port right now. */
  private async endPortProcess(port: number, pid: number): Promise<Result<PortUsage[]>> {
    const [current] = await this.usage([port], true);
    if (!current!.listeners.some(item => item.pid === pid)) return failed('这个进程已经不在这个端口上监听了。');
    try { (this.ports.kill ?? ((target: number) => process.kill(target, 'SIGTERM')))(pid); }
    catch (error) { return failed(`没能结束进程：${(error as Error).message}`); }
    await (this.ports.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(AFTER_END_MS);
    return success(await this.usage([port], true));
  }

  private brewServices(fresh = false): Promise<BrewSnapshot> {
    if (!fresh && this.brew && this.now() - this.brew.at < REUSE_MS) return this.brew.value;
    const value = this.ports.environment().then(env => this.exec('brew', ['services', 'list', '--json'], { env, timeoutMs: LIST_TIMEOUT_MS })).then((done): BrewSnapshot =>
      done.code === 'missing' ? { state: 'not_installed' }
        : done.code !== 0 ? { state: 'unavailable', message: done.code === 'timeout' ? 'brew 没有在 10 秒内返回。' : firstLine(done.stderr) }
          : { state: 'ready', services: parseBrewServices(done.stdout) });
    this.brew = { at: this.now(), value };
    return value;
  }

  private async brewAction(name: string, action: string): Promise<Result<BrewSnapshot>> {
    const done = await this.exec('brew', ['services', action, name], { env: await this.ports.environment(), timeoutMs: BREW_ACTION_TIMEOUT_MS });
    if (done.code !== 0) return failed(done.code === 'missing' ? '没有找到 brew 命令。' : `Homebrew 没有完成这个操作：${firstLine(done.stderr || done.stdout)}`);
    return success(await this.brewServices(true));
  }

  private async runCommand(command: string, projectId: string | null): Promise<Result<CommandRun>> {
    const shell = this.ports.shell();
    if (!shell) return failed('登录 shell 不是 zsh 或 bash，无法执行命令。');
    const cwd = projectId === null ? this.ports.home() : await this.ports.projectDirectory(projectId);
    if (!cwd) return failed('这个项目没有设置目录，或者目录已经不存在。');
    const ranAt = new Date(this.now()).toISOString();
    const done = await this.exec(shell, ['-c', command], { env: await this.ports.environment(), cwd, timeoutMs: LOCAL_TOOLS_LIMITS.commandMs });
    const full = done.stdout + (done.stdout && done.stderr && !done.stdout.endsWith('\n') ? '\n' : '') + done.stderr;
    const truncated = Buffer.byteLength(full) > LOCAL_TOOLS_LIMITS.outputBytes;
    return success({ exitCode: typeof done.code === 'number' ? done.code : null, timedOut: done.code === 'timeout',
      // Cut on characters, not bytes, so a multi-byte character is never split.
      output: truncated ? full.slice(-Math.floor(LOCAL_TOOLS_LIMITS.outputBytes / 2)) : full, truncated, ranAt });
  }
}
