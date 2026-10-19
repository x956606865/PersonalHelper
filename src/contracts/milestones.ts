import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { civilDateSchema, instantSchema } from './task-dates';
import { organizationNameSchema } from './organization';

export const MILESTONES_CONTRACT_VERSION = '0.1.0' as const;
const taskIds = z.array(taskIdSchema).refine((ids) => new Set(ids).size === ids.length, '任务 ID 不能重复。');
const fields = { id: taskIdSchema, projectId: taskIdSchema, title: organizationNameSchema,
  targetDate: civilDateSchema.nullable(), taskIds, revision: revisionSchema, createdAt: instantSchema, updatedAt: instantSchema };
export const milestoneSchema = z.discriminatedUnion('status', [
  z.strictObject({ ...fields, status: z.literal('open'), achievedAt: z.null() }),
  z.strictObject({ ...fields, status: z.literal('achieved'), achievedAt: instantSchema }),
]);
export type Milestone = z.infer<typeof milestoneSchema>;
export const createMilestoneSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema,
  title: organizationNameSchema, targetDate: civilDateSchema.nullable().default(null), taskIds: taskIds.default([]) });
const guard = { id: taskIdSchema, expectedRevision: revisionSchema };
export const updateMilestoneSchema = z.strictObject({ ...guard, changes: z.strictObject({
  title: organizationNameSchema.optional(), targetDate: civilDateSchema.nullable().optional(),
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请提供待修改字段。') });
export const setMilestoneTasksSchema = z.strictObject({ ...guard, taskIds });
export const setMilestoneAchievedSchema = z.strictObject({ ...guard, achieved: z.boolean() });
export const deleteMilestoneSchema = z.strictObject(guard);
export const deletedMilestoneSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema });
export type DeletedMilestone = z.infer<typeof deletedMilestoneSchema>;
const statusSchema = z.enum(['open', 'achieved', 'all']);
export const milestoneCursorSchema = z.strictObject({ projectId: taskIdSchema, status: statusSchema,
  taskId: taskIdSchema.nullable(), createdAt: instantSchema, id: taskIdSchema });
export const listMilestonesSchema = z.strictObject({ projectId: taskIdSchema, status: statusSchema.default('all'),
  taskId: taskIdSchema.nullable().default(null), limit: z.number().int().min(1).max(200).default(50),
  cursor: milestoneCursorSchema.nullable().optional(),
}).refine((v) => !v.cursor || (v.cursor.projectId === v.projectId && v.cursor.status === v.status && v.cursor.taskId === v.taskId),
  '切换筛选条件后请从第一页查询。');
export const milestonePageSchema = z.strictObject({ items: z.array(milestoneSchema).max(200), nextCursor: milestoneCursorSchema.nullable() });
export type MilestonePage = z.infer<typeof milestonePageSchema>;
export const milestoneChangedEventSchema = z.strictObject({ type: z.literal('milestone.changed'), milestoneId: taskIdSchema,
  projectId: taskIdSchema, revision: revisionSchema, reason: z.enum(['created', 'updated', 'membership', 'achieved', 'reopened', 'deleted']) });
export type MilestoneChangedEvent = z.infer<typeof milestoneChangedEventSchema>;
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const projectOverviewSchema = z.strictObject({ projectId: taskIdSchema,
  tasks: z.strictObject({ open: count, completed: count, total: count }).refine((v) => v.total === v.open + v.completed),
  milestones: z.strictObject({ open: count, achieved: count, total: count }).refine((v) => v.total === v.open + v.achieved),
});
export type ProjectOverview = z.infer<typeof projectOverviewSchema>;
export interface MilestonesClient {
  create(input: z.input<typeof createMilestoneSchema>): Promise<Result<Milestone>>;
  get(input: { id: string }): Promise<Result<Milestone>>;
  list(input: z.input<typeof listMilestonesSchema>): Promise<Result<MilestonePage>>;
  update(input: z.input<typeof updateMilestoneSchema>): Promise<Result<Milestone>>;
  setTasks(input: z.input<typeof setMilestoneTasksSchema>): Promise<Result<Milestone>>;
  setAchieved(input: z.input<typeof setMilestoneAchievedSchema>): Promise<Result<Milestone>>;
  delete(input: z.input<typeof deleteMilestoneSchema>): Promise<Result<DeletedMilestone>>;
  subscribe(listener: (event: MilestoneChangedEvent) => void): () => void;
}
export const newMilestoneId = (): string => crypto.randomUUID();
