import { z } from 'zod';
import { projectOverviewSchema } from '../contracts/milestones';
import { resultSchema } from '../contracts/result';
import type { Result } from '../contracts/result';
import { projectSchema, projectLinksSchema, projectPageSchema, taskListSchema, taskListPageSchema, deletedTaskListSchema,
  projectChangedEventSchema, taskListChangedEventSchema } from '../contracts/organization';
import type { ProjectsClient, TaskListsClient } from '../contracts/organization';
import { validateOrganizationInput } from '../contracts/organization-wire';
import type { OrganizationOperation, OrganizationEvent } from '../contracts/organization-wire';
import { unavailable } from '../contracts/task-wire';

interface OrganizationTransport {
  invoke(operation: OrganizationOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}
export function createOrganizationClients(transport: OrganizationTransport): { projects: ProjectsClient; taskLists: TaskListsClient } {
  async function request<T>(operation: OrganizationOperation, input: unknown, schema: z.ZodType<T>): Promise<Result<T>> {
    const parsed = validateOrganizationInput(operation, input); if (!parsed.ok) return parsed;
    try {
      const response = resultSchema(schema).safeParse(await transport.invoke(operation, parsed.value));
      if (response.success) return response.data;
    } catch { /* The operation may already have committed. */ }
    return operation.endsWith('.get') || operation.endsWith('.list') || operation === 'projects.getOverview' || operation === 'projects.getLinks' ? unavailable()
      : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认保存结果，请按原 ID 重新读取。' } };
  }
  function subscribe<E extends OrganizationEvent>(schema: z.ZodType<E>, listener: (event: E) => void): () => void {
    return transport.onChanged((event) => {
      const parsed = schema.safeParse(event); if (!parsed.success) return;
      try { listener(parsed.data); } catch (error) { console.error('Organization subscriber failed:', error); }
    });
  }
  return {
    projects: {
      getOverview: (input) => request('projects.getOverview', input, projectOverviewSchema),
      create: (input) => request('projects.create', input, projectSchema), get: (input) => request('projects.get', input, projectSchema),
      list: (input = {}) => request('projects.list', input, projectPageSchema), update: (input) => request('projects.update', input, projectSchema),
      setArchived: (input) => request('projects.setArchived', input, projectSchema),
      getLinks: (input) => request('projects.getLinks', input, projectLinksSchema),
      setLinks: (input) => request('projects.setLinks', input, projectSchema),
      subscribe: (listener) => subscribe(projectChangedEventSchema, listener),
    },
    taskLists: {
      create: (input) => request('taskLists.create', input, taskListSchema), get: (input) => request('taskLists.get', input, taskListSchema),
      list: (input = {}) => request('taskLists.list', input, taskListPageSchema), update: (input) => request('taskLists.update', input, taskListSchema),
      delete: (input) => request('taskLists.delete', input, deletedTaskListSchema),
      subscribe: (listener) => subscribe(taskListChangedEventSchema, listener),
    },
  };
}
