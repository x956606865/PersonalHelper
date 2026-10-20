import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { civilDateSchema, timeZoneSchema } from './task-dates';

export const TODAY_ORDERING_CONTRACT_VERSION = '0.1.0' as const;
export const todayOrderingContextSchema = z.strictObject({ date: civilDateSchema, timeZone: timeZoneSchema });
export type TodayOrderingContext = z.infer<typeof todayOrderingContextSchema>;
export const todayOrderingRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const todayTaskIdsSchema = z.array(taskIdSchema)
  .refine(ids => new Set(ids).size === ids.length, '每个任务 ID 只能出现一次。');
export const todayTaskOrderSchema = z.strictObject({ revision: todayOrderingRevisionSchema });
export const reorderTodayTasksSchema = todayOrderingContextSchema.extend({
  expectedRevision: todayOrderingRevisionSchema, taskIds: todayTaskIdsSchema,
});
export const todayOrderingResultSchema = todayOrderingContextSchema.extend({
  revision: todayOrderingRevisionSchema, taskIds: todayTaskIdsSchema,
});
export const todayOrderingChangedEventSchema = todayOrderingContextSchema.extend({
  type: z.literal('today-ordering.changed'), revision: revisionSchema,
});
export type ReorderTodayTasksInput = z.input<typeof reorderTodayTasksSchema>;
export type TodayOrderingResult = z.infer<typeof todayOrderingResultSchema>;
export type TodayOrderingChangedEvent = z.infer<typeof todayOrderingChangedEventSchema>;

/** Submit the complete todayTasks permutation with its captured context and ordering revision. */
export interface TodayOrderingClient {
  reorder(input: ReorderTodayTasksInput): Promise<Result<TodayOrderingResult>>;
}
