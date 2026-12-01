import type { ProjectGroup, ProjectGroupsClient } from '../contracts/project-groups';
import {
  interruptedProjectGroups,
  parseProjectGroupsChanged,
  parseProjectGroupsReply,
  validateProjectGroupsInput,
} from '../contracts/project-groups-wire';
import type { ProjectGroupsOperation } from '../contracts/project-groups-wire';
import type { Result } from '../contracts/result';

export function createProjectGroupsClient(transport: {
  invoke(operation: ProjectGroupsOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (payload: unknown) => void): () => void;
}): ProjectGroupsClient {
  async function request<T>(operation: ProjectGroupsOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateProjectGroupsInput(operation, input);
    if (!parsed.ok) return parsed;
    try {
      const reply = await transport.invoke(operation, structuredClone(parsed.value));
      return (parseProjectGroupsReply(operation, reply) ?? interruptedProjectGroups(operation)) as Result<T>;
    } catch {
      return interruptedProjectGroups(operation);
    }
  }

  return {
    list: () => request<ProjectGroup[]>('projectGroups.list', {}),
    create: (input) => request<ProjectGroup>('projectGroups.create', input),
    update: (input) => request<ProjectGroup>('projectGroups.update', input),
    delete: (input) => request<{ id: string }>('projectGroups.delete', input),
    reorder: (input) => request<ProjectGroup[]>('projectGroups.reorder', input),
    subscribe: (listener) =>
      transport.onChanged((payload) => {
        const groups = parseProjectGroupsChanged(payload);
        if (groups) listener(groups);
      }),
  };
}
