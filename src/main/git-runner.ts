import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { GitBranch, GitCommit, GitOperationResult, GitOutput, GitRejection, GitStatus } from '../contracts/git';
import { GIT_CANDIDATE_LIMIT, GIT_OUTPUT_LIMIT_BYTES } from '../contracts/git';
import { classifyGitFailure, GIT_BRANCH_FORMAT, GIT_LOG_FORMAT, limitGitOutput, parseGitBranches, parseGitCommits, parseGitStatus } from '../core/git-parse';
import type { GitFailure } from '../core/git-parse';

// A3: local commands 30 s, commands that talk to a remote 120 s; a timed-out group gets SIGTERM, then SIGKILL.
export const GIT_TIMINGS = { localMs: 30_000, remoteMs: 120_000, killMs: 2000 };
export type GitTimings = typeof GIT_TIMINGS;

export interface GitRunnerPorts {
  /** The login shell environment snapshot (KTD2); the runner adds its own non-interactive settings on top. */
  environment(): Promise<NodeJS.ProcessEnv>;
  now(): string;
  timings?: Partial<GitTimings>;
}
export interface GitTarget { id: string; root: string }
type Ready = Extract<GitStatus, { state: 'ready' }>;
interface Run { code: number | null; stdout: string; output: string; truncated: boolean; timedOut: boolean }

/** GIT-R4 / KTD2: never prompt. Detached (setsid) also leaves ssh without a terminal to prompt on. */
export function gitEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  // A shell that exports these would point every command at some other repository.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[key];
  Object.assign(env, { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' });
  return env;
}

const REJECTION_MESSAGES: Record<GitRejection, string> = {
  'dirty': '工作区有未提交的改动，请先自行提交或暂存。',
  'auth': '认证失败。请在终端配置 SSH key 或凭据助手后重试。',
  'network': '无法连接远端仓库，请检查网络。',
  'non-fast-forward': '远端有本地没有的提交，请先 pull。',
  'detached': '当前不在任何分支上（分离头指针）。',
  'nothing-in-progress': '当前没有进行中的操作。',
  'operation-in-progress': '仓库中有进行中的 cherry-pick、rebase 或合并，请先完成或中止。',
  'timeout': 'Git 操作超时，已终止。请重新读取仓库状态。',
  'unavailable': '仓库目录不存在或已不是 Git 仓库。',
  'git-failed': 'Git 操作失败，请查看输出。',
};
const FAILURE_REJECTIONS: Partial<Record<GitFailure, GitRejection>> = {
  'not-repository': 'unavailable', 'dirty': 'dirty', 'non-fast-forward': 'non-fast-forward', 'auth': 'auth',
  'network': 'network', 'nothing-in-progress': 'nothing-in-progress',
};
const rejected = (reason: GitRejection, status: GitStatus, message = REJECTION_MESSAGES[reason]): GitOperationResult =>
  ({ kind: 'rejected', reason, message, status });
const notRepository = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: '目录不存在或不是 Git 仓库。' } });
const invalid = <T>(field: string, message: string): Result<T> =>
  ({ ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }] } });

/**
 * Runs git for registered repositories in the main process (KTD1). Writes queue per repository (GIT-R13);
 * reads run beside them without optional locks. Only the last write's output is kept, in memory (GIT-R12).
 */
export class GitRunner {
  private readonly timings: GitTimings;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly outputs = new Map<string, GitOutput>();
  constructor(private readonly ports: GitRunnerPorts) { this.timings = { ...GIT_TIMINGS, ...ports.timings }; }

  /** AE1: a chosen directory anywhere inside a work tree registers its top level. */
  async resolveRoot(directory: string): Promise<Result<string>> {
    const run = await this.run(directory, ['rev-parse', '--show-toplevel'], this.timings.localMs);
    const root = run.stdout.trim();
    return run.code === 0 && path.isAbsolute(root) ? success(root) : notRepository();
  }

  async status(target: GitTarget): Promise<GitStatus> {
    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') return { state: 'unavailable', repositoryId: target.id, reason: gitDir.reason };
    const run = await this.run(target.root, ['status', '--porcelain=v2', '--branch', '-z'], this.timings.localMs);
    if (run.code !== 0) return { state: 'unavailable', repositoryId: target.id, reason: 'not-repository' };
    return parseGitStatus(run.stdout, target.id, inProgress(gitDir));
  }

  async branches(target: GitTarget): Promise<Result<GitBranch[]>> {
    if (typeof await this.locate(target) !== 'string') return notRepository();
    const run = await this.run(target.root, ['for-each-ref', `--format=${GIT_BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes'], this.timings.localMs);
    return run.code === 0 ? success(parseGitBranches(run.stdout)) : notRepository();
  }

  /** GIT-R5 / A4. The query filters the listed commits by subject or author (git's own filters would AND them). */
  async candidates(target: GitTarget, source: string, query?: string): Promise<Result<GitCommit[]>> {
    if (typeof await this.locate(target) !== 'string') return notRepository();
    const ok = await this.run(target.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${source}^{commit}`], this.timings.localMs);
    if (ok.code !== 0) return invalid('source', '找不到来源分支。');
    const run = await this.run(target.root, ['log', '--cherry-pick', '--right-only', '--no-merges', '-n', String(GIT_CANDIDATE_LIMIT),
      `--format=${GIT_LOG_FORMAT}`, `HEAD...${source}`, '--'], this.timings.localMs);
    if (run.code !== 0) return invalid('source', '当前分支还没有提交，无法比较。');
    const needle = query?.trim().toLowerCase();
    const commits = parseGitCommits(run.stdout);
    return success(needle ? commits.filter(commit => commit.subject.toLowerCase().includes(needle)
      || commit.author.toLowerCase().includes(needle)) : commits);
  }

  lastOutput(repositoryId: string): GitOutput | null { return this.outputs.get(repositoryId) ?? null; }
  forget(repositoryId: string): void { this.outputs.delete(repositoryId); }

  /** GIT-R14: true when every queued write finished within `ms`. */
  async drain(ms: number): Promise<boolean> {
    const pending = Promise.allSettled([...this.queues.values()]).then(() => true);
    return Promise.race([pending, new Promise<boolean>(resolve => setTimeout(resolve, ms, false).unref())]);
  }

  fetch(target: GitTarget): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const run = await this.record(target, ['fetch'], this.timings.remoteMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { clean: false, branch: false });
  }

  /** GIT-R10: fast-forward only unless this call chose rebase or merge after a divergence. */
  pull(target: GitTarget, strategy: 'ff-only' | 'rebase' | 'merge'): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (!status.upstream) return rejected('git-failed', status, '当前分支没有上游，请先推送并建立关联。');
      const args = strategy === 'ff-only' ? ['pull', '--no-rebase', '--ff-only'] : strategy === 'rebase' ? ['pull', '--rebase'] : ['pull', '--no-rebase', '--ff'];
      const run = await this.record(target, args, this.timings.remoteMs);
      if (run.code === 0) return { kind: 'done', status: await this.status(target) };
      if (strategy === 'ff-only' && classifyGitFailure(run.output) === 'diverged')
        return { kind: 'needs-choice', choice: 'pull-strategy', status: await this.status(target), remote: null, branch: status.upstream };
      return this.failed(target, run);
    }, { clean: true, branch: true });
  }

  /** GIT-R11: to the upstream; without one, asks first, then pushes to the same name and records it. Never forced. */
  push(target: GitTarget, setUpstream: boolean): Promise<GitOperationResult> {
    return this.write(target, async status => {
      let args = ['push'];
      if (!status.upstream) {
        const remotes = (await this.run(target.root, ['remote'], this.timings.localMs)).stdout.split('\n').filter(Boolean);
        const remote = remotes.includes('origin') ? 'origin' : remotes[0];
        if (!remote) return rejected('git-failed', status, '仓库没有配置远端。');
        if (!setUpstream) return { kind: 'needs-choice', choice: 'set-upstream', status, remote, branch: status.branch };
        args = ['push', '--set-upstream', remote, 'HEAD'];
      }
      const run = await this.record(target, args, this.timings.remoteMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { clean: false, branch: true });
  }

  /** A1: a remote-only branch becomes a local branch of the same name that tracks it. */
  switchBranch(target: GitTarget, branch: string): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const exists = async (ref: string) => (await this.run(target.root, ['show-ref', '--verify', '--quiet', ref], this.timings.localMs)).code === 0;
      const args = await exists(`refs/heads/${branch}`) ? ['switch', branch]
        : await exists(`refs/remotes/${branch}`) ? ['switch', '--track', branch] : null;
      if (!args) return rejected('git-failed', status, '找不到这个分支。');
      const run = await this.record(target, args, this.timings.localMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { clean: true, branch: false });
  }

  /** GIT-R6 / KTD4: one sequencer run, parents before children whatever the selection order. */
  cherryPick(target: GitTarget, commits: string[], recordOrigin: boolean): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const order = await this.run(target.root, ['rev-list', '--topo-order', '--reverse', ...commits, '--not', 'HEAD', '--'], this.timings.localMs);
      if (order.code !== 0) return rejected('git-failed', status, '找不到所选的部分提交，请先 fetch。');
      const selected = new Set(commits);
      const ordered = order.stdout.split('\n').filter(hash => selected.has(hash));
      if (ordered.length !== commits.length) return rejected('git-failed', status, '所选的部分提交已在当前分支中。');
      const run = await this.record(target, ['cherry-pick', ...(recordOrigin ? ['-x'] : []), ...ordered], this.timings.localMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { clean: true, branch: false });
  }

  continueOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'continue'); }
  abortOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'abort'); }
  skipOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'skip'); }

  /** GIT-R7 / A2: whatever git left in progress (also after a restart) is continued, aborted or skipped. */
  private sequencer(target: GitTarget, action: 'continue' | 'abort' | 'skip'): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (status.inProgress === 'none') return rejected('nothing-in-progress', status);
      if (status.inProgress === 'merge' && action === 'skip') return rejected('git-failed', status, '合并不能跳过，只能继续或中止。');
      const run = await this.record(target, [status.inProgress, `--${action}`], this.timings.localMs);
      const after = await this.status(target);
      if (after.state === 'ready' && after.inProgress !== 'none')
        return { kind: 'conflict', operation: after.inProgress, files: after.conflicted, status: after };
      return run.code === 0 ? { kind: 'done', status: after } : this.failed(target, run, after);
    }, { clean: false, branch: false, allowInProgress: true });
  }

  /** Queues the write and applies the GIT-R9 checks against a fresh status first. */
  private write(target: GitTarget, body: (status: Ready) => Promise<GitOperationResult>,
    checks: { clean: boolean; branch: boolean; allowInProgress?: boolean }): Promise<GitOperationResult> {
    const previous = this.queues.get(target.id) ?? Promise.resolve();
    const next = previous.then(async (): Promise<GitOperationResult> => {
      const status = await this.status(target);
      if (status.state !== 'ready') return rejected('unavailable', status);
      if (!checks.allowInProgress && status.inProgress !== 'none') return rejected('operation-in-progress', status);
      if (checks.clean && status.dirty) return rejected('dirty', status);
      if (checks.branch && status.branch === null) return rejected('detached', status);
      return body(status);
    });
    const settled = next.catch(() => undefined);
    this.queues.set(target.id, settled);
    void settled.then(() => { if (this.queues.get(target.id) === settled) this.queues.delete(target.id); });
    return next;
  }

  /** A failed command either stopped in a conflict (git keeps the operation) or is classified from its output. */
  private async failed(target: GitTarget, run: Run, known?: GitStatus): Promise<GitOperationResult> {
    const status = known ?? await this.status(target);
    if (run.timedOut) return rejected('timeout', status);
    if (status.state === 'ready' && status.inProgress !== 'none')
      return { kind: 'conflict', operation: status.inProgress, files: status.conflicted, status };
    const failure = classifyGitFailure(run.output);
    return rejected(FAILURE_REJECTIONS[failure] ?? 'git-failed', status);
  }

  private async record(target: GitTarget, args: string[], timeoutMs: number): Promise<Run> {
    const run = await this.run(target.root, args, timeoutMs);
    this.outputs.set(target.id, { command: ['git', ...args].join(' '), output: run.output, truncated: run.truncated,
      exitCode: run.code, at: this.ports.now() });
    return run;
  }

  /** The git dir when `root` is still the top level of a work tree (A5). */
  private async locate(target: GitTarget): Promise<string | { reason: 'missing' | 'not-repository' }> {
    const directory = await stat(target.root).catch(() => null);
    if (!directory?.isDirectory()) return { reason: 'missing' };
    const run = await this.run(target.root, ['rev-parse', '--absolute-git-dir', '--show-toplevel'], this.timings.localMs);
    const [gitDir, top] = run.stdout.split('\n');
    return run.code === 0 && gitDir && top === target.root ? gitDir : { reason: 'not-repository' };
  }

  /** GIT-R3: argument vector, no shell. stdout is kept for parsing; both streams, in order, for display. */
  private async run(cwd: string, args: string[], timeoutMs: number): Promise<Run> {
    const env = { ...gitEnvironment(await this.ports.environment()), GIT_OPTIONAL_LOCKS: '0' };
    return new Promise(resolve => {
      const child = spawn('git', ['-C', cwd, ...args], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [], merged: Buffer[] = [];
      let mergedBytes = 0, dropped = false, timedOut = false;
      const keep = (chunk: Buffer) => {
        merged.push(chunk); mergedBytes += chunk.byteLength;
        // Bound memory: only the tail is ever shown (A6).
        while (mergedBytes > 2 * GIT_OUTPUT_LIMIT_BYTES && merged.length > 1) { mergedBytes -= merged.shift()!.byteLength; dropped = true; }
      };
      child.stdout.on('data', (chunk: Buffer) => { stdout.push(chunk); keep(chunk); });
      child.stderr.on('data', keep);
      const signal = (name: NodeJS.Signals) => { try { process.kill(-child.pid!, name); } catch { /* Already gone. */ } };
      let kill: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => { timedOut = true; signal('SIGTERM'); kill = setTimeout(() => signal('SIGKILL'), this.timings.killMs); }, timeoutMs);
      const finish = (code: number | null) => {
        clearTimeout(timer); clearTimeout(kill);
        const limited = limitGitOutput(Buffer.concat(merged).toString('utf8'));
        resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), output: limited.output, truncated: limited.truncated || dropped, timedOut });
      };
      child.on('error', error => { keep(Buffer.from(`${error.message}\n`)); finish(null); });
      child.on('close', code => finish(timedOut ? null : code));
    });
  }
}

/** KTD4: in-progress state comes from the git dir, so it survives an app restart. */
function inProgress(gitDir: string): Ready['inProgress'] {
  const has = (name: string) => existsSync(path.join(gitDir, name));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('CHERRY_PICK_HEAD') || has('sequencer')) return 'cherry-pick';
  return has('MERGE_HEAD') ? 'merge' : 'none';
}
