import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { GitChanged, GitOperationResult, GitRepository, GitSelection } from '../contracts/git';
import { GIT_CHANGED_CHANNEL, interruptedGit, interruptedGitCore, parseGitCoreReply, validateGitInput } from '../contracts/git-wire';
import type { GitCoreOperation, GitOperation, GitValue } from '../contracts/git-wire';
import { GitRunner } from './git-runner';
import type { GitTarget, GitTimings } from './git-runner';
import type { GitCommitAiContext } from '../core/git-commit-message';
import { GitLocalIgnoreStore } from './git-local-ignore-store';

export interface GitHostPorts {
  request(operation: GitCoreOperation, input: unknown): Promise<unknown>;
  chooseDirectory(windowId: number, projectId: string | undefined): Promise<string | null>;
  /** PROJECT-R33: the project's home directory when it exists on disk. */
  projectDirectory?(projectId: string): Promise<string | undefined>;
  isWindowAlive(windowId: number): boolean;
  broadcast(channel: string, payload: unknown): void;
  /** The login shell environment, read once by the caller (KTD2). */
  environment(): Promise<NodeJS.ProcessEnv>;
  localIgnoreFile?: string;
  now?(): string;
  timings?: Partial<GitTimings>;
}

const unavailable = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '窗口已关闭或 Git 功能暂不可用。' } });
const expired = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择仓库目录。' } });

/** IPC boundary for Git (KTD1): window-bound directory selections, registrations through the Worker, git through the runner. */
export class GitHost {
  readonly runner: GitRunner;
  readonly localIgnoreStore: GitLocalIgnoreStore;
  private closing = false;
  private readonly selections = new Map<string, { windowId: number; root: string }>();

  constructor(private readonly ports: GitHostPorts) {
    this.runner = new GitRunner({ environment: ports.environment, now: ports.now ?? (() => new Date().toISOString()), timings: ports.timings });
    this.localIgnoreStore = new GitLocalIgnoreStore(ports.localIgnoreFile);
  }

  /** GIT-R14: no new requests; the caller then waits up to 10 s for queued writes with `runner.drain`. */
  close(): void { this.closing = true; this.selections.clear(); }

  releaseWindow(windowId: number): void {
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
  }

  async collectCommitContext(windowId: number, repositoryId: string, amend?: boolean): Promise<Result<GitCommitAiContext>> {
    if (this.closing || !this.ports.isWindowAlive(windowId)) return unavailable();
    return this.read({ repositoryId }, target => this.runner.collectCommitContext(target, { amend }));
  }

  async request(windowId: number, operation: GitOperation, input: unknown): Promise<Result<GitValue>> {
    const validated = validateGitInput(operation, input); if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId)) return unavailable();
    const value = structuredClone(validated.value) as Record<string, unknown>;
    try { return await this.handle(windowId, operation, value); }
    catch (error) { console.error('Git request failed:', error); return interruptedGit(operation); }
  }

  private async handle(windowId: number, operation: GitOperation, value: Record<string, unknown>): Promise<Result<GitValue>> {
    switch (operation) {
      case 'git.chooseRepository': return this.choose(windowId, value.projectId as string | undefined);
      case 'git.registerProjectDirectory': {
        const directory = await this.ports.projectDirectory?.(value.projectId as string);
        if (!directory) return { ok: false, error: { code: 'GIT_NOT_A_REPOSITORY', writeOutcome: 'not_committed', message: '项目没有主目录，或主目录不存在。' } };
        const root = await this.runner.resolveRoot(directory); if (!root.ok) return root;
        if (this.closing) return unavailable();
        return this.core<GitRepository>('git.registerRoot', { id: value.id, projectId: value.projectId, root: root.value });
      }
      case 'git.register': {
        const { selectionId, ...rest } = value;
        const selection = this.selections.get(selectionId as string);
        if (!selection || selection.windowId !== windowId) return expired();
        this.selections.delete(selectionId as string);
        return this.core<GitRepository>('git.registerRoot', { ...rest, root: selection.root });
      }
      case 'git.list': return this.core('git.list', value);
      case 'git.rename': return this.core('git.rename', value);
      case 'git.unregister': {
        const removed = await this.core<{ id: string; projectId: string }>('git.unregister', value);
        if (removed.ok) this.runner.forget(removed.value.id);
        return removed;
      }
      case 'git.lastOutput': {
        const repo = await this.target(value.repositoryId as string); if (!repo.ok) return repo;
        return success(this.runner.lastOutput(repo.value.id));
      }
      case 'git.getLocalIgnore': {
        const repo = await this.target(value.repositoryId as string); if (!repo.ok) return repo;
        const rulesText = await this.localIgnoreStore.get(repo.value.id);
        return success({ repositoryId: repo.value.id, rulesText });
      }
      case 'git.setLocalIgnore': {
        const repo = await this.target(value.repositoryId as string); if (!repo.ok) return repo;
        if (this.closing) return unavailable();
        const saved = await this.localIgnoreStore.set(repo.value.id, value.rulesText as string);
        if (!this.closing) this.ports.broadcast(GIT_CHANGED_CHANNEL,
          { type: 'git.changed', projectId: repo.value.projectId, repositoryId: repo.value.id, reason: 'operation' } satisfies GitChanged);
        return success({ repositoryId: repo.value.id, rulesText: saved });
      }
      case 'git.status': return this.read(value, target => this.runner.status(target).then(success));
      case 'git.changes': return this.read(value, target => this.runner.changes(target));
      case 'git.headCommitMessage': return this.read(value, target => this.runner.headCommitMessage(target));
      case 'git.diff': return this.read(value, target => this.runner.diff(target, {
        path: value.path as string,
        scope: value.scope as 'unstaged' | 'staged',
      }));
      case 'git.readConflict': return this.read(value, target => this.runner.readConflict(target, {
        path: value.path as string,
      }));
      case 'git.stashList': return this.read(value, target => this.runner.stashList(target, {
        includeSync: value.includeSync as boolean | undefined,
      }));
      case 'git.stashShow': return this.read(value, target => this.runner.stashShow(target, {
        index: value.index as number,
        path: value.path as string | undefined,
        scope: value.scope as 'worktree' | 'index' | undefined,
        compare: value.compare as 'base' | 'current' | undefined,
      }));
      case 'git.stashPush': return this.write(value, target => this.runner.stashPush(target, {
        message: value.message as string | undefined,
        includeUntracked: value.includeUntracked as boolean | undefined,
        keepIndex: value.keepIndex as boolean | undefined,
      }));
      case 'git.stashApply': return this.write(value, target => this.runner.stashApply(target, {
        index: value.index as number,
        expectedHash: value.expectedHash as string | undefined,
        reinstateIndex: value.reinstateIndex as boolean | undefined,
      }));
      case 'git.stashPop': return this.write(value, target => this.runner.stashPop(target, {
        index: value.index as number,
        expectedHash: value.expectedHash as string | undefined,
        reinstateIndex: value.reinstateIndex as boolean | undefined,
      }));
      case 'git.stashDrop': return this.write(value, target => this.runner.stashDrop(target, {
        index: value.index as number | undefined,
        expectedHash: value.expectedHash as string | undefined,
        requireSynced: value.requireSynced as boolean | undefined,
        targets: value.targets as { index: number; expectedHash: string }[] | undefined,
      }));
      case 'git.branches': return this.read(value, target => this.runner.branches(target));
      case 'git.createBranch': return this.write(value, target => this.runner.createBranch(target, {
        name: value.name as string,
        startPoint: value.startPoint as string | undefined,
        checkout: value.checkout as boolean | undefined,
      }));
      case 'git.renameBranch': return this.write(value, target => this.runner.renameBranch(target, {
        oldName: value.oldName as string,
        newName: value.newName as string,
      }));
      case 'git.deleteBranch': return this.write(value, target => this.runner.deleteBranch(target, {
        name: value.name as string,
        force: value.force as boolean | undefined,
      }));
      case 'git.log': return this.read(value, target => this.runner.log(target, {
        limit: value.limit as number | undefined,
        query: value.query as string | undefined,
        branchOrAll: value.branchOrAll as string | undefined,
        path: value.path as string | undefined,
      }));
      case 'git.commitDetail': return this.read(value, target => this.runner.commitDetail(target, { hash: value.hash as string }));
      case 'git.commitFileDiff': return this.read(value, target => this.runner.commitFileDiff(target, {
        hash: value.hash as string,
        path: value.path as string,
      }));
      case 'git.candidates': return this.read(value, target => this.runner.candidates(target, value.source as string, value.query as string | undefined));
      case 'git.fetch': return this.write(value, target => this.runner.fetch(target));
      case 'git.pull': return this.write(value, target => this.runner.pull(target, value.strategy as 'ff-only' | 'rebase' | 'merge'));
      case 'git.push': return this.write(value, target => this.runner.push(target, value.setUpstream as boolean));
      case 'git.switchBranch': return this.write(value, target => this.runner.switchBranch(target, value.branch as string));
      case 'git.stage': return this.write(value, async target => {
        const localIgnoreRules = await this.localIgnoreStore.get(target.id);
        return this.runner.stage(target, {
          paths: value.paths as string[] | undefined,
          all: value.all as boolean | undefined,
          excludeConflicted: value.excludeConflicted as boolean | undefined,
          allowConflicted: value.allowConflicted as boolean | undefined,
          respectLocalIgnore: value.respectLocalIgnore as boolean | undefined,
          ...(localIgnoreRules ? { localIgnoreRules } : {}),
        });
      });
      case 'git.unstage': return this.write(value, target => this.runner.unstage(target, { paths: value.paths as string[] | undefined, all: value.all as boolean | undefined }));
      case 'git.discard': return this.write(value, target => this.runner.discard(target, {
        paths: value.paths as string[] | undefined,
        all: value.all as boolean | undefined,
        includeUntracked: value.includeUntracked as boolean | undefined,
        expectedSnapshots: value.expectedSnapshots as Record<string, string> | undefined,
        targetKinds: value.targetKinds as Record<string, 'tracked' | 'untracked'> | undefined,
      }));
      case 'git.applyPatch': return this.write(value, target => this.runner.applyPatch(target, {
        patch: value.patch as string,
        target: value.target as 'stage' | 'unstage' | 'discard',
        expectedSnapshotToken: value.expectedSnapshotToken as string | undefined,
      }));
      case 'git.resolveConflict': return this.write(value, target => this.runner.resolveConflict(target, {
        path: value.path as string,
        strategy: value.strategy as { kind: 'content'; content: string } | { kind: 'ours' } | { kind: 'theirs' } | { kind: 'remove' },
        expectedSnapshotToken: value.expectedSnapshotToken as string | undefined,
      }));
      case 'git.commit': return this.write(value, target => this.runner.commit(target, {
        message: value.message as string,
        amend: value.amend as boolean | undefined,
        allowEmpty: value.allowEmpty as boolean | undefined,
      }));
      case 'git.cherryPick': return this.write(value, target => this.runner.cherryPick(target, value.commits as string[], value.recordOrigin as boolean));
      case 'git.continueOperation': return this.write(value, target => this.runner.continueOperation(target));
      case 'git.abortOperation': return this.write(value, target => this.runner.abortOperation(target));
      case 'git.skipOperation': return this.write(value, target => this.runner.skipOperation(target));
    }
  }

  /** AE1: the selection holds the work tree's top level, so a subdirectory registers the repository itself. */
  private async choose(windowId: number, projectId: string | undefined): Promise<Result<GitSelection>> {
    let directory: string | null;
    try { directory = await this.ports.chooseDirectory(windowId, projectId); }
    catch { return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '目录选择器不可用。' } }; }
    if (!directory || !path.isAbsolute(directory) || this.closing || !this.ports.isWindowAlive(windowId))
      return success({ canceled: true, selectionId: null, displayPath: null });
    const root = await this.runner.resolveRoot(directory); if (!root.ok) return root;
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
    const selectionId = randomUUID();
    this.selections.set(selectionId, { windowId, root: root.value });
    return success({ canceled: false, selectionId, displayPath: root.value });
  }

  private async read<T>(value: Record<string, unknown>, run: (target: GitTarget) => Promise<Result<T>>): Promise<Result<T>> {
    const repo = await this.target(value.repositoryId as string);
    return repo.ok ? run(repo.value) : repo;
  }

  /** Every write may have changed the repository, so windows showing it re-read its status. */
  private async write(value: Record<string, unknown>, run: (target: GitTarget) => Promise<GitOperationResult>): Promise<Result<GitOperationResult>> {
    const repo = await this.target(value.repositoryId as string); if (!repo.ok) return repo;
    // A quit that started during the lookup must not queue new work behind the drain.
    if (this.closing) return unavailable();
    const result = await run(repo.value);
    if (!this.closing) this.ports.broadcast(GIT_CHANGED_CHANNEL,
      { type: 'git.changed', projectId: repo.value.projectId, repositoryId: repo.value.id, reason: 'operation' } satisfies GitChanged);
    return success(result);
  }

  private target(repositoryId: string): Promise<Result<GitRepository>> { return this.core('git.get', { repositoryId }); }

  private async core<T>(operation: GitCoreOperation, input: unknown): Promise<Result<T>> {
    try {
      return (parseGitCoreReply(operation, await this.ports.request(operation, structuredClone(input)), input)
        ?? interruptedGitCore(operation)) as Result<T>;
    } catch { return interruptedGitCore(operation); }
  }
}
