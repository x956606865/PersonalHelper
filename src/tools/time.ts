import { Temporal } from '@js-temporal/polyfill';
import { fail, ok } from './result';
import type { ToolResult } from './result';

export type TimestampUnit = 's' | 'ms';
export interface TimeView {
  epochMilliseconds: number;
  epochSeconds: number;
  /** UTC, e.g. 2023-11-14T22:13:20.000Z. */
  iso: string;
  timeZone: string;
  /** In `timeZone` with its offset, e.g. 2023-11-15T07:13:20.000+09:00. */
  offsetIso: string;
  /** In `timeZone`, e.g. 2023-11-15 07:13:20.000. */
  local: string;
}

export interface ConvertedTime extends TimeView {
  /** Unit actually used for the input (after auto-detection). */
  unit: TimestampUnit;
}

/** A4: below 10^11 is seconds (until year 5138), otherwise milliseconds. */
export const detectTimestampUnit = (value: number): TimestampUnit => Math.abs(value) < 1e11 ? 's' : 'ms';

function validZone(timeZone: string): boolean {
  try { Temporal.Now.instant().toZonedDateTimeISO(timeZone); return true; } catch { return false; }
}

function describe(instant: Temporal.Instant, timeZone: string): TimeView {
  const zoned = instant.toZonedDateTimeISO(timeZone);
  const local = zoned.toPlainDateTime().toString({ fractionalSecondDigits: 3 }).replace('T', ' ');
  return { epochMilliseconds: instant.epochMilliseconds, epochSeconds: Math.floor(instant.epochMilliseconds / 1000),
    iso: instant.toString({ fractionalSecondDigits: 3 }), timeZone,
    offsetIso: `${zoned.toPlainDateTime().toString({ fractionalSecondDigits: 3 })}${zoned.offset}`, local };
}

/** Accepts an integer or decimal number as text; `unit` overrides auto-detection. */
export function fromTimestamp(input: string, options: { unit?: TimestampUnit | 'auto'; timeZone: string }): ToolResult<ConvertedTime> {
  const text = input.trim();
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return fail('invalid-input', '需要整数或小数形式的时间戳。');
  if (!validZone(options.timeZone)) return fail('invalid-option', `未知时区：${options.timeZone}`);
  const value = Number(text);
  const unit = !options.unit || options.unit === 'auto' ? detectTimestampUnit(value) : options.unit;
  const ms = Math.round(unit === 's' ? value * 1000 : value);
  try { return ok({ unit, ...describe(Temporal.Instant.fromEpochMilliseconds(ms), options.timeZone) }); }
  catch { return fail('invalid-input', '时间戳超出可表示范围。'); }
}

export interface ParsedTime extends TimeView {
  /** A local time that fell in a DST gap was moved later; one in an overlap took the earlier instant. */
  adjusted: 'gap' | 'overlap' | null;
}

/**
 * Text with an offset or `Z` (ISO 8601) is an exact instant. Text without one is a local time in
 * `timeZone`: `YYYY-MM-DD`, `YYYY-MM-DD HH:mm[:ss[.SSS]]` or the same with `T`.
 */
export function toTimestamp(input: string, options: { timeZone: string }): ToolResult<ParsedTime> {
  const text = input.trim();
  if (!validZone(options.timeZone)) return fail('invalid-option', `未知时区：${options.timeZone}`);
  if (/(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/.test(text) && /\d[T ]\d/.test(text)) {
    try {
      const instant = Temporal.Instant.from(text.replace(' ', 'T'));
      return ok({ ...describe(instant, options.timeZone), adjusted: null });
    } catch { return fail('invalid-input', '无法解析带偏移的 ISO 8601 时间。'); }
  }
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?$/.test(text))
    return fail('invalid-input', '需要 YYYY-MM-DD HH:mm:ss 或带偏移的 ISO 8601 时间。');
  let local: Temporal.PlainDateTime;
  try { local = Temporal.PlainDateTime.from(text.replace(' ', 'T'), { overflow: 'reject' }); }
  catch { return fail('invalid-input', '日期或时间不存在。'); }
  const earlier = local.toZonedDateTime(options.timeZone, { disambiguation: 'earlier' });
  const later = local.toZonedDateTime(options.timeZone, { disambiguation: 'later' });
  const exact = earlier.toPlainDateTime().equals(local);
  const adjusted = !exact ? 'gap' : earlier.epochNanoseconds !== later.epochNanoseconds ? 'overlap' : null;
  // 'compatible' moves gap times forward and takes the earlier instant in an overlap.
  const chosen = local.toZonedDateTime(options.timeZone, { disambiguation: 'compatible' });
  return ok({ ...describe(chosen.toInstant(), options.timeZone), adjusted });
}
