import { success } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { GIT_REJECTION_MESSAGES } from '../contracts/git';
import type {
  GitBranch,
  GitChanged,
  GitChangeEntry,
  GitChanges,
  GitClient,
  GitCommit,
  GitCommitDetail,
  GitConflictDetail,
  GitFileDiff,
  GitHeadMessage,
  GitLogEntry,
  GitOperationResult,
  GitOutput,
  GitRejection,
  GitRepository,
  GitStashEntry,
  GitStashPreview,
  GitStatus,
} from '../contracts/git';
import type { z } from 'zod';
import { gitInputSchemas, validateGitInput } from '../contracts/git-wire';
import type { GitOperation } from '../contracts/git-wire';
import { filterLocallyIgnoredPaths } from '../core/git-local-ignore';

/**
 * Browser-only stand-in: no git runs. Each seeded root is a scripted repository whose state changes the way the
 * real one would for the same operation, so UI flows can be exercised; this proves nothing about real git.
 */
export interface MockGitRepositorySeed {
  root: string;
  branch: string | null; upstream: string | null; ahead?: number; behind?: number; dirty?: boolean; untracked?: number;
  remotes?: readonly string[];
  localBranches: readonly { name: string; upstream: string | null }[];
  remoteBranches?: readonly string[];
  /** Commits each source branch has that HEAD lacks, newest first. */
  candidates?: Readonly<Record<string, readonly GitCommit[]>>;
  /** Picking one of these commits stops with a conflict in the listed files. */
  conflicts?: Readonly<Record<string, readonly string[]>>;
  /** The remote asks for credentials that are not configured. */
  authFails?: boolean;
}
export interface MockGitOptions {
  getProject: (id: string) => Result<unknown>;
  /** Directory dialog answers in order; null or an empty queue models cancellation. */
  directories?: readonly (string | null)[];
  repositories?: readonly MockGitRepositorySeed[];
  /** PROJECT-R33: the project's home directory as main would report it (existing directories only). */
  projectDirectory?: (projectId: string) => string | undefined;
  now?: () => string;
}
interface Picking { remaining: string[]; files: string[]; before: { ahead: number; candidates: Record<string, GitCommit[]> } }
interface State {
  branch: string | null; upstream: string | null; ahead: number; behind: number; dirty: boolean; untracked: number; remotes: string[];
  locals: { name: string; upstream: string | null }[]; remoteBranches: string[]; candidates: Record<string, GitCommit[]>;
  conflicts: Record<string, readonly string[]>; authFails: boolean; picking: Picking | null; heads: number;
  staged: GitChangeEntry[]; unstaged: GitChangeEntry[]; lastCommitMessage: string | null;
  stashes: GitStashEntry[];
}

const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const notFound = <T>(repositoryId: string): Result<T> =>
  reject({ code: 'GIT_REPOSITORY_NOT_FOUND', writeOutcome: 'not_committed', repositoryId, message: '仓库登记不存在。' });

export function createMockGitWorkspace(options: MockGitOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const states = new Map<string, State>((options.repositories ?? []).map(seed => [seed.root, {
    branch: seed.branch, upstream: seed.upstream, ahead: seed.ahead ?? 0, behind: seed.behind ?? 0, dirty: seed.dirty ?? false,
    untracked: seed.untracked ?? 0, remotes: [...seed.remotes ?? ['origin']], locals: structuredClone([...seed.localBranches]),
    remoteBranches: [...seed.remoteBranches ?? []], candidates: structuredClone({ ...seed.candidates }) as Record<string, GitCommit[]>,
    conflicts: { ...seed.conflicts }, authFails: seed.authFails ?? false, picking: null, heads: 0,
    staged: [], unstaged: [], lastCommitMessage: 'chore: initial commit', stashes: [] }]));
  const directories = [...options.directories ?? []];
  const repositories = new Map<string, GitRepository>();
  const selections = new Map<string, string>();
  const outputs = new Map<string, GitOutput>();
  const localIgnores = new Map<string, string>();
  const listeners = new Set<(event: GitChanged) => void>();
  const emit = (event: GitChanged) => { for (const listener of [...listeners]) try { listener(structuredClone(event)); } catch {} };

  const head = (state: State) => (0xabc0000 + state.heads).toString(16).slice(0, 7);
  function status(repositoryId: string, state: State): GitStatus {
    const trackedDirty = state.dirty || state.staged.length > 0 || state.unstaged.some(c => !c.untracked) || Boolean(state.picking);
    const untrackedCount = state.untracked + state.unstaged.filter(c => c.untracked).length;
    return { state: 'ready', repositoryId, branch: state.branch, head: head(state), upstream: state.upstream,
      ahead: state.upstream ? state.ahead : null, behind: state.upstream ? state.behind : null,
      dirty: trackedDirty, untracked: untrackedCount, conflicted: [...state.picking?.files ?? []],
      inProgress: state.picking ? 'cherry-pick' : 'none' };
  }
  const rejected = (reason: GitRejection, current: GitStatus, message = GIT_REJECTION_MESSAGES[reason]): GitOperationResult =>
    ({ kind: 'rejected', reason, message, status: current });
  function record(repositoryId: string, args: string[], exitCode: number): void {
    outputs.set(repositoryId, { command: ['git', ...args].join(' '), output: 'Mock: no git command was run.\n', truncated: false, exitCode, at: now() });
  }
  /** AE1: a directory inside a seeded work tree resolves to its root. */
  const rootOf = (directory: string) => [...states.keys()].find(item => directory === item || directory.startsWith(item + '/'));
  function registerRoot(value: { id: string; projectId: string; name?: string }, root: string): Result<GitRepository> {
    const existing = [...repositories.values()].find(item => item.root === root || item.id === value.id);
    if (existing) return reject({ code: 'GIT_REPOSITORY_EXISTS', writeOutcome: 'not_committed', repositoryId: existing.id, message: '该仓库已经登记过。' });
    const project = options.getProject(value.projectId); if (!project.ok) return project;
    const repo: GitRepository = { id: value.id, projectId: value.projectId, name: value.name ?? root.split('/').filter(Boolean).at(-1)!.slice(0, 80), root, revision: 1 };
    repositories.set(repo.id, repo);
    emit({ type: 'git.changed', projectId: repo.projectId, repositoryId: repo.id, reason: 'registered' });
    return success(structuredClone(repo));
  }
  const known = (state: State, name: string) => state.locals.some(item => item.name === name) || state.remoteBranches.includes(name);

  function apply(state: State, hash: string): void {
    for (const list of Object.values(state.candidates)) { const index = list.findIndex(item => item.hash === hash); if (index >= 0) list.splice(index, 1); }
    state.ahead++; state.heads++;
  }
  /** Applies in order until a seeded conflict stops the sequence, like git's sequencer. */
  function proceed(repositoryId: string, state: State, remaining: string[], before: Picking['before']): GitOperationResult {
    while (remaining.length) {
      const hash = remaining.shift()!, files = state.conflicts[hash];
      if (files) {
        state.picking = { remaining: [hash, ...remaining], files: [...files], before };
        return { kind: 'conflict', operation: 'cherry-pick', files: [...files], status: status(repositoryId, state) };
      }
      apply(state, hash);
    }
    state.picking = null;
    return { kind: 'done', status: status(repositoryId, state) };
  }

  type Checks = { branch: boolean; allowInProgress?: boolean };
  function write(repositoryId: string, checks: Checks, body: (state: State, current: Extract<GitStatus, { state: 'ready' }>) => GitOperationResult): Result<GitOperationResult> {
    const repo = repositories.get(repositoryId); if (!repo) return notFound(repositoryId);
    const state = states.get(repo.root);
    const current = state ? status(repositoryId, state) : { state: 'unavailable' as const, repositoryId, reason: 'missing' as const };
    let result: GitOperationResult;
    if (!state || current.state !== 'ready') result = rejected('unavailable', current);
    else if (!checks.allowInProgress && current.inProgress !== 'none') result = rejected('operation-in-progress', current);
    else if (checks.branch && current.branch === null) result = rejected('detached', current);
    else result = body(state, current);
    emit({ type: 'git.changed', projectId: repo.projectId, repositoryId, reason: 'operation' });
    return success(structuredClone(result));
  }
  function read<T>(repositoryId: string, body: (state: State) => Result<T>): Result<T> {
    const repo = repositories.get(repositoryId); if (!repo) return notFound(repositoryId);
    const state = states.get(repo.root);
    return state ? body(state) : reject({ code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: '目录不存在或不是 Git 仓库。' });
  }

  const handlers: { [K in GitOperation]: (value: z.output<(typeof gitInputSchemas)[K]>) => Result<unknown> } = {
    'git.chooseRepository': () => {
      const directory = directories.shift() ?? null;
      if (!directory) return success({ canceled: true, selectionId: null, displayPath: null });
      const root = rootOf(directory);
      if (!root) return reject({ code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: '目录不存在或不是 Git 仓库。' });
      selections.clear();
      const selectionId = crypto.randomUUID(); selections.set(selectionId, root);
      return success({ canceled: false, selectionId, displayPath: root });
    },
    'git.registerProjectDirectory': value => {
      const directory = options.projectDirectory?.(value.projectId);
      const root = directory && rootOf(directory);
      if (!root) return reject({ code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: directory ? '目录不存在或不是 Git 仓库。' : '项目没有主目录，或主目录不存在。' });
      return registerRoot(value, root);
    },
    'git.register': value => {
      const root = selections.get(value.selectionId);
      if (!root) return reject({ code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择仓库目录。' });
      selections.delete(value.selectionId);
      return registerRoot(value, root);
    },
    'git.rename': value => {
      const repo = repositories.get(value.id); if (!repo) return notFound(value.id);
      if (repo.revision !== value.expectedRevision) return reject({ code: 'GIT_REPOSITORY_CONFLICT', writeOutcome: 'not_committed',
        repositoryId: repo.id, expectedRevision: value.expectedRevision, currentRevision: repo.revision, message: '仓库登记已发生变化，请重新读取。' });
      if (repo.name !== value.name) {
        Object.assign(repo, { name: value.name, revision: repo.revision + 1 });
        emit({ type: 'git.changed', projectId: repo.projectId, repositoryId: repo.id, reason: 'renamed' });
      }
      return success(structuredClone(repo));
    },
    'git.unregister': value => {
      const repo = repositories.get(value.id); if (!repo) return notFound(value.id);
      if (repo.revision !== value.expectedRevision) return reject({ code: 'GIT_REPOSITORY_CONFLICT', writeOutcome: 'not_committed',
        repositoryId: repo.id, expectedRevision: value.expectedRevision, currentRevision: repo.revision, message: '仓库登记已发生变化，请重新读取。' });
      repositories.delete(repo.id); outputs.delete(repo.id);
      emit({ type: 'git.changed', projectId: repo.projectId, repositoryId: repo.id, reason: 'unregistered' });
      return success({ id: repo.id, projectId: repo.projectId });
    },
    'git.list': value => {
      const project = options.getProject(value.projectId); if (!project.ok) return project;
      return success([...repositories.values()].filter(item => item.projectId === value.projectId)
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.id.localeCompare(b.id)).map(item => structuredClone(item)));
    },
    'git.status': value => read(value.repositoryId, state => success(status(value.repositoryId, state))),
    'git.changes': value => read(value.repositoryId, state => success<GitChanges>({
      repositoryId: value.repositoryId,
      conflicted: (state.picking?.files ?? []).map(p => ({ path: p, code: 'UU', baseMode: '100644', oursMode: '100644', theirsMode: '100644', worktreeMode: '100644' })),
      staged: structuredClone(state.staged),
      unstaged: structuredClone(state.unstaged),
    })),
    'git.headCommitMessage': value => read(value.repositoryId, state => success<GitHeadMessage>({
      headMessage: state.lastCommitMessage,
      mergeMessage: null,
    })),
    'git.diff': value => read(value.repositoryId, state => {
      const list = value.scope === 'staged' ? state.staged : state.unstaged;
      const entry = list.find(c => c.path === value.path);
      return success<GitFileDiff>({
        kind: 'text',
        oldPath: entry?.oldPath ?? value.path,
        newPath: value.path,
        oldText: entry?.untracked || entry?.status === 'A' ? '' : 'old line\n',
        newText: entry?.status === 'D' ? '' : 'new line\n',
        status: entry?.status ?? 'M',
        modeChanged: entry?.modeChanged ?? false,
        oldMode: '100644',
        newMode: '100644',
      });
    }),
    'git.readConflict': value => read(value.repositoryId, state => success<GitConflictDetail>({
      kind: 'text',
      path: value.path,
      code: 'UU',
      oursLabel: state.branch ?? 'HEAD',
      theirsLabel: 'incoming',
      baseText: 'base\n',
      oursText: 'ours\n',
      theirsText: 'theirs\n',
      worktreeText: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> incoming\n',
    })),
    'git.stashList': value => read(value.repositoryId, state => success<GitStashEntry[]>(
      structuredClone(state.stashes).map(s =>
        value.includeSync
          ? {
              ...s,
              sync: s.sync ?? {
                state: 'pending',
                totalFiles: 1,
                syncedFiles: 0,
                pendingFiles: 1,
                conflictFiles: 0,
              },
            }
          : s,
      ),
    )),
    'git.stashShow': value => read(value.repositoryId, state => {
      const targetStash = state.stashes[value.index];
      const fileState = targetStash?.sync?.state === 'synced' ? 'synced' : targetStash?.sync?.state === 'conflict' ? 'conflict' : 'pending';
      return success<GitStashPreview>({
        index: value.index,
        files: value.path ? [{ path: value.path, oldPath: null, status: 'M', score: null, syncState: fileState }] : [],
        sync: targetStash?.sync ?? { state: fileState === 'synced' ? 'synced' : fileState === 'conflict' ? 'conflict' : 'pending', totalFiles: value.path ? 1 : 0, syncedFiles: fileState === 'synced' && value.path ? 1 : 0, pendingFiles: fileState === 'pending' && value.path ? 1 : 0, conflictFiles: fileState === 'conflict' && value.path ? 1 : 0 },
        ...(value.path ? { fileSyncState: fileState } : {}),
        diff: value.path
          ? {
              kind: 'text',
              oldPath: value.path,
              newPath: value.path,
              oldText: value.compare === 'current' && fileState === 'synced' ? 'stashed\n' : '',
              newText: 'stashed\n',
              status: 'M',
              modeChanged: false,
              oldMode: '100644',
              newMode: '100644',
            }
          : null,
      });
    }),
    'git.stashPush': value => write(value.repositoryId, { branch: false }, state => {
      const hash = head(state).padEnd(40, '0');
      state.stashes.unshift({ index: 0, ref: 'stash@{0}', hash, date: now(), branch: state.branch, subject: value.message ?? 'WIP' });
      state.stashes.forEach((s, idx) => { s.index = idx; s.ref = `stash@{${idx}}`; });
      state.staged = [];
      state.unstaged = value.includeUntracked ? [] : state.unstaged.filter(c => c.untracked);
      state.dirty = false;
      if (value.includeUntracked) state.untracked = 0;
      record(value.repositoryId, ['stash', 'push'], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.stashApply': value => write(value.repositoryId, { branch: false }, state => {
      const targetStash = state.stashes[value.index];
      if (!targetStash) return rejected('git-failed', status(value.repositoryId, state), '找不到对应的 Stash 记录。');
      if (value.expectedHash && targetStash.hash !== value.expectedHash) {
        return rejected('git-failed', status(value.repositoryId, state), 'Stash 栈已发生变化，目标条目与预览不一致，请刷新后重试。');
      }
      state.dirty = true;
      record(value.repositoryId, ['stash', 'apply', ...(value.reinstateIndex ? ['--index'] : []), `stash@{${value.index}}`], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.stashPop': value => write(value.repositoryId, { branch: false }, state => {
      const targetStash = state.stashes[value.index];
      if (!targetStash) return rejected('git-failed', status(value.repositoryId, state), '找不到对应的 Stash 记录。');
      if (value.expectedHash && targetStash.hash !== value.expectedHash) {
        return rejected('git-failed', status(value.repositoryId, state), 'Stash 栈已发生变化，目标条目与预览不一致，请刷新后重试。');
      }
      state.stashes.splice(value.index, 1);
      state.stashes.forEach((s, idx) => { s.index = idx; s.ref = `stash@{${idx}}`; });
      state.dirty = true;
      record(value.repositoryId, ['stash', 'pop', ...(value.reinstateIndex ? ['--index'] : []), `stash@{${value.index}}`], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.stashDrop': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      if (value.targets && value.targets.length > 0) {
        const sortedDesc = [...value.targets].sort((a, b) => b.index - a.index);
        for (const item of sortedDesc) {
          const targetStash = state.stashes[item.index];
          if (!targetStash || targetStash.hash !== item.expectedHash) {
            return rejected('git-failed', status(value.repositoryId, state), 'Stash 栈已发生变化，目标条目与预览不一致，请刷新后重试。');
          }
        }
        for (const item of sortedDesc) {
          state.stashes.splice(item.index, 1);
          record(value.repositoryId, ['stash', 'drop', `stash@{${item.index}}`], 0);
        }
        state.stashes.forEach((s, idx) => { s.index = idx; s.ref = `stash@{${idx}}`; });
        return { kind: 'done', status: status(value.repositoryId, state) };
      }
      if (value.index === undefined) {
        return rejected('git-failed', status(value.repositoryId, state), '请指定要删除的 Stash 记录。');
      }
      const targetStash = state.stashes[value.index];
      if (!targetStash) return rejected('git-failed', status(value.repositoryId, state), '找不到对应的 Stash 记录。');
      if (value.expectedHash && targetStash.hash !== value.expectedHash) {
        return rejected('git-failed', status(value.repositoryId, state), 'Stash 栈已发生变化，目标条目与预览不一致，请刷新后重试。');
      }
      state.stashes.splice(value.index, 1);
      state.stashes.forEach((s, idx) => { s.index = idx; s.ref = `stash@{${idx}}`; });
      record(value.repositoryId, ['stash', 'drop', `stash@{${value.index}}`], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.createBranch': value => write(value.repositoryId, { branch: false }, (state, current) => {
      if (state.locals.some(b => b.name === value.name)) return rejected('git-failed', current, '同名本地分支已存在。');
      state.locals.push({ name: value.name, upstream: null });
      if (value.checkout) { state.branch = value.name; state.upstream = null; state.ahead = 0; state.behind = 0; }
      record(value.repositoryId, value.checkout ? ['switch', '-c', value.name] : ['branch', value.name], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.renameBranch': value => write(value.repositoryId, { branch: false }, (state, current) => {
      const targetBranch = state.locals.find(b => b.name === value.oldName);
      if (!targetBranch) return rejected('git-failed', current, '找不到要重命名的本地分支。');
      if (state.locals.some(b => b.name === value.newName)) return rejected('git-failed', current, '目标分支名已存在。');
      targetBranch.name = value.newName;
      if (state.branch === value.oldName) state.branch = value.newName;
      record(value.repositoryId, ['branch', '-m', value.oldName, value.newName], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.deleteBranch': value => write(value.repositoryId, { branch: false }, (state, current) => {
      if (state.branch === value.name) return rejected('git-failed', current, '不能删除当前正在检出的分支。');
      const idx = state.locals.findIndex(b => b.name === value.name);
      if (idx < 0) return rejected('git-failed', current, '找不到要删除的本地分支。');
      state.locals.splice(idx, 1);
      record(value.repositoryId, ['branch', value.force ? '-D' : '-d', value.name], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.log': value => read(value.repositoryId, state => {
      const h = head(state);
      const entry: GitLogEntry = {
        hash: h.padEnd(40, '0'),
        shortHash: h,
        parents: [],
        isMerge: false,
        author: 'Tester',
        authorEmail: 't@example.com',
        date: now(),
        subject: state.lastCommitMessage ?? 'chore: init',
        body: '',
        refs: state.branch ? [{ kind: 'branch', name: state.branch, isHead: true }] : [{ kind: 'head', name: 'HEAD', isHead: true }],
      };
      return success([entry]);
    }),
    'git.commitDetail': value => read(value.repositoryId, state => success<GitCommitDetail>({
      commit: {
        hash: value.hash,
        shortHash: value.hash.slice(0, 7),
        parents: [],
        isMerge: false,
        author: 'Tester',
        authorEmail: 't@example.com',
        date: now(),
        subject: state.lastCommitMessage ?? 'chore: init',
        body: '',
        refs: [],
      },
      files: [],
    })),
    'git.commitFileDiff': value => read(value.repositoryId, () => success<GitFileDiff>({
      kind: 'text',
      oldPath: value.path,
      newPath: value.path,
      oldText: '',
      newText: 'committed\n',
      status: 'M',
      modeChanged: false,
      oldMode: '100644',
      newMode: '100644',
    })),
    'git.stage': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      const rulesText = localIgnores.get(value.repositoryId) ?? '';
      const ignored = value.all && rulesText
        ? filterLocallyIgnoredPaths(state.unstaged.map(c => c.path), rulesText)
        : new Set<string>();
      const move = value.all
        ? state.unstaged.filter(c => !ignored.has(c.path))
        : state.unstaged.filter(c => value.paths?.includes(c.path));
      for (const item of move) {
        state.unstaged = state.unstaged.filter(c => c.path !== item.path);
        const existing = state.staged.findIndex(c => c.path === item.path);
        const next: GitChangeEntry = { ...item, status: item.untracked ? 'A' : item.status, untracked: false };
        if (existing >= 0) state.staged[existing] = next;
        else state.staged.push(next);
      }
      if (value.all && state.unstaged.length === 0) { state.dirty = false; state.untracked = 0; }
      record(value.repositoryId, value.all ? ['add', '-A', '--'] : ['add', '-A', '--', ...(value.paths ?? [])], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.unstage': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      const move = value.all ? [...state.staged] : state.staged.filter(c => value.paths?.includes(c.path));
      for (const item of move) {
        state.staged = state.staged.filter(c => c.path !== item.path);
        state.unstaged.push({ ...item, status: item.status === 'A' ? 'U' : item.status, untracked: item.status === 'A' });
      }
      record(value.repositoryId, ['reset', '-q', 'HEAD', '--', ...(value.paths ?? [])], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.discard': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      if (value.all) {
        state.unstaged = value.includeUntracked ? [] : state.unstaged.filter(c => c.untracked);
        state.dirty = false;
        if (value.includeUntracked) state.untracked = 0;
      } else {
        state.unstaged = state.unstaged.filter(c => !value.paths?.includes(c.path) || (!value.includeUntracked && c.untracked));
      }
      record(value.repositoryId, ['checkout', '--', ...(value.paths ?? ['.'])], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.applyPatch': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      const args = value.target === 'stage'
        ? ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-']
        : value.target === 'unstage'
          ? ['apply', '--cached', '--reverse', '--unidiff-zero', '--whitespace=nowarn', '-']
          : ['apply', '--reverse', '--unidiff-zero', '--whitespace=nowarn', '-'];
      record(value.repositoryId, args, 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.resolveConflict': value => write(value.repositoryId, { branch: false, allowInProgress: true }, state => {
      if (state.picking) {
        state.picking.files = state.picking.files.filter(f => f !== value.path);
      }
      if (!state.staged.some(c => c.path === value.path)) {
        state.staged.push({ path: value.path, oldPath: null, status: value.strategy.kind === 'remove' ? 'D' : 'M', score: null, untracked: false, modeChanged: false });
      }
      record(value.repositoryId, value.strategy.kind === 'remove' ? ['rm', '-f', '--', value.path] : ['add', '--', value.path], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.commit': value => write(value.repositoryId, { branch: false, allowInProgress: true }, (state, current) => {
      if (current.conflicted.length > 0) return rejected('git-failed', current, '存在未解决的冲突文件，请先解决冲突并暂存。');
      if (!value.amend && !value.allowEmpty && state.staged.length === 0 && !state.dirty) {
        return rejected('git-failed', current, '暂存区没有可提交的更改。');
      }
      state.staged = [];
      state.dirty = false;
      state.lastCommitMessage = value.message;
      if (!value.amend) { state.ahead++; state.heads++; }
      else { state.heads++; }
      record(value.repositoryId, ['commit', ...(value.amend ? ['--amend'] : []), '-F', '-'], 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.branches': value => read(value.repositoryId, state => success<GitBranch[]>([
      ...state.locals.map(item => ({ name: item.name, kind: 'local' as const, current: item.name === state.branch, upstream: item.upstream, commit: head(state), subject: '', date: null })),
      ...state.remoteBranches.map(name => ({ name, kind: 'remote' as const, current: false, upstream: null, commit: head(state), subject: '', date: null })),
    ].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'local' ? -1 : 1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)))),
    'git.candidates': value => read(value.repositoryId, state => {
      if (!known(state, value.source)) return reject({ code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message: '找不到来源分支。',
        issues: [{ field: 'source', message: '找不到来源分支。' }] });
      const needle = (value.query as string | undefined)?.trim().toLowerCase();
      const list = structuredClone(state.candidates[value.source] ?? []);
      return success(needle ? list.filter(item => item.subject.toLowerCase().includes(needle) || item.author.toLowerCase().includes(needle)) : list);
    }),
    'git.fetch': value => write(value.repositoryId, { branch: false }, (state, current) => {
      record(value.repositoryId, ['fetch'], state.authFails ? 128 : 0);
      return state.authFails ? rejected('auth', current) : { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.pull': value => write(value.repositoryId, { branch: true }, (state, current) => {
      if (!state.upstream) return rejected('git-failed', current, '当前分支没有上游，请先推送并建立关联。');
      const args = value.strategy === 'ff-only' ? ['pull', '--no-rebase', '--ff-only'] : value.strategy === 'rebase' ? ['pull', '--rebase'] : ['pull', '--no-rebase', '--ff'];
      if (state.authFails) { record(value.repositoryId, args, 1); return rejected('auth', current); }
      if (value.strategy === 'ff-only' && state.ahead > 0 && state.behind > 0) {
        record(value.repositoryId, args, 128);
        return { kind: 'needs-choice', choice: 'pull-strategy', status: current, remote: null, branch: state.upstream };
      }
      if (value.strategy === 'merge' && state.ahead > 0 && state.behind > 0) state.ahead++;
      if (state.behind > 0) state.heads++;
      state.behind = 0; record(value.repositoryId, args, 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.push': value => write(value.repositoryId, { branch: true }, (state, current) => {
      let args = ['push'];
      if (!state.upstream) {
        const remote = state.remotes.includes('origin') ? 'origin' : state.remotes[0];
        if (!remote) return rejected('git-failed', current, '仓库没有配置远端。');
        if (!value.setUpstream) return { kind: 'needs-choice', choice: 'set-upstream', status: current, remote, branch: state.branch };
        args = ['push', '--no-follow-tags', '--set-upstream', remote, 'HEAD'];
        if (state.authFails) { record(value.repositoryId, args, 128); return rejected('auth', current); }
        state.upstream = `${remote}/${state.branch}`;
        if (!state.remoteBranches.includes(state.upstream)) state.remoteBranches.push(state.upstream);
        const local = state.locals.find(item => item.name === state.branch); if (local) local.upstream = state.upstream;
        state.ahead = 0; state.behind = 0; record(value.repositoryId, args, 0);
        return { kind: 'done', status: status(value.repositoryId, state) };
      }
      const slashIdx = state.upstream.indexOf('/');
      args = slashIdx > 0
        ? ['push', '--no-follow-tags', state.upstream.slice(0, slashIdx), `HEAD:refs/heads/${state.upstream.slice(slashIdx + 1)}`]
        : ['push', '--no-follow-tags', 'origin', `HEAD:refs/heads/${state.branch}`];
      if (state.authFails) { record(value.repositoryId, args, 128); return rejected('auth', current); }
      if (state.behind > 0) { record(value.repositoryId, args, 1); return rejected('non-fast-forward', current); }
      state.ahead = 0; record(value.repositoryId, args, 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.switchBranch': value => write(value.repositoryId, { branch: false }, (state, current) => {
      const name = value.branch as string;
      let local = state.locals.find(item => item.name === name), args = ['switch', name];
      if (!local && state.remoteBranches.includes(name)) {
        const remote = state.remotes.find(item => name.startsWith(item + '/'));
        local = { name: remote ? name.slice(remote.length + 1) : name, upstream: name };
        if (state.locals.some(item => item.name === local!.name)) { record(value.repositoryId, ['switch', '--track', name], 128); return rejected('git-failed', current); }
        state.locals.push(local); args = ['switch', '--track', name];
      }
      if (!local) return rejected('git-failed', current, '找不到这个分支。');
      Object.assign(state, { branch: local.name, upstream: local.upstream, ahead: 0, behind: 0 }); state.heads++;
      record(value.repositoryId, args, 0);
      return { kind: 'done', status: status(value.repositoryId, state) };
    }),
    'git.cherryPick': value => write(value.repositoryId, { branch: false }, (state, current) => {
      // Candidates are newest first, so oldest first is their reverse.
      const order = Object.values(state.candidates).flatMap(list => [...list].reverse().map(item => item.hash));
      const commits = value.commits as string[];
      if (!commits.every(hash => order.includes(hash))) return rejected('git-failed', current, '找不到所选的部分提交，请先 fetch。');
      const ordered = [...new Set(order)].filter(hash => commits.includes(hash));
      record(value.repositoryId, ['cherry-pick', ...(value.recordOrigin ? ['-x'] : []), ...ordered], 0);
      const result = proceed(value.repositoryId, state, ordered, { ahead: state.ahead, candidates: structuredClone(state.candidates) });
      if (result.kind === 'conflict') outputs.get(value.repositoryId)!.exitCode = 1;
      return result;
    }),
    'git.continueOperation': value => sequencer(value.repositoryId, 'continue'),
    'git.abortOperation': value => sequencer(value.repositoryId, 'abort'),
    'git.skipOperation': value => sequencer(value.repositoryId, 'skip'),
    'git.lastOutput': value => {
      const repo = repositories.get(value.repositoryId); if (!repo) return notFound(value.repositoryId);
      return success(structuredClone(outputs.get(repo.id) ?? null));
    },
    'git.getLocalIgnore': value => {
      const repo = repositories.get(value.repositoryId); if (!repo) return notFound(value.repositoryId);
      return success({ repositoryId: repo.id, rulesText: localIgnores.get(repo.id) ?? '' });
    },
    'git.setLocalIgnore': value => {
      const repo = repositories.get(value.repositoryId); if (!repo) return notFound(value.repositoryId);
      if (value.rulesText.trim()) localIgnores.set(repo.id, value.rulesText);
      else localIgnores.delete(repo.id);
      emit({ type: 'git.changed', projectId: repo.projectId, repositoryId: repo.id, reason: 'operation' });
      return success({ repositoryId: repo.id, rulesText: localIgnores.get(repo.id) ?? '' });
    },
  };
  /** The Mock treats "continue" as resolved outside: the stopped commit is applied, then the rest. */
  function sequencer(repositoryId: string, action: 'continue' | 'abort' | 'skip'): Result<GitOperationResult> {
    return write(repositoryId, { branch: false, allowInProgress: true }, (state, current) => {
      const picking = state.picking;
      if (!picking) return rejected('nothing-in-progress', current);
      record(repositoryId, ['cherry-pick', `--${action}`], 0);
      if (action === 'abort') {
        state.picking = null; state.ahead = picking.before.ahead; state.candidates = picking.before.candidates; state.heads++;
        return { kind: 'done', status: status(repositoryId, state) };
      }
      const [stopped, ...rest] = picking.remaining;
      if (action === 'continue') apply(state, stopped!);
      return proceed(repositoryId, state, rest, picking.before);
    });
  }

  return {
    createClient(): GitClient {
      const call = async <T>(operation: GitOperation, input: unknown): Promise<Result<T>> => {
        const parsed = validateGitInput(operation, input); if (!parsed.ok) return parsed;
        return (handlers[operation] as (value: unknown) => Result<unknown>)(structuredClone(parsed.value)) as Result<T>;
      };
      return {
        chooseRepository: (input = {}) => call('git.chooseRepository', input),
        registerProjectDirectory: input => call('git.registerProjectDirectory', input),
        register: input => call('git.register', input), rename: input => call('git.rename', input),
        unregister: input => call('git.unregister', input), list: input => call('git.list', input),
        status: input => call('git.status', input), changes: input => call('git.changes', input),
        headCommitMessage: input => call('git.headCommitMessage', input), diff: input => call('git.diff', input),
        readConflict: input => call('git.readConflict', input),
        stashList: input => call('git.stashList', input), stashShow: input => call('git.stashShow', input),
        stashPush: input => call('git.stashPush', input), stashApply: input => call('git.stashApply', input),
        stashPop: input => call('git.stashPop', input), stashDrop: input => call('git.stashDrop', input),
        branches: input => call('git.branches', input),
        createBranch: input => call('git.createBranch', input), renameBranch: input => call('git.renameBranch', input),
        deleteBranch: input => call('git.deleteBranch', input), log: input => call('git.log', input),
        commitDetail: input => call('git.commitDetail', input), commitFileDiff: input => call('git.commitFileDiff', input),
        candidates: input => call('git.candidates', input), fetch: input => call('git.fetch', input),
        pull: input => call('git.pull', input), push: input => call('git.push', input),
        switchBranch: input => call('git.switchBranch', input), stage: input => call('git.stage', input),
        unstage: input => call('git.unstage', input), discard: input => call('git.discard', input),
        applyPatch: input => call('git.applyPatch', input), resolveConflict: input => call('git.resolveConflict', input),
        commit: input => call('git.commit', input), cherryPick: input => call('git.cherryPick', input),
        continueOperation: input => call('git.continueOperation', input), abortOperation: input => call('git.abortOperation', input),
        skipOperation: input => call('git.skipOperation', input), lastOutput: input => call('git.lastOutput', input),
        getLocalIgnore: input => call('git.getLocalIgnore', input), setLocalIgnore: input => call('git.setLocalIgnore', input),
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      };
    },
  };
}
