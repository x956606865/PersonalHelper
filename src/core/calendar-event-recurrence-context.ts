import { Temporal } from '@js-temporal/polyfill';
import type { CalendarEventTime, UpdateCalendarEventChanges } from '../contracts/calendar-events';
import type { CalendarOccurrenceRef } from '../contracts/calendar-event-recurrence';
import { calendarRecurrenceHolidayYears } from './calendar-event-recurrence';
import type { CalendarAggregate } from './calendar-event-recurrence';
import { searchDate } from './calendar-event-recurrence-dates';

/** Include effective exception times: a future rule edit uses the moved occurrence as its seed. */
export function calendarMutationHolidayYears(aggregate: CalendarAggregate, timeZone: string,
  occurrence?: CalendarOccurrenceRef, changes?: UpdateCalendarEventChanges): number[] {
  const dateOf = (time: CalendarEventTime) => time.kind === 'all-day' ? time.startDate
    : searchDate(Temporal.Instant.from(time.startInstant).toZonedDateTimeISO(timeZone).toPlainDate());
  const dates = [dateOf(aggregate.root.time), ...(occurrence ? [occurrence.originalDate] : []),
    ...(changes?.time ? [dateOf(changes.time)] : []),
    ...(aggregate.state?.segments.flatMap(segment => [segment.anchorDate, segment.fromDate, dateOf(segment.template.time)]) ?? []),
    ...(aggregate.state?.exceptions.flatMap(item => [item.origin.originalDate,
      ...(item.binding ? [item.binding.originalDate] : []), ...(item.canceled ? [] : [dateOf(item.snapshot.time),
        ...(item.patch.time ? [dateOf(item.patch.time)] : [])])]) ?? [])].sort();
  const start = dates[0]!, end = dates.at(-1)!;
  const years = new Set(calendarRecurrenceHolidayYears(aggregate.state, start, end));
  const rules = changes?.recurrenceRule !== undefined ? [changes.recurrenceRule]
    : changes?.time ? aggregate.state?.segments.map(segment => segment.rule) ?? [] : [];
  if (rules.some(rule => rule?.schedule.unit === 'workday')) {
    // Structural edits can rebind any retained exception; load every intervening prefix year.
    for (let year = Number(start.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) years.add(year);
    if (end.slice(5, 7) === '12' && Number(end.slice(0, 4)) < 9999) years.add(Number(end.slice(0, 4)) + 1);
  }
  return [...years].sort((a, b) => a - b);
}
