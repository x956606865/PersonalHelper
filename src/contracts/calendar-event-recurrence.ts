import { z } from 'zod';
import { civilDateSchema } from './task-dates';

const interval = z.number().int().min(1).max(10_000);
const uniqueNumbers = (maximum: number) => z.array(z.number().int().min(1).max(maximum)).min(1).max(maximum)
  .refine((values) => new Set(values).size === values.length, '选择项不能重复。')
  .transform((values) => [...values].sort((a, b) => a - b));
export const calendarRecurrenceRuleSchema = z.strictObject({
  schedule: z.discriminatedUnion('unit', [
    z.strictObject({ unit: z.literal('day'), interval }),
    z.strictObject({ unit: z.literal('week'), interval, weekdays: uniqueNumbers(7).optional() }),
    z.strictObject({ unit: z.literal('month'), interval, on: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('month-days'), days: uniqueNumbers(31) }),
      z.strictObject({ kind: z.literal('nth-weekday'), ordinal: z.union([z.literal(-1), z.number().int().min(1).max(5)]),
        weekday: z.number().int().min(1).max(7) }),
    ]).optional() }),
    z.strictObject({ unit: z.literal('year'), interval }),
    z.strictObject({ unit: z.literal('workday'), interval }),
    // CALENDAR-R29: a regular (non-leap) Chinese lunar month and day, every `interval` lunar years.
    z.strictObject({ unit: z.literal('lunar-year'), interval, month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(30) }),
  ]),
  end: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('never') }),
    z.strictObject({ kind: z.literal('until'), date: civilDateSchema }),
    z.strictObject({ kind: z.literal('count'), count: z.number().int().min(1).max(1_000_000) }),
  ]),
});
export type CalendarRecurrenceRule = z.infer<typeof calendarRecurrenceRuleSchema>;
export const calendarOccurrenceRefSchema = z.strictObject({ segmentId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  originalDate: civilDateSchema });
export type CalendarOccurrenceRef = z.infer<typeof calendarOccurrenceRefSchema>;
export const calendarRecurrenceTargetSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('all') }),
  z.strictObject({ scope: z.literal('this'), occurrence: calendarOccurrenceRefSchema }),
  z.strictObject({ scope: z.literal('future'), occurrence: calendarOccurrenceRefSchema }),
]);
export type CalendarRecurrenceTarget = z.infer<typeof calendarRecurrenceTargetSchema>;
export const calendarRecurrenceCoverageSchema = z.strictObject({
  missingYears: z.array(z.number().int().min(1).max(9999)).max(9999)
    .refine((years) => years.every((year, index) => index === 0 || years[index - 1]! < year), '缺失年度必须唯一并排序。'),
  dateRangeExceeded: z.boolean(),
});
export type CalendarRecurrenceCoverage = z.infer<typeof calendarRecurrenceCoverageSchema>;
export const calendarRecurrenceMetadataSchema = z.strictObject({ rule: calendarRecurrenceRuleSchema.nullable(),
  occurrence: calendarOccurrenceRefSchema.nullable(), detached: z.boolean(), truncatedBefore: civilDateSchema.optional(), coverage: calendarRecurrenceCoverageSchema,
}).refine((value) => !value.detached || value.occurrence !== null, '独立例外必须包含实例身份。');
export type CalendarRecurrenceMetadata = z.infer<typeof calendarRecurrenceMetadataSchema>;
export const calendarOccurrenceKey = (ref: CalendarOccurrenceRef): string => `${ref.segmentId}:${ref.originalDate}`;
/** Includes the root ID because segment counters are local to one aggregate. */
export const calendarEventIdentity = (event: { id: string; recurrence: CalendarRecurrenceMetadata | null }): string =>
  event.recurrence?.occurrence ? `${event.id}:${calendarOccurrenceKey(event.recurrence.occurrence)}` : event.id;
