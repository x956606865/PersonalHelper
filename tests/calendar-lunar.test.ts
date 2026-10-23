import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarSlots } from '../src/core/calendar-event-recurrence-dates';
import type { CalendarRecurrenceRule } from '../src/contracts/calendar-event-recurrence';
import type { HolidayClassifier } from '../src/core/holiday-projection';

// Runs under both Node (test:contracts) and Electron (test:core): the two ship different ICU versions.
const classify = (() => { throw new Error('lunar rules never consult holidays'); }) as unknown as HolidayClassifier;
const lunar = (month: number, day: number, end: CalendarRecurrenceRule['end'] = { kind: 'never' }, interval = 1): CalendarRecurrenceRule =>
  ({ schedule: { unit: 'lunar-year', interval, month, day }, end });
const dates = (anchor: string, rule: CalendarRecurrenceRule, start: string, end: string) =>
  calendarSlots(anchor, rule, start, end, classify).slots.map((slot) => `${slot.date}#${slot.ordinal}`);

test('CALENDAR-R29: lunar 8/29 falls on different Gregorian dates each year', () => {
  assert.deepEqual(dates('2027-09-29', lunar(8, 29), '2027-01-01', '2029-12-31'), ['2027-09-29#1', '2028-10-17#2', '2029-10-06#3']);
  // A later window still numbers occurrences from the anchor.
  assert.deepEqual(dates('2027-09-29', lunar(8, 29), '2029-01-01', '2029-12-31'), ['2029-10-06#3']);
});

test('the twelfth lunar month lands in the next Gregorian year, and intervals skip lunar years', () => {
  assert.deepEqual(dates('2027-01-16', lunar(12, 9), '2027-01-01', '2028-12-31'), ['2027-01-16#1', '2028-01-05#2']);
  assert.deepEqual(dates('2027-09-29', lunar(8, 29, { kind: 'never' }, 2), '2027-01-01', '2029-12-31'), ['2027-09-29#1', '2029-10-06#2']);
});

test('CALENDAR-R29/R30: leap months repeat nothing, a missing 30th moves to the 29th, dates before the anchor are skipped', () => {
  // 2028 has a leap fifth month; the rule only fires in the regular one.
  assert.deepEqual(dates('2027-06-14', lunar(5, 10), '2028-01-01', '2028-12-31'), ['2028-06-02#2']);
  assert.deepEqual(dates('2027-09-29', lunar(8, 30), '2027-01-01', '2029-12-31'), ['2027-09-29#1', '2028-10-17#2', '2029-10-07#3']);
  assert.deepEqual(dates('2027-10-01', lunar(8, 29), '2027-01-01', '2028-12-31'), ['2028-10-17#1']);
});

test('count and until end conditions apply to lunar rules', () => {
  assert.deepEqual(dates('2027-09-29', lunar(8, 29, { kind: 'count', count: 2 }), '2027-01-01', '2030-12-31'), ['2027-09-29#1', '2028-10-17#2']);
  assert.deepEqual(dates('2027-09-29', lunar(8, 29, { kind: 'count', count: 2 }), '2029-01-01', '2030-12-31'), []);
  assert.deepEqual(dates('2027-09-29', lunar(8, 29, { kind: 'until', date: '2028-12-31' }), '2027-01-01', '2030-12-31'), ['2027-09-29#1', '2028-10-17#2']);
});
