import type { GitClient, GitCommit, GitOperationResult } from '../contracts/git';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';
import { createMockWorkspaceClient } from '../mocks/workspace';

/**
 * A lost reply after a git write may still have changed the repository, so the answer comes from reading
 * the status again, never from repeating the operation.
 */
export async function operateAndConfirm(client: GitClient, repositoryId: string, operate: () => Promise<Result<GitOperationResult>>):
  Promise<{ result: GitOperationResult | null; settledByRead: boolean }> {
  const result = await operate();
  if (result.ok) return { result: result.value, settledByRead: false };
  if (result.error.writeOutcome !== 'unknown') return { result: null, settledByRead: false };
  const status = await client.status({ repositoryId });
  return { result: status.ok ? { kind: 'done', status: status.value } : null, settledByRead: true };
}

/** One line a Git panel would show after an operation. */
export function describeResult(result: GitOperationResult): string {
  switch (result.kind) {
    case 'done': return result.status.state === 'ready'
      ? `完成：${result.status.branch ?? '分离头指针'}，领先 ${result.status.ahead ?? '-'}、落后 ${result.status.behind ?? '-'}` : '完成，但仓库已不可用';
    case 'needs-choice': return result.choice === 'pull-strategy'
      ? `与 ${result.branch} 已分叉，请选择 rebase 或 merge` : `没有上游，确认后推送到 ${result.remote}/${result.branch} 并建立关联`;
    case 'conflict': return `${result.operation} 冲突：${result.files.join('、') || '（无冲突文件，提交为空）'}`;
    case 'rejected': return `未执行：${result.message}`;
  }
}

export interface GitExampleReport {
  registered: { name: string; root: string };
  duplicate: string;
  candidates: string[];
  steps: string[];
  lastCommand: string | null;
}

/** Runs the UI-side flow against the shared Mock; pass `window.reiPanel.git` for the real core. */
export async function runGitExample(log: (line: string) => void = console.log): Promise<GitExampleReport> {
  const root = '/Users/me/work/panel';
  const commit = (n: number, subject: string): GitCommit =>
    ({ hash: String(n).repeat(40), shortHash: String(n).repeat(7), author: '同事', date: `2026-10-2${n}T10:00:00+08:00`, subject });
  const workspace = createMockWorkspaceClient({ git: {
    directories: [`${root}/src`, root],
    repositories: [{ root, branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2,
      localBranches: [{ name: 'main', upstream: 'origin/main' }], remoteBranches: ['origin/main', 'origin/release'],
      candidates: { 'origin/release': [commit(3, 'fix: 登录超时'), commit(2, 'feat: 导出'), commit(1, 'chore: 依赖')] },
      conflicts: { [commit(2, '').hash]: ['src/export.ts'] } }],
  } });
  const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error.code); return result.value; };
  const git = workspace.git;
  const unsubscribe = git.subscribe(event => log(`git.changed: ${event.reason}`));
  const project = take(await workspace.projects.create({ id: newTaskId(), name: 'reiPanel' }));

  // 1. The directory comes from the native dialog only; a subdirectory registers its repository root.
  const selection = take(await git.chooseRepository());
  const repo = take(await git.register({ id: newTaskId(), projectId: project.id, selectionId: selection.selectionId! }));
  log(`registered ${repo.name} at ${repo.root}`);
  const again = await git.register({ id: newTaskId(), projectId: project.id, selectionId: take(await git.chooseRepository()).selectionId! });
  const duplicate = again.ok ? 'ok' : again.error.code;
  const repositoryId = repo.id;
  const steps: string[] = [];
  const run = async (label: string, operate: () => Promise<Result<GitOperationResult>>) => {
    const { result } = await operateAndConfirm(git, repositoryId, operate);
    const line = `${label} → ${result ? describeResult(result) : '失败'}`;
    steps.push(line); log(line);
    return result;
  };

  // 2. Pull is fast-forward only; a divergence asks, and the choice applies to this one call.
  const pulled = await run('pull', () => git.pull({ repositoryId }));
  if (pulled?.kind === 'needs-choice') await run('pull --rebase', () => git.pull({ repositoryId, strategy: 'rebase' }));

  // 3. Pick from another branch: ticked newest first, applied oldest first; a conflict stops the sequence.
  const candidates = take(await git.candidates({ repositoryId, source: 'origin/release' }));
  const picked = await run('cherry-pick', () => git.cherryPick({ repositoryId, commits: candidates.map(item => item.hash) }));
  if (picked?.kind === 'conflict') {
    await run('abort', () => git.abortOperation({ repositoryId }));
    await run('cherry-pick', () => git.cherryPick({ repositoryId, commits: candidates.map(item => item.hash), recordOrigin: true }));
    // The user resolves src/export.ts in their editor, stages it, then presses "已在外部解决，继续".
    await run('continue', () => git.continueOperation({ repositoryId }));
  }

  // 4. Push to the upstream; never forced.
  await run('push', () => git.push({ repositoryId }));
  const output = take(await git.lastOutput({ repositoryId }));
  unsubscribe();
  return { registered: { name: repo.name, root: repo.root }, duplicate, candidates: candidates.map(item => item.subject), steps,
    lastCommand: output?.command ?? null };
}
