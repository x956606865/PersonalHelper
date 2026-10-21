import { Temporal } from '@js-temporal/polyfill';
import { fail, ok } from './result';
import type { ToolResult } from './result';
import { toTimestamp } from './time';

export interface ZoneTime {
  timeZone: string;
  /** e.g. 2026-10-21 17:00:00 */
  local: string;
  /** e.g. +09:00, -04:00, +05:30 */
  offset: string;
  offsetMinutes: number;
  /** A3: in the larger of this year's January and July offsets, when they differ. */
  dst: boolean;
  /** Short name from Intl in English (e.g. "EDT", or "GMT+9" when no abbreviation exists); null if unavailable. */
  abbreviation: string | null;
}

/** IANA zones supported by this runtime, sorted, always including UTC. */
export function listTimeZones(): string[] {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([...zones, 'UTC'])].sort();
}

function offsetMinutes(zoned: Temporal.ZonedDateTime): number {
  return Math.round(zoned.offsetNanoseconds / 60e9);
}

function abbreviation(instant: Temporal.Instant, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(new Date(instant.epochMilliseconds));
    return parts.find(part => part.type === 'timeZoneName')?.value ?? null;
  } catch { return null; }
}

function describeZone(instant: Temporal.Instant, timeZone: string): ZoneTime {
  const zoned = instant.toZonedDateTimeISO(timeZone);
  const january = offsetMinutes(Temporal.ZonedDateTime.from({ timeZone, year: zoned.year, month: 1, day: 1 }));
  const july = offsetMinutes(Temporal.ZonedDateTime.from({ timeZone, year: zoned.year, month: 7, day: 1 }));
  const current = offsetMinutes(zoned);
  return { timeZone, local: zoned.toPlainDateTime().toString({ smallestUnit: 'second' }).replace('T', ' '),
    offset: zoned.offset.slice(0, 6), offsetMinutes: current,
    dst: january !== july && current === Math.max(january, july), abbreviation: abbreviation(instant, timeZone) };
}

/** The same instant in several zones (world clock, comparison). */
export function zonesAt(epochMilliseconds: number, timeZones: readonly string[]): ToolResult<ZoneTime[]> {
  let instant: Temporal.Instant;
  try { instant = Temporal.Instant.fromEpochMilliseconds(epochMilliseconds); }
  catch { return fail('invalid-input', '时间超出可表示范围。'); }
  const result: ZoneTime[] = [];
  for (const timeZone of timeZones) {
    try { result.push(describeZone(instant, timeZone)); }
    catch { return fail('invalid-option', `未知时区：${timeZone}`); }
  }
  return ok(result);
}

/** A local time in one zone, shown in other zones; DST gaps and overlaps follow `toTimestamp`. */
export function convertLocalTime(local: string, fromZone: string, toZones: readonly string[]):
  ToolResult<{ adjusted: 'gap' | 'overlap' | null; source: ZoneTime; targets: ZoneTime[] }> {
  const parsed = toTimestamp(local, { timeZone: fromZone }); if (!parsed.ok) return parsed;
  const zones = zonesAt(parsed.value.epochMilliseconds, [fromZone, ...toZones]); if (!zones.ok) return zones;
  return ok({ adjusted: parsed.value.adjusted, source: zones.value[0]!, targets: zones.value.slice(1) });
}
