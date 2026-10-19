import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { taskRecurrenceSchema, setTaskRecurrenceSchema, undoRecurrenceCompletionSchema } from './task-recurrence';
import { instantSchema, taskDateSchema } from './task-dates';

export const TASK_CONTRACT_VERSION = '0.6.0' as const;
export const TASK_TITLE_MAX_CODE_POINTS = 500;
const titleSchema = z.string().trim().min(1, '任务标题不能为空。')
  .refine((value) => [...value].length <= TASK_TITLE_MAX_CODE_POINTS, '任务标题最多 500 个 Unicode 码点。')
  .refine((value) => !value.includes('\0'), '任务标题不能包含 NUL。');

const subtaskFields = { id: taskIdSchema, title: titleSchema, createdAt: instantSchema, updatedAt: instantSchema };
export const subtaskSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...subtaskFields, status: z.literal('open'), completedAt: z.null() }),
  z.strictObject({ ...subtaskFields, status: z.literal('completed'), completedAt: instantSchema }),
]);
export type Subtask = z.infer<typeof subtaskSchema>;
export const newSubtaskId = (): string => crypto.randomUUID();

const taskFields = {
  id: taskIdSchema, title: titleSchema,
  recurrence: taskRecurrenceSchema.nullable(), canUndoRecurrence: z.boolean(),
  subtasks: z.array(subtaskSchema).refine((items) => new Set(items.map((item) => item.id)).size === items.length,
    '子任务 ID 不能重复。'),
  projectId: taskIdSchema.nullable(), listIds: z.array(taskIdSchema)
    .refine((ids) => ids.every((id, index) => index === 0 || ids[index - 1]! < id), '清单 ID 必须唯一并按升序排列。'),
  planned: taskDateSchema.nullable(), due: taskDateSchema.nullable(),
  createdAt: instantSchema, updatedAt: instantSchema, revision: revisionSchema,
};
export const taskSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...taskFields, status: z.literal('open'), completedAt: z.null() }),
  z.strictObject({ ...taskFields, status: z.literal('completed'), completedAt: instantSchema }),
]).refine((task) => task.subtasks.every((item) => item.id !== task.id)
  && (!task.subtasks.length || (task.status === 'completed') === task.subtasks.every((item) => item.status === 'completed')),
  '父任务状态必须与子任务一致，且父子 ID 不同。')
  .refine((task) => !task.canUndoRecurrence || task.recurrence !== null, '只有重复任务可以撤销本期完成。');
export type Task = z.infer<typeof taskSchema>;

export const createTaskSchema = z.strictObject({
  id: taskIdSchema, title: titleSchema,
  projectId: taskIdSchema.nullable().optional(),
  listIds: z.array(taskIdSchema).refine((ids) => new Set(ids).size === ids.length, '清单不能重复。').default([]),
  planned: taskDateSchema.nullable().optional(), due: taskDateSchema.nullable().optional(),
});
export const getTaskSchema = z.strictObject({ id: taskIdSchema });
export const taskChangesSchema = z.strictObject({
  title: titleSchema.optional(), planned: taskDateSchema.nullable().optional(), due: taskDateSchema.nullable().optional(),
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请至少提供一个待修改字段。');
export const updateTaskSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, changes: taskChangesSchema,
  recurrenceScope: z.enum(['current', 'series']).optional() });
export const setTaskCompletedSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, completed: z.boolean() });
export const setTaskProjectSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, projectId: taskIdSchema.nullable() });
export const setTaskListMembershipSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  listId: taskIdSchema, member: z.boolean() });

const subtaskMutationFields = { id: taskIdSchema, expectedRevision: revisionSchema, subtaskId: taskIdSchema };
export const createSubtaskSchema = z.strictObject({ ...subtaskMutationFields, title: titleSchema })
  .refine((value) => value.id !== value.subtaskId, '父任务与子任务不能使用同一个 ID。');
export const updateSubtaskSchema = z.strictObject({ ...subtaskMutationFields, title: titleSchema });
export const setSubtaskCompletedSchema = z.strictObject({ ...subtaskMutationFields, completed: z.boolean() });
export const deleteSubtaskSchema = z.strictObject(subtaskMutationFields);
export const reorderSubtasksSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  subtaskIds: z.array(taskIdSchema).refine((ids) => new Set(ids).size === ids.length, '子任务 ID 不能重复。') });

const filterSchema = z.enum(['open', 'completed', 'all']);
export const taskViewSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('inbox'), projectId: taskIdSchema.nullable() }),
  z.strictObject({ kind: z.literal('project'), projectId: taskIdSchema }),
  z.strictObject({ kind: z.literal('list'), listId: taskIdSchema }),
  z.strictObject({ kind: z.literal('milestone'), milestoneId: taskIdSchema }),
]);
export type TaskView = z.infer<typeof taskViewSchema>;
// Keyset cursor binds the entire query, not page size. UI passes it unchanged.
export const taskCursorSchema = z.strictObject({ filter: filterSchema, view: taskViewSchema.default({ kind: 'all' }),
  includeArchived: z.boolean().default(false), createdAt: instantSchema, id: taskIdSchema });
export const listTasksSchema = z.strictObject({
  status: filterSchema.default('open'), limit: z.number().int().min(1).max(200).default(50),
  view: taskViewSchema.default({ kind: 'all' }), includeArchived: z.boolean().default(false),
  cursor: taskCursorSchema.nullable().optional(),
}).refine((value) => !value.cursor || (value.cursor.filter === value.status
  && JSON.stringify(value.cursor.view) === JSON.stringify(value.view) && value.cursor.includeArchived === value.includeArchived),
  '切换筛选条件后请从第一页重新查询。');

export type CreateTaskInput = z.input<typeof createTaskSchema>;
export type UpdateTaskInput = z.input<typeof updateTaskSchema>;
export type SetTaskCompletedInput = z.input<typeof setTaskCompletedSchema>;
export type ListTasksInput = z.input<typeof listTasksSchema>;
export const taskPageSchema = z.strictObject({ items: z.array(taskSchema).max(200), nextCursor: taskCursorSchema.nullable() });
export type TaskPage = z.infer<typeof taskPageSchema>;
export const taskChangedEventSchema = z.strictObject({
  type: z.literal('task.changed'), taskId: taskIdSchema, revision: revisionSchema,
  reason: z.enum(['created', 'updated', 'completed', 'reopened', 'organized', 'subtasks', 'recurrence', 'notes']),
});
export type TaskChangedEvent = z.infer<typeof taskChangedEventSchema>;

/** Manual tasks, optional recurrence, project and multiple list associations. */
export interface TasksClient {
  create(input: CreateTaskInput): Promise<Result<Task>>;
  get(input: { id: string }): Promise<Result<Task>>;
  list(input?: ListTasksInput): Promise<Result<TaskPage>>;
  update(input: UpdateTaskInput): Promise<Result<Task>>;
  setCompleted(input: SetTaskCompletedInput): Promise<Result<Task>>;
  setRecurrence(input: z.input<typeof setTaskRecurrenceSchema>): Promise<Result<Task>>;
  undoRecurrenceCompletion(input: z.input<typeof undoRecurrenceCompletionSchema>): Promise<Result<Task>>;
  setProject(input: z.input<typeof setTaskProjectSchema>): Promise<Result<Task>>;
  setListMembership(input: z.input<typeof setTaskListMembershipSchema>): Promise<Result<Task>>;
  createSubtask(input: z.input<typeof createSubtaskSchema>): Promise<Result<Task>>;
  updateSubtask(input: z.input<typeof updateSubtaskSchema>): Promise<Result<Task>>;
  setSubtaskCompleted(input: z.input<typeof setSubtaskCompletedSchema>): Promise<Result<Task>>;
  deleteSubtask(input: z.input<typeof deleteSubtaskSchema>): Promise<Result<Task>>;
  reorderSubtasks(input: z.input<typeof reorderSubtasksSchema>): Promise<Result<Task>>;
  subscribe(listener: (event: TaskChangedEvent) => void): () => void;
}
