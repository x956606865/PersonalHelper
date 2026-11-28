import { gitChangedSchema } from '../contracts/git';
import type { GitClient } from '../contracts/git';
import { interruptedGit, parseGitReply, validateGitInput } from '../contracts/git-wire';
import type { GitOperation } from '../contracts/git-wire';
import type { Result } from '../contracts/result';

export function createGitClient(transport: {
  invoke(operation: GitOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): GitClient {
  async function request<T>(operation: GitOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateGitInput(operation, input);
    if (!parsed.ok) return parsed;
    const bound = structuredClone(parsed.value);
    try {
      return (parseGitReply(operation, await transport.invoke(operation, structuredClone(bound)), bound)
        ?? interruptedGit(operation)) as Result<T>;
    } catch { return interruptedGit(operation); }
  }
  return {
    chooseRepository: (input = {}) => request('git.chooseRepository', input),
    register: input => request('git.register', input),
    registerProjectDirectory: input => request('git.registerProjectDirectory', input),
    rename: input => request('git.rename', input),
    unregister: input => request('git.unregister', input),
    list: input => request('git.list', input),
    status: input => request('git.status', input),
    changes: input => request('git.changes', input),
    headCommitMessage: input => request('git.headCommitMessage', input),
    diff: input => request('git.diff', input),
    readConflict: input => request('git.readConflict', input),
    stashList: input => request('git.stashList', input),
    stashShow: input => request('git.stashShow', input),
    stashPush: input => request('git.stashPush', input),
    stashApply: input => request('git.stashApply', input),
    stashPop: input => request('git.stashPop', input),
    stashDrop: input => request('git.stashDrop', input),
    branches: input => request('git.branches', input),
    createBranch: input => request('git.createBranch', input),
    renameBranch: input => request('git.renameBranch', input),
    deleteBranch: input => request('git.deleteBranch', input),
    log: input => request('git.log', input),
    commitDetail: input => request('git.commitDetail', input),
    commitFileDiff: input => request('git.commitFileDiff', input),
    candidates: input => request('git.candidates', input),
    fetch: input => request('git.fetch', input),
    pull: input => request('git.pull', input),
    push: input => request('git.push', input),
    switchBranch: input => request('git.switchBranch', input),
    stage: input => request('git.stage', input),
    unstage: input => request('git.unstage', input),
    discard: input => request('git.discard', input),
    applyPatch: input => request('git.applyPatch', input),
    resolveConflict: input => request('git.resolveConflict', input),
    commit: input => request('git.commit', input),
    cherryPick: input => request('git.cherryPick', input),
    continueOperation: input => request('git.continueOperation', input),
    abortOperation: input => request('git.abortOperation', input),
    skipOperation: input => request('git.skipOperation', input),
    lastOutput: input => request('git.lastOutput', input),
    getLocalIgnore: input => request('git.getLocalIgnore', input),
    setLocalIgnore: input => request('git.setLocalIgnore', input),
    subscribe: listener => transport.onChanged(raw => {
      const event = gitChangedSchema.safeParse(raw);
      if (!event.success) return;
      try { listener(event.data); } catch {}
    }),
  };
}
