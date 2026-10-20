import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { success, validate } from './result';
import type { Result } from './result';

function isDate(value: string): boolean {
  try { return Temporal.PlainDate.from(value).toString() === value && !value.startsWith('0000'); }
  catch { return false; }
}

export const civilDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDate, '日期不存在。');
export const instantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => {
    try { return !value.startsWith('0000') && Temporal.Instant.from(value).toString({ fractionalSecondDigits: 3 }) === value; }
    catch { return false; }
  }, '使用有效的 UTC 时间戳，精确到毫秒。');

export const timeZoneSchema = z.string().max(100).refine((value) => {
  // Named IANA zones (including UTC); fixed numeric offsets are not zone identities.
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9._+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(0); return true; }
  catch { return false; }
}, '请选择有效的 IANA 时区。');

export const taskDateSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('date'), date: civilDateSchema }),
  z.strictObject({ kind: z.literal('datetime'), instant: instantSchema, timeZone: timeZoneSchema }),
]);
export type TaskDate = z.infer<typeof taskDateSchema>;
export type TimedTaskDate = Extract<TaskDate, { kind: 'datetime' }>;

const localTimeInputSchema = z.strictObject({
  localDateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).refine((value) => {
    try {
      return !value.startsWith('0000')
        && Temporal.PlainDateTime.from(value).toString({ smallestUnit: 'minute' }) === value;
    } catch { return false; }
  }, '请输入有效的当地日期及分钟。'),
  timeZone: timeZoneSchema,
});

const preciseLocalTimeInputSchema = z.strictObject({
  localDateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/).refine((value) => {
    try {
      return !value.startsWith('0000')
        && Temporal.PlainDateTime.from(value).toString({ fractionalSecondDigits: 3 }) === value;
    } catch { return false; }
  }, '请输入有效的当地日期及完整时间。'),
  timeZone: timeZoneSchema,
});

export type LocalTimeResolution =
  | { kind: 'resolved'; value: TimedTaskDate }
  | { kind: 'ambiguous'; choices: [TimedTaskDate, TimedTaskDate]; offsets: [string, string] }
  | { kind: 'nonexistent' };

/** Does not silently shift skipped times or select one of two repeated times. */
export function resolveLocalTaskTime(input: z.input<typeof localTimeInputSchema>): Result<LocalTimeResolution> {
  const parsed = validate(localTimeInputSchema, input);
  if (!parsed.ok) return parsed;
  return resolveLocalTime(parsed.value);
}

/** Full precision companion for date moves; the minute-only input contract stays unchanged. */
export function resolvePreciseLocalTaskTime(input: z.input<typeof preciseLocalTimeInputSchema>): Result<LocalTimeResolution> {
  const parsed = validate(preciseLocalTimeInputSchema, input);
  if (!parsed.ok) return parsed;
  return resolveLocalTime(parsed.value);
}

function resolveLocalTime({ localDateTime, timeZone }: { localDateTime: string; timeZone: string }): Result<LocalTimeResolution> {
  const local = Temporal.PlainDateTime.from(localDateTime);
  const early = local.toZonedDateTime(timeZone, { disambiguation: 'earlier' });
  const late = local.toZonedDateTime(timeZone, { disambiguation: 'later' });
  if (!early.toPlainDateTime().equals(local) || !late.toPlainDateTime().equals(local)) {
    return success({ kind: 'nonexistent' });
  }
  const candidate = (value: Temporal.ZonedDateTime): TimedTaskDate => ({
    kind: 'datetime', instant: value.toInstant().toString({ fractionalSecondDigits: 3 }), timeZone,
  });
  const first = candidate(early);
  const last = candidate(late);
  for (const value of [first, last]) {
    const valid = validate(taskDateSchema, value);
    if (!valid.ok) return valid;
  }
  return early.epochNanoseconds === late.epochNanoseconds
    ? success({ kind: 'resolved', value: first })
    : success({ kind: 'ambiguous', choices: [first, last], offsets: [early.offset, late.offset] });
}

/** Explicit display zone: changing it never mutates the stored instant or a date-only value. */
export function taskDateForDisplay(input: { value: TaskDate; timeZone: string }): Result<{
  date: string; time: string | null; offset: string | null;
}> {
  const parsed = validate(z.strictObject({ value: taskDateSchema, timeZone: timeZoneSchema }), input);
  if (!parsed.ok) return parsed;
  if (parsed.value.value.kind === 'date') return success({ date: parsed.value.value.date, time: null, offset: null });
  const zoned = Temporal.Instant.from(parsed.value.value.instant).toZonedDateTimeISO(parsed.value.timeZone);
  return success({ date: zoned.toPlainDate().toString(), time: zoned.toPlainTime().toString({ smallestUnit: 'minute' }), offset: zoned.offset });
}
