import { Temporal } from '@js-temporal/polyfill';
import { holidayYearsForDate, holidayQuerySchema } from '../contracts/holidays';
import type { HolidayQuery, HolidaySnapshot, HolidayDay } from '../contracts/holidays';
import type { HolidayYearRecord } from './holiday-data';

export function missingHolidayYear(year: number): HolidayYearRecord {
  return { data: null, status: { year, availability: 'missing', origin: null, version: null, papers: [],
    updatedAt: null, lastCheckedAt: null, lastError: null } };
}
export function holidayYearsForRange(query: HolidayQuery): number[] {
  const years = new Set<number>();
  const first = Temporal.PlainDate.from(query.startDate), count = first.until(query.endDate).days;
  for (let i = 0; i <= count; i++) holidayYearsForDate(first.add({ days: i }).toString()).forEach((year) => years.add(year));
  return [...years].sort((a, b) => a - b);
}
/** Inputs are owned snapshots. Ordinary dates require complete annual coverage; explicit records take precedence. */
export function projectHolidays(input: HolidayQuery, records: readonly HolidayYearRecord[]): HolidaySnapshot {
  const query = holidayQuerySchema.parse(input), required = holidayYearsForRange(query);
  const byYear = new Map(records.map((record) => [record.status.year, record]));
  const selected = required.map((year) => byYear.get(year) ?? missingHolidayYear(year));
  const overrides = new Map<string, { name: string; isOffDay: boolean; year: number }>();
  for (const record of selected) for (const day of record.data?.days ?? []) overrides.set(day.date, { ...day, year: record.status.year });
  const first = Temporal.PlainDate.from(query.startDate), count = first.until(query.endDate).days + 1;
  const days: HolidayDay[] = [];
  for (let i = 0; i < count; i++) {
    const plain = first.add({ days: i }), date = plain.toString(), override = overrides.get(date);
    if (override) {
      days.push({ date, kind: override.isOffDay ? 'holiday' : 'makeup-workday', name: override.name,
        isWorkday: !override.isOffDay, sourceYears: [override.year], missingYears: [] });
      continue;
    }
    const years = holidayYearsForDate(date), sourceYears = years.filter((year) => byYear.get(year)?.data !== null && byYear.has(year));
    const missingYears = years.filter((year) => !sourceYears.includes(year));
    const weekday = plain.dayOfWeek <= 5;
    days.push({ date, kind: missingYears.length ? 'unknown' : weekday ? 'weekday' : 'weekend', name: null,
      isWorkday: missingYears.length ? null : weekday, sourceYears, missingYears });
  }
  return { ...query, days, years: selected.map((record) => structuredClone(record.status)) };
}
