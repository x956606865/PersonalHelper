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
    branches: input => request('git.branches', input),
    candidates: input => request('git.candidates', input),
    fetch: input => request('git.fetch', input),
    pull: input => request('git.pull', input),
    push: input => request('git.push', input),
    switchBranch: input => request('git.switchBranch', input),
    cherryPick: input => request('git.cherryPick', input),
    continueOperation: input => request('git.continueOperation', input),
    abortOperation: input => request('git.abortOperation', input),
    skipOperation: input => request('git.skipOperation', input),
    lastOutput: input => request('git.lastOutput', input),
    subscribe: listener => transport.onChanged(raw => {
      const event = gitChangedSchema.safeParse(raw);
      if (!event.success) return;
      try { listener(event.data); } catch {}
    }),
  };
}
