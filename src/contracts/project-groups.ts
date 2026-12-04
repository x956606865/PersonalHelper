import { z } from 'zod';
import { newTaskId, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const PROJECT_GROUPS_CONTRACT_VERSION = '0.1.0' as const;
export const PROJECT_GROUP_LIMITS = {
  groups: 100,
  name: 80,
  members: 20,
} as const;

/** WORKSPACE-R4: ordered module tabs inside the project/group workspace perspective. */
export const workspaceTabs = [
  'overview',
  'tasks',
  'git',
  'services',
  'backgroundServices',
  'env',
  'http',
  'database',
  'terminal',
  'docs',
  'tables',
] as const;
export type WorkspaceTab = typeof workspaceTabs[number];

export const hideableWorkspaceTabs = [
  'tasks',
  'git',
  'services',
  'backgroundServices',
  'env',
  'http',
  'database',
  'terminal',
  'docs',
  'tables',
] as const;
export type HideableWorkspaceTab = typeof hideableWorkspaceTabs[number];

export const newProjectGroupId = (): string => newTaskId();

export const projectGroupNameSchema = z
  .string()
  .trim()
  .min(1, '项目组名称不能为空。')
  .max(PROJECT_GROUP_LIMITS.name, `项目组名称最多 ${PROJECT_GROUP_LIMITS.name} 个字符。`)
  .refine((value) => !/[\0\r\n]/.test(value), '项目组名称不能包含换行或空字符。');

const memberIdsSchema = z
  .array(taskIdSchema)
  .min(1, '请至少选择一个成员项目。')
  .max(PROJECT_GROUP_LIMITS.members, `一个项目组最多包含 ${PROJECT_GROUP_LIMITS.members} 个项目。`)
  .refine((ids) => new Set(ids).size === ids.length, '成员项目不能重复。');

const hiddenTabsSchema = z
  .array(z.enum(hideableWorkspaceTabs))
  .max(hideableWorkspaceTabs.length)
  .refine((tabs) => new Set(tabs).size === tabs.length, '隐藏模块不能重复。');

const projectApiShareSchema = z.strictObject({
  sourceProjectId: taskIdSchema,
  consumerProjectId: taskIdSchema,
  folderIds: z.array(z.uuid()).min(1, '请选择至少一个接口目录。')
    .refine(ids => new Set(ids).size === ids.length, '接口目录不能重复。').nullable(),
}).refine(share => share.sourceProjectId !== share.consumerProjectId, '请选择两个不同的项目。');
export type ProjectApiShare = z.infer<typeof projectApiShareSchema>;

const sharesSchema = z.array(projectApiShareSchema).refine(shares =>
  new Set(shares.map(s => s.sourceProjectId + ':' + s.consumerProjectId)).size === shares.length, '同一方向的共享不能重复。');

export function memberApiShares(shares: ProjectApiShare[], members: string[]) {
  return shares.filter(s => members.includes(s.sourceProjectId) && members.includes(s.consumerProjectId));
}

const groupBaseFields = {
  id: taskIdSchema,
  name: projectGroupNameSchema,
  projectIds: memberIdsSchema,
  primaryProjectId: taskIdSchema,
  hiddenTabs: hiddenTabsSchema.default([]),
  apiShares: sharesSchema.optional(),
};

function validateShareMembers(value: {projectIds: string[]; apiShares?: ProjectApiShare[]}) {
  return !value.apiShares || memberApiShares(value.apiShares, value.projectIds).length === value.apiShares.length;
}
const shareMemberIssue = { message: '接口共享双方必须是当前组的成员。', path: ['apiShares'] };

function validatePrimaryMember<T extends { projectIds: string[]; primaryProjectId: string }>(value: T): boolean {
  return value.projectIds.includes(value.primaryProjectId);
}

/** WORKSPACE-R1: stored project group record. */
export const projectGroupSchema = z
  .strictObject({
    ...groupBaseFields,
    updatedAt: instantSchema,
  })
  .refine(validateShareMembers, shareMemberIssue)
  .refine(validatePrimaryMember, { message: '默认主项目必须属于组内成员项目。', path: ['primaryProjectId'] });
export type ProjectGroup = z.infer<typeof projectGroupSchema>;

export const createProjectGroupSchema = z
  .strictObject(groupBaseFields)
  .refine(validateShareMembers, shareMemberIssue)
  .refine(validatePrimaryMember, { message: '默认主项目必须属于组内成员项目。', path: ['primaryProjectId'] });
export type CreateProjectGroupInput = z.input<typeof createProjectGroupSchema>;

export const updateProjectGroupSchema = createProjectGroupSchema;
export type UpdateProjectGroupInput = z.input<typeof updateProjectGroupSchema>;

export const deleteProjectGroupSchema = z.strictObject({
  id: taskIdSchema,
});
export type DeleteProjectGroupInput = z.input<typeof deleteProjectGroupSchema>;

export const reorderProjectGroupsSchema = z.strictObject({
  groupIds: z
    .array(taskIdSchema)
    .max(PROJECT_GROUP_LIMITS.groups)
    .refine((ids) => new Set(ids).size === ids.length, '项目组排序列表不能包含重复项。'),
});
export type ReorderProjectGroupsInput = z.input<typeof reorderProjectGroupsSchema>;

export const projectGroupsListSchema = z
  .array(projectGroupSchema)
  .max(PROJECT_GROUP_LIMITS.groups)
  .refine((groups) => new Set(groups.map((g) => g.id)).size === groups.length, '项目组 ID 不能重复。');

/** On-disk shape of `userData/project-groups.json` (WORKSPACE-R1). */
export const projectGroupsFileSchema = z.strictObject({
  version: z.literal(1),
  groups: projectGroupsListSchema,
});
export type ProjectGroupsFile = z.infer<typeof projectGroupsFileSchema>;

/** WORKSPACE-R3: either an explicit multi-project group or a single ungrouped project. */
export const workspaceTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('group'), groupId: taskIdSchema }),
  z.strictObject({ kind: z.literal('project'), projectId: taskIdSchema }),
]);
export type WorkspaceTarget = z.infer<typeof workspaceTargetSchema>;

export interface ProjectGroupsClient {
  list(): Promise<Result<ProjectGroup[]>>;
  create(input: CreateProjectGroupInput): Promise<Result<ProjectGroup>>;
  update(input: UpdateProjectGroupInput): Promise<Result<ProjectGroup>>;
  delete(input: DeleteProjectGroupInput): Promise<Result<{ id: string }>>;
  reorder(input: ReorderProjectGroupsInput): Promise<Result<ProjectGroup[]>>;
  subscribe(listener: (groups: ProjectGroup[]) => void): () => void;
}
