import { z } from 'zod';
import { Temporal } from '@js-temporal/polyfill';
import { civilDateSchema } from './task-dates';
import { revisionSchema, taskIdSchema } from './result';

const interval = z.number().int().min(1).max(10_000);
const weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7)
  .refine((days) => new Set(days).size === days.length, '星期几不能重复。')
  .transform((days) => [...days].sort((a, b) => a - b));
export const recurrenceRuleSchema = z.strictObject({
  mode: z.enum(['fixed', 'after_completion']),
  anchor: z.enum(['planned', 'due']),
  schedule: z.discriminatedUnion('unit', [
    z.strictObject({ unit: z.literal('day'), interval }),
    z.strictObject({ unit: z.literal('week'), interval, weekdays: weekdays.optional() }),
    z.strictObject({ unit: z.literal('month'), interval }),
    z.strictObject({ unit: z.literal('year'), interval }),
  ]),
  end: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('never') }),
    z.strictObject({ kind: z.literal('until'), date: civilDateSchema }),
    z.strictObject({ kind: z.literal('count'), count: z.number().int().min(1).max(1_000_000) }),
  ]),
}).refine((rule) => rule.mode === 'fixed' || rule.schedule.unit !== 'week' || rule.schedule.weekdays === undefined,
  '按完成时间间隔不选择固定星期几。');
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;

const localTimeSchema = z.string().regex(/^\d{2}:\d{2}:\d{2}\.\d{3}$/).refine((value) => {
  try { return Temporal.PlainTime.from(value).toString({ fractionalSecondDigits: 3 }) === value; } catch { return false; }
});
// Templates retain the original civil day and clock time, even after month-end/DST adjustment.
export const taskRecurrenceSchema = z.strictObject({
  rule: recurrenceRuleSchema,
  anchorDate: civilDateSchema,
  anchorTime: localTimeSchema.nullable(),
  companion: z.strictObject({ dayOffset: z.number().int().min(-3_652_058).max(3_652_058), time: localTimeSchema.nullable() }).nullable(),
  scheduledDate: civilDateSchema,
  completedCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  ended: z.boolean(),
}).refine((state) => state.rule.end.kind === 'count'
  ? state.completedCount <= state.rule.end.count && state.ended === (state.completedCount === state.rule.end.count)
  : state.rule.end.kind !== 'never' || !state.ended, '重复计次与结束状态不一致。');
export type TaskRecurrence = z.infer<typeof taskRecurrenceSchema>;
export const setTaskRecurrenceSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  rule: recurrenceRuleSchema.nullable() });
export const undoRecurrenceCompletionSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
