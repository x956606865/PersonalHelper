import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import type { ProjectOverview } from './milestones';
import { instantSchema } from './task-dates';
import { externalLinkSchema } from './task-notes';

export const ORGANIZATION_CONTRACT_VERSION = '0.4.0' as const;
export const organizationNameSchema = z.string().trim().min(1, '名称不能为空。')
  .refine((value) => [...value].length <= 200, '名称最多 200 个 Unicode 码点。')
  .refine((value) => !value.includes('\0'), '名称不能包含 NUL。');
export const projectCategorySchema = z.enum(['software', 'study', 'travel', 'other']);
export const projectCategories = { software: '软件开发', study: '学习', travel: '旅行', other: '其他' } as const;
const common = { id: taskIdSchema, name: organizationNameSchema, createdAt: instantSchema,
  updatedAt: instantSchema, revision: revisionSchema };
export const projectSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...common, category: projectCategorySchema, status: z.literal('active'), archivedAt: z.null() }),
  z.strictObject({ ...common, category: projectCategorySchema, status: z.literal('archived'), archivedAt: instantSchema }),
]);
export type Project = z.infer<typeof projectSchema>;
export const taskListSchema = z.strictObject({ ...common, projectId: taskIdSchema.nullable() });
export type TaskList = z.infer<typeof taskListSchema>;
export const entityLookupSchema = z.strictObject({ id: taskIdSchema });
const guard = { id: taskIdSchema, expectedRevision: revisionSchema };
export const createProjectSchema = z.strictObject({ id: taskIdSchema, name: organizationNameSchema,
  category: projectCategorySchema.default('other') });
export const updateProjectSchema = z.strictObject({ ...guard, changes: z.strictObject({
  name: organizationNameSchema.optional(), category: projectCategorySchema.optional(),
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请提供待修改字段。') });
export const setProjectArchivedSchema = z.strictObject({ ...guard, archived: z.boolean() });
const projectStatusSchema = z.enum(['active', 'archived', 'all']);
export const projectCursorSchema = z.strictObject({ status: projectStatusSchema, category: projectCategorySchema.nullable(),
  createdAt: instantSchema, id: taskIdSchema });
export const listProjectsSchema = z.strictObject({ status: projectStatusSchema.default('active'),
  category: projectCategorySchema.nullable().default(null), limit: z.number().int().min(1).max(200).default(50),
  cursor: projectCursorSchema.nullable().optional(),
}).refine((value) => !value.cursor || (value.cursor.status === value.status && value.cursor.category === value.category),
  '切换筛选条件后请从第一页查询。');
export const projectPageSchema = z.strictObject({ items: z.array(projectSchema).max(200), nextCursor: projectCursorSchema.nullable() });
export type ProjectPage = z.infer<typeof projectPageSchema>;
export const createTaskListSchema = z.strictObject({ id: taskIdSchema, name: organizationNameSchema,
  projectId: taskIdSchema.nullable().default(null) });
export const updateTaskListSchema = z.strictObject({ ...guard, name: organizationNameSchema });
export const deleteTaskListSchema = z.strictObject(guard);
export const taskListCursorSchema = z.strictObject({ projectId: taskIdSchema.nullable(), createdAt: instantSchema, id: taskIdSchema });
export const listTaskListsSchema = z.strictObject({ projectId: taskIdSchema.nullable().default(null),
  limit: z.number().int().min(1).max(200).default(50), cursor: taskListCursorSchema.nullable().optional(),
}).refine((value) => !value.cursor || value.cursor.projectId === value.projectId, '切换项目后请从第一页查询。');
export const taskListPageSchema = z.strictObject({ items: z.array(taskListSchema).max(200), nextCursor: taskListCursorSchema.nullable() });
export type TaskListPage = z.infer<typeof taskListPageSchema>;
export const deletedTaskListSchema = z.strictObject({ id: taskIdSchema, affectedTaskCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export type DeletedTaskList = z.infer<typeof deletedTaskListSchema>;
export const projectChangedEventSchema = z.strictObject({ type: z.literal('project.changed'), projectId: taskIdSchema,
  revision: revisionSchema, reason: z.enum(['created', 'updated', 'archived', 'restored', 'notes']) });
export type ProjectChangedEvent = z.infer<typeof projectChangedEventSchema>;
export const taskListChangedEventSchema = z.strictObject({ type: z.literal('task-list.changed'), listId: taskIdSchema,
  revision: revisionSchema, reason: z.enum(['created', 'renamed', 'membership', 'deleted']) });
export type TaskListChangedEvent = z.infer<typeof taskListChangedEventSchema>;

/** PROJECT-R31: absolute, resolved by main from the native dialog; never accepted from the renderer. */
export const projectDirectoryPathSchema = z.string().min(2).max(4096).refine((value) => value.startsWith('/') && !value.includes('\0'), '需要绝对路径。');
/** PROJECT-R34: `missing` keeps the setting; main checks the disk on every read. */
export const projectDirectorySchema = z.strictObject({ projectId: taskIdSchema, directory: projectDirectoryPathSchema.nullable(),
  state: z.enum(['none', 'ok', 'missing']) });
export type ProjectDirectory = z.infer<typeof projectDirectorySchema>;
export const projectDirectorySelectionSchema = z.strictObject({
  canceled: z.boolean(), selectionId: taskIdSchema.nullable(), displayPath: z.string().nullable(),
}).refine((value) => value.canceled ? value.selectionId === null && value.displayPath === null
  : value.selectionId !== null && value.displayPath !== null);
export type ProjectDirectorySelection = z.infer<typeof projectDirectorySelectionSchema>;
/** `selectionId: null` clears the home directory. */
export const setProjectDirectorySchema = z.strictObject({ ...guard, selectionId: taskIdSchema.nullable() });

/** PROJECT-R41: links open in the browser; text entries are copied. Text is stored in plain form, so it is not for secrets. */
export const PROJECT_LINK_LIMITS = { items: 50, name: 60, text: 2000 } as const;
const linkNameSchema = z.string().trim().min(1, '名称不能为空。').max(PROJECT_LINK_LIMITS.name, `名称最多 ${PROJECT_LINK_LIMITS.name} 个字符。`)
  .refine((value) => !/[\0\r\n]/.test(value), '名称不能换行。');
export const projectLinkSchema = z.discriminatedUnion('kind', [
  z.strictObject({ id: taskIdSchema, kind: z.literal('link'), name: linkNameSchema, url: externalLinkSchema.shape.url }),
  z.strictObject({ id: taskIdSchema, kind: z.literal('text'), name: linkNameSchema,
    value: z.string().min(1, '内容不能为空。').max(PROJECT_LINK_LIMITS.text, `内容最多 ${PROJECT_LINK_LIMITS.text} 个字符。`)
      .refine((value) => !value.includes('\0') && value.trim().length > 0, '内容不能为空。') }),
]);
export type ProjectLink = z.infer<typeof projectLinkSchema>;
export const projectLinkItemsSchema = z.array(projectLinkSchema).max(PROJECT_LINK_LIMITS.items, `每个项目最多 ${PROJECT_LINK_LIMITS.items} 条。`)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '条目不能重复。');
export const projectLinksSchema = z.strictObject({ projectId: taskIdSchema, items: projectLinkItemsSchema });
export type ProjectLinks = z.infer<typeof projectLinksSchema>;
/** Replaces the whole ordered list; changes the project revision. */
export const setProjectLinksSchema = z.strictObject({ ...guard, items: projectLinkItemsSchema });

export interface ProjectsClient {
  create(input: z.input<typeof createProjectSchema>): Promise<Result<Project>>;
  get(input: { id: string }): Promise<Result<Project>>;
  getOverview(input: { id: string }): Promise<Result<ProjectOverview>>;
  list(input?: z.input<typeof listProjectsSchema>): Promise<Result<ProjectPage>>;
  update(input: z.input<typeof updateProjectSchema>): Promise<Result<Project>>;
  setArchived(input: z.input<typeof setProjectArchivedSchema>): Promise<Result<Project>>;
  /** PROJECT-R41. Changes arrive as `project.changed`/`updated`. */
  getLinks(input: { id: string }): Promise<Result<ProjectLinks>>;
  setLinks(input: z.input<typeof setProjectLinksSchema>): Promise<Result<Project>>;
  subscribe(listener: (event: ProjectChangedEvent) => void): () => void;
}
/** PROJECT-R31—R34: `window.reiPanel.projectDirectory`. Changes arrive as `project.changed`/`updated` on `projects.subscribe`. */
export interface ProjectDirectoryClient {
  /** Opens the native directory dialog; the returned token is single use and bound to this window. */
  choose(input?: { projectId?: string }): Promise<Result<ProjectDirectorySelection>>;
  get(input: { id: string }): Promise<Result<ProjectDirectory>>;
  /** Changes the project revision; `selectionId: null` clears the directory. */
  set(input: z.input<typeof setProjectDirectorySchema>): Promise<Result<Project>>;
}
export interface TaskListsClient {
  create(input: z.input<typeof createTaskListSchema>): Promise<Result<TaskList>>;
  get(input: { id: string }): Promise<Result<TaskList>>;
  list(input?: z.input<typeof listTaskListsSchema>): Promise<Result<TaskListPage>>;
  update(input: z.input<typeof updateTaskListSchema>): Promise<Result<TaskList>>;
  delete(input: z.input<typeof deleteTaskListSchema>): Promise<Result<DeletedTaskList>>;
  subscribe(listener: (event: TaskListChangedEvent) => void): () => void;
}

export const newProjectId = (): string => crypto.randomUUID();
export const newTaskListId = (): string => crypto.randomUUID();
export const newProjectLinkId = (): string => crypto.randomUUID();
