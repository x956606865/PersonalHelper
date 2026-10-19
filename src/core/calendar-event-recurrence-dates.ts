import { Temporal } from '@js-temporal/polyfill';
import type { CalendarRecurrenceRule } from '../contracts/calendar-event-recurrence';
import type { HolidayClassifier } from './holiday-projection';

export interface CalendarSlot { date: string; ordinal: number }
export interface CalendarSlotRange { slots: CalendarSlot[]; missingYears: number[] }
const valid = (date: Temporal.PlainDate) => date.year >= 1 && date.year <= 9999;
const compare = Temporal.PlainDate.compare;
const max = (a: string, b: string) => a > b ? a : b;
const min = (a: string, b: string) => a < b ? a : b;
export const supportedDate = (date: Temporal.PlainDate): string => {
  if (!valid(date)) throw new RangeError('Calendar recurrence date outside 0001–9999.');
  return date.toString();
};
/** Clamp search bounds only; generated times themselves must never be clamped. */
export const searchDate = (date: Temporal.PlainDate): string => date.year < 1 ? '0001-01-01'
  : date.year > 9999 ? '9999-12-31' : date.toString();
const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year: number, month: number) => month === 2 ? (leap(year) ? 29 : 28)
  : [4, 6, 9, 11].includes(month) ? 30 : 31;
const dateText = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

function monthDates(anchor: Temporal.PlainDate, rule: CalendarRecurrenceRule, period: number): string[] {
  const schedule = rule.schedule;
  const absolute = anchor.year * 12 + anchor.month - 1 + period * schedule.interval * (schedule.unit === 'year' ? 12 : 1);
  const year = Math.floor(absolute / 12), month = absolute % 12 + 1;
  if (year < 1 || year > 9999) return [];
  const days = daysInMonth(year, month);
  const on = schedule.unit === 'month' ? schedule.on : undefined;
  if (on?.kind === 'nth-weekday') {
    const first = Temporal.PlainDate.from({ year, month, day: 1 });
    const day = on.ordinal === -1 ? days - ((first.add({ days: days - 1 }).dayOfWeek - on.weekday + 7) % 7)
      : 1 + ((on.weekday - first.dayOfWeek + 7) % 7) + (on.ordinal - 1) * 7;
    return day <= days ? [dateText(year, month, day)] : [];
  }
  return (on?.kind === 'month-days' ? on.days : [anchor.day]).filter((day) => day <= days)
    .map((day) => dateText(year, month, day));
}

/** Original valid slots, before exceptions. Daily/weekly seek arithmetically; month/year count cycles. */
export function calendarSlots(anchorDate: string, rule: CalendarRecurrenceRule | null, startDate: string, endDate: string,
  classify: HolidayClassifier): CalendarSlotRange {
  const empty: CalendarSlotRange = { slots: [], missingYears: [] };
  const start = max(anchorDate, startDate), end = rule?.end.kind === 'until' ? min(endDate, rule.end.date) : endDate;
  if (start > end) return empty;
  if (rule === null) return { ...empty, slots: anchorDate >= start && anchorDate <= end ? [{ date: anchorDate, ordinal: 1 }] : [] };
  const anchor = Temporal.PlainDate.from(anchorDate), first = Temporal.PlainDate.from(start), last = Temporal.PlainDate.from(end);
  const schedule = rule.schedule, slots: CalendarSlot[] = [];
  const limit = rule.end.kind === 'count' ? rule.end.count : Infinity;
  const add = (date: string, ordinal: number) => { if (ordinal <= limit && date >= start && date <= end) slots.push({ date, ordinal }); };
  if (schedule.unit === 'day') {
    const from = Math.ceil(anchor.until(first).days / schedule.interval), to = Math.floor(anchor.until(last).days / schedule.interval);
    for (let period = from; period <= to && period < limit; period++) add(anchor.add({ days: period * schedule.interval }).toString(), period + 1);
  } else if (schedule.unit === 'week') {
    const week = anchor.subtract({ days: anchor.dayOfWeek - 1 }), weekdays = schedule.weekdays ?? [anchor.dayOfWeek];
    const skipped = weekdays.filter((day) => day < anchor.dayOfWeek).length;
    const from = Math.max(0, Math.floor(week.until(first).days / (schedule.interval * 7)));
    const to = Math.floor(week.until(last).days / (schedule.interval * 7));
    for (let period = from; period <= to; period++) {
      if (period * weekdays.length - skipped + 1 > limit) break;
      const base = week.add({ weeks: period * schedule.interval });
      for (let index = 0; index < weekdays.length; index++) {
        const date = base.add({ days: weekdays[index]! - 1 });
        if (compare(date, anchor) >= 0 && valid(date)) add(date.toString(), period * weekdays.length - skipped + index + 1);
      }
    }
  } else if (schedule.unit === 'month' || schedule.unit === 'year') {
    const scale = schedule.interval * (schedule.unit === 'year' ? 12 : 1);
    const from = Math.max(0, Math.floor(((first.year - anchor.year) * 12 + first.month - anchor.month) / scale));
    const to = Math.floor(((last.year - anchor.year) * 12 + last.month - anchor.month) / scale);
    let ordinal = 0;
    // At most 119,988 calendar periods, never a scan of every elapsed day. Count is needed only for counted rules.
    if (Number.isFinite(limit)) for (let period = 0; period < from && ordinal < limit; period++)
      ordinal += monthDates(anchor, rule, period).filter((date) => date >= anchorDate).length;
    for (let period = from; period <= to && ordinal < limit; period++) {
      for (const date of monthDates(anchor, rule, period)) if (date >= anchorDate) {
        ordinal++; add(date, ordinal);
      }
    }
  } else {
    const needsPrefix = schedule.interval > 1 || rule.end.kind === 'count';
    let date = first, workdays = 0;
    const missing = new Set<number>();
    if (needsPrefix && compare(first, anchor) > 0) {
      const prefix = classify.countWorkdays(anchorDate, first.subtract({ days: 1 }).toString());
      if (prefix.count >= (limit - 1) * schedule.interval + 1) return empty;
      if (prefix.missingYears.length) return { slots: [], missingYears: prefix.missingYears };
      workdays = prefix.count;
    }
    while (compare(date, last) <= 0) {
      const text = date.toString(), day = classify(text);
      day.missingYears.forEach((year) => missing.add(year));
      if (day.isWorkday === null) {
        // Once the prefix is unknown no later ordinal is provable. Report that dependency without scanning the series age.
        if (needsPrefix) break;
      }
      if (day.isWorkday === true) {
        {
          const ordinal = Math.floor(workdays / schedule.interval) + 1;
          if (workdays % schedule.interval === 0) {
            add(text, ordinal);
            if (ordinal >= limit) break;
          }
        }
        workdays++;
      }
      date = date.add({ days: 1 });
    }
    return { slots, missingYears: [...missing].sort((a, b) => a - b) };
  }
  return { slots, missingYears: [] };
}
