import { execFile as execFileCb, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import { compactUnifiedDiffForPrompt, type GitCommitAiContext } from '../core/git-commit-message';
import type {
  GitBranch,
  GitChanges,
  GitCommit,
  GitCommitDetail,
  GitCommitFileEntry,
  GitConflictDetail,
  GitDiffScope,
  GitFileDiff,
  GitFileStatus,
  GitHeadMessage,
  GitLogEntry,
  GitOperationResult,
  GitOutput,
  GitPatchTarget,
  GitRejection,
  GitResolveStrategy,
  GitStashCompareMode,
  GitStashEntry,
  GitStashFileSync,
  GitStashPreview,
  GitStashSyncState,
  GitStashSyncSummary,
  GitStatus,
} from '../contracts/git';
import { GIT_CANDIDATE_LIMIT, GIT_DIFF_MAX_BYTES, GIT_OUTPUT_LIMIT_BYTES, GIT_REJECTION_MESSAGES, isSafeGitRelPath } from '../contracts/git';
import { evaluateThreeWayStashText } from '../core/git-merge';
import {
  classifyGitFailure,
  GIT_BRANCH_FORMAT,
  GIT_LOG_DETAILED_FORMAT,
  GIT_LOG_FORMAT,
  GIT_STASH_FORMAT,
  limitGitOutput,
  parseGitBranches,
  parseGitChanges,
  parseGitCommitFiles,
  parseGitCommits,
  parseGitLogDetailed,
  parseGitStashList,
  parseGitStatus,
} from '../core/git-parse';
import type { GitFailure } from '../core/git-parse';
import { parseGitPatchHeaderPath } from '../core/git-diff';
import { filterLocallyIgnoredPaths } from '../core/git-local-ignore';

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

const FAILURE_REJECTIONS: Partial<Record<GitFailure, GitRejection>> = {
  'not-repository': 'unavailable', 'dirty': 'dirty', 'non-fast-forward': 'non-fast-forward', 'auth': 'auth',
  'network': 'network', 'nothing-in-progress': 'nothing-in-progress',
};
const rejected = (reason: GitRejection, status: GitStatus, message = GIT_REJECTION_MESSAGES[reason]): GitOperationResult =>
  ({ kind: 'rejected', reason, message, status });
const notRepository = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: '目录不存在或不是 Git 仓库。' } });
const invalid = <T>(field: string, message: string): Result<T> =>
  ({ ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }] } });

/** Validates a purely historical Git relative path (stash/commit/log) without probing current worktree lstat (#16). */
export function normalizeSafeGitRelPath(relPath: string): Result<string> {
  if (!isSafeGitRelPath(relPath)) return invalid('path', '文件路径不合法或超出仓库目录范围。');
  const segments = path.sep === '\\' ? relPath.split(/[\\/]/) : relPath.split('/');
  return success(segments.join('/'));
}

function touchesPathHierarchy(a: string, b: string): boolean {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

/** GIT-R20: validates that `relPath` stays strictly inside `root` with no `.git` access and no escaping symlinks. */
export async function resolveSafeRepoPath(
  root: string,
  relPath: string,
  options?: { allowRegularFileAncestor?: boolean },
): Promise<Result<{ absPath: string; relPath: string }>> {
  if (!isSafeGitRelPath(relPath)) return invalid('path', '文件路径不合法或超出仓库目录范围。');
  const normalizedRoot = await realpath(root).catch(() => path.resolve(root));
  const segments = path.sep === '\\' ? relPath.split(/[\\/]/) : relPath.split('/');
  const absPath = path.resolve(normalizedRoot, ...segments);
  if (!absPath.startsWith(normalizedRoot + path.sep)) return invalid('path', '文件路径超出仓库目录范围。');
  let cur = normalizedRoot;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]!);
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
      return invalid('path', '文件路径无法访问。');
    }
    if (i < segments.length - 1) {
      if (st.isSymbolicLink()) return invalid('path', '文件路径包含符号链接父级目录。');
      if (!st.isDirectory()) {
        // #11 & #4 (Round 7): Only pure index operations (`stage`/`unstage`/`diff`) may traverse past a regular-file
        // ancestor; worktree `discard` MUST reject so restoring `cfg/original.txt` never overwrites untracked file `cfg`!
        if (options?.allowRegularFileAncestor && st.isFile()) break;
        const blockingAncestor = segments.slice(0, i + 1).join('/');
        return invalid('path', `父路径 ${blockingAncestor} 当前在磁盘上已被同名普通文件占用，为保护该文件已停止操作。`);
      }
    } else if (st.isSymbolicLink()) {
      const real = await realpath(cur).catch(() => null);
      if (real) {
        if (real !== normalizedRoot && !real.startsWith(normalizedRoot + path.sep)) {
          return invalid('path', '文件路径包含越界符号链接。');
        }
      } else {
        // #18: Allow dangling relative leaf symlinks whose target resolves strictly inside `normalizedRoot`
        const linkTarget = await readlink(cur).catch(() => null);
        if (!linkTarget || path.isAbsolute(linkTarget)) {
          return invalid('path', '文件路径包含越界符号链接。');
        }
        const resolvedTarget = path.resolve(path.dirname(cur), linkTarget);
        if (resolvedTarget !== normalizedRoot && !resolvedTarget.startsWith(normalizedRoot + path.sep)) {
          return invalid('path', '文件路径包含越界符号链接。');
        }
        const relToRoot = path.relative(normalizedRoot, resolvedTarget);
        const targetSegments = relToRoot.split(path.sep).filter(Boolean);
        if (targetSegments.some(seg => seg.toLowerCase() === '.git')) {
          return invalid('path', '文件路径包含非法符号链接目标。');
        }
        let checkDir = normalizedRoot;
        for (let j = 0; j < targetSegments.length; j++) {
          checkDir = path.join(checkDir, targetSegments[j]!);
          const tst = await lstat(checkDir).catch(() => null);
          if (!tst) break;
          if (tst.isSymbolicLink()) {
            const treal = await realpath(checkDir).catch(() => null);
            if (!treal || (treal !== normalizedRoot && !treal.startsWith(normalizedRoot + path.sep))) {
              return invalid('path', '文件路径包含越界符号链接。');
            }
          }
        }
      }
    }
  }
  return success({ absPath, relPath: segments.join('/') });
}

async function validateRepoPaths(
  root: string,
  paths: readonly string[],
  options?: { allowRegularFileAncestor?: boolean },
): Promise<Result<string[]>> {
  const out: string[] = [];
  for (const p of paths) {
    const checked = await resolveSafeRepoPath(root, p, options);
    if (!checked.ok) return checked;
    out.push(checked.value.relPath);
  }
  return success(out);
}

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

  private async readRepoIgnoreCase(root: string): Promise<boolean> {
    const icRun = await this.run(root, ['config', '--type=bool', 'core.ignorecase'], this.timings.localMs);
    return icRun.code === 0 && icRun.stdout.trim() === 'true';
  }

  /** GIT-R15: structured Merge / Staged / Working Tree changes with individual untracked files (`-uall`). */
  async changes(target: GitTarget): Promise<Result<GitChanges>> {
    if (typeof await this.locate(target) !== 'string') return notRepository();
    const [run, ignoreCase] = await Promise.all([
      this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs),
      this.readRepoIgnoreCase(target.root),
    ]);
    return run.code === 0 ? success({ ...parseGitChanges(run.stdout, target.id), ignoreCase }) : notRepository();
  }

  /** GIT-R18: reads HEAD's commit message (for Amend) and `.git/MERGE_MSG` (for finishing merges). */
  async headCommitMessage(target: GitTarget): Promise<Result<GitHeadMessage>> {
    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') return notRepository();
    const logRun = await this.run(target.root, ['log', '-1', '--format=%B'], this.timings.localMs);
    const headMessage = logRun.code === 0 ? logRun.stdout.replace(/\n+$/, '') : null;
    const rawMerge = await readFile(path.join(gitDir, 'MERGE_MSG'), 'utf8').catch(() => null);
    const mergeMessage = rawMerge
      ? rawMerge.split('\n').filter(line => !line.startsWith('#')).join('\n').trim() || null
      : null;
    return success({ headMessage, mergeMessage });
  }

  /** Collects token-compacted staged (or amend) diff context + recent commit style samples for AI commit generation. */
  async collectCommitContext(target: GitTarget, opts?: { amend?: boolean }): Promise<Result<GitCommitAiContext>> {
    if (typeof await this.locate(target) !== 'string') return notRepository();
    const amend = Boolean(opts?.amend);
    const [branchRun, recentRun, headVerify] = await Promise.all([
      this.run(target.root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], this.timings.localMs),
      this.run(target.root, ['log', '-n', '6', '--pretty=format:%s'], this.timings.localMs),
      this.run(target.root, ['rev-parse', '--verify', '--quiet', 'HEAD'], this.timings.localMs),
    ]);
    const branch = branchRun.code === 0 ? branchRun.stdout.trim() || null : null;
    const recentSubjects =
      recentRun.code === 0
        ? recentRun.stdout
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const hasHead = headVerify.code === 0;

    let baseTreeArgs: string[] = [];
    let headMessage: string | null = null;
    if (amend && hasHead) {
      const [parentVerify, headMsgRun] = await Promise.all([
        this.run(target.root, ['rev-parse', '--verify', '--quiet', 'HEAD^'], this.timings.localMs),
        this.run(target.root, ['log', '-1', '--format=%B'], this.timings.localMs),
      ]);
      headMessage = headMsgRun.code === 0 ? headMsgRun.stdout.trim() || null : null;
      if (parentVerify.code === 0) {
        baseTreeArgs = [parentVerify.stdout.trim()];
      } else {
        // A shallow boundary hides HEAD^ even when the commit records a parent.
        const commit = await this.run(target.root, ['cat-file', '-p', headVerify.stdout.trim()], this.timings.localMs);
        if (commit.code !== 0 || /^parent /m.test(commit.stdout.split('\n\n', 1)[0]!)) {
          return invalid('amend', '无法读取上一提交的父版本，请补全仓库历史后再生成修订说明。');
        }
        const emptyTreeRun = await this.run(target.root, ['hash-object', '-t', 'tree', '/dev/null'], this.timings.localMs);
        if (emptyTreeRun.code !== 0) return invalid('amend', '无法读取初始提交差异。');
        baseTreeArgs = [emptyTreeRun.stdout.trim()];
      }
    }

    const commonPrefix = ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-ext-diff', '--no-color'];
    const [nameStatusRun, numstatRun, diffRun] = await Promise.all([
      this.run(target.root, [...commonPrefix, '--name-status', ...baseTreeArgs], this.timings.localMs),
      this.run(target.root, [...commonPrefix, '--numstat', ...baseTreeArgs], this.timings.localMs),
      this.run(target.root, [...commonPrefix, '--src-prefix=a/', '--dst-prefix=b/', '-U2', ...baseTreeArgs], this.timings.localMs),
    ]);

    const nameStatus = nameStatusRun.stdout.trim();
    if (!nameStatus) {
      return invalid('staged', '暂存区为空，请先暂存（Stage）要提交的文件后再使用 AI 生成提交说明。');
    }

    return success({
      branch,
      amend,
      headMessage,
      recentSubjects,
      nameStatus,
      numstat: numstatRun.stdout.trim(),
      diffExcerpt: compactUnifiedDiffForPrompt(diffRun.stdout),
    });
  }

  /** GIT-R21, R23: reads staged (`HEAD <-> :0:`) or unstaged (`:0: <-> worktree`) file snapshot with 1 MiB & NUL guards. */
  async diff(target: GitTarget, input: { path: string; scope: GitDiffScope }): Promise<Result<GitFileDiff>> {
    const status = await this.status(target);
    if (status.state !== 'ready') return notRepository();
    const safe = await resolveSafeRepoPath(target.root, input.path, { allowRegularFileAncestor: true });
    if (!safe.ok) return safe;
    const relPath = safe.value.relPath;

    const statusRun = await this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs);
    if (statusRun.code !== 0) return notRepository();
    const changes = parseGitChanges(statusRun.stdout, target.id);
    const modes = extractPathModes(statusRun.stdout, relPath);

    if (input.scope === 'staged') {
      const entry = changes.staged.find(c => c.path === relPath);
      const oldPath = entry?.oldPath ?? relPath;
      const fileStatus: GitFileStatus = entry?.status ?? 'M';
      const [oldSnap, newSnap, stagedToken] = await Promise.all([
        status.head === null || fileStatus === 'A'
          ? Promise.resolve(emptySnapshot())
          : this.readBlobSnapshot(target.root, `HEAD:${oldPath}`),
        fileStatus === 'D'
          ? Promise.resolve(emptySnapshot())
          : this.readBlobSnapshot(target.root, `:0:${relPath}`),
        this.computeStagedSnapshotToken(target.root, status.head !== null, oldPath, relPath),
      ]);
      const oldMode = modes?.mH && modes.mH !== '000000' ? modes.mH : null;
      const newMode = modes?.mI && modes.mI !== '000000' ? modes.mI : null;
      const composed = composeFileDiff(oldPath, relPath, fileStatus, Boolean(entry?.modeChanged), oldMode, newMode, oldSnap, newSnap);
      if (composed.kind === 'text') {
        return success({ ...composed, worktreeToken: stagedToken });
      }
      return success(composed);
    }

    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') return notRepository();
    const entry = changes.unstaged.find(c => c.path === relPath);
    const fileStatus: GitFileStatus = entry?.status ?? 'M';
    const oldSnap = entry?.untracked
      ? emptySnapshot()
      : await this.readBlobSnapshot(target.root, `:0:${relPath}`);
    const [newSnap, worktreeToken] = await Promise.all([
      fileStatus === 'D'
        ? Promise.resolve(emptySnapshot())
        : this.readCleanedWorktreeSnapshot(target.id, target.root, gitDir, relPath, safe.value.absPath),
      this.computeUnstagedSnapshotToken(target.root, relPath, safe.value.absPath),
    ]);
    if (newSnap.cleanError) {
      return invalid('path', `Git clean 过滤器转换失败：${newSnap.cleanError}`);
    }
    const oldMode = modes?.mI && modes.mI !== '000000' ? modes.mI : null;
    const newMode = (modes?.mW && modes.mW !== '000000' ? modes.mW : null) ?? newSnap.mode ?? null;
    const composed = composeFileDiff(relPath, relPath, fileStatus, Boolean(entry?.modeChanged), oldMode, newMode, oldSnap, newSnap);
    if (composed.kind === 'text') {
      return success({ ...composed, worktreeToken });
    }
    return success(composed);
  }

  /** GIT-R26: reads `:1:<path>` (Base), `:2:<path>` (Current), `:3:<path>` (Incoming), and worktree conflict text. */
  async readConflict(target: GitTarget, input: { path: string }): Promise<Result<GitConflictDetail>> {
    const status = await this.status(target);
    if (status.state !== 'ready') return notRepository();
    const safe = await resolveSafeRepoPath(target.root, input.path);
    if (!safe.ok) return safe;
    const relPath = safe.value.relPath;

    const [porcelainRun, unmergedRun] = await Promise.all([
      this.run(target.root, ['--literal-pathspecs', 'status', '--porcelain=v2', '-z', '--', relPath], this.timings.localMs),
      this.run(target.root, ['--literal-pathspecs', 'ls-files', '-u', '-z', '--', relPath], this.timings.localMs),
    ]);
    if (porcelainRun.code !== 0) return notRepository();
    const changes = parseGitChanges(porcelainRun.stdout, target.id);
    const conflictEntry = changes.conflicted.find(c => c.path === relPath);
    const code = conflictEntry?.code ?? 'UU';

    const stageEntries = parseUnmergedStages(unmergedRun.stdout);
    const snapshotToken = await this.computeConflictSnapshotToken(unmergedRun.stdout, safe.value.absPath);

    const oursLabel = status.branch ? `当前分支 (${status.branch})` : '当前 HEAD';
    const theirsLabel = status.inProgress === 'cherry-pick'
      ? '传入提交 (cherry-pick)'
      : status.inProgress === 'rebase'
        ? '传入变更 (rebase)'
        : '传入分支 (Incoming)';

    // Gitlink submodule (`160000`) conflicts store commit SHAs rather than file blobs
    if ([...stageEntries.values()].some(s => s.mode === '160000')) {
      const s1 = stageEntries.get(1);
      const s2 = stageEntries.get(2);
      const s3 = stageEntries.get(3);
      return success({
        kind: 'text',
        path: relPath,
        code,
        oursLabel,
        theirsLabel,
        baseText: s1 ? `Subproject commit ${s1.sha}\n` : null,
        oursText: s2 ? `Subproject commit ${s2.sha}\n` : null,
        theirsText: s3 ? `Subproject commit ${s3.sha}\n` : null,
        worktreeText: null,
        snapshotToken,
      });
    }

    const [baseSnap, oursSnap, theirsSnap, wtSnap] = await Promise.all([
      stageEntries.has(1) ? this.readBlobSnapshot(target.root, `:1:${relPath}`) : Promise.resolve(null),
      stageEntries.has(2) ? this.readBlobSnapshot(target.root, `:2:${relPath}`) : Promise.resolve(null),
      stageEntries.has(3) ? this.readBlobSnapshot(target.root, `:3:${relPath}`) : Promise.resolve(null),
      this.readWorktreeOrNull(safe.value.absPath),
    ]);

    const oursSize = oursSnap?.size ?? 0;
    const theirsSize = theirsSnap?.size ?? 0;
    const worktreeSize = wtSnap?.size ?? 0;

    if (baseSnap?.tooLarge || oursSnap?.tooLarge || theirsSnap?.tooLarge || wtSnap?.tooLarge) {
      return success({ kind: 'too-large', path: relPath, code, oursSize, theirsSize, worktreeSize, snapshotToken });
    }
    if (baseSnap?.binary || oursSnap?.binary || theirsSnap?.binary || wtSnap?.binary) {
      return success({ kind: 'binary', path: relPath, code, oursSize, theirsSize, worktreeSize, snapshotToken });
    }

    return success({
      kind: 'text',
      path: relPath,
      code,
      oursLabel,
      theirsLabel,
      baseText: baseSnap ? baseSnap.text : null,
      oursText: oursSnap ? oursSnap.text : null,
      theirsText: theirsSnap ? theirsSnap.text : null,
      worktreeText: wtSnap ? wtSnap.text : null,
      snapshotToken,
    });
  }

  /** GIT-R30, R38: lists stash stack entries newest first, optionally computing 3-way worktree sync summaries. */
  async stashList(target: GitTarget, input?: { includeSync?: boolean }): Promise<Result<GitStashEntry[]>> {
    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') return notRepository();
    const run = await this.run(target.root, ['stash', 'list', `--format=${GIT_STASH_FORMAT}`], this.timings.localMs);
    if (run.code !== 0) return notRepository();
    const entries = parseGitStashList(run.stdout);
    if (!input?.includeSync || entries.length === 0) return success(entries);

    const evaluator = await this.createStashSyncEvaluator(target, gitDir);
    const MAX_SYNC_SCAN = 50;
    const scanned = entries.slice(0, MAX_SYNC_SCAN);
    const summaries = await Promise.all(
      scanned.map(async entry => {
        const manifest = await this.inspectStashManifest(target.root, `stash@{${entry.index}}`);
        const { sync } = await evaluator.evaluateManifest(manifest, `stash@{${entry.index}}`);
        return sync;
      }),
    );
    return success(
      entries.map((entry, idx) => (idx < summaries.length ? { ...entry, sync: summaries[idx] } : entry)),
    );
  }

  private async inspectStashManifest(root: string, stashRef: string) {
    const [trackedRun, indexRun, wtVsIdxRun, hasUntrackedTree] = await Promise.all([
      this.run(root, ['diff', '--raw', '-M', '-z', '--no-abbrev', `${stashRef}^1`, stashRef, '--'], this.timings.localMs),
      this.run(root, ['diff', '--raw', '-M', '-z', '--no-abbrev', `${stashRef}^1`, `${stashRef}^2`, '--'], this.timings.localMs),
      this.run(root, ['diff', '--name-only', '-z', `${stashRef}^2`, stashRef, '--'], this.timings.localMs),
      this.run(root, ['rev-parse', '--verify', '--quiet', `${stashRef}^3^{tree}`], this.timings.localMs).then(r => r.code === 0),
    ]);
    const trackedRaw = trackedRun.code === 0 ? parseGitRawDiffFiles(trackedRun.stdout) : [];
    const trackedRawMap = new Map<string, RawDiffFileEntry>();
    const files: GitCommitFileEntry[] = [];
    for (const item of trackedRaw) {
      trackedRawMap.set(item.path, item);
      files.push({ path: item.path, oldPath: item.oldPath, status: item.status, score: item.score });
    }
    const indexMap = new Map<string, RawDiffFileEntry>();
    const indexOnlyMap = new Map<string, RawDiffFileEntry>();
    const wtVsIdxSet = new Set(wtVsIdxRun.code === 0 ? wtVsIdxRun.stdout.split('\0').filter(Boolean) : []);

    if (indexRun.code === 0) {
      for (const idxEntry of parseGitRawDiffFiles(indexRun.stdout)) {
        indexMap.set(idxEntry.path, idxEntry);
        if (!files.some(f => f.path === idxEntry.path)) {
          files.push({ path: idxEntry.path, oldPath: idxEntry.oldPath, status: idxEntry.status, score: idxEntry.score });
          indexOnlyMap.set(idxEntry.path, idxEntry);
        }
      }
    }
    const untrackedSet = new Set<string>();
    const untrackedEntries = new Map<string, { mode: string; sha: string }>();
    if (hasUntrackedTree) {
      const utRun = await this.run(root, ['ls-tree', '-r', '-z', `${stashRef}^3`], this.timings.localMs);
      if (utRun.code === 0) {
        for (const rec of utRun.stdout.split('\0')) {
          if (!rec) continue;
          const tabIdx = rec.indexOf('\t');
          if (tabIdx <= 0) continue;
          const headerParts = rec.slice(0, tabIdx).trim().split(/\s+/);
          const mode = headerParts[0] ?? '100644';
          const sha = headerParts[2] ?? '';
          const p = rec.slice(tabIdx + 1);
          if (!p) continue;
          untrackedSet.add(p);
          untrackedEntries.set(p, { mode, sha });
          if (!files.some(f => f.path === p)) {
            files.push({ path: p, oldPath: null, status: 'A', score: null });
          }
        }
      }
    }

    const indexPaths: string[] = [];
    for (const p of indexMap.keys()) {
      if ((trackedRawMap.has(p) && wtVsIdxSet.has(p)) || untrackedSet.has(p)) {
        indexPaths.push(p);
      }
    }
    const manifestPathSet = new Set(files.map(f => f.path));
    return { files, trackedRawMap, indexMap, indexOnlyMap, untrackedSet, untrackedEntries, indexPaths, manifestPathSet };
  }

  private async createStashSyncEvaluator(target: GitTarget, gitDir: string) {
    const [lsFilesRun, statusRun, fileModeRun] = await Promise.all([
      this.run(target.root, ['ls-files', '-s', '-z'], this.timings.localMs),
      this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs),
      this.run(target.root, ['config', '--type=bool', 'core.filemode'], this.timings.localMs),
    ]);
    const fileModeEnabled = !(fileModeRun.code === 0 && fileModeRun.stdout.trim() === 'false');
    const parsedChanges = statusRun.code === 0 ? parseGitChanges(statusRun.stdout, target.id) : null;
    const dirtyOrConflictedPaths = new Set<string>();
    if (parsedChanges) {
      for (const u of parsedChanges.unstaged) dirtyOrConflictedPaths.add(u.path);
      for (const c of parsedChanges.conflicted) dirtyOrConflictedPaths.add(c.path);
    }
    const stage0Map = new Map<string, { mode: string; sha: string }>();
    const cleanIndexMap = new Map<string, { mode: string; sha: string }>();
    if (lsFilesRun.code === 0) {
      for (const rec of lsFilesRun.stdout.split('\0')) {
        if (!rec) continue;
        const tabIdx = rec.indexOf('\t');
        if (tabIdx <= 0) continue;
        const [mode = '', sha = '', stage = ''] = rec.slice(0, tabIdx).trim().split(/\s+/);
        const p = rec.slice(tabIdx + 1);
        if (stage === '0' && p && mode && sha) {
          stage0Map.set(p, { mode, sha });
          if (parsedChanges && !dirtyOrConflictedPaths.has(p)) {
            cleanIndexMap.set(p, { mode, sha });
          }
        }
      }
    }

    type WorktreeEntryState = {
      exists: boolean;
      blockedOrDir: boolean;
      mode: string | null;
      sha: string | null;
      absPath: string | null;
      fromCleanIndex: boolean;
    };
    const wtCache = new Map<string, Promise<WorktreeEntryState>>();

    const getWorktreeState = (relPath: string): Promise<WorktreeEntryState> => {
      const existing = wtCache.get(relPath);
      if (existing) return existing;
      const task = (async (): Promise<WorktreeEntryState> => {
        const cleanHit = cleanIndexMap.get(relPath);
        if (cleanHit) {
          return {
            exists: true,
            blockedOrDir: false,
            mode: cleanHit.mode,
            sha: cleanHit.sha,
            absPath: path.join(target.root, ...relPath.split('/')),
            fromCleanIndex: true,
          };
        }
        const safe = await resolveSafeRepoPath(target.root, relPath);
        if (!safe.ok) {
          return { exists: false, blockedOrDir: true, mode: null, sha: null, absPath: null, fromCleanIndex: false };
        }
        const st = await lstat(safe.value.absPath).catch(() => null);
        if (!st) {
          return { exists: false, blockedOrDir: false, mode: null, sha: null, absPath: safe.value.absPath, fromCleanIndex: false };
        }
        if (st.isDirectory()) {
          if (stage0Map.get(relPath)?.mode === '160000') {
            const subHead = await this.run(safe.value.absPath, ['rev-parse', '--verify', '--quiet', 'HEAD'], this.timings.localMs);
            if (subHead.code === 0 && subHead.stdout.trim()) {
              return { exists: true, blockedOrDir: false, mode: '160000', sha: subHead.stdout.trim(), absPath: safe.value.absPath, fromCleanIndex: false };
            }
          }
          return { exists: true, blockedOrDir: true, mode: null, sha: null, absPath: safe.value.absPath, fromCleanIndex: false };
        }
        if (st.isSymbolicLink()) {
          const linkBuf = await readlink(safe.value.absPath, 'buffer').catch(() => null);
          if (!linkBuf) {
            return { exists: true, blockedOrDir: true, mode: '120000', sha: null, absPath: safe.value.absPath, fromCleanIndex: false };
          }
          const hashRun = await this.run(target.root, ['hash-object', '--stdin'], this.timings.localMs, { stdin: linkBuf });
          return {
            exists: true,
            blockedOrDir: hashRun.code !== 0,
            mode: '120000',
            sha: hashRun.code === 0 ? hashRun.stdout.trim() : null,
            absPath: safe.value.absPath,
            fromCleanIndex: false,
          };
        }
        if (!st.isFile()) {
          return { exists: true, blockedOrDir: true, mode: null, sha: null, absPath: safe.value.absPath, fromCleanIndex: false };
        }
        const fileMode = (st.mode & 0o111) !== 0 ? '100755' : '100644';
        const hashRun = await this.run(
          target.root,
          ['hash-object', `--path=${relPath}`, '--', safe.value.absPath],
          this.timings.localMs,
        );
        return {
          exists: true,
          blockedOrDir: hashRun.code !== 0,
          mode: fileMode,
          sha: hashRun.code === 0 ? hashRun.stdout.trim() : null,
          absPath: safe.value.absPath,
          fromCleanIndex: false,
        };
      })();
      wtCache.set(relPath, task);
      return task;
    };

    const readCurrentSnapshot = async (relPath: string, wt: WorktreeEntryState): Promise<SnapshotResult> => {
      if (!wt.exists || wt.blockedOrDir) return emptySnapshot();
      if (wt.mode === '160000') {
        const text = wt.sha ? `Subproject commit ${wt.sha}\n` : '';
        return { size: Buffer.byteLength(text, 'utf8'), tooLarge: false, binary: false, text, mode: '160000' };
      }
      if (wt.fromCleanIndex) {
        return this.readBlobSnapshot(target.root, `:0:${relPath}`);
      }
      if (!wt.absPath) return emptySnapshot();
      return this.readCleanedWorktreeSnapshot(target.id, target.root, gitDir, relPath, wt.absPath);
    };

    const evaluateMode3Way = (oldM: string | null, curM: string | null, newM: string | null): GitStashFileSync => {
      if (!curM || !newM) return 'synced';
      if (curM === '120000' || newM === '120000' || curM === '160000' || newM === '160000') {
        if (curM === newM) return 'synced';
        if (oldM && curM === oldM) return 'pending';
        return 'conflict';
      }
      if (!fileModeEnabled) return 'synced';
      if (oldM === newM) return 'synced';
      if (curM === newM) return 'synced';
      if (!oldM || curM === oldM) return 'pending';
      return 'conflict';
    };

    const combineSync = (a: GitStashFileSync, b: GitStashFileSync): GitStashFileSync => {
      if (a === 'conflict' || b === 'conflict') return 'conflict';
      if (a === 'pending' || b === 'pending') return 'pending';
      return 'synced';
    };

    const evaluateFile = async (
      manifest: Awaited<ReturnType<GitRunner['inspectStashManifest']>>,
      stashRef: string,
      relPath: string,
      useIndexTree: boolean,
      buildCurrentDiff: boolean,
    ): Promise<{ syncState: GitStashFileSync; currentDiff: GitFileDiff | null }> => {
      const isUntracked = !useIndexTree && manifest.untrackedEntries.has(relPath);
      const trackedWhenUntracked = isUntracked ? manifest.trackedRawMap.get(relPath) : undefined;
      const entry = isUntracked
        ? trackedWhenUntracked
        : useIndexTree
          ? manifest.indexMap.get(relPath)
          : (manifest.trackedRawMap.get(relPath) ?? manifest.indexOnlyMap.get(relPath));
      const utInfo = isUntracked ? manifest.untrackedEntries.get(relPath)! : undefined;

      const oldPath = entry?.oldPath ?? relPath;
      const status: GitFileStatus = isUntracked ? (trackedWhenUntracked?.oldSha ? 'M' : 'A') : (entry?.status ?? 'M');
      const isAdded = status === 'A' || status === 'C';
      const isDeleted = !isUntracked && status === 'D';
      const oldMode = isAdded ? null : (entry?.oldMode ?? null);
      const oldSha = isAdded ? null : (entry?.oldSha ?? null);
      const newMode = isDeleted ? null : (utInfo ? utInfo.mode : (entry?.newMode ?? null));
      const newSha = isDeleted ? null : (utInfo ? utInfo.sha : (entry?.newSha ?? null));
      const targetTreeRev =
        useIndexTree || (manifest.indexOnlyMap.has(relPath) && !manifest.trackedRawMap.has(relPath))
          ? `${stashRef}^2`
          : stashRef;
      const stashBlobRev = isDeleted ? null : isUntracked ? `${stashRef}^3:${relPath}` : `${targetTreeRev}:${relPath}`;
      const baseBlobRev = oldSha ? `${stashRef}^1:${oldPath}` : null;

      const readStashTargetSnap = async (): Promise<SnapshotResult> => {
        if (!stashBlobRev) return emptySnapshot();
        if (newMode === '160000' && newSha) {
          const text = `Subproject commit ${newSha}\n`;
          return { size: Buffer.byteLength(text, 'utf8'), tooLarge: false, binary: false, text, mode: '160000' };
        }
        return this.readBlobSnapshot(target.root, stashBlobRev);
      };

      let renameSourceSync: GitStashFileSync = 'synced';
      if (status === 'R' && oldPath !== relPath && !manifest.manifestPathSet.has(oldPath)) {
        const oldWt = await getWorktreeState(oldPath);
        if (oldWt.blockedOrDir) renameSourceSync = 'conflict';
        else if (oldWt.exists) renameSourceSync = oldWt.sha === oldSha ? 'pending' : 'conflict';
      }

      // When evaluating the independent staged snapshot (`stash^2`), check if the live Git index (`:0:<path>`)
      // already holds the exact staged entry (e.g. after `git stash apply --index`).
      if (useIndexTree) {
        const idxCur = stage0Map.get(relPath);
        if (isDeleted && !idxCur) {
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(relPath, relPath, 'D', false, null, null, emptySnapshot(), emptySnapshot())
            : null;
          return { syncState: 'synced', currentDiff };
        }
        if (!isDeleted && idxCur && idxCur.sha === newSha && evaluateMode3Way(oldMode, idxCur.mode, newMode) === 'synced') {
          const finalState = combineSync('synced', renameSourceSync);
          const idxSnap = buildCurrentDiff ? await this.readBlobSnapshot(target.root, `:0:${relPath}`) : emptySnapshot();
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(relPath, relPath, 'M', false, idxCur.mode, idxCur.mode, idxSnap, idxSnap)
            : null;
          return { syncState: finalState, currentDiff };
        }
      }

      const cur = await getWorktreeState(relPath);

      if (cur.blockedOrDir) {
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(
              relPath,
              relPath,
              isDeleted ? 'D' : 'A',
              false,
              null,
              newMode,
              emptySnapshot(),
              await readStashTargetSnap(),
            )
          : null;
        return { syncState: 'conflict', currentDiff };
      }

      if (isDeleted) {
        if (!cur.exists) {
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(relPath, relPath, 'D', false, null, null, emptySnapshot(), emptySnapshot())
            : null;
          return { syncState: 'synced', currentDiff };
        }
        const delState: GitStashFileSync =
          cur.sha === oldSha && evaluateMode3Way(oldMode, cur.mode, oldMode) === 'synced' ? 'pending' : 'conflict';
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'D', false, cur.mode, null, await readCurrentSnapshot(relPath, cur), emptySnapshot())
          : null;
        return { syncState: delState, currentDiff };
      }

      if (isAdded) {
        if (!cur.exists) {
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(relPath, relPath, 'A', false, null, newMode, emptySnapshot(), await readStashTargetSnap())
            : null;
          return { syncState: 'pending', currentDiff };
        }
        if (cur.sha === newSha) {
          const modeSync = evaluateMode3Way(null, cur.mode, newMode);
          const modeChanged = modeSync !== 'synced';
          const curSnap = buildCurrentDiff ? await readCurrentSnapshot(relPath, cur) : emptySnapshot();
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(relPath, relPath, 'M', modeChanged, cur.mode, modeChanged ? newMode : cur.mode, curSnap, curSnap)
            : null;
          return { syncState: modeSync, currentDiff };
        }
        const [curSnap, stashSnap] = buildCurrentDiff
          ? await Promise.all([readCurrentSnapshot(relPath, cur), readStashTargetSnap()])
          : [emptySnapshot(), emptySnapshot()];
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'M', Boolean(cur.mode && newMode && cur.mode !== newMode), cur.mode, newMode, curSnap, stashSnap)
          : null;
        return { syncState: 'conflict', currentDiff };
      }

      // Modified (`M`) or Renamed (`R`) where both `oldSha` and `newSha` exist
      if (!cur.exists) {
        if (status === 'R' && renameSourceSync === 'pending') {
          const oldWt = await getWorktreeState(oldPath);
          const [oldCurSnap, stashSnap] = buildCurrentDiff
            ? await Promise.all([readCurrentSnapshot(oldPath, oldWt), readStashTargetSnap()])
            : [emptySnapshot(), emptySnapshot()];
          const modeChanged = Boolean(oldWt.mode && newMode && oldWt.mode !== newMode && fileModeEnabled);
          const currentDiff = buildCurrentDiff
            ? composeFileDiff(oldPath, relPath, 'R', modeChanged, oldWt.mode, newMode, oldCurSnap, stashSnap)
            : null;
          return { syncState: 'pending', currentDiff };
        }
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'A', false, null, newMode, emptySnapshot(), await readStashTargetSnap())
          : null;
        return { syncState: 'conflict', currentDiff };
      }

      const modeSync = evaluateMode3Way(oldMode, cur.mode, newMode);

      if (cur.sha === newSha) {
        const finalState = combineSync(modeSync, renameSourceSync);
        const modeChanged = modeSync !== 'synced';
        const curSnap = buildCurrentDiff ? await readCurrentSnapshot(relPath, cur) : emptySnapshot();
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'M', modeChanged, cur.mode, modeChanged ? newMode : cur.mode, curSnap, curSnap)
          : null;
        return { syncState: finalState, currentDiff };
      }

      if (cur.sha === oldSha) {
        const contentSync: GitStashFileSync = oldSha === newSha ? 'synced' : 'pending';
        const finalState = combineSync(contentSync, combineSync(modeSync, renameSourceSync));
        const modeChanged = modeSync !== 'synced';
        const [curSnap, stashSnap] = buildCurrentDiff
          ? await Promise.all([readCurrentSnapshot(relPath, cur), readStashTargetSnap()])
          : [emptySnapshot(), emptySnapshot()];
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'M', modeChanged, cur.mode, modeChanged ? newMode : cur.mode, curSnap, stashSnap)
          : null;
        return { syncState: finalState, currentDiff };
      }

      // General 3-way merge case (`cur.sha` differs from both `oldSha` and `newSha`)
      if (oldMode === '120000' || cur.mode === '120000' || newMode === '120000' || oldMode === '160000' || cur.mode === '160000' || newMode === '160000') {
        const [curSnap, stashSnap] = buildCurrentDiff
          ? await Promise.all([readCurrentSnapshot(relPath, cur), readStashTargetSnap()])
          : [emptySnapshot(), emptySnapshot()];
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'M', Boolean(cur.mode && newMode && cur.mode !== newMode), cur.mode, newMode, curSnap, stashSnap)
          : null;
        return { syncState: 'conflict', currentDiff };
      }

      const [baseSnap, curSnap, stashSnap] = await Promise.all([
        baseBlobRev ? this.readBlobSnapshot(target.root, baseBlobRev) : Promise.resolve(emptySnapshot()),
        readCurrentSnapshot(relPath, cur),
        readStashTargetSnap(),
      ]);

      if (
        baseSnap.binary || curSnap.binary || stashSnap.binary ||
        baseSnap.tooLarge || curSnap.tooLarge || stashSnap.tooLarge ||
        Boolean(curSnap.cleanError)
      ) {
        const currentDiff = buildCurrentDiff
          ? composeFileDiff(relPath, relPath, 'M', modeSync !== 'synced', cur.mode, modeSync !== 'synced' ? newMode : cur.mode, curSnap, stashSnap)
          : null;
        return { syncState: 'conflict', currentDiff };
      }

      const threeWay = evaluateThreeWayStashText(baseSnap.text, curSnap.text, stashSnap.text);
      const finalState = combineSync(threeWay.state, combineSync(modeSync, renameSourceSync));
      const modeChanged = modeSync !== 'synced';
      const effectiveSnap: SnapshotResult = {
        size: Buffer.byteLength(threeWay.effectiveText, 'utf8'),
        tooLarge: false,
        binary: false,
        text: threeWay.effectiveText,
      };
      const currentDiff = buildCurrentDiff
        ? composeFileDiff(relPath, relPath, 'M', modeChanged, cur.mode, modeChanged ? newMode : cur.mode, curSnap, effectiveSnap)
        : null;
      return { syncState: finalState, currentDiff };
    };

    const evaluateManifest = async (
      manifest: Awaited<ReturnType<GitRunner['inspectStashManifest']>>,
      stashRef: string,
      selected?: { path: string; useIndex: boolean; buildCurrentDiff: boolean },
    ) => {
      const indexPathSet = new Set(manifest.indexPaths);
      let selectedScopeEval: { syncState: GitStashFileSync; currentDiff: GitFileDiff | null } | undefined;

      const perFileSync = await Promise.all(
        manifest.files.map(async f => {
          const isSelected = selected?.path === f.path;
          const isIndexOnly = manifest.indexOnlyMap.has(f.path) && !manifest.untrackedSet.has(f.path);
          if (isIndexOnly) {
            const idxOnlyEval = await evaluateFile(
              manifest,
              stashRef,
              f.path,
              true,
              Boolean(isSelected && selected!.buildCurrentDiff),
            );
            if (isSelected) selectedScopeEval = idxOnlyEval;
            return idxOnlyEval.syncState;
          }
          const hasDualScope = indexPathSet.has(f.path);
          const wtEval = await evaluateFile(
            manifest,
            stashRef,
            f.path,
            false,
            Boolean(isSelected && !selected!.useIndex && selected!.buildCurrentDiff),
          );
          let combined = wtEval.syncState;
          if (hasDualScope) {
            const idxEval = await evaluateFile(
              manifest,
              stashRef,
              f.path,
              true,
              Boolean(isSelected && selected!.useIndex && selected!.buildCurrentDiff),
            );
            combined = combineSync(wtEval.syncState, idxEval.syncState);
            if (isSelected) {
              selectedScopeEval = selected!.useIndex ? idxEval : wtEval;
            }
          } else if (isSelected) {
            selectedScopeEval = selected!.useIndex
              ? await evaluateFile(manifest, stashRef, f.path, true, selected!.buildCurrentDiff)
              : wtEval;
          }
          return combined;
        }),
      );

      const files: GitCommitFileEntry[] = manifest.files.map((f, idx) => ({
        ...f,
        syncState: perFileSync[idx]!,
      }));
      return {
        files,
        sync: summarizeStashSync(files),
        selectedScopeEval,
      };
    };

    return { evaluateFile, evaluateManifest };
  }

  /** GIT-R30, R38: lists files in `stash@{index}` with per-file sync states and reads either historical (`base`) or remaining (`current`) diff. */
  async stashShow(
    target: GitTarget,
    input: { index: number; path?: string; scope?: 'worktree' | 'index'; compare?: GitStashCompareMode },
  ): Promise<Result<GitStashPreview>> {
    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') return notRepository();
    const stashRef = `stash@{${input.index}}`;
    const verify = await this.run(target.root, ['rev-parse', '--verify', '--quiet', `${stashRef}^{commit}`], this.timings.localMs);
    if (verify.code !== 0) return invalid('index', '找不到对应的 Stash 记录。');

    const [manifest, evaluator] = await Promise.all([
      this.inspectStashManifest(target.root, stashRef),
      this.createStashSyncEvaluator(target, gitDir),
    ]);

    const compareMode: GitStashCompareMode = input.compare ?? 'base';
    let targetRelPath: string | null = null;
    if (input.path) {
      const safe = normalizeSafeGitRelPath(input.path);
      if (!safe.ok) return safe;
      targetRelPath = safe.value;
    }

    const useIndexForSelected = Boolean(
      targetRelPath &&
        ((input.scope === 'index' && manifest.indexMap.has(targetRelPath)) ||
          (manifest.indexOnlyMap.has(targetRelPath) && !manifest.untrackedSet.has(targetRelPath))),
    );

    const { files, sync, selectedScopeEval } = await evaluator.evaluateManifest(
      manifest,
      stashRef,
      targetRelPath
        ? { path: targetRelPath, useIndex: useIndexForSelected, buildCurrentDiff: compareMode === 'current' }
        : undefined,
    );
    const { indexPaths } = manifest;

    if (!targetRelPath) {
      return success({ index: input.index, files, indexPaths, sync, diff: null });
    }

    const fileSyncState = selectedScopeEval?.syncState;

    if (compareMode === 'current') {
      const selectedEval =
        selectedScopeEval ??
        (await evaluator.evaluateFile(manifest, stashRef, targetRelPath, useIndexForSelected, true));
      return success({
        index: input.index,
        files,
        indexPaths,
        sync,
        fileSyncState: selectedEval.syncState,
        diff: selectedEval.currentDiff,
      });
    }

    if (!useIndexForSelected && manifest.untrackedSet.has(targetRelPath)) {
      const newSnap = await this.readBlobSnapshot(target.root, `${stashRef}^3:${targetRelPath}`);
      const utMode = manifest.untrackedEntries.get(targetRelPath)?.mode ?? '100644';
      return success({
        index: input.index,
        files,
        indexPaths,
        sync,
        ...(fileSyncState ? { fileSyncState } : {}),
        diff: composeFileDiff(targetRelPath, targetRelPath, 'A', false, null, utMode, emptySnapshot(), newSnap),
      });
    }

    const entry = useIndexForSelected ? manifest.indexMap.get(targetRelPath) : manifest.trackedRawMap.get(targetRelPath);
    const oldPath = entry?.oldPath ?? targetRelPath;
    const fileStatus: GitFileStatus = entry?.status ?? 'M';
    const oldMode = entry?.oldMode ?? null;
    const newMode = entry?.newMode ?? null;
    const modeChanged = Boolean(oldMode && newMode && oldMode !== newMode);
    const targetTreeRev = useIndexForSelected ? `${stashRef}^2` : stashRef;
    const [oldSnap, newSnap] = await Promise.all([
      fileStatus === 'A' ? Promise.resolve(emptySnapshot()) : this.readBlobSnapshot(target.root, `${stashRef}^1:${oldPath}`),
      fileStatus === 'D' ? Promise.resolve(emptySnapshot()) : this.readBlobSnapshot(target.root, `${targetTreeRev}:${targetRelPath}`),
    ]);
    return success({
      index: input.index,
      files,
      indexPaths,
      sync,
      ...(fileSyncState ? { fileSyncState } : {}),
      diff: composeFileDiff(oldPath, targetRelPath, fileStatus, modeChanged, oldMode, newMode, oldSnap, newSnap),
    });
  }

  /** GIT-R32, R33: commit history with `%D` ref badges and optional single-file `--follow` timeline. */
  async log(
    target: GitTarget,
    input: { limit?: number; query?: string; branchOrAll?: string; path?: string },
  ): Promise<Result<GitLogEntry[]>> {
    const status = await this.status(target);
    if (status.state !== 'ready') return notRepository();
    if (status.head === null) return success([]);
    const limit = input.limit ?? 80;
    const needle = input.query?.trim().toLowerCase();
    let relPath: string | undefined;
    if (input.path) {
      const safe = normalizeSafeGitRelPath(input.path);
      if (!safe.ok) return safe;
      relPath = safe.value;
    }
    const fetchCount = needle ? Math.max(limit, 250) : limit;
    const revArgs = input.branchOrAll === 'all' ? ['--all'] : [input.branchOrAll ?? 'HEAD'];
    const args = [
      ...(relPath ? ['--literal-pathspecs'] : []),
      'log',
      '--decorate=full',
      ...(relPath ? ['--follow', '--name-only', '-z'] : []),
      ...revArgs,
      '-n',
      String(fetchCount),
      `--format=${GIT_LOG_DETAILED_FORMAT}`,
      '--',
      ...(relPath ? [relPath] : []),
    ];
    const run = await this.run(target.root, args, this.timings.localMs);
    if (run.code !== 0) return invalid('branchOrAll', '无法读取提交历史。');
    const parsed = parseGitLogDetailed(run.stdout);
    const filtered = needle
      ? parsed.filter(
          c =>
            c.subject.toLowerCase().includes(needle) ||
            c.body.toLowerCase().includes(needle) ||
            c.author.toLowerCase().includes(needle) ||
            c.hash.startsWith(needle) ||
            c.refs.some(r => r.name.toLowerCase().includes(needle)),
        )
      : parsed;
    return success(filtered.slice(0, limit));
  }

  /** GIT-R32: inspects a single commit's full metadata and changed file list relative to its first parent (or root). */
  async commitDetail(target: GitTarget, input: { hash: string }): Promise<Result<GitCommitDetail>> {
    if (typeof await this.locate(target) !== 'string') return notRepository();
    const logRun = await this.run(
      target.root,
      ['log', '-1', '--decorate=full', `--format=${GIT_LOG_DETAILED_FORMAT}`, input.hash, '--'],
      this.timings.localMs,
    );
    const commit = logRun.code === 0 ? parseGitLogDetailed(logRun.stdout)[0] : undefined;
    if (!commit) return invalid('hash', '找不到指定的提交记录。');
    const firstParent = commit.parents[0];
    const filesRun = firstParent
      ? await this.run(target.root, ['diff', '-M', '-z', '--name-status', firstParent, commit.hash, '--'], this.timings.localMs)
      : await this.run(target.root, ['diff-tree', '--root', '--no-commit-id', '-r', '-M', '-z', '--name-status', commit.hash, '--'], this.timings.localMs);
    const files = filesRun.code === 0 ? parseGitCommitFiles(filesRun.stdout) : [];
    return success({ commit, files });
  }

  /** GIT-R32, R33: reads before/after snapshots of `path` at `hash` for dual-mode diff inspection. */
  async commitFileDiff(target: GitTarget, input: { hash: string; path: string }): Promise<Result<GitFileDiff>> {
    const safe = normalizeSafeGitRelPath(input.path);
    if (!safe.ok) return safe;
    const relPath = safe.value;
    const detailRes = await this.commitDetail(target, { hash: input.hash });
    if (!detailRes.ok) return detailRes;
    const { commit, files } = detailRes.value;
    const entry = files.find(f => f.path === relPath);
    const oldPath = entry?.oldPath ?? relPath;
    const fileStatus: GitFileStatus = entry?.status ?? 'M';
    const parentHash = commit.parents[0] ?? null;
    const [oldSnap, newSnap] = await Promise.all([
      !parentHash || fileStatus === 'A'
        ? Promise.resolve(emptySnapshot())
        : this.readBlobSnapshot(target.root, `${parentHash}:${oldPath}`),
      fileStatus === 'D'
        ? Promise.resolve(emptySnapshot())
        : this.readBlobSnapshot(target.root, `${input.hash}:${relPath}`),
    ]);
    return success(composeFileDiff(oldPath, relPath, fileStatus, false, null, null, oldSnap, newSnap));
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
    }, { branch: false });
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
    }, { branch: true });
  }

  /** GIT-R11: to the upstream; without one, asks first, then pushes to the same name and records it. Never forced or tag-leaking. */
  push(target: GitTarget, setUpstream: boolean): Promise<GitOperationResult> {
    return this.write(target, async status => {
      let args: string[];
      if (!status.upstream) {
        const remotes = (await this.run(target.root, ['remote'], this.timings.localMs)).stdout.split('\n').filter(Boolean);
        const remote = remotes.includes('origin') ? 'origin' : remotes[0];
        if (!remote) return rejected('git-failed', status, '仓库没有配置远端。');
        if (!setUpstream) return { kind: 'needs-choice', choice: 'set-upstream', status, remote, branch: status.branch };
        args = ['push', '--no-follow-tags', '--set-upstream', remote, 'HEAD'];
      } else {
        const [remoteCfg, mergeCfg] = await Promise.all([
          this.run(target.root, ['config', '--get', `branch.${status.branch}.remote`], this.timings.localMs),
          this.run(target.root, ['config', '--get', `branch.${status.branch}.merge`], this.timings.localMs),
        ]);
        const upRemote = remoteCfg.code === 0 ? remoteCfg.stdout.trim() : '';
        const upMerge = mergeCfg.code === 0 ? mergeCfg.stdout.trim() : '';
        if (upRemote && upMerge) {
          args = ['push', '--no-follow-tags', upRemote, `HEAD:${upMerge}`];
        } else {
          const slashIdx = status.upstream.indexOf('/');
          args = slashIdx > 0
            ? ['push', '--no-follow-tags', status.upstream.slice(0, slashIdx), `HEAD:refs/heads/${status.upstream.slice(slashIdx + 1)}`]
            : ['push', '--no-follow-tags', 'origin', `HEAD:refs/heads/${status.branch}`];
        }
      }
      const run = await this.record(target, args, this.timings.remoteMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: true });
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
    }, { branch: false });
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
    }, { branch: false });
  }

  continueOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'continue'); }
  abortOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'abort'); }
  skipOperation(target: GitTarget): Promise<GitOperationResult> { return this.sequencer(target, 'skip'); }

  /** GIT-R16: stages specific paths or all non-conflicted, non-locally-ignored changes atomically. */
  stage(
    target: GitTarget,
    input: {
      paths?: readonly string[];
      all?: boolean;
      localIgnoreRules?: string;
      excludeConflicted?: boolean;
      allowConflicted?: boolean;
      respectLocalIgnore?: boolean;
    },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const stagePathsSafely = async (
        pathsToStage: readonly string[],
        cachedPorcelainStdout: string | null,
        rejectUnindexedDirectory: boolean,
      ): Promise<{ kind: 'ok' } | { kind: 'run-failed'; run: Run } | { kind: 'rejected'; message: string }> => {
        const rmCachedPaths: string[] = [];
        const addPaths: string[] = [];
        let porcelainStdout = cachedPorcelainStdout;
        for (const rel of pathsToStage) {
          const abs = path.join(target.root, ...rel.split('/'));
          const diskStat = await lstat(abs).catch(() => null);
          if (diskStat?.isDirectory()) {
            if (porcelainStdout === null) {
              const chgRun = await this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs);
              if (chgRun.code !== 0) return { kind: 'run-failed', run: chgRun };
              porcelainStdout = chgRun.stdout;
            }
            const idxMode = extractPathModes(porcelainStdout, rel)?.mI ?? '000000';
            if (idxMode !== '000000' && idxMode !== '160000') {
              rmCachedPaths.push(rel);
              continue;
            }
            // #6: If an unindexed leaf file turned into a non-submodule directory on disk, reject instead of recursing via `git add -A`!
            if (rejectUnindexedDirectory && idxMode === '000000' && !(await this.isInitializedGitSubrepo(abs))) {
              return {
                kind: 'rejected',
                message: `路径 ${rel} 当前在磁盘上已变为目录，为避免误暂存未展示或已本地忽略的子文件已停止暂存，请刷新列表后重试。`,
              };
            }
          }
          addPaths.push(rel);
        }

        // #12: When both `rmCachedPaths` and `addPaths` are non-empty, run both steps inside a `.git/index.lock`-guarded
        // temporary `GIT_INDEX_FILE` transaction so failure rolls back cleanly without clobbering concurrent external stages!
        if (rmCachedPaths.length > 0 && addPaths.length > 0) {
          const txFail = await this.runLockedSplitStage(target, rmCachedPaths, addPaths);
          return txFail ? { kind: 'run-failed', run: txFail } : { kind: 'ok' };
        }
        if (rmCachedPaths.length > 0) {
          const rmFail = await this.recordAtomicPathspec(target, ['rm', '--cached', '-q'], rmCachedPaths);
          if (rmFail) return { kind: 'run-failed', run: rmFail };
        }
        if (addPaths.length > 0) {
          const addFail = await this.recordAtomicPathspec(target, ['add', '-A'], addPaths);
          if (addFail) return { kind: 'run-failed', run: addFail };
        }
        return { kind: 'ok' };
      };

      const hasLocalIgnore = Boolean(input.localIgnoreRules && input.localIgnoreRules.trim().length > 0);
      const [chgRun, ignoreCase] = await Promise.all([
        this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs),
        hasLocalIgnore ? this.readRepoIgnoreCase(target.root) : Promise.resolve(false),
      ]);
      if (chgRun.code !== 0) return this.failed(target, chgRun);
      const currentChanges = parseGitChanges(chgRun.stdout, target.id);
      const conflictPaths = currentChanges.conflicted.map(c => c.path);
      const touchesConflict = (rel: string) => conflictPaths.some(cp => touchesPathHierarchy(rel, cp));

      // #12 (Round 9): Prevent Stage-All / visible-only stage from implicitly deleting locally-ignored tracked descendants/ancestors!
      const findClobberedLocallyIgnoredTracked = async (
        pathsToCheck: readonly string[],
      ): Promise<{ stagePath: string; hiddenPath: string } | null> => {
        if (!hasLocalIgnore || pathsToCheck.length === 0) return null;
        const lsFilesRun = await this.run(target.root, ['ls-files', '-z'], this.timings.localMs);
        const trackedSet = new Set<string>(
          lsFilesRun.code === 0 ? lsFilesRun.stdout.split('\0').filter(Boolean) : [],
        );
        for (const u of currentChanges.unstaged) {
          if (!u.untracked) trackedSet.add(u.path);
        }
        if (trackedSet.size === 0) return null;
        const ignoredTracked = filterLocallyIgnoredPaths([...trackedSet], input.localIgnoreRules!, { ignoreCase });
        if (ignoredTracked.size === 0) return null;
        for (const p of pathsToCheck) {
          for (const ig of ignoredTracked) {
            if (ig !== p && touchesPathHierarchy(p, ig)) {
              return { stagePath: p, hiddenPath: ig };
            }
          }
        }
        return null;
      };

      if (input.all) {
        if (conflictPaths.length > 0 || hasLocalIgnore) {
          const candidatePaths: string[] = [];
          let skippedByConflict = false;
          for (const entry of currentChanges.unstaged) {
            if (touchesConflict(entry.path)) {
              skippedByConflict = true;
              continue;
            }
            if (isSafeGitRelPath(entry.path)) candidatePaths.push(entry.path);
            if (
              entry.status === 'R' &&
              entry.oldPath &&
              !touchesConflict(entry.oldPath) &&
              isSafeGitRelPath(entry.oldPath)
            ) {
              candidatePaths.push(entry.oldPath);
            }
          }
          const ignoredSet = hasLocalIgnore
            ? filterLocallyIgnoredPaths(candidatePaths, input.localIgnoreRules!, { ignoreCase })
            : new Set<string>();
          const safePaths = [...new Set(candidatePaths.filter(p => !ignoredSet.has(p)))];
          if (safePaths.length === 0) {
            if (skippedByConflict) {
              return rejected(
                'git-failed',
                await this.status(target),
                '待暂存项与未解决的合并冲突存在父子路径耦合，无法暂存覆盖冲突阶段，请先在合并解决器中处理冲突。',
              );
            }
            return { kind: 'done', status: await this.status(target) };
          }
          const hiddenHit = await findClobberedLocallyIgnoredTracked(safePaths);
          if (hiddenHit) {
            return rejected(
              'git-failed',
              await this.status(target),
              `暂存路径 ${hiddenHit.stagePath} 会连带从索引中删除已本地忽略的跟踪项 ${hiddenHit.hiddenPath}，为保护隐藏项已停止全部暂存。`,
            );
          }
          const outcome = await stagePathsSafely(safePaths, chgRun.stdout, true);
          if (outcome.kind === 'rejected') return rejected('git-failed', await this.status(target), outcome.message);
          if (outcome.kind === 'run-failed') return this.failed(target, outcome.run);
          return { kind: 'done', status: await this.status(target) };
        }
        const run = await this.record(target, ['add', '-A', '--'], this.timings.localMs);
        return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
      }

      const checked = await validateRepoPaths(target.root, input.paths ?? [], { allowRegularFileAncestor: true });
      if (!checked.ok) return rejected('git-failed', status, checked.error.message);
      if (checked.value.length === 0) return rejected('git-failed', status, '请指定要暂存的文件。');

      // #4, #12, #13 (Round 9): Distinguish Stage-All (`respectLocalIgnore`), explicit single-item local-ignore stage, and conflict-row mark-resolved (`allowConflicted`)!
      let pathsToStage: string[];
      if (input.excludeConflicted) {
        const shouldFilterLocalIgnore = hasLocalIgnore && Boolean(input.respectLocalIgnore);
        const ignoredSet = shouldFilterLocalIgnore
          ? filterLocallyIgnoredPaths(checked.value, input.localIgnoreRules!, { ignoreCase })
          : new Set<string>();
        pathsToStage = checked.value.filter(p => !touchesConflict(p) && !ignoredSet.has(p));
        if (pathsToStage.length === 0) {
          if (checked.value.some(p => touchesConflict(p))) {
            return rejected(
              'git-failed',
              await this.status(target),
              '所选文件（或其关联父/子路径）当前存在未解决的合并冲突，请先在合并解决器中处理后再暂存。',
            );
          }
          return { kind: 'done', status: await this.status(target) };
        }
        if (shouldFilterLocalIgnore) {
          const hiddenHit = await findClobberedLocallyIgnoredTracked(pathsToStage);
          if (hiddenHit) {
            return rejected(
              'git-failed',
              await this.status(target),
              `暂存路径 ${hiddenHit.stagePath} 会连带从索引中删除已本地忽略的跟踪项 ${hiddenHit.hiddenPath}，为保护隐藏项已停止全部暂存。`,
            );
          }
        }
      } else if (input.allowConflicted) {
        for (const p of checked.value) {
          const coupledOther = conflictPaths.find(cp => cp !== p && touchesPathHierarchy(p, cp));
          if (coupledOther) {
            return rejected(
              'git-failed',
              await this.status(target),
              `路径 ${p} 与关联冲突路径 ${coupledOther} 存在父子层级耦合，无法单独暂存覆盖冲突阶段，请先在合并解决器中处理。`,
            );
          }
          const confEntry = currentChanges.conflicted.find(c => c.path === p);
          if (!confEntry) {
            // #5: Never stage a new worktree draft over an already-resolved stage-0 merge entry when UI row was stale!
            return rejected(
              'git-failed',
              await this.status(target),
              `文件 ${p} 的合并冲突已在外部解决，为保护当前暂存区版本已停止旧冲突行暂存并刷新列表。`,
            );
          }
          if (
            confEntry.baseMode === '160000' ||
            confEntry.oursMode === '160000' ||
            confEntry.theirsMode === '160000'
          ) {
            return rejected(
              'git-failed',
              await this.status(target),
              `子模块冲突 ${p} 请在合并解决器中选择保留侧提交版本或移除。`,
            );
          }
          const diskStat = await lstat(path.join(target.root, ...p.split('/'))).catch(() => null);
          if (diskStat?.isDirectory()) {
            return rejected(
              'git-failed',
              await this.status(target),
              `路径 ${p} 当前在磁盘上是目录，存在目录/文件冲突，请在合并解决器中处理。`,
            );
          }
        }
        pathsToStage = checked.value;
      } else {
        const hitConflict = checked.value.find(p => touchesConflict(p));
        if (hitConflict) {
          return rejected(
            'git-failed',
            await this.status(target),
            `路径 ${hitConflict} 与未解决的合并冲突存在父子路径耦合，无法直接暂存覆盖冲突阶段，请在合并解决器中处理。`,
          );
        }
        pathsToStage = checked.value;
      }

      // #8: Protect unselected independent staged versions on ancestor/descendant D/F swaps (`dir` vs `dir/child`)!
      const selectedStageSet = new Set(pathsToStage);
      const clobberedStaged = currentChanges.staged
        .filter(
          s =>
            s.status !== 'D' &&
            !selectedStageSet.has(s.path) &&
            !touchesConflict(s.path) &&
            pathsToStage.some(p => p !== s.path && touchesPathHierarchy(p, s.path)),
        )
        .map(s => s.path);
      if (clobberedStaged.length > 0) {
        return rejected(
          'git-failed',
          await this.status(target),
          `暂存所选路径会覆盖未选关联项 ${clobberedStaged.join('、')} 的独立暂存版本，请一并选择关联项后再暂存。`,
        );
      }

      const outcome = await stagePathsSafely(pathsToStage, chgRun.stdout, true);
      if (outcome.kind === 'rejected') return rejected('git-failed', await this.status(target), outcome.message);
      if (outcome.kind === 'run-failed') return this.failed(target, outcome.run);
      return { kind: 'done', status: await this.status(target) };
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R16: unstages specific paths or all staged changes without touching MERGE_HEAD or unresolved conflict stages. */
  unstage(target: GitTarget, input: { paths?: readonly string[]; all?: boolean }): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (input.all) {
        if (status.head === null) {
          const run = await this.record(target, ['rm', '-r', '-f', '--cached', '--ignore-unmatch', '--', '.'], this.timings.localMs);
          return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
        }
        const chgRun = await this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs);
        if (chgRun.code !== 0) return this.failed(target, chgRun);
        const currentChanges = parseGitChanges(chgRun.stdout, target.id);
        const conflictPaths = currentChanges.conflicted.map(c => c.path);
        const touchesConflict = (rel: string) => conflictPaths.some(cp => touchesPathHierarchy(rel, cp));
        const stagedPaths = new Set<string>();
        let skippedByConflict = false;
        for (const entry of currentChanges.staged) {
          // #6: Never pass an ancestor/descendant of a conflicted path (e.g. `D dir` over conflicted `dir/old`) to `git reset HEAD`!
          if (touchesConflict(entry.path) || (entry.status === 'R' && entry.oldPath && touchesConflict(entry.oldPath))) {
            skippedByConflict = true;
            continue;
          }
          if (isSafeGitRelPath(entry.path)) stagedPaths.add(entry.path);
          // #7: Expand `oldPath` ONLY for renames (`status === 'R'`), NEVER for copies (`status === 'C'`)!
          if (entry.status === 'R' && entry.oldPath && isSafeGitRelPath(entry.oldPath)) {
            stagedPaths.add(entry.oldPath);
          }
        }
        if (stagedPaths.size === 0) {
          if (skippedByConflict) {
            return rejected(
              'git-failed',
              await this.status(target),
              '当前暂存项与未解决的合并冲突存在父子路径耦合，无法取消暂存覆盖冲突阶段，请在合并解决器中处理。',
            );
          }
          return { kind: 'done', status: await this.status(target) };
        }
        const batchFail = await this.recordAtomicPathspec(target, ['reset', '-q', 'HEAD'], [...stagedPaths]);
        if (batchFail) return this.failed(target, batchFail);
        return { kind: 'done', status: await this.status(target) };
      }
      const checked = await validateRepoPaths(target.root, input.paths ?? [], { allowRegularFileAncestor: true });
      if (!checked.ok) return rejected('git-failed', status, checked.error.message);
      if (checked.value.length === 0) return rejected('git-failed', status, '请指定要取消暂存的文件。');

      // #7 & #6: Always re-verify live conflict stages (including descendant/ancestor paths like `dir` vs `dir/old`)
      // and confirm target paths are actual currently staged leaf entries!
      const chgRun = await this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs);
      if (chgRun.code !== 0) return this.failed(target, chgRun);
      const currentChanges = parseGitChanges(chgRun.stdout, target.id);
      const conflictPaths = currentChanges.conflicted.map(c => c.path);
      const touchesConflict = (rel: string) => conflictPaths.some(cp => touchesPathHierarchy(rel, cp));

      const nonConflicted = checked.value.filter(p => !touchesConflict(p));
      if (nonConflicted.length === 0) {
        return rejected(
          'git-failed',
          await this.status(target),
          '所选路径（或其关联父/子文件）当前处于未解决的合并冲突状态，无法取消暂存覆盖冲突阶段，请在合并解决器中处理。',
        );
      }

      const stagedLeafSet = new Set<string>();
      for (const entry of currentChanges.staged) {
        if (!touchesConflict(entry.path) && isSafeGitRelPath(entry.path)) stagedLeafSet.add(entry.path);
        // #7: Only treat `oldPath` as part of the staged entry when `entry.status === 'R'` (rename), NEVER for `C` (copy)!
        if (entry.status === 'R' && entry.oldPath && !touchesConflict(entry.oldPath) && isSafeGitRelPath(entry.oldPath)) {
          stagedLeafSet.add(entry.oldPath);
        }
      }
      const safeUnstagePaths = nonConflicted.filter(p => stagedLeafSet.has(p));
      if (safeUnstagePaths.length === 0) {
        return rejected(
          'git-failed',
          await this.status(target),
          '所选路径在暂存区中已发生变化或不再处于暂存状态，请刷新后重试。',
        );
      }

      if (status.head === null) {
        const batchFail = await this.recordAtomicPathspec(
          target,
          ['rm', '-r', '-f', '--cached', '--ignore-unmatch'],
          safeUnstagePaths,
        );
        if (batchFail) return this.failed(target, batchFail);
        return { kind: 'done', status: await this.status(target) };
      }

      // #7: Include rename (`status === 'R'`) source path so unstaging a rename restores both index entries together,
      // without ever resetting the independent source file of a copy (`status === 'C'`)!
      const expanded = new Set(safeUnstagePaths);
      for (const entry of currentChanges.staged) {
        if (entry.status !== 'R' || !entry.oldPath) continue;
        if (
          (expanded.has(entry.path) || expanded.has(entry.oldPath)) &&
          !touchesConflict(entry.path) &&
          !touchesConflict(entry.oldPath) &&
          isSafeGitRelPath(entry.path) &&
          isSafeGitRelPath(entry.oldPath)
        ) {
          expanded.add(entry.path);
          expanded.add(entry.oldPath);
        }
      }

      // #8: Reject when unstaging `p` would wipe an unselected child/parent staged version (`D file` + `A file/child`)!
      const clobberedByUnstage = currentChanges.staged
        .filter(
          s =>
            !expanded.has(s.path) &&
            !touchesConflict(s.path) &&
            [...expanded].some(
              p =>
                s.path.startsWith(p + '/') ||
                (p.startsWith(s.path + '/') && s.status !== 'D'),
            ),
        )
        .map(s => s.path);
      if (clobberedByUnstage.length > 0) {
        return rejected(
          'git-failed',
          await this.status(target),
          `取消暂存所选路径会移除未选关联项 ${clobberedByUnstage.join('、')} 的独立暂存版本，请一并选择关联项或使用全部取消暂存。`,
        );
      }

      const batchFail = await this.recordAtomicPathspec(target, ['reset', '-q', 'HEAD'], [...expanded]);
      if (batchFail) return this.failed(target, batchFail);
      return { kind: 'done', status: await this.status(target) };
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R17: discards unstaged tracked changes from the index and safely deletes targeted untracked files. */
  discard(
    target: GitTarget,
    input: {
      paths?: readonly string[];
      all?: boolean;
      includeUntracked?: boolean;
      expectedSnapshots?: Readonly<Record<string, string>>;
      targetKinds?: Readonly<Record<string, 'tracked' | 'untracked'>>;
    },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const includeUntracked = input.includeUntracked ?? true;
      let checkedPaths: string[] = [];
      if (!input.all) {
        const checked = await validateRepoPaths(target.root, input.paths ?? []);
        if (!checked.ok) return rejected('git-failed', status, checked.error.message);
        if (checked.value.length === 0) return rejected('git-failed', status, '请指定要放弃更改的文件。');
        checkedPaths = checked.value;
      }
      if (input.expectedSnapshots) {
        for (const [snapPath, expectedToken] of Object.entries(input.expectedSnapshots)) {
          const safeSnap = await resolveSafeRepoPath(target.root, snapPath);
          if (!safeSnap.ok) return rejected('git-failed', status, safeSnap.error.message);
          const actualToken = await this.computeUnstagedSnapshotToken(
            target.root,
            safeSnap.value.relPath,
            safeSnap.value.absPath,
          );
          if (actualToken !== expectedToken) {
            return rejected(
              'git-failed',
              await this.status(target),
              `文件 ${safeSnap.value.relPath} 在确认期间索引或工作区已发生变化，已中止还原以保护最新内容，请重新检查。`,
            );
          }
        }
      }
      const chgRun = await this.run(target.root, ['status', '--porcelain=v2', '-uall', '-z'], this.timings.localMs);
      if (chgRun.code !== 0) return this.failed(target, chgRun);
      const currentChanges = parseGitChanges(chgRun.stdout, target.id);
      const conflictSet = new Set(currentChanges.conflicted.map(c => c.path));
      const unstagedByPath = new Map(currentChanges.unstaged.map(c => [c.path, c]));

      // #8: Explicitly requested leaf paths must NEVER be directories on disk (unless `160000` gitlink)
      if (!input.all) {
        for (const rel of checkedPaths) {
          const safe = await resolveSafeRepoPath(target.root, rel);
          if (!safe.ok) return rejected('git-failed', status, safe.error.message);
          const diskStat = await lstat(safe.value.absPath).catch(() => null);
          if (diskStat?.isDirectory()) {
            const idxMode = extractPathModes(chgRun.stdout, rel)?.mI ?? '000000';
            if (idxMode !== '160000') {
              return rejected(
                'git-failed',
                await this.status(target),
                `目标路径 ${rel} 当前在磁盘上已被同名目录占用，为保护目录内的文件已中止放弃操作。`,
              );
            }
          }
        }
      }

      // #11: Verify per-path tracked vs untracked operation kind pinned at dialog open time
      if (input.targetKinds) {
        for (const [rel, expectedKind] of Object.entries(input.targetKinds)) {
          const safe = await resolveSafeRepoPath(target.root, rel);
          if (!safe.ok) return rejected('git-failed', status, safe.error.message);
          const normalizedRel = safe.value.relPath;
          if (conflictSet.has(normalizedRel)) {
            return rejected(
              'git-failed',
              await this.status(target),
              `文件 ${normalizedRel} 当前存在未解决的合并冲突，已中止放弃操作。`,
            );
          }
          const curEntry = unstagedByPath.get(normalizedRel);
          if (!curEntry) continue;
          const actualKind: 'tracked' | 'untracked' = curEntry.untracked ? 'untracked' : 'tracked';
          if (actualKind !== expectedKind) {
            return rejected(
              'git-failed',
              await this.status(target),
              `文件 ${normalizedRel} 的跟踪状态已在确认期间发生变化（${expectedKind === 'tracked' ? '已变为未跟踪文件' : '已变为跟踪文件'}），已中止操作以防止误删文件。`,
            );
          }
        }
      }

      const pathSet = new Set(checkedPaths);
      const matched = currentChanges.unstaged.filter(entry => {
        if (conflictSet.has(entry.path)) return false;
        if (!includeUntracked && entry.untracked) return false;
        if (input.all) return true;
        return pathSet.has(entry.path);
      });
      const tracked = matched.filter(c => !c.untracked).map(c => c.path);
      const untracked = matched.filter(c => c.untracked).map(c => c.path);

      // Refuse overwriting any tracked file path currently occupied by a directory on disk
      for (const rel of tracked) {
        const safe = await resolveSafeRepoPath(target.root, rel);
        if (!safe.ok) return rejected('git-failed', status, safe.error.message);
        const diskStat = await lstat(safe.value.absPath).catch(() => null);
        if (diskStat?.isDirectory()) {
          const idxMode = extractPathModes(chgRun.stdout, rel)?.mI ?? '000000';
          if (idxMode !== '160000') {
            return rejected(
              'git-failed',
              await this.status(target),
              `跟踪文件路径 ${rel} 当前在磁盘上已被同名目录占用，为保护目录内的本地或被忽略文件已停止还原。`,
            );
          }
        }
      }

      if (tracked.length > 0) {
        const batchFail = await this.recordAtomicPathspec(target, ['checkout'], tracked);
        if (batchFail) return this.failed(target, batchFail);
      }
      if (untracked.length > 0) {
        const realRoot = await realpath(target.root).catch(() => path.resolve(target.root));
        for (const rel of untracked) {
          const safe = await resolveSafeRepoPath(realRoot, rel);
          if (!safe.ok) return rejected('git-failed', status, safe.error.message);
          // #13: Report actual unlink errors (e.g. `0555` read-only parent directory) instead of silently claiming success!
          try {
            await unlink(safe.value.absPath);
          } catch (err) {
            const errno = err as NodeJS.ErrnoException;
            if (errno.code !== 'ENOENT') {
              const errMsg = errno.message || String(err);
              this.outputs.set(target.id, {
                command: `rm -- ${rel}`,
                output: `${errMsg}\n`,
                truncated: false,
                exitCode: 1,
                at: this.ports.now(),
              });
              return rejected(
                'git-failed',
                await this.status(target),
                `无法删除未跟踪文件 ${rel}：${errno.code ?? errMsg}`,
              );
            }
          }
          const stillOnDisk = await lstat(safe.value.absPath).then(() => true, () => false);
          if (stillOnDisk) {
            return rejected(
              'git-failed',
              await this.status(target),
              `无法删除未跟踪文件 ${rel}，该文件仍存在于磁盘上。`,
            );
          }
          let dir = path.dirname(safe.value.absPath);
          while (dir.startsWith(realRoot + path.sep)) {
            const removed = await rmdir(dir).then(() => true, () => false);
            if (!removed) break;
            dir = path.dirname(dir);
          }
        }
        if (tracked.length === 0) {
          this.outputs.set(target.id, {
            command: ['git', 'clean', '-f', '--', ...untracked].join(' '),
            output: '',
            truncated: false,
            exitCode: 0,
            at: this.ports.now(),
          });
        }
      }
      return { kind: 'done', status: await this.status(target) };
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R24, R25: pipes a hunk or selected-lines unified patch into `git apply --unidiff-zero -` after path & snapshot validation. */
  applyPatch(
    target: GitTarget,
    input: { patch: string; target: GitPatchTarget; expectedSnapshotToken?: string },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const headerPaths = extractPatchPaths(input.patch);
      if (!headerPaths || headerPaths.length === 0) {
        return rejected('git-failed', status, '补丁格式无效，缺少目标文件头。');
      }
      // #11: Pure index operations (`stage` / `unstage`) may traverse past a regular-file ancestor on disk
      // (e.g. hunk-staging deleted `dir/old` after `dir` became a regular file), while `discard` still protects parent files!
      const indexOnly = input.target === 'stage' || input.target === 'unstage';
      const checked = await validateRepoPaths(target.root, headerPaths, { allowRegularFileAncestor: indexOnly });
      if (!checked.ok) return rejected('git-failed', status, checked.error.message);

      const primaryPath = checked.value[checked.value.length - 1]!;
      const oldPath = checked.value[0]!;
      const safePrimary = await resolveSafeRepoPath(target.root, primaryPath, { allowRegularFileAncestor: indexOnly });
      if (!safePrimary.ok) return rejected('git-failed', status, safePrimary.error.message);

      if (input.expectedSnapshotToken) {
        const actualToken =
          input.target === 'unstage'
            ? await this.computeStagedSnapshotToken(target.root, status.head !== null, oldPath, primaryPath)
            : await this.computeUnstagedSnapshotToken(target.root, primaryPath, safePrimary.value.absPath);
        if (actualToken !== input.expectedSnapshotToken) {
          return rejected(
            'git-failed',
            await this.status(target),
            `文件 ${primaryPath} 在预览后已发生外部修改，已阻止应用补丁以避免错改其他位置，请刷新差异后重新选择。`,
          );
        }
      }

      // #3: Before staging any hunk into the index, verify Git's clean filter succeeds on the worktree file!
      if (input.target === 'stage') {
        const st = await lstat(safePrimary.value.absPath).catch(() => null);
        if (st?.isFile()) {
          const cleanCheck = await this.run(
            target.root,
            ['hash-object', `--path=${primaryPath}`, '--', safePrimary.value.absPath],
            this.timings.localMs,
          );
          if (cleanCheck.code !== 0) {
            this.outputs.set(target.id, {
              command: `git hash-object --path=${primaryPath} -- ${primaryPath}`,
              output: cleanCheck.output,
              truncated: cleanCheck.truncated,
              exitCode: cleanCheck.code,
              at: this.ports.now(),
            });
            return rejected(
              'git-failed',
              await this.status(target),
              `Git clean 过滤器转换失败，已停止按块暂存：${cleanCheck.output.trim() || primaryPath}`,
            );
          }
        }
      } else if (input.target === 'discard') {
        // #3, #5, #12, #13: Apply reverse patch in memory with unified BOM handling, checkout filter verification on
        // deleted files, and atomic sibling temp-file write + rename so hardlinks & original files never corrupt!
        const st = await lstat(safePrimary.value.absPath).catch(() => null);
        if (st && st.isSymbolicLink()) {
          return rejected('git-failed', await this.status(target), '符号链接不支持按块放弃，请使用整文件还原。');
        }
        if (st?.isDirectory()) {
          return rejected('git-failed', await this.status(target), `目标路径 ${primaryPath} 当前在磁盘上是目录，已停止按块放弃。`);
        }
        let cleanedLines: RawWorktreeLine[] | undefined;
        let indexCheckoutUsesCrlf = false;
        if (st?.isFile()) {
          const gitDir = await this.locate(target);
          if (typeof gitDir !== 'string') return rejected('unavailable', await this.status(target));
          const [cleanSnap, idxBlob, filteredBlob] = await Promise.all([
            this.readCleanedWorktreeSnapshot(
              target.id,
              target.root,
              gitDir,
              primaryPath,
              safePrimary.value.absPath,
            ),
            st.size <= GIT_DIFF_MAX_BYTES * 2
              ? this.runRaw(target.root, ['cat-file', 'blob', `:0:${primaryPath}`], this.timings.localMs, GIT_DIFF_MAX_BYTES * 2)
              : Promise.resolve(null),
            st.size <= GIT_DIFF_MAX_BYTES * 2
              ? this.runRaw(target.root, ['cat-file', '--filters', `:0:${primaryPath}`], this.timings.localMs, GIT_DIFF_MAX_BYTES * 2)
              : Promise.resolve(null),
          ]);
          if (cleanSnap.cleanError || cleanSnap.tooLarge || cleanSnap.cleanFiltered) {
            return rejected(
              'git-failed',
              await this.status(target),
              `文件 ${primaryPath} 配置了改写或隐藏内容的 Git clean 过滤器，为保护工作区中未展示的原始行已停止按块放弃。`,
            );
          }
          cleanedLines = splitRawWorktreeLines(cleanSnap.text);
          if (idxBlob && filteredBlob && idxBlob.code === 0 && filteredBlob.code === 0 && !idxBlob.exceeded && !filteredBlob.exceeded) {
            const idxText = decodeStrictUtf8(idxBlob.stdout);
            const coText = decodeStrictUtf8(filteredBlob.stdout);
            indexCheckoutUsesCrlf = coText !== null && coText.includes('\r\n') && !(idxText?.includes('\r\n'));
          }
        }

        let deletedCheckoutInfo: {
          indexRawBuf: Buffer;
          checkoutBuf: Buffer;
          hasContentSmudge: boolean;
          checkoutUsesCrlf: boolean;
        } | null = null;
        if (!st) {
          const patchMeta = parsePatchForReverseWorktreeDiscard(input.patch);
          if (!patchMeta) {
            return rejected('git-failed', await this.status(target), '补丁格式无效，无法执行精确按块放弃。');
          }
          if (!patchMeta.newDevNull) {
            return rejected('git-failed', await this.status(target), '工作区文件已不存在，无法执行按块放弃。');
          }
          const maxCheckoutBytes =
            (this as unknown as { maxCheckoutFilterBytesForTest?: number }).maxCheckoutFilterBytesForTest ??
            64 * 1024 * 1024;
          const [idxBlob, filteredBlob] = await Promise.all([
            this.runRaw(target.root, ['cat-file', 'blob', `:0:${primaryPath}`], this.timings.localMs, maxCheckoutBytes),
            this.runRaw(target.root, ['cat-file', '--filters', `:0:${primaryPath}`], this.timings.localMs, maxCheckoutBytes),
          ]);
          // #7 (Round 9): Never fall back to raw template bytes when `smudge` fails or exceeds the capture cap!
          if (idxBlob.code !== 0 || filteredBlob.code !== 0 || idxBlob.exceeded || filteredBlob.exceeded) {
            const exceeded = idxBlob.exceeded || filteredBlob.exceeded;
            const exitCode = filteredBlob.code !== 0 ? filteredBlob.code : idxBlob.code;
            this.outputs.set(target.id, {
              command: `git cat-file --filters :0:${primaryPath}`,
              output: exceeded
                ? `fatal: checkout filter output for '${primaryPath}' exceeded ${maxCheckoutBytes} bytes\n`
                : `fatal: checkout/smudge filter failed for '${primaryPath}' (exit ${exitCode ?? 'null'})\n`,
              truncated: exceeded,
              exitCode,
              at: this.ports.now(),
            });
            return rejected(
              'git-failed',
              await this.status(target),
              exceeded
                ? `恢复已删除文件 ${primaryPath} 失败：检出过滤器输出超过安全上限，已取消写入并保持路径缺失。`
                : `恢复已删除文件 ${primaryPath} 失败：检出（smudge）过滤器执行失败，已取消写入并保持路径缺失。`,
            );
          }
          const idxText = decodeStrictUtf8(idxBlob.stdout);
          const coText = decodeStrictUtf8(filteredBlob.stdout);
          const hasContentSmudge =
            idxText === null || coText === null || coText.replace(/\r\n/g, '\n') !== idxText.replace(/\r\n/g, '\n');
          const checkoutUsesCrlf = coText !== null && coText.includes('\r\n') && !(idxText?.includes('\r\n'));
          deletedCheckoutInfo = {
            indexRawBuf: idxBlob.stdout,
            checkoutBuf: filteredBlob.stdout,
            hasContentSmudge,
            checkoutUsesCrlf,
          };
        }

        const maxDiscardWriteBytesForTest = (
          this as unknown as { maxDiscardWriteBytesForTest?: number }
        ).maxDiscardWriteBytesForTest;
        const exactRes = await applyReversePatchToWorktreeFile(safePrimary.value.absPath, input.patch, {
          ...(cleanedLines ? { cleanedLines } : {}),
          indexCheckoutUsesCrlf,
          ...(deletedCheckoutInfo ? { deletedCheckoutInfo } : {}),
          ...(maxDiscardWriteBytesForTest !== undefined ? { maxWriteBytesForTest: maxDiscardWriteBytesForTest } : {}),
        });
        if (!exactRes.ok) {
          return rejected('git-failed', await this.status(target), exactRes.message);
        }
        this.outputs.set(target.id, {
          command: `git apply --reverse --unidiff-zero -- ${primaryPath}`,
          output: '',
          truncated: false,
          exitCode: 0,
          at: this.ports.now(),
        });
        return { kind: 'done', status: await this.status(target) };
      }

      const args = input.target === 'stage'
        ? ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-']
        : ['apply', '--cached', '--reverse', '--unidiff-zero', '--whitespace=nowarn', '-'];
      const stdin = input.patch.endsWith('\n') ? input.patch : input.patch + '\n';
      const run = await this.record(target, args, this.timings.localMs, { stdin });
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R28, R29: writes merged content or checks out ours/theirs/remove and stages the conflict as resolved. */
  resolveConflict(
    target: GitTarget,
    input: { path: string; strategy: GitResolveStrategy; expectedSnapshotToken?: string },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const safe = await resolveSafeRepoPath(target.root, input.path);
      if (!safe.ok) return rejected('git-failed', status, safe.error.message);
      const { absPath, relPath } = safe.value;

      const unmergedRun = await this.run(target.root, ['--literal-pathspecs', 'ls-files', '-u', '-z', '--', relPath], this.timings.localMs);
      const stageEntries = parseUnmergedStages(unmergedRun.stdout);
      if (stageEntries.size === 0) {
        return rejected('git-failed', await this.status(target), '该文件当前已无未解决的冲突，请重新读取仓库状态。');
      }

      if (input.expectedSnapshotToken) {
        const currentToken = await this.computeConflictSnapshotToken(unmergedRun.stdout, absPath);
        if (currentToken !== input.expectedSnapshotToken) {
          return rejected(
            'git-failed',
            await this.status(target),
            '冲突文件已在外部更新，已阻止保存以避免覆盖新修改，请在合并解决器中核对最新内容。',
          );
        }
      }

      const isSubmoduleConflict = [...stageEntries.values()].some(s => s.mode === '160000');

      const refuseIfDirtySubmoduleDelete = async (): Promise<GitOperationResult | null> => {
        if (!isSubmoduleConflict) return null;
        if (!(await this.isInitializedGitSubrepo(absPath))) {
          if (await this.hasAnyNonEmptyEntryInDir(absPath)) {
            return rejected(
              'git-failed',
              await this.status(target),
              `未初始化的子模块目录 ${relPath} 内包含本地文件，已停止删除以保护本地唯一副本与冲突状态。`,
            );
          }
          return null;
        }
        // #4 & #3: Recursively inspect outer + nested initialized AND uninitialized submodules, and verify raw bytes are recoverable from Git!
        const subCheck = await this.hasDirtyOrIgnoredInSubrepoTree(absPath, new Set());
        if (subCheck.dirty) {
          const detailPath = subCheck.reasonPath ? `${relPath}/${subCheck.reasonPath}` : relPath;
          return rejected(
            'git-failed',
            await this.status(target),
            `子模块 ${relPath}（涉及路径 ${detailPath}）内存在无法从 Git 恢复的本地草稿、未跟踪文件或非空嵌套目录，已停止强制删除以保护内部文件和冲突状态。`,
          );
        }
        return null;
      };

      if (input.strategy.kind === 'remove') {
        const dirtyErr = await refuseIfDirtySubmoduleDelete();
        if (dirtyErr) return dirtyErr;
        const run = await this.record(target, ['--literal-pathspecs', 'rm', '-f', '--', relPath], this.timings.localMs);
        return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
      }

      if (input.strategy.kind === 'ours' || input.strategy.kind === 'theirs') {
        const targetStage = input.strategy.kind === 'ours' ? 2 : 3;
        const targetEntry = stageEntries.get(targetStage);
        if (!targetEntry) {
          // On UD/DU where the chosen side deleted the file, resolving to that side means removing the file.
          const dirtyErr = await refuseIfDirtySubmoduleDelete();
          if (dirtyErr) return dirtyErr;
          const rmRun = await this.record(target, ['--literal-pathspecs', 'rm', '-f', '--', relPath], this.timings.localMs);
          return rmRun.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, rmRun);
        }
        // Gitlink submodule (`160000`): verify no untracked/ignored local files collide AND no tracked file modified/deleted by target commit has unrecoverable raw bytes (#2)!
        if (targetEntry.mode === '160000' || isSubmoduleConflict) {
          if (await this.isInitializedGitSubrepo(absPath)) {
            const [othersRun, stageRun, targetTreeRun, caseInsensitive] = await Promise.all([
              this.run(absPath, ['ls-files', '--others', '-z'], this.timings.localMs),
              this.run(absPath, ['ls-files', '--stage', '-z'], this.timings.localMs),
              this.run(absPath, ['ls-tree', '-r', '-z', targetEntry.sha], this.timings.localMs),
              this.isSubrepoCaseInsensitive(absPath),
            ]);
            if (othersRun.code !== 0 || stageRun.code !== 0 || targetTreeRun.code !== 0) {
              return rejected(
                'git-failed',
                await this.status(target),
                `子模块 ${relPath} 无法校验目标提交 ${targetEntry.sha.slice(0, 7)}（可能缺少提交对象），已保留子模块文件与父仓库冲突状态。`,
              );
            }
            const targetTreeMap = parseLsTreeEntries(targetTreeRun.stdout);
            const targetPaths = [...targetTreeMap.keys()];
            const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p);
            // #9: Build O(1) exact & ancestor-directory lookup tables once so 10,000-file submodules never block the event loop!
            const targetNormOwners = new Map<string, string>();
            const targetNormMulti = new Set<string>();
            const targetStrictParentDirsNorm = new Set<string>();
            for (const tp of targetPaths) {
              const ntp = norm(tp);
              const prevOwner = targetNormOwners.get(ntp);
              if (prevOwner === undefined) targetNormOwners.set(ntp, tp);
              else if (prevOwner !== tp) targetNormMulti.add(ntp);
              let slash = ntp.indexOf('/');
              while (slash > 0) {
                targetStrictParentDirsNorm.add(ntp.slice(0, slash));
                slash = ntp.indexOf('/', slash + 1);
              }
            }
            const hasTargetAncestorNorm = (nop: string): boolean => {
              let slash = nop.indexOf('/');
              while (slash > 0) {
                if (targetNormOwners.has(nop.slice(0, slash))) return true;
                slash = nop.indexOf('/', slash + 1);
              }
              return false;
            };
            const otherPaths = othersRun.stdout
              .split('\0')
              .map(p => p.replace(/\/+$/, ''))
              .filter(Boolean);
            if (otherPaths.length > 0) {
              const colliding = otherPaths.find(op => {
                const nop = norm(op);
                return (
                  targetNormOwners.has(nop) ||
                  targetStrictParentDirsNorm.has(nop) ||
                  hasTargetAncestorNorm(nop)
                );
              });
              if (colliding) {
                return rejected(
                  'git-failed',
                  await this.status(target),
                  `子模块 ${relPath} 内的本地文件 ${colliding} 会被目标提交 ${targetEntry.sha.slice(0, 7)} 覆盖，已停止检出以保护本地文件与父仓库冲突状态。`,
                );
              }
            }
            // #2 (Round 9) & #3/#9 (Round 10): Verify tracked files and nested gitlinks that `targetEntry.sha` will rewrite, delete, or D/F-collide with!
            const currentStageMap = this.parseStageShas(stageRun.stdout);
            for (const [subRel, cur] of currentStageMap) {
              const tgt = targetTreeMap.get(subRel);
              const nSubRel = norm(subRel);
              if (cur.mode === '160000') {
                const replacedByBlobOrDir =
                  (tgt !== undefined && tgt.mode !== '160000') ||
                  targetStrictParentDirsNorm.has(nSubRel) ||
                  hasTargetAncestorNorm(nSubRel);
                if (!replacedByBlobOrDir) continue;
                const absNested = path.join(absPath, ...subRel.split('/'));
                if (await this.isInitializedGitSubrepo(absNested)) {
                  const nestedCheck = await this.hasDirtyOrIgnoredInSubrepoTree(absNested, new Set());
                  if (nestedCheck.dirty) {
                    return rejected(
                      'git-failed',
                      await this.status(target),
                      `子模块 ${relPath} 内的嵌套子模块 ${relPath}/${subRel} 在目标提交中已转为普通目录或文件，且本地含有未跟踪或未提交内容，已停止切换提交以保护本地文件与父仓库冲突状态。`,
                    );
                  }
                } else if (await this.hasAnyNonEmptyEntryInDir(absNested)) {
                  return rejected(
                    'git-failed',
                    await this.status(target),
                    `子模块 ${relPath} 内的嵌套子模块目录 ${relPath}/${subRel} 在目标提交中已转为普通目录或文件，且本地含有私有文件，已停止切换提交以保护本地文件与父仓库冲突状态。`,
                  );
                }
                continue;
              }
              const exactOwner = targetNormOwners.get(nSubRel);
              const hasOtherCaseExact =
                exactOwner !== undefined && (exactOwner !== subRel || targetNormMulti.has(nSubRel));
              const collidesHierarchy =
                hasOtherCaseExact ||
                targetStrictParentDirsNorm.has(nSubRel) ||
                hasTargetAncestorNorm(nSubRel);
              const willRewriteOrDelete = !tgt || tgt.mode !== cur.mode || tgt.sha !== cur.sha || collidesHierarchy;
              if (!willRewriteOrDelete) continue;
              const absSubFile = path.join(absPath, ...subRel.split('/'));
              const recoverable = await this.isSubrepoFileRecoverableFromIndex(
                absPath,
                subRel,
                absSubFile,
                cur.mode,
                cur.sha,
              );
              if (!recoverable) {
                return rejected(
                  'git-failed',
                  await this.status(target),
                  `子模块 ${relPath} 内的文件 ${relPath}/${subRel} 含有 Git 无法还原的本地内容（如过滤器剥离的本地配置或未提交修改），已停止切换提交以保护本地文件与父仓库冲突状态。`,
                );
              }
            }
            // #5: Explicitly disable recursive submodule checkout (`-c submodule.recurse=false` + `--no-recurse-submodules`)
            // so resolving the outer gitlink pointer NEVER overwrites ignored/private files inside nested submodules!
            const coSub = await this.run(
              absPath,
              ['-c', 'submodule.recurse=false', 'checkout', '--no-recurse-submodules', '-q', '--detach', targetEntry.sha],
              this.timings.localMs,
            );
            if (coSub.code !== 0) {
              this.outputs.set(target.id, {
                command: `git -C ${relPath} checkout --detach ${targetEntry.sha}`,
                output: coSub.output,
                truncated: coSub.truncated,
                exitCode: coSub.code,
                at: this.ports.now(),
              });
              return rejected(
                'git-failed',
                await this.status(target),
                `子模块 ${relPath} 无法检出目标提交 ${targetEntry.sha.slice(0, 7)}（可能存在未提交修改或缺少对象），已保留子模块修改与父仓库冲突状态。`,
              );
            }
          }
          const uiRun = await this.record(
            target,
            ['update-index', '--cacheinfo', `160000,${targetEntry.sha},${relPath}`],
            this.timings.localMs,
          );
          if (uiRun.code !== 0) return this.failed(target, uiRun);
          const verifyRun = await this.run(target.root, ['--literal-pathspecs', 'ls-files', '-s', '--', relPath], this.timings.localMs);
          if (!verifyRun.stdout.includes(`160000 ${targetEntry.sha} 0\t`)) {
            return rejected('git-failed', await this.status(target), '无法将子模块索引更新为所选提交，请检查子模块状态。');
          }
          return { kind: 'done', status: await this.status(target) };
        }
        const coFlag = input.strategy.kind === 'ours' ? '--ours' : '--theirs';
        const coRun = await this.record(target, ['--literal-pathspecs', 'checkout', coFlag, '--', relPath], this.timings.localMs);
        if (coRun.code !== 0) return this.failed(target, coRun);
        const addRun = await this.record(target, ['--literal-pathspecs', 'add', '--', relPath], this.timings.localMs);
        return addRun.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, addRun);
      }

      // strategy.kind === 'content': guard against target symlinks or directories/submodules, atomically replace via sibling temp file (#8), then stage via `git add --`
      const existingStat = await lstat(absPath).catch(() => null);
      if (existingStat?.isSymbolicLink()) {
        return rejected('git-failed', status, '禁止通过符号链接写回合并结果。');
      }
      if (existingStat?.isDirectory() || isSubmoduleConflict) {
        return rejected('git-failed', status, '目录或子模块冲突不支持按普通文件文本覆盖，请选择保留侧提交版本。');
      }
      const anyExecStage = [...stageEntries.values()].some(s => s.mode === '100755');
      const writeRes = await writeWorktreeFileAtomically(
        absPath,
        Buffer.from(input.strategy.content, 'utf8'),
        existingStat
          ? { existingMode: existingStat.mode & 0o777, preserveDarwinMetadata: true }
          : { createMode: anyExecStage ? 0o777 : 0o666 },
      );
      if (!writeRes.ok) {
        return rejected('git-failed', await this.status(target), writeRes.message);
      }
      const addRun = await this.record(target, ['--literal-pathspecs', 'add', '--', relPath], this.timings.localMs);
      return addRun.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, addRun);
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R18: commits staged changes via `git commit -F -` (stdin), supporting `--amend` and merge completion. */
  commit(target: GitTarget, input: { message: string; amend?: boolean; allowEmpty?: boolean }): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (status.conflicted.length > 0) return rejected('git-failed', status, '存在未解决的冲突文件，请先解决冲突并暂存。');
      if (input.amend && status.head === null) return rejected('git-failed', status, '当前仓库还没有可修正的历史提交。');
      const message = input.message.trim();
      if (!message) return rejected('git-failed', status, '请输入提交说明。');
      if (!input.amend && !input.allowEmpty && status.inProgress === 'none') {
        const chgRun = await this.run(target.root, ['status', '--porcelain=v2', '-z'], this.timings.localMs);
        const currentChanges = chgRun.code === 0 ? parseGitChanges(chgRun.stdout, target.id) : null;
        if (currentChanges && currentChanges.staged.length === 0) {
          return rejected('git-failed', status, '暂存区没有可提交的更改。');
        }
      }
      const args = ['commit', ...(input.amend ? ['--amend'] : []), ...(input.allowEmpty ? ['--allow-empty'] : []), '-F', '-'];
      const run = await this.record(target, args, this.timings.localMs, { stdin: message + '\n' });
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: false, allowInProgress: true });
  }

  /** GIT-R30: pushes current working tree / index changes onto the stash stack. */
  stashPush(
    target: GitTarget,
    input: { message?: string; includeUntracked?: boolean; keepIndex?: boolean },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (status.head === null) return rejected('git-failed', status, '空仓库尚未产生初始提交，无法创建 Stash。');
      const args = [
        'stash',
        'push',
        ...(input.includeUntracked !== false ? ['-u'] : []),
        ...(input.keepIndex ? ['--keep-index'] : []),
        ...(input.message?.trim() ? ['-m', input.message.trim()] : []),
      ];
      const run = await this.record(target, args, this.timings.localMs);
      if (run.code !== 0) return this.failed(target, run);
      if (/No local changes to save/i.test(run.output)) {
        return rejected('git-failed', await this.status(target), '当前没有可暂存到 Stash 的本地改动。');
      }
      return { kind: 'done', status: await this.status(target) };
    }, { branch: false });
  }

  stashApply(
    target: GitTarget,
    input: { index: number; expectedHash?: string; reinstateIndex?: boolean },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const mismatch = await this.verifyStashTarget(target.root, input.index, input.expectedHash);
      if (mismatch) return rejected('git-failed', status, mismatch);
      const useIndex = input.reinstateIndex ?? (await this.stashHasDistinctIndex(target.root, input.index));
      const args = ['stash', 'apply', ...(useIndex ? ['--index'] : []), `stash@{${input.index}}`];
      const run = await this.record(target, args, this.timings.localMs);
      const after = await this.status(target);
      if (run.code === 0) return { kind: 'done', status: after };
      if (after.state === 'ready' && after.conflicted.length > 0) {
        return { kind: 'conflict', operation: 'merge', files: after.conflicted, status: after };
      }
      return this.failed(target, run, after);
    }, { branch: false });
  }

  stashPop(
    target: GitTarget,
    input: { index: number; expectedHash?: string; reinstateIndex?: boolean },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const mismatch = await this.verifyStashTarget(target.root, input.index, input.expectedHash);
      if (mismatch) return rejected('git-failed', status, mismatch);
      const useIndex = input.reinstateIndex ?? (await this.stashHasDistinctIndex(target.root, input.index));
      const args = ['stash', 'pop', ...(useIndex ? ['--index'] : []), `stash@{${input.index}}`];
      const run = await this.record(target, args, this.timings.localMs);
      const after = await this.status(target);
      if (run.code === 0) return { kind: 'done', status: after };
      if (after.state === 'ready' && after.conflicted.length > 0) {
        return { kind: 'conflict', operation: 'merge', files: after.conflicted, status: after };
      }
      return this.failed(target, run, after);
    }, { branch: false });
  }

  private async stashHasDistinctIndex(root: string, index: number): Promise<boolean> {
    const stashRef = `stash@{${index}}`;
    const trees = await this.run(root, ['rev-parse', `${stashRef}^1^{tree}`, `${stashRef}^2^{tree}`], this.timings.localMs);
    if (trees.code !== 0) return false;
    const [t1, t2] = trees.stdout.trim().split('\n');
    return Boolean(t1 && t2 && t1 !== t2);
  }

  stashDrop(
    target: GitTarget,
    input: {
      index?: number;
      expectedHash?: string;
      requireSynced?: boolean;
      targets?: readonly { index: number; expectedHash: string }[];
    },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const gitDir = await this.locate(target);
      if (typeof gitDir !== 'string') {
        return rejected('git-failed', status, '找不到当前 Git 仓库目录。');
      }
      if (input.targets && input.targets.length > 0) {
        const uniqueByIndex = new Map<number, string>();
        for (const item of input.targets) {
          if (uniqueByIndex.has(item.index) && uniqueByIndex.get(item.index) !== item.expectedHash) {
            return rejected('git-failed', status, '批量清理目标存在冲突的 Stash 索引，请刷新后重试。');
          }
          uniqueByIndex.set(item.index, item.expectedHash);
        }
        const sortedDesc = [...uniqueByIndex.entries()]
          .map(([index, expectedHash]) => ({ index, expectedHash }))
          .sort((a, b) => b.index - a.index);
        for (const item of sortedDesc) {
          const mismatch = await this.verifyStashTarget(target.root, item.index, item.expectedHash);
          if (mismatch) return rejected('git-failed', status, mismatch);
        }
        // Re-verify live sync state inside the repository write lock before dropping any entry (#3).
        const evaluator = await this.createStashSyncEvaluator(target, gitDir);
        for (const item of sortedDesc) {
          const stashRef = `stash@{${item.index}}`;
          const manifest = await this.inspectStashManifest(target.root, stashRef);
          const { sync } = await evaluator.evaluateManifest(manifest, stashRef);
          if (sync.state !== 'synced') {
            return rejected(
              'git-failed',
              status,
              `${stashRef} 在当前工作区仍有未生效或冲突改动，已中止批量清理，请刷新后核对。`,
            );
          }
        }
        for (const item of sortedDesc) {
          const run = await this.record(target, ['stash', 'drop', `stash@{${item.index}}`], this.timings.localMs);
          if (run.code !== 0) return this.failed(target, run);
        }
        return { kind: 'done', status: await this.status(target) };
      }
      if (input.index === undefined) {
        return rejected('git-failed', status, '请指定要删除的 Stash 记录。');
      }
      const mismatch = await this.verifyStashTarget(target.root, input.index, input.expectedHash);
      if (mismatch) return rejected('git-failed', status, mismatch);
      if (input.requireSynced) {
        const stashRef = `stash@{${input.index}}`;
        const evaluator = await this.createStashSyncEvaluator(target, gitDir);
        const manifest = await this.inspectStashManifest(target.root, stashRef);
        const { sync } = await evaluator.evaluateManifest(manifest, stashRef);
        if (sync.state !== 'synced') {
          return rejected(
            'git-failed',
            status,
            `${stashRef} 在当前工作区仍有未生效或冲突改动，请刷新后再试。`,
          );
        }
      }
      const run = await this.record(target, ['stash', 'drop', `stash@{${input.index}}`], this.timings.localMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: false, allowInProgress: true });
  }

  private async verifyStashTarget(root: string, index: number, expectedHash?: string): Promise<string | null> {
    if (!expectedHash) return null;
    const revRun = await this.run(root, ['rev-parse', '--verify', '--quiet', `stash@{${index}}^{commit}`], this.timings.localMs);
    const actualHash = revRun.stdout.trim();
    if (revRun.code !== 0 || actualHash !== expectedHash) {
      return 'Stash 栈已发生变化，目标条目与预览不一致，请刷新后重试。';
    }
    return null;
  }

  /** GIT-R31: creates (and optionally checks out) a new local branch. */
  createBranch(
    target: GitTarget,
    input: { name: string; startPoint?: string; checkout?: boolean },
  ): Promise<GitOperationResult> {
    return this.write(target, async status => {
      const checkout = input.checkout ?? true;
      if (!checkout && status.head === null) {
        return rejected('git-failed', status, '空仓库尚未产生提交，请勾选新建后立即切换。');
      }
      const args = checkout
        ? ['switch', '-c', input.name, ...(input.startPoint ? [input.startPoint] : [])]
        : ['branch', input.name, ...(input.startPoint ? [input.startPoint] : [])];
      const run = await this.record(target, args, this.timings.localMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: false });
  }

  renameBranch(target: GitTarget, input: { oldName: string; newName: string }): Promise<GitOperationResult> {
    return this.write(target, async () => {
      const run = await this.record(target, ['branch', '-m', input.oldName, input.newName], this.timings.localMs);
      return run.code === 0 ? { kind: 'done', status: await this.status(target) } : this.failed(target, run);
    }, { branch: false });
  }

  deleteBranch(target: GitTarget, input: { name: string; force?: boolean }): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (status.branch === input.name) {
        return rejected('git-failed', status, '不能删除当前正在检出的分支，请先切换到其他分支。');
      }
      const run = await this.record(target, ['branch', input.force ? '-D' : '-d', input.name], this.timings.localMs);
      if (run.code === 0) return { kind: 'done', status: await this.status(target) };
      if (!input.force && /not fully merged/i.test(run.output)) {
        return rejected('git-failed', await this.status(target), '该分支包含未合并的提交，如确认丢弃请选择强制删除。');
      }
      return this.failed(target, run);
    }, { branch: false });
  }

  /** GIT-R7 / A2: whatever git left in progress (also after a restart) is continued, aborted or skipped. */
  private sequencer(target: GitTarget, action: 'continue' | 'abort' | 'skip'): Promise<GitOperationResult> {
    return this.write(target, async status => {
      if (status.inProgress === 'none') return rejected('nothing-in-progress', status);
      if (status.inProgress === 'merge' && action === 'skip') return rejected('git-failed', status, '合并不能跳过，只能继续或中止。');
      const run = await this.record(target, [status.inProgress, `--${action}`], this.timings.localMs);
      const after = await this.status(target);
      if (run.code !== 0) return this.failed(target, run, after);
      if (after.state === 'ready' && after.inProgress !== 'none')
        return { kind: 'conflict', operation: after.inProgress, files: after.conflicted, status: after };
      return { kind: 'done', status: after };
    }, { branch: false, allowInProgress: true });
  }

  /** Queues the write and applies the GIT-R9 checks against a fresh status first. */
  private write(target: GitTarget, body: (status: Ready) => Promise<GitOperationResult>,
    checks: { branch: boolean; allowInProgress?: boolean }): Promise<GitOperationResult> {
    const previous = this.queues.get(target.id) ?? Promise.resolve();
    const next = previous.then(async (): Promise<GitOperationResult> => {
      const status = await this.status(target);
      if (status.state !== 'ready') return rejected('unavailable', status);
      if (!checks.allowInProgress && status.inProgress !== 'none') return rejected('operation-in-progress', status);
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
    const failure = classifyGitFailure(run.output);
    if (failure === 'dirty') return rejected('dirty', status);
    if (status.state === 'ready' && status.inProgress !== 'none')
      return { kind: 'conflict', operation: status.inProgress, files: status.conflicted, status };
    return rejected(FAILURE_REJECTIONS[failure] ?? 'git-failed', status);
  }

  private async record(
    target: GitTarget,
    args: string[],
    timeoutMs: number,
    options?: { stdin?: string | Buffer; extraEnv?: NodeJS.ProcessEnv },
  ): Promise<Run> {
    const run = await this.run(target.root, args, timeoutMs, options);
    this.outputs.set(target.id, { command: ['git', ...args].join(' '), output: run.output, truncated: run.truncated,
      exitCode: run.code, at: this.ports.now() });
    return run;
  }

  private async recordAtomicPathspec(
    target: GitTarget,
    subcommandArgs: readonly string[],
    paths: readonly string[],
  ): Promise<Run | null> {
    if (paths.length === 0) return null;
    // #4: Rely strictly on Git's own single-invocation `.git/index.lock` transaction (`--pathspec-from-file=-`)
    // so a failed invocation never overwrites concurrent external `.git/index` commits.
    const useStdin = paths.length > 200;
    const args = useStdin
      ? ['--literal-pathspecs', ...subcommandArgs, '--pathspec-from-file=-', '--pathspec-file-nul']
      : ['--literal-pathspecs', ...subcommandArgs, '--', ...paths];
    const stdin = useStdin ? Buffer.from(paths.join('\0') + '\0', 'utf8') : undefined;
    const run = await this.record(target, args, this.timings.localMs, stdin ? { stdin } : undefined);
    return run.code === 0 ? null : run;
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
  private async run(
    cwd: string,
    args: string[],
    timeoutMs: number,
    options?: { stdin?: string | Buffer; extraEnv?: NodeJS.ProcessEnv },
  ): Promise<Run> {
    const env = { ...gitEnvironment(await this.ports.environment()), GIT_OPTIONAL_LOCKS: '0', ...options?.extraEnv };
    const hasStdin = options?.stdin !== undefined;
    return new Promise(resolve => {
      const child = spawn('git', ['-C', cwd, ...args], { env, detached: true, stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
      if (hasStdin && child.stdin) {
        child.stdin.on('error', () => { /* Ignore EPIPE if git exits early. */ });
        child.stdin.end(options.stdin);
      }
      const stdout: Buffer[] = [], merged: Buffer[] = [];
      let mergedBytes = 0, dropped = false, timedOut = false;
      const keep = (chunk: Buffer) => {
        merged.push(chunk); mergedBytes += chunk.byteLength;
        // Bound memory: only the tail is ever shown (A6).
        while (mergedBytes > 2 * GIT_OUTPUT_LIMIT_BYTES && merged.length > 1) { mergedBytes -= merged.shift()!.byteLength; dropped = true; }
      };
      child.stdout!.on('data', (chunk: Buffer) => { stdout.push(chunk); keep(chunk); });
      child.stderr!.on('data', keep);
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

  /** GIT-R23: checks git object byte size via `cat-file -s` before reading up to `GIT_DIFF_MAX_BYTES` into memory. */
  private async readBlobSnapshot(cwd: string, rev: string): Promise<SnapshotResult> {
    const sizeRun = await this.run(cwd, ['cat-file', '-s', rev], this.timings.localMs);
    if (sizeRun.code !== 0) return emptySnapshot();
    const size = Number(sizeRun.stdout.trim());
    if (!Number.isFinite(size) || size < 0) return emptySnapshot();
    if (size > GIT_DIFF_MAX_BYTES) return { size, tooLarge: true, binary: false, text: '' };
    const raw = await this.runRaw(cwd, ['cat-file', 'blob', rev], this.timings.localMs, GIT_DIFF_MAX_BYTES + 1024);
    if (raw.code !== 0 || raw.exceeded) return { size, tooLarge: raw.exceeded, binary: false, text: '' };
    const decoded = decodeStrictUtf8(raw.stdout);
    if (decoded === null) return { size: raw.stdout.byteLength, tooLarge: false, binary: true, text: '' };
    return { size: raw.stdout.byteLength, tooLarge: false, binary: false, text: decoded };
  }

  /** GIT-R23: checks worktree file/symlink `lstat` size before decoding strict UTF-8 up to `GIT_DIFF_MAX_BYTES`. */
  private async readWorktreeSnapshot(absPath: string): Promise<SnapshotResult> {
    const st = await lstat(absPath).catch(() => null);
    if (!st) return emptySnapshot();
    if (st.isSymbolicLink()) {
      const linkBuf = await readlink(absPath, 'buffer').catch(() => null);
      if (!linkBuf) return emptySnapshot();
      if (linkBuf.byteLength > GIT_DIFF_MAX_BYTES) return { size: linkBuf.byteLength, tooLarge: true, binary: false, text: '', mode: '120000' };
      const decodedLink = decodeStrictUtf8(linkBuf);
      if (decodedLink === null) return { size: linkBuf.byteLength, tooLarge: false, binary: true, text: '', mode: '120000' };
      return { size: linkBuf.byteLength, tooLarge: false, binary: false, text: decodedLink, mode: '120000' };
    }
    if (!st.isFile()) return emptySnapshot();
    const fileMode = (st.mode & 0o111) !== 0 ? '100755' : '100644';
    if (st.size > GIT_DIFF_MAX_BYTES) return { size: st.size, tooLarge: true, binary: false, text: '', mode: fileMode };
    const buf = await readFile(absPath).catch(() => null);
    if (!buf) return emptySnapshot();
    if (buf.byteLength > GIT_DIFF_MAX_BYTES) return { size: buf.byteLength, tooLarge: true, binary: false, text: '', mode: fileMode };
    const decoded = decodeStrictUtf8(buf);
    if (decoded === null) return { size: buf.byteLength, tooLarge: false, binary: true, text: '', mode: fileMode };
    return { size: buf.byteLength, tooLarge: false, binary: false, text: decoded, mode: fileMode };
  }

  private async readWorktreeOrNull(absPath: string): Promise<SnapshotResult | null> {
    const st = await lstat(absPath).catch(() => null);
    if (!st || (!st.isFile() && !st.isSymbolicLink())) return null;
    return this.readWorktreeSnapshot(absPath);
  }

  /**
   * Reads a worktree file applying Git's exact `.gitattributes` / `core.autocrlf` clean filter via an isolated
   * temporary `GIT_OBJECT_DIRECTORY` so unstaged diffs and hunk patches match `git hash-object --path` without writing to `.git`.
   */
  private async readCleanedWorktreeSnapshot(
    targetId: string,
    cwd: string,
    gitDir: string,
    relPath: string,
    absPath: string,
  ): Promise<SnapshotResult> {
    const st = await lstat(absPath).catch(() => null);
    if (!st || !st.isFile()) {
      return this.readWorktreeSnapshot(absPath);
    }
    const rawSnap = await this.readWorktreeSnapshot(absPath);
    if (rawSnap.tooLarge) {
      return rawSnap;
    }
    const tmpObjDir = await mkdtemp(path.join(tmpdir(), 'rei-git-clean-')).catch(() => null);
    if (!tmpObjDir) return rawSnap;
    try {
      const commonDirRaw = await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => null);
      const commonGitDir = commonDirRaw ? path.resolve(gitDir, commonDirRaw.trim()) : gitDir;
      const altDirs = [...new Set([path.join(gitDir, 'objects'), path.join(commonGitDir, 'objects')])].join(path.delimiter);
      const isoEnv: NodeJS.ProcessEnv = {
        GIT_OBJECT_DIRECTORY: tmpObjDir,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: altDirs,
      };
      const hashRun = await this.run(
        cwd,
        ['hash-object', '-w', `--path=${relPath}`, '--', absPath],
        this.timings.localMs,
        { extraEnv: isoEnv },
      );
      const oid = hashRun.stdout.trim();
      if (hashRun.code !== 0 || !oid) {
        this.outputs.set(targetId, {
          command: `git hash-object -w --path=${relPath} -- ${relPath}`,
          output: hashRun.output,
          truncated: hashRun.truncated,
          exitCode: hashRun.code,
          at: this.ports.now(),
        });
        return {
          size: rawSnap.size,
          tooLarge: false,
          binary: false,
          text: '',
          mode: rawSnap.mode,
          cleanError: hashRun.output.trim() || 'Git clean 过滤器执行失败。',
        };
      }
      // #5: If clean filter output exceeds `GIT_DIFF_MAX_BYTES`, report `too-large` instead of falling back to raw bytes!
      const sizeRun = await this.run(cwd, ['cat-file', '-s', oid], this.timings.localMs, { extraEnv: isoEnv });
      const cleanedSize = sizeRun.code === 0 ? Number(sizeRun.stdout.trim()) : NaN;
      if (Number.isFinite(cleanedSize) && cleanedSize > GIT_DIFF_MAX_BYTES) {
        return { size: cleanedSize, tooLarge: true, binary: false, text: '', mode: rawSnap.mode };
      }
      const catRaw = await this.runRaw(cwd, ['cat-file', 'blob', oid], this.timings.localMs, GIT_DIFF_MAX_BYTES + 1024, isoEnv);
      if (catRaw.exceeded) {
        return {
          size: Number.isFinite(cleanedSize) ? cleanedSize : GIT_DIFF_MAX_BYTES + 1,
          tooLarge: true,
          binary: false,
          text: '',
          mode: rawSnap.mode,
        };
      }
      if (catRaw.code !== 0) {
        return {
          size: rawSnap.size,
          tooLarge: false,
          binary: false,
          text: '',
          mode: rawSnap.mode,
          cleanError: '无法读取 Git clean 过滤器输出对象。',
        };
      }
      const decoded = decodeStrictUtf8(catRaw.stdout);
      if (decoded === null) return { size: catRaw.stdout.byteLength, tooLarge: false, binary: true, text: '', mode: rawSnap.mode };
      // #6: Detect lossy/content-altering clean filters (excluding pure CRLF<->LF EOL normalization)
      const cleanFiltered = rawSnap.binary || decoded.replace(/\r\n/g, '\n') !== rawSnap.text.replace(/\r\n/g, '\n');
      const cleanNormalizedCrlf = !rawSnap.binary && rawSnap.text.includes('\r\n') && !decoded.includes('\r\n');
      return {
        size: catRaw.stdout.byteLength,
        tooLarge: false,
        binary: false,
        text: decoded,
        mode: rawSnap.mode,
        ...(cleanFiltered ? { cleanFiltered: true } : {}),
        ...(cleanNormalizedCrlf ? { cleanNormalizedCrlf: true } : {}),
      };
    } finally {
      await rm(tmpObjDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async runLockedSplitStage(
    target: GitTarget,
    rmCachedPaths: readonly string[],
    addPaths: readonly string[],
  ): Promise<Run | null> {
    const gitDir = await this.locate(target);
    if (typeof gitDir !== 'string') {
      return { code: 128, stdout: '', output: 'fatal: not a git repository\n', truncated: false, timedOut: false };
    }
    const indexPath = path.join(gitDir, 'index');
    const lockPath = `${indexPath}.lock`;
    let acquired = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const fh = await open(lockPath, 'wx').catch(() => null);
      if (fh) {
        await fh.close().catch(() => undefined);
        acquired = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!acquired) {
      return {
        code: 128,
        stdout: '',
        output: `fatal: Unable to create '${lockPath}': File exists.\n`,
        truncated: false,
        timedOut: false,
      };
    }

    const tmpIndex = path.join(gitDir, `reipanel-stage-index-${process.pid}-${Date.now()}`);
    let tmpConsumed = false;
    let lockConsumed = false;
    try {
      const hasExistingIndex = await lstat(indexPath).then(() => true, () => false);
      if (hasExistingIndex) {
        await copyFile(indexPath, tmpIndex);
      }
      const runStep = async (subcommandArgs: readonly string[], stepPaths: readonly string[]): Promise<Run | null> => {
        const useStdin = stepPaths.length > 200;
        const args = useStdin
          ? ['--literal-pathspecs', ...subcommandArgs, '--pathspec-from-file=-', '--pathspec-file-nul']
          : ['--literal-pathspecs', ...subcommandArgs, '--', ...stepPaths];
        const stdin = useStdin ? Buffer.from(stepPaths.join('\0') + '\0', 'utf8') : undefined;
        const run = await this.record(target, args, this.timings.localMs, {
          ...(stdin ? { stdin } : {}),
          extraEnv: { GIT_INDEX_FILE: tmpIndex },
        });
        return run.code === 0 ? null : run;
      };

      const rmFail = await runStep(['rm', '--cached', '-q'], rmCachedPaths);
      if (rmFail) return rmFail;
      const addFail = await runStep(['add', '-A'], addPaths);
      if (addFail) return addFail;

      await rename(tmpIndex, lockPath);
      tmpConsumed = true;
      // #12: Once `rename(lockPath, indexPath)` succeeds, `lockPath` has been atomically committed and released;
      // `finally` MUST NOT unlink `lockPath` or it could delete a new `index.lock` acquired immediately by an external Git process!
      await rename(lockPath, indexPath);
      lockConsumed = true;
      const postCommitHook = (this as unknown as { onAfterSplitIndexCommit?: () => Promise<void> | void }).onAfterSplitIndexCommit;
      if (postCommitHook) await postCommitHook();
      return null;
    } finally {
      if (!tmpConsumed) {
        await rm(tmpIndex, { force: true }).catch(() => undefined);
      }
      if (!lockConsumed) {
        await rm(lockPath, { force: true }).catch(() => undefined);
      }
    }
  }

  private async isInitializedGitSubrepo(absPath: string): Promise<boolean> {
    const dirStat = await lstat(absPath).catch(() => null);
    if (!dirStat?.isDirectory()) return false;
    const dotGit = await lstat(path.join(absPath, '.git')).catch(() => null);
    return dotGit !== null;
  }

  private async isSubrepoCaseInsensitive(absPath: string): Promise<boolean> {
    const [lowerSt, upperSt] = await Promise.all([
      lstat(path.join(absPath, '.git')).catch(() => null),
      lstat(path.join(absPath, '.GIT')).catch(() => null),
    ]);
    if (!lowerSt || !upperSt) return false;
    return lowerSt.dev === upperSt.dev && lowerSt.ino === upperSt.ino;
  }

  private extractChildSubrepoRelPaths(stageStdout: string, othersStdout: string): string[] {
    const childRels = new Set<string>();
    for (const rec of stageStdout.split('\0')) {
      if (!rec.startsWith('160000 ')) continue;
      const tabIdx = rec.indexOf('\t');
      if (tabIdx > 0) {
        const rel = rec.slice(tabIdx + 1);
        if (rel) childRels.add(rel);
      }
    }
    for (const other of othersStdout.split('\0')) {
      if (other.endsWith('/')) {
        const trimmed = other.replace(/\/+$/, '');
        if (trimmed) childRels.add(trimmed);
      }
    }
    return [...childRels].sort();
  }

  private extractFlaggedIndexPaths(lsFilesVerboseStdout: string): string[] {
    const out: string[] = [];
    for (const rec of lsFilesVerboseStdout.split('\0')) {
      if (rec.length > 2 && rec[1] === ' ' && rec[0] !== 'H') {
        out.push(rec.slice(2));
      }
    }
    return out;
  }

  private parseStageShas(stageStdout: string): Map<string, { mode: string; sha: string }> {
    const map = new Map<string, { mode: string; sha: string }>();
    for (const rec of stageStdout.split('\0')) {
      if (!rec) continue;
      const tabIdx = rec.indexOf('\t');
      if (tabIdx <= 0) continue;
      const [mode = '', sha = '', stageNo = ''] = rec.slice(0, tabIdx).trim().split(/\s+/);
      const rel = rec.slice(tabIdx + 1);
      if (stageNo === '0' && mode && sha && rel) {
        map.set(rel, { mode, sha });
      }
    }
    return map;
  }

  private async hasAnyNonEmptyEntryInDir(absDir: string): Promise<boolean> {
    const st = await lstat(absDir).catch(() => null);
    if (!st) return false;
    if (!st.isDirectory()) return true;
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => null);
    if (!entries) return true;
    for (const ent of entries) {
      const childPath = path.join(absDir, ent.name);
      if (ent.isDirectory()) {
        if (await this.hasAnyNonEmptyEntryInDir(childPath)) return true;
      } else {
        return true;
      }
    }
    return false;
  }

  private async hasDirtyOrIgnoredInSubrepoTree(
    absSubRoot: string,
    visited: Set<string>,
  ): Promise<{ dirty: boolean; reasonPath?: string }> {
    const realSub = await realpath(absSubRoot).catch(() => path.resolve(absSubRoot));
    if (visited.has(realSub)) return { dirty: false };
    visited.add(realSub);

    const [subStatus, subOthers, subStage, subVerbose] = await Promise.all([
      this.run(absSubRoot, ['status', '--porcelain=v1', '-uall', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '--others', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '--stage', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '-v', '-z'], this.timings.localMs),
    ]);
    const hasNonStatDirtyStatus = subStatus.stdout
      .split('\0')
      .filter(Boolean)
      .some(rec => !rec.startsWith(' M '));
    if (
      subStatus.code !== 0 ||
      hasNonStatDirtyStatus ||
      subOthers.code !== 0 ||
      subOthers.stdout.length > 0 ||
      subStage.code !== 0 ||
      subVerbose.code !== 0
    ) {
      return { dirty: true };
    }

    // #6, #3 (Round 8) & #9 (Round 9): Verify EVERY tracked stage-0 file's raw worktree bytes can actually be recovered from Git
    // via streaming SHA-1 + `cat-file --filters` SHA-256 comparison (works for any size including > 8 MiB CRLF files)!
    const stageMap = this.parseStageShas(subStage.stdout);
    for (const [rel, expected] of stageMap) {
      if (expected.mode === '160000') continue;
      const absFile = path.join(absSubRoot, ...rel.split('/'));
      const ok = await this.isSubrepoFileRecoverableFromIndex(absSubRoot, rel, absFile, expected.mode, expected.sha);
      if (!ok) {
        return { dirty: true, reasonPath: rel };
      }
    }

    for (const childRel of this.extractChildSubrepoRelPaths(subStage.stdout, subOthers.stdout)) {
      const childAbs = path.join(absSubRoot, ...childRel.split('/'));
      if (await this.isInitializedGitSubrepo(childAbs)) {
        const nested = await this.hasDirtyOrIgnoredInSubrepoTree(childAbs, visited);
        if (nested.dirty) {
          return {
            dirty: true,
            reasonPath: nested.reasonPath ? `${childRel}/${nested.reasonPath}` : childRel,
          };
        }
      } else if (await this.hasAnyNonEmptyEntryInDir(childAbs)) {
        // #4: Uninitialized or `deinit`ed nested submodule directory containing local files (`sub/inner/secret.private`)!
        return { dirty: true, reasonPath: childRel };
      }
    }
    return { dirty: false };
  }

  private async hashSubrepoTreeState(absSubRoot: string, hash: ReturnType<typeof createHash>, visited: Set<string>): Promise<void> {
    const realSub = await realpath(absSubRoot).catch(() => path.resolve(absSubRoot));
    if (visited.has(realSub)) return;
    visited.add(realSub);

    const st = await lstat(absSubRoot).catch(() => null);
    const [headRun, statusRun, othersRun, stageRun, verboseRun] = await Promise.all([
      this.run(absSubRoot, ['rev-parse', 'HEAD'], this.timings.localMs),
      this.run(absSubRoot, ['status', '--porcelain=v1', '-uall', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '--others', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '--stage', '-z'], this.timings.localMs),
      this.run(absSubRoot, ['ls-files', '-v', '-z'], this.timings.localMs),
    ]);
    hash
      .update(`\0sub:${st?.ino ?? 0}:${headRun.stdout.trim()}\0`)
      .update(statusRun.stdout)
      .update('\0others:\0')
      .update(othersRun.stdout)
      .update('\0verbose:\0')
      .update(verboseRun.stdout);

    const inspectSubPaths = new Set<string>();
    for (const rec of statusRun.stdout.split('\0')) {
      if (rec.length >= 4) inspectSubPaths.add(rec.slice(3));
    }
    for (const otherRel of othersRun.stdout.split('\0')) {
      if (otherRel) inspectSubPaths.add(otherRel.replace(/\/+$/, ''));
    }
    for (const flaggedRel of this.extractFlaggedIndexPaths(verboseRun.stdout)) {
      inspectSubPaths.add(flaggedRel);
    }
    for (const [trackedRel, exp] of this.parseStageShas(stageRun.stdout)) {
      if (exp.mode !== '160000') inspectSubPaths.add(trackedRel);
    }
    for (const subRel of [...inspectSubPaths].sort()) {
      const subFile = path.join(absSubRoot, ...subRel.split('/'));
      const subSt = await lstat(subFile).catch(() => null);
      if (subSt?.isFile() && subSt.size <= GIT_DIFF_MAX_BYTES) {
        const subBuf = await readFile(subFile).catch(() => Buffer.alloc(0));
        hash.update('\0').update(subRel).update(':').update(subBuf);
      } else if (subSt) {
        hash.update(`\0${subRel}:${subSt.mode}:${subSt.size}:${subSt.mtimeMs}`);
      }
    }

    for (const childRel of this.extractChildSubrepoRelPaths(stageRun.stdout, othersRun.stdout)) {
      const childAbs = path.join(absSubRoot, ...childRel.split('/'));
      if (await this.isInitializedGitSubrepo(childAbs)) {
        hash.update(`\0nested:${childRel}:`);
        await this.hashSubrepoTreeState(childAbs, hash, visited);
      } else {
        const nonEmpty = await this.hasAnyNonEmptyEntryInDir(childAbs);
        hash.update(`\0uninit:${childRel}:${nonEmpty ? 'nonempty' : 'empty'}`);
      }
    }
  }

  private async computeWorktreePathToken(absPath: string): Promise<string> {
    const st = await lstat(absPath).catch(() => null);
    if (!st) return 'missing';
    if (st.isSymbolicLink()) {
      const linkBuf = await readlink(absPath, 'buffer').catch(() => Buffer.alloc(0));
      return `120000:${createHash('sha256').update(linkBuf).digest('hex')}`;
    }
    if (st.isDirectory()) {
      if (await this.isInitializedGitSubrepo(absPath)) {
        const hash = createHash('sha256');
        await this.hashSubrepoTreeState(absPath, hash, new Set());
        return `sub:${hash.digest('hex')}`;
      }
      return `dir:${st.ino}`;
    }
    if (!st.isFile()) return `other:${st.mode}`;
    const mode = (st.mode & 0o111) !== 0 ? '100755' : '100644';
    if (st.size > GIT_DIFF_MAX_BYTES) {
      return `${mode}:large:${st.size}:${st.mtimeMs}`;
    }
    const buf = await readFile(absPath).catch(() => null);
    if (!buf) return 'missing';
    return `${mode}:${createHash('sha256').update(buf).digest('hex')}`;
  }

  private async computeUnstagedSnapshotToken(cwd: string, relPath: string, absPath: string): Promise<string> {
    const st = await lstat(absPath).catch(() => null);
    const [idxRun, wtToken, cleanHashRun] = await Promise.all([
      this.run(cwd, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', relPath], this.timings.localMs),
      this.computeWorktreePathToken(absPath),
      // #17: Include clean-converted OID so `.gitattributes` / `core.autocrlf` changes invalidate stale patches!
      st?.isFile() && st.size <= GIT_DIFF_MAX_BYTES
        ? this.run(cwd, ['hash-object', `--path=${relPath}`, '--', absPath], this.timings.localMs)
        : Promise.resolve(null),
    ]);
    const cleanToken = cleanHashRun ? `${cleanHashRun.code}:${cleanHashRun.stdout.trim()}` : 'no-clean';
    return createHash('sha256')
      .update(idxRun.stdout)
      .update('\0')
      .update(wtToken)
      .update('\0')
      .update(cleanToken)
      .digest('hex');
  }

  private async computeStagedSnapshotToken(cwd: string, hasHead: boolean, oldPath: string, relPath: string): Promise<string> {
    const [headRun, idxRun] = await Promise.all([
      hasHead
        ? this.run(cwd, ['--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', oldPath], this.timings.localMs)
        : Promise.resolve({ stdout: 'unborn' }),
      this.run(cwd, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', relPath], this.timings.localMs),
    ]);
    return createHash('sha256').update(headRun.stdout).update('\0').update(idxRun.stdout).digest('hex');
  }

  private async computeConflictSnapshotToken(unmergedStdout: string, absPath: string): Promise<string> {
    const wtToken = await this.computeWorktreePathToken(absPath);
    return createHash('sha256').update(unmergedStdout).update('\0').update(wtToken).digest('hex');
  }

  private async runRaw(
    cwd: string,
    args: string[],
    timeoutMs: number,
    maxBytes: number,
    extraEnv?: NodeJS.ProcessEnv,
  ): Promise<{ code: number | null; stdout: Buffer; exceeded: boolean }> {
    const env = { ...gitEnvironment(await this.ports.environment()), GIT_OPTIONAL_LOCKS: '0', ...extraEnv };
    return new Promise(resolve => {
      const child = spawn('git', ['-C', cwd, ...args], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let total = 0;
      let exceeded = false;
      let timedOut = false;
      const signal = (name: NodeJS.Signals) => { try { process.kill(-child.pid!, name); } catch { /* Already gone. */ } };
      child.stdout!.on('data', (chunk: Buffer) => {
        if (exceeded) return;
        total += chunk.byteLength;
        if (total > maxBytes) {
          exceeded = true;
          signal('SIGTERM');
          return;
        }
        chunks.push(chunk);
      });
      let kill: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => { timedOut = true; signal('SIGTERM'); kill = setTimeout(() => signal('SIGKILL'), this.timings.killMs); }, timeoutMs);
      const finish = (code: number | null) => {
        clearTimeout(timer);
        clearTimeout(kill);
        resolve({ code: timedOut ? null : code, stdout: exceeded ? Buffer.alloc(0) : Buffer.concat(chunks), exceeded });
      };
      child.on('error', () => finish(null));
      child.on('close', code => finish(code));
    });
  }

  /**
   * Streams `absFile` in constant memory to verify whether its raw worktree bytes match `:0:<rel>` directly
   * or match `git cat-file --filters :0:<rel>` byte-for-byte (#2 & #9).
   */
  private async isSubrepoFileRecoverableFromIndex(
    absSubRoot: string,
    rel: string,
    absFile: string,
    expectedMode: string,
    expectedSha: string,
  ): Promise<boolean> {
    const st = await lstat(absFile).catch(() => null);
    if (!st) return true;
    if (st.isDirectory()) return false;
    const diskMode = st.isSymbolicLink() ? '120000' : (st.mode & 0o111) !== 0 ? '100755' : '100644';
    if (diskMode !== expectedMode) return false;

    if (st.isSymbolicLink()) {
      const linkBuf = await readlink(absFile, 'buffer').catch(() => null);
      if (!linkBuf) return false;
      const rawSha = createHash('sha1').update(`blob ${linkBuf.byteLength}\0`).update(linkBuf).digest('hex');
      return rawSha === expectedSha;
    }
    if (!st.isFile()) return false;

    const diskDigest = await new Promise<{ len: number; blobSha1: string; sha256: string } | null>(resolve => {
      const blobHash = createHash('sha1').update(`blob ${st.size}\0`);
      const sha256Hash = createHash('sha256');
      let len = 0;
      const rs = createReadStream(absFile);
      rs.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        len += buf.byteLength;
        blobHash.update(buf);
        sha256Hash.update(buf);
      });
      rs.on('error', () => resolve(null));
      rs.on('end', () => {
        resolve({ len, blobSha1: blobHash.digest('hex'), sha256: sha256Hash.digest('hex') });
      });
    });
    if (!diskDigest || diskDigest.len !== st.size) return false;
    if (diskDigest.blobSha1 === expectedSha) return true;

    const env = { ...gitEnvironment(await this.ports.environment()), GIT_OPTIONAL_LOCKS: '0' };
    return new Promise<boolean>(resolve => {
      const child = spawn('git', ['-C', absSubRoot, 'cat-file', '--filters', `:0:${rel}`], {
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const coHash = createHash('sha256');
      let coLen = 0;
      let exceeded = false;
      let timedOut = false;
      const signal = (name: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, name);
        } catch {
          /* Already gone. */
        }
      };
      child.stdout!.on('data', (chunk: Buffer) => {
        if (exceeded) return;
        coLen += chunk.byteLength;
        if (coLen > diskDigest.len) {
          exceeded = true;
          signal('SIGTERM');
          return;
        }
        coHash.update(chunk);
      });
      let kill: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        signal('SIGTERM');
        kill = setTimeout(() => signal('SIGKILL'), this.timings.killMs);
      }, this.timings.localMs);
      const finish = (code: number | null) => {
        clearTimeout(timer);
        clearTimeout(kill);
        if (timedOut || exceeded || code !== 0 || coLen !== diskDigest.len) {
          resolve(false);
          return;
        }
        resolve(coHash.digest('hex') === diskDigest.sha256);
      };
      child.on('error', () => finish(null));
      child.on('close', code => finish(code));
    });
  }
}

interface SnapshotResult {
  size: number;
  tooLarge: boolean;
  binary: boolean;
  text: string;
  mode?: string;
  cleanError?: string;
  cleanFiltered?: boolean;
  cleanNormalizedCrlf?: boolean;
}

interface RawDiffFileEntry extends GitCommitFileEntry {
  oldMode: string | null;
  newMode: string | null;
  oldSha: string | null;
  newSha: string | null;
}

function summarizeStashSync(files: readonly GitCommitFileEntry[]): GitStashSyncSummary {
  let syncedFiles = 0;
  let pendingFiles = 0;
  let conflictFiles = 0;
  for (const f of files) {
    if (f.syncState === 'conflict') conflictFiles++;
    else if (f.syncState === 'pending') pendingFiles++;
    else syncedFiles++;
  }
  const totalFiles = files.length;
  const state: GitStashSyncState =
    conflictFiles > 0
      ? 'conflict'
      : pendingFiles === 0
        ? 'synced'
        : syncedFiles > 0
          ? 'partial'
          : 'pending';
  return { state, totalFiles, syncedFiles, pendingFiles, conflictFiles };
}

const emptySnapshot = (): SnapshotResult => ({ size: 0, tooLarge: false, binary: false, text: '' });
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function parseGitRawDiffFiles(raw: string): RawDiffFileEntry[] {
  const tokens = raw.split('\0');
  const out: RawDiffFileEntry[] = [];
  const isZeroSha = (s: string) => !s || /^0+$/.test(s);
  let i = 0;
  while (i < tokens.length) {
    const meta = tokens[i++] ?? '';
    if (!meta.startsWith(':')) continue;
    const parts = meta.slice(1).trim().split(/\s+/);
    const rawOldMode = parts[0] ?? '000000';
    const rawNewMode = parts[1] ?? '000000';
    const rawOldSha = parts[2] ?? '';
    const rawNewSha = parts[3] ?? '';
    const statusToken = parts[4] ?? 'M';
    const letter = statusToken[0] ?? 'M';
    const status: GitFileStatus =
      letter === 'A' || letter === 'D' || letter === 'R' || letter === 'C' || letter === 'U' ? letter : 'M';
    const scoreMatch = /^[RC](\d+)$/.exec(statusToken);
    const score = scoreMatch ? Math.min(100, Math.max(0, Number(scoreMatch[1]))) : null;
    const oldMode = rawOldMode !== '000000' ? rawOldMode : null;
    const newMode = rawNewMode !== '000000' ? rawNewMode : null;
    const oldSha = isZeroSha(rawOldSha) ? null : rawOldSha;
    const newSha = isZeroSha(rawNewSha) ? null : rawNewSha;

    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[i++] ?? '';
      const newPath = tokens[i++] ?? '';
      if (newPath) out.push({ path: newPath, oldPath: oldPath || null, status, score, oldMode, newMode, oldSha, newSha });
    } else {
      const filePath = tokens[i++] ?? '';
      if (filePath) out.push({ path: filePath, oldPath: null, status, score, oldMode, newMode, oldSha, newSha });
    }
  }
  return out;
}

function parseUnmergedStages(unmergedStdout: string): Map<number, { mode: string; sha: string }> {
  const map = new Map<number, { mode: string; sha: string }>();
  for (const rec of unmergedStdout.split('\0')) {
    if (!rec) continue;
    const tabIdx = rec.indexOf('\t');
    if (tabIdx > 0) {
      const [mode = '', sha = '', stageStr = ''] = rec.slice(0, tabIdx).trim().split(/\s+/);
      const stNum = Number(stageStr);
      if ((stNum === 1 || stNum === 2 || stNum === 3) && mode && sha) {
        map.set(stNum, { mode, sha });
      }
    }
  }
  return map;
}

function isBinaryBuffer(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}

function decodeStrictUtf8(buf: Buffer): string | null {
  if (isBinaryBuffer(buf)) return null;
  try {
    return strictUtf8Decoder.decode(buf);
  } catch {
    return null;
  }
}

function composeFileDiff(
  oldPath: string,
  newPath: string,
  status: GitFileStatus,
  modeChanged: boolean,
  oldMode: string | null,
  newMode: string | null,
  oldSnap: SnapshotResult,
  newSnap: SnapshotResult,
): GitFileDiff {
  if (oldSnap.tooLarge || newSnap.tooLarge) {
    return { kind: 'too-large', oldPath, newPath, oldSize: oldSnap.size, newSize: newSnap.size, status, modeChanged };
  }
  if (oldSnap.binary || newSnap.binary) {
    return { kind: 'binary', oldPath, newPath, oldSize: oldSnap.size, newSize: newSnap.size, status, modeChanged };
  }
  return {
    kind: 'text',
    oldPath,
    newPath,
    oldText: oldSnap.text,
    newText: newSnap.text,
    status,
    modeChanged,
    oldMode,
    newMode,
    ...(newSnap.cleanFiltered ? { cleanFiltered: true } : {}),
  };
}

function extractPathModes(porcelainRaw: string, targetPath: string): { mH: string; mI: string; mW: string } | null {
  const tokens = porcelainRaw.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.startsWith('1 ')) {
      const parts = token.split(' ');
      const mH = parts[3] ?? '000000', mI = parts[4] ?? '000000', mW = parts[5] ?? '000000';
      const p = parts.slice(8).join(' ');
      if (p === targetPath) return { mH, mI, mW };
    } else if (token.startsWith('2 ')) {
      const parts = token.split(' ');
      const mH = parts[3] ?? '000000', mI = parts[4] ?? '000000', mW = parts[5] ?? '000000';
      const p = parts.slice(9).join(' ');
      i++; // skip origPath token
      if (p === targetPath) return { mH, mI, mW };
    }
  }
  return null;
}

interface ParsedReverseHunkOp {
  kind: ' ' | '-' | '+';
  body: string;
  hasNewline: boolean;
}

interface ParsedReverseHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  ops: ParsedReverseHunkOp[];
}

function parsePatchForReverseWorktreeDiscard(patchText: string): {
  oldDevNull: boolean;
  newDevNull: boolean;
  deletedMode: string | null;
  hunks: ParsedReverseHunk[];
} | null {
  const rawLines = patchText.endsWith('\n') ? patchText.slice(0, -1).split('\n') : patchText.split('\n');
  let oldDevNull = false;
  let newDevNull = false;
  let deletedMode: string | null = null;
  const hunks: ParsedReverseHunk[] = [];
  let curHunk: ParsedReverseHunk | null = null;
  let remOld = 0;
  let remNew = 0;

  for (const line of rawLines) {
    if (curHunk && (remOld > 0 || remNew > 0 || line.startsWith('\\'))) {
      if (line.startsWith('\\')) {
        const lastOp = curHunk.ops.at(-1);
        if (lastOp) lastOp.hasNewline = false;
        continue;
      }
      const prefix = line[0];
      const body = line.slice(1);
      if (prefix === ' ' && remOld > 0 && remNew > 0) {
        curHunk.ops.push({ kind: ' ', body, hasNewline: true });
        remOld--;
        remNew--;
        continue;
      }
      if (prefix === '-' && remOld > 0) {
        curHunk.ops.push({ kind: '-', body, hasNewline: true });
        remOld--;
        continue;
      }
      if (prefix === '+' && remNew > 0) {
        curHunk.ops.push({ kind: '+', body, hasNewline: true });
        remNew--;
        continue;
      }
      return null;
    }

    if (remOld !== 0 || remNew !== 0) return null;

    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunkMatch) {
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      curHunk = { oldStart, oldCount, newStart, newCount, ops: [] };
      hunks.push(curHunk);
      remOld = oldCount;
      remNew = newCount;
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      deletedMode = line.slice('deleted file mode '.length).trim();
      continue;
    }
    if (line.startsWith('--- ')) {
      const parsed = parseGitPatchHeaderPath(line.slice(4));
      if (!parsed) return null;
      oldDevNull = parsed.devNull;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const parsed = parseGitPatchHeaderPath(line.slice(4));
      if (!parsed) return null;
      newDevNull = parsed.devNull;
      continue;
    }
  }
  if (remOld !== 0 || remNew !== 0 || hunks.length === 0) return null;
  return { oldDevNull, newDevNull, deletedMode, hunks };
}

interface RawWorktreeLine {
  content: string;
  eol: '\r\n' | '\n' | '';
}

function splitRawWorktreeLines(text: string): RawWorktreeLine[] {
  if (text.length === 0) return [];
  const out: RawWorktreeLine[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      if (i > start && text[i - 1] === '\r') {
        out.push({ content: text.slice(start, i - 1), eol: '\r\n' });
      } else {
        out.push({ content: text.slice(start, i), eol: '\n' });
      }
      start = i + 1;
    }
  }
  if (start < text.length) {
    out.push({ content: text.slice(start), eol: '' });
  }
  return out;
}

function parseLsTreeEntries(treeStdout: string): Map<string, { mode: string; sha: string }> {
  const map = new Map<string, { mode: string; sha: string }>();
  for (const rec of treeStdout.split('\0')) {
    if (!rec) continue;
    const tabIdx = rec.indexOf('\t');
    if (tabIdx <= 0) continue;
    const [mode = '', , sha = ''] = rec.slice(0, tabIdx).trim().split(/\s+/);
    const rel = rec.slice(tabIdx + 1);
    if (mode && sha && rel) {
      map.set(rel, { mode, sha });
    }
  }
  return map;
}

async function copyDarwinFileWithMetadata(srcPath: string, dstPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFileCb('/bin/cp', ['-p', '--', srcPath, dstPath], err => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function writeWorktreeFileAtomically(
  absPath: string,
  finalBuf: Buffer,
  options: {
    existingMode?: number;
    createMode?: number;
    preserveDarwinMetadata?: boolean;
    maxWriteBytesForTest?: number;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const parentDir = path.dirname(absPath);
  await mkdir(parentDir, { recursive: true });
  const rand = Math.random().toString(36).slice(2, 10);
  let tmpDir: string | null = null;
  let tmpPath = path.join(parentDir, `.reipanel-discard-${process.pid}-${Date.now()}-${rand}.tmp`);
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  let renamed = false;
  try {
    if (options.existingMode !== undefined && process.platform === 'darwin' && options.preserveDarwinMetadata !== false) {
      // #3 (Round 9): Clone onto an independent sibling inode via `/bin/cp -p` (`COPYFILE_ALL`) so extended attributes
      // and macOS Resource Fork (`..namedfork/rsrc`) survive atomic replacement while keeping hardlinks untouched!
      tmpDir = await mkdtemp(path.join(parentDir, `.reipanel-atomic-${process.pid}-`));
      tmpPath = path.join(tmpDir, 'target');
      await copyDarwinFileWithMetadata(absPath, tmpPath);
      if ((options.existingMode & 0o200) === 0) {
        await chmod(tmpPath, options.existingMode | 0o200);
      }
      fh = await open(tmpPath, 'r+');
      await fh.truncate(0);
    } else if (options.existingMode !== undefined) {
      fh = await open(tmpPath, 'wx', options.existingMode);
    } else {
      // #10 (Round 9): Respect process `umask` (`0o666` / `0o777` & ~umask) when creating/restoring a file!
      fh = await open(tmpPath, 'wx', options.createMode ?? 0o666);
    }

    const maxWriteBytesForTest = options.maxWriteBytesForTest;
    let offset = 0;
    while (offset < finalBuf.byteLength) {
      if (maxWriteBytesForTest !== undefined && offset >= maxWriteBytesForTest) {
        throw Object.assign(new Error('EFBIG: file too large'), { code: 'EFBIG' });
      }
      const chunkLen =
        maxWriteBytesForTest !== undefined
          ? Math.min(finalBuf.byteLength - offset, Math.max(1, maxWriteBytesForTest - offset))
          : finalBuf.byteLength - offset;
      const { bytesWritten } = await fh.write(finalBuf, offset, chunkLen, offset);
      if (bytesWritten <= 0) {
        throw new Error('写入临时文件中断（0 字节写入）。');
      }
      offset += bytesWritten;
      if (maxWriteBytesForTest !== undefined && offset >= maxWriteBytesForTest && offset < finalBuf.byteLength) {
        throw Object.assign(new Error('EFBIG: file too large'), { code: 'EFBIG' });
      }
    }
    if (options.existingMode !== undefined) {
      await fh.chmod(options.existingMode);
    }
    await fh.close();
    fh = null;
    await rename(tmpPath, absPath);
    renamed = true;
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `写入还原内容失败（原文件已完整保留）：${(err as Error).message}` };
  } finally {
    if (fh) await fh.close().catch(() => undefined);
    if (!renamed) await unlink(tmpPath).catch(() => undefined);
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function applyReversePatchToWorktreeFile(
  absPath: string,
  patchText: string,
  options?: {
    cleanedLines?: readonly RawWorktreeLine[];
    indexCheckoutUsesCrlf?: boolean;
    deletedCheckoutInfo?: {
      indexRawBuf: Buffer;
      checkoutBuf: Buffer;
      hasContentSmudge: boolean;
      checkoutUsesCrlf: boolean;
    };
    maxWriteBytesForTest?: number;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const parsed = parsePatchForReverseWorktreeDiscard(patchText);
  if (!parsed) return { ok: false, message: '补丁格式无效，无法执行精确按块放弃。' };

  const st = await lstat(absPath).catch(() => null);
  let rawLines: RawWorktreeLine[] = [];

  if (st) {
    if (!st.isFile()) return { ok: false, message: '目标不是普通文件，无法执行按块放弃。' };
    const buf = await readFile(absPath).catch(() => null);
    if (!buf) return { ok: false, message: '无法读取工作区文件内容。' };
    // #12: Do NOT strip UTF-8 BOM before decoding — `strictUtf8Decoder` (`ignoreBOM: true`) retains `\uFEFF` on line 0,
    // matching `oldSnap.text` / `newSnap.text` used to generate `patchText`!
    const decoded = decodeStrictUtf8(buf);
    if (decoded === null) return { ok: false, message: '二进制或非 UTF-8 文件不支持按块放弃。' };
    rawLines = splitRawWorktreeLines(decoded);
  } else if (!parsed.newDevNull) {
    return { ok: false, message: '工作区文件已不存在，无法执行按块放弃。' };
  }

  let crlfTotal = 0;
  let lfTotal = 0;
  for (const ln of rawLines) {
    if (ln.eol === '\r\n') crlfTotal++;
    else if (ln.eol === '\n') lfTotal++;
  }
  const restoreUsesCrlf = !st && Boolean(options?.deletedCheckoutInfo?.checkoutUsesCrlf);
  const checkoutUsesCrlf = st ? Boolean(options?.indexCheckoutUsesCrlf) : restoreUsesCrlf;
  const defaultEol: '\r\n' | '\n' =
    crlfTotal > 0 || lfTotal > 0 ? (crlfTotal > lfTotal ? '\r\n' : '\n') : checkoutUsesCrlf ? '\r\n' : '\n';

  const outPieces: string[] = [];
  let wtCursor = 0;

  for (const h of parsed.hunks) {
    const hunkWtStart = h.newCount === 0 && h.newStart === 0 ? 0 : h.newStart - 1;
    if (hunkWtStart < wtCursor || hunkWtStart + h.newCount > rawLines.length) {
      return { ok: false, message: '文件行号与预览补丁不一致，为保护未选内容已中止按块放弃，请刷新后重试。' };
    }
    for (let k = wtCursor; k < hunkWtStart; k++) {
      outPieces.push(rawLines[k]!.content + rawLines[k]!.eol);
    }

    let hunkHasCrlf = false;
    let hunkHasLf = false;
    let hunkNormalizedAnyCrlf = false;
    for (let k = hunkWtStart; k < hunkWtStart + h.newCount; k++) {
      const wtEol = rawLines[k]!.eol;
      if (wtEol === '\r\n') {
        hunkHasCrlf = true;
        if (options?.cleanedLines?.[k]?.eol === '\n') hunkNormalizedAnyCrlf = true;
      } else if (wtEol === '\n') {
        hunkHasLf = true;
      }
    }
    const localEol: '\r\n' | '\n' = hunkHasCrlf && !hunkHasLf ? '\r\n' : hunkHasLf && !hunkHasCrlf ? '\n' : defaultEol;
    const hunkHasNoWorktreeEols = !hunkHasCrlf && !hunkHasLf;
    const inferHunkRestoredEol = st
      ? hunkNormalizedAnyCrlf || (hunkHasNoWorktreeEols && checkoutUsesCrlf)
      : restoreUsesCrlf;

    let p = hunkWtStart;
    for (const op of h.ops) {
      const opHadCr = op.body.endsWith('\r');
      const opContent = opHadCr ? op.body.slice(0, -1) : op.body;
      if (op.kind === ' ') {
        const curWt = rawLines[p];
        const lineNormalizedCrlf = Boolean(
          st && curWt?.eol === '\r\n' && options?.cleanedLines?.[p]?.eol === '\n',
        );
        const eolMismatch = !op.hasNewline
          ? curWt?.eol !== ''
          : opHadCr
            ? curWt?.eol !== '\r\n'
            : lineNormalizedCrlf
              ? false
              : curWt?.eol !== '\n';
        if (!curWt || curWt.content !== opContent || eolMismatch) {
          return { ok: false, message: '文件上下文与预览不一致，为保护未选内容已中止按块放弃，请刷新后重试。' };
        }
        outPieces.push(curWt.content + curWt.eol);
        p++;
      } else if (op.kind === '+') {
        const curWt = rawLines[p];
        const lineNormalizedCrlf = Boolean(
          st && curWt?.eol === '\r\n' && options?.cleanedLines?.[p]?.eol === '\n',
        );
        const eolMismatch = !op.hasNewline
          ? curWt?.eol !== ''
          : opHadCr
            ? curWt?.eol !== '\r\n'
            : lineNormalizedCrlf
              ? false
              : curWt?.eol !== '\n';
        if (!curWt || curWt.content !== opContent || eolMismatch) {
          return { ok: false, message: '选中行与当前工作区字节不匹配，为保护未选内容已中止按块放弃，请刷新后重试。' };
        }
        p++;
      } else {
        const chosenEol = !op.hasNewline ? '' : opHadCr ? '\r\n' : inferHunkRestoredEol ? localEol : '\n';
        outPieces.push(opContent + chosenEol);
      }
    }
    if (p !== hunkWtStart + h.newCount) {
      return { ok: false, message: '补丁块边界校验失败，已中止按块放弃。' };
    }
    wtCursor = p;
  }

  for (let k = wtCursor; k < rawLines.length; k++) {
    outPieces.push(rawLines[k]!.content + rawLines[k]!.eol);
  }

  // Reversing creation of an untracked/newly-added file (`--- /dev/null`) when all lines are removed deletes the file
  if (parsed.oldDevNull && outPieces.length === 0 && st) {
    try {
      await unlink(absPath);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: `无法移除新建文件：${(err as Error).message}` };
    }
  }

  let finalBuf: Buffer = Buffer.from(outPieces.join(''), 'utf8');

  // #13: When restoring a deleted tracked file (`!st && parsed.newDevNull`), align whole-file restore with native checkout
  // (`smudge` + `eol=crlf`) and reject partial-line restore if a content-altering `smudge` filter cannot be applied per-line!
  if (!st && parsed.newDevNull && options?.deletedCheckoutInfo) {
    const info = options.deletedCheckoutInfo;
    const rawUnfilteredBuf = Buffer.from(
      restoreUsesCrlf ? outPieces.join('').replace(/\r\n/g, '\n') : outPieces.join(''),
      'utf8',
    );
    if (rawUnfilteredBuf.equals(info.indexRawBuf)) {
      finalBuf = info.checkoutBuf;
    } else if (info.hasContentSmudge) {
      return {
        ok: false,
        message: '该已删除文件配置了检出内容转换过滤器（smudge），不支持仅恢复部分删除行，请使用「放弃文件更改」整文件还原。',
      };
    }
  }

  return writeWorktreeFileAtomically(
    absPath,
    finalBuf,
    st
      ? {
          existingMode: st.mode & 0o777,
          preserveDarwinMetadata: true,
          ...(options?.maxWriteBytesForTest !== undefined ? { maxWriteBytesForTest: options.maxWriteBytesForTest } : {}),
        }
      : {
          createMode: parsed.deletedMode === '100755' ? 0o777 : 0o666,
          ...(options?.maxWriteBytesForTest !== undefined ? { maxWriteBytesForTest: options.maxWriteBytesForTest } : {}),
        },
  );
}

function extractPatchPaths(patchText: string): string[] | null {
  const paths: string[] = [];
  let remOld = 0;
  let remNew = 0;
  for (const line of patchText.split('\n')) {
    if (remOld > 0 || remNew > 0) {
      if (line.startsWith('\\')) continue;
      const ch = line[0];
      if (ch === ' ') {
        remOld--;
        remNew--;
        continue;
      }
      if (ch === '-' && remOld > 0) {
        remOld--;
        continue;
      }
      if (ch === '+' && remNew > 0) {
        remNew--;
        continue;
      }
      return null;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunkMatch) {
      remOld = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      remNew = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const parsed = parseGitPatchHeaderPath(line.slice(4));
      if (!parsed) return null;
      if (!parsed.devNull) paths.push(parsed.relPath);
    }
  }
  return paths;
}

/** KTD4: in-progress state comes from the git dir, so it survives an app restart. */
function inProgress(gitDir: string): Ready['inProgress'] {
  const has = (name: string) => existsSync(path.join(gitDir, name));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('CHERRY_PICK_HEAD') || has('sequencer')) return 'cherry-pick';
  return has('MERGE_HEAD') ? 'merge' : 'none';
}
