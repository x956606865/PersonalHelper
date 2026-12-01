import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import {
  createProjectGroupSchema,
  deleteProjectGroupSchema,
  projectGroupSchema,
  projectGroupsListSchema,
  reorderProjectGroupsSchema,
  updateProjectGroupSchema,
} from './project-groups';
import type { ProjectGroup } from './project-groups';

export const projectGroupsInputSchemas = {
  'projectGroups.list': z.strictObject({}),
  'projectGroups.create': createProjectGroupSchema,
  'projectGroups.update': updateProjectGroupSchema,
  'projectGroups.delete': deleteProjectGroupSchema,
  'projectGroups.reorder': reorderProjectGroupsSchema,
} as const;

export type ProjectGroupsOperation = keyof typeof projectGroupsInputSchemas;
export const projectGroupsOperationNames = Object.keys(projectGroupsInputSchemas) as [
  ProjectGroupsOperation,
  ...ProjectGroupsOperation[],
];

export const projectGroupsChannels: Record<ProjectGroupsOperation, string> = {
  'projectGroups.list': 'project-groups:list',
  'projectGroups.create': 'project-groups:create',
  'projectGroups.update': 'project-groups:update',
  'projectGroups.delete': 'project-groups:delete',
  'projectGroups.reorder': 'project-groups:reorder',
};

export const PROJECT_GROUPS_CHANGED_CHANNEL = 'project-groups:changed';

const outputs = {
  'projectGroups.list': projectGroupsListSchema,
  'projectGroups.create': projectGroupSchema,
  'projectGroups.update': projectGroupSchema,
  'projectGroups.delete': z.strictObject({ id: taskIdSchema }),
  'projectGroups.reorder': projectGroupsListSchema,
} as const;

export type ProjectGroupsValue = ProjectGroup[] | ProjectGroup | { id: string };

export function validateProjectGroupsInput(operation: ProjectGroupsOperation, input: unknown): Result<unknown> {
  return validate(projectGroupsInputSchemas[operation] as z.ZodType<unknown>, input);
}

export function parseProjectGroupsReply(operation: ProjectGroupsOperation, input: unknown): Result<ProjectGroupsValue> | undefined {
  const parsed = resultSchema(outputs[operation] as z.ZodType<ProjectGroupsValue>).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function parseProjectGroupsChanged(input: unknown): ProjectGroup[] | undefined {
  const parsed = projectGroupsListSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function interruptedProjectGroups(operation: ProjectGroupsOperation): Result<never> {
  return operation === 'projectGroups.list'
    ? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '项目组配置暂不可用。' } }
    : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认项目组变更是否已保存，请刷新查看。' } };
}
