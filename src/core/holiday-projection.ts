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
export function projectHolidays(input: HolidayQuery, records: readonly HolidayYearRecord[]): HolidaySnapshot {
  const query = holidayQuerySchema.parse(input), required = holidayYearsForRange(query);
  const byYear = new Map(records.map((record) => [record.status.year, record]));
  const selected = required.map((year) => byYear.get(year) ?? missingHolidayYear(year));
  const classify = createHolidayClassifier(selected);
  const first = Temporal.PlainDate.from(query.startDate), count = first.until(query.endDate).days + 1;
  const days: HolidayDay[] = [];
  for (let i = 0; i < count; i++) {
    days.push(classify(first.add({ days: i }).toString()));
  }
  return { ...query, days, years: selected.map((record) => structuredClone(record.status)) };
}

export interface HolidayClassifier {
  (date: string): HolidayDay;
  countWorkdays(startDate: string, endDate: string): { count: number; missingYears: number[] };
}
/** Build once per snapshot, including when recurrence needs years outside the visible range. */
export function createHolidayClassifier(records: readonly HolidayYearRecord[]): HolidayClassifier {
  const byYear = new Map(records.map((record) => [record.status.year, record]));
  const overrides = new Map<string, { name: string; isOffDay: boolean; year: number }>();
  for (const record of [...records].sort((a, b) => a.status.year - b.status.year))
    for (const day of record.data?.days ?? []) overrides.set(day.date, { ...day, year: record.status.year });
  const classify = (date: string): HolidayDay => {
    const override = overrides.get(date);
    if (override) return { date, kind: override.isOffDay ? 'holiday' : 'makeup-workday', name: override.name,
      isWorkday: !override.isOffDay, sourceYears: [override.year], missingYears: [] };
    const years = holidayYearsForDate(date), sourceYears = years.filter((year) => byYear.get(year)?.data != null);
    const missingYears = years.filter((year) => !sourceYears.includes(year));
    const weekday = Temporal.PlainDate.from(date).dayOfWeek <= 5;
    return { date, kind: missingYears.length ? 'unknown' : weekday ? 'weekday' : 'weekend', name: null,
      isWorkday: missingYears.length ? null : weekday, sourceYears, missingYears };
  };
  const countWorkdays = (startDate: string, endDate: string) => {
    let cursor = Temporal.PlainDate.from(startDate), count = 0;
    const last = Temporal.PlainDate.from(endDate);
    while (Temporal.PlainDate.compare(cursor, last) <= 0) {
      // Only December can depend on another notice year; complete blocks count weekdays arithmetically.
      const boundary = Temporal.PlainDate.from({ year: cursor.year, month: cursor.month < 12 ? 11 : 12,
        day: cursor.month < 12 ? 30 : 31 });
      const end = Temporal.PlainDate.compare(boundary, last) < 0 ? boundary : last;
      const required = holidayYearsForDate(cursor.toString());
      if (required.every((year) => byYear.get(year)?.data != null)) {
        const days = cursor.until(end).days + 1;
        count += Math.floor(days / 7) * 5;
        for (let offset = 0; offset < days % 7; offset++) if ((cursor.dayOfWeek - 1 + offset) % 7 < 5) count++;
        for (const [date, override] of overrides) if (date >= cursor.toString() && date <= end.toString()) {
          const weekday = Temporal.PlainDate.from(date).dayOfWeek <= 5;
          count += Number(!override.isOffDay) - Number(weekday);
        }
        cursor = end.add({ days: 1 });
      } else {
        // An explicit adjacent-year override can still confirm a day without the ordinary baseline.
        const day = classify(cursor.toString());
        if (day.isWorkday === null) return { count, missingYears: day.missingYears };
        if (day.isWorkday) count++;
        cursor = cursor.add({ days: 1 });
      }
    }
    return { count, missingYears: [] };
  };
  return Object.assign(classify, { countWorkdays });
}
