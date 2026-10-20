import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { reorderTodayTasksSchema, todayOrderingContextSchema, todayOrderingResultSchema } from './today-ordering';
import type { TodayOrderingResult } from './today-ordering';

export const todayOrderingOperationSchema = z.enum(['todayOrdering.reorder']);
export type TodayOrderingOperation = z.infer<typeof todayOrderingOperationSchema>;
export const todayOrderingChannels = { 'todayOrdering.reorder': 'today-ordering:reorder', changed: 'today-ordering:changed' } as const;
const replySchema = resultSchema(todayOrderingResultSchema);
export function validateTodayOrderingInput(_operation: TodayOrderingOperation, input: unknown): Result<unknown> {
  return validate(reorderTodayTasksSchema, input);
}
export function parseTodayOrderingReply(_operation: TodayOrderingOperation, input: unknown): Result<TodayOrderingResult> | undefined {
  const parsed = replySchema.safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (!reply.ok && reply.error.code === 'TODAY_ORDERING_CONFLICT'
    && !todayOrderingContextSchema.safeParse({ date: reply.error.date, timeZone: reply.error.timeZone }).success) return undefined;
  return reply;
}
