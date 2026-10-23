import assert from 'node:assert/strict';
import test from 'node:test';
import { decideDidaImport, parseDidaTasks } from '../src/core/dida-import-rules';

// Shapes copied from real Dida responses (2026-10-23), with names and dates anonymized.
const birthday = { id: 'a1', title: '生日 A', content: '', isAllDay: true, timeZone: 'Asia/Shanghai',
  startDate: '2027-10-18T16:00:00.000+0000', dueDate: '2027-10-18T16:00:00.000+0000', repeatFlag: 'RRULE:FREQ=YEARLY;INTERVAL=1',
  repeatFrom: '0', reminders: ['TRIGGER:-P6DT15H0M0S', 'TRIGGER:P0DT9H0M0S'], etag: 'e1', isFloating: false, kind: 'TEXT', sortOrder: 1 };

test('a yearly all-day task becomes an all-day yearly calendar event on the local (Shanghai) date', () => {
  const decision = decideDidaImport(parseDidaTasks({ tasks: [birthday] })[0]!, 'calendar');
  assert.deepEqual(decision, { kind: 'calendar', remindersDropped: true, event: { title: '生日 A', markdown: '',
    time: { kind: 'all-day', startDate: '2027-10-19', endDate: '2027-10-19' },
    recurrenceRule: { schedule: { unit: 'year', interval: 1 }, end: { kind: 'never' } } } });
});

test('BYMONTH/BYMONTHDAY that repeat the anchor are accepted; ones that disagree are skipped', () => {
  const same = { ...birthday, startDate: '2027-07-16T16:00:00.000+0000', dueDate: '2027-07-16T16:00:00.000+0000', repeatFlag: 'RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=7;BYMONTHDAY=17' };
  assert.equal(decideDidaImport(same, 'calendar').kind, 'calendar');
  const other = { ...same, repeatFlag: 'RRULE:FREQ=YEARLY;INTERVAL=1;BYMONTH=7;BYMONTHDAY=20' };
  assert.deepEqual(decideDidaImport(other, 'calendar'), { kind: 'skip', reason: 'unsupported-rule', remindersDropped: false });
});

test('a monthly payment becomes a fixed recurring task due on the local date', () => {
  const rent = { id: 'r1', title: '交房租', isAllDay: true, timeZone: 'Asia/Shanghai', startDate: '2026-12-31T16:00:00.000+0000',
    dueDate: '2026-12-31T16:00:00.000+0000', repeatFlag: 'RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1', reminders: null };
  assert.deepEqual(decideDidaImport(rent, 'task'), { kind: 'task', remindersDropped: false, task: { title: '交房租', date: '2027-01-01' },
    rule: { mode: 'fixed', anchor: 'due', schedule: { unit: 'month', interval: 3 }, end: { kind: 'never' } } });
});

test('weekly BYDAY, COUNT and UNTIL map to weekdays and end conditions', () => {
  const weekly = { ...birthday, reminders: [], repeatFlag: 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=10' };
  const event = decideDidaImport(weekly, 'calendar');
  assert.equal(event.kind, 'calendar');
  if (event.kind === 'calendar') assert.deepEqual(event.event.recurrenceRule,
    { schedule: { unit: 'week', interval: 2, weekdays: [1, 5] }, end: { kind: 'count', count: 10 } });
  const until = decideDidaImport({ ...weekly, repeatFlag: 'RRULE:FREQ=DAILY;UNTIL=20280101T155959Z' }, 'task');
  assert.equal(until.kind, 'task');
  if (until.kind === 'task') assert.deepEqual(until.rule.end, { kind: 'until', date: '2028-01-01' });
});

test('lunar, timed, multi-day, non-recurring and unknown rules are skipped with a reason', () => {
  const skip = (task: object, target: 'calendar' | 'task' = 'calendar') => {
    const decision = decideDidaImport({ ...birthday, reminders: [], ...task }, target);
    return decision.kind === 'skip' ? decision.reason : decision.kind;
  };
  assert.equal(skip({ isAllDay: false }), 'timed');
  assert.equal(skip({ dueDate: '2027-10-20T16:00:00.000+0000' }), 'multi-day');
  assert.equal(skip({ repeatFlag: '' }), 'not-recurring');
  assert.equal(skip({ repeatFlag: undefined }), 'not-recurring');
  assert.equal(skip({ repeatFlag: 'RRULE:FREQ=MONTHLY;BYDAY=-1FR' }), 'unsupported-rule');
  assert.equal(skip({ repeatFlag: 'RRULE:FREQ=HOURLY' }), 'unsupported-rule');
  assert.equal(skip({ repeatFlag: 'RRULE:FREQ=YEARLY;INTERVAL=0' }), 'unsupported-rule');
  assert.equal(skip({ startDate: undefined, dueDate: undefined }), 'invalid');
  assert.equal(skip({ title: '   ' }), 'invalid');
});

test('unknown extra fields are ignored and malformed tasks are dropped', () => {
  const parsed = parseDidaTasks({ project: {}, columns: [], tasks: [{ ...birthday, someNewField: { nested: true } }, { title: 'no id' }, 42] });
  assert.equal(parsed.length, 1);
  assert.deepEqual(parseDidaTasks(null), []);
});

test('CALENDAR-R29: LUNAR rules become lunar-year calendar events; tasks cannot repeat by the lunar calendar', () => {
  const lunar = { ...birthday, reminders: [], startDate: '2027-09-29T00:00:00.000+0000', dueDate: '2027-09-29T00:00:00.000+0000',
    repeatFlag: 'LUNAR:FREQ=YEARLY;INTERVAL=1;BYMONTH=8;BYMONTHDAY=29' };
  const event = decideDidaImport(lunar, 'calendar');
  assert.equal(event.kind, 'calendar');
  if (event.kind === 'calendar') {
    assert.deepEqual(event.event.time, { kind: 'all-day', startDate: '2027-09-29', endDate: '2027-09-29' });
    assert.deepEqual(event.event.recurrenceRule, { schedule: { unit: 'lunar-year', interval: 1, month: 8, day: 29 }, end: { kind: 'never' } });
  }
  assert.deepEqual(decideDidaImport(lunar, 'task'), { kind: 'skip', reason: 'lunar', remindersDropped: false });
  for (const flag of ['LUNAR:FREQ=MONTHLY;BYMONTHDAY=1', 'LUNAR:FREQ=YEARLY;BYMONTH=13;BYMONTHDAY=1', 'LUNAR:FREQ=YEARLY;BYMONTH=8'])
    assert.deepEqual(decideDidaImport({ ...lunar, repeatFlag: flag }, 'calendar'), { kind: 'skip', reason: 'unsupported-rule', remindersDropped: false }, flag);
});
