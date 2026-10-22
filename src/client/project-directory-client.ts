import type { ProjectDirectoryClient } from '../contracts/organization';
import type { Result } from '../contracts/result';
import { interruptedProjectDirectory, parseProjectDirectoryReply, validateProjectDirectoryInput } from '../contracts/project-directory-wire';
import type { ProjectDirectoryOperation } from '../contracts/project-directory-wire';

export function createProjectDirectoryClient(transport: { invoke(operation: ProjectDirectoryOperation, input: unknown): Promise<unknown> }): ProjectDirectoryClient {
  async function request<T>(operation: ProjectDirectoryOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateProjectDirectoryInput(operation, input); if (!parsed.ok) return parsed;
    const bound = structuredClone(parsed.value);
    try {
      return (parseProjectDirectoryReply(operation, await transport.invoke(operation, structuredClone(bound)), bound)
        ?? interruptedProjectDirectory(operation)) as Result<T>;
    } catch { return interruptedProjectDirectory(operation); }
  }
  return {
    choose: (input = {}) => request('projects.chooseDirectory', input),
    get: input => request('projects.getDirectory', input),
    set: input => request('projects.setDirectory', input),
  };
}
