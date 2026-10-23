import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { calendarRecurrenceRuleSchema } from '../contracts/calendar-event-recurrence';
import type { CalendarRecurrenceRule } from '../contracts/calendar-event-recurrence';
import { recurrenceRuleSchema } from '../contracts/task-recurrence';
import type { RecurrenceRule } from '../contracts/task-recurrence';
import { didaIdSchema } from '../contracts/dida-import';
import type { DidaSkipReason } from '../contracts/dida-import';

/** Only the fields the import reads; Dida returns more than its docs list, so extras are stripped, not rejected. */
const didaTaskSchema = z.object({
  id: didaIdSchema, title: z.string().max(10_000).optional(), content: z.string().nullish(), desc: z.string().nullish(),
  isAllDay: z.boolean().nullish(), startDate: z.string().nullish(), dueDate: z.string().nullish(), timeZone: z.string().nullish(),
  repeatFlag: z.string().nullish(), reminders: z.array(z.unknown()).nullish(), etag: z.string().max(256).nullish(),
});
export type DidaTask = z.infer<typeof didaTaskSchema>;

/** `GET /open/v1/project/{id}/data` → its tasks; malformed entries are dropped instead of failing the list. */
export function parseDidaTasks(body: unknown): DidaTask[] {
  const tasks = (body as { tasks?: unknown } | null)?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((item) => { const parsed = didaTaskSchema.safeParse(item); return parsed.success ? [parsed.data] : []; });
}

type Schedule = CalendarRecurrenceRule['schedule'] & RecurrenceRule['schedule'];
type End = CalendarRecurrenceRule['end'];
export type DidaDecision = { remindersDropped: boolean } & (
  | { kind: 'calendar'; event: { title: string; markdown: string; time: { kind: 'all-day'; startDate: string; endDate: string };
      recurrenceRule: CalendarRecurrenceRule } }
  | { kind: 'task'; task: { title: string; date: string }; rule: RecurrenceRule }
  | { kind: 'skip'; reason: DidaSkipReason });

const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const FREQ = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const;
const KNOWN = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTH', 'BYMONTHDAY', 'WKST']);

function localDate(value: string, zone: string): Temporal.PlainDate | undefined {
  try { return Temporal.Instant.from(value).toZonedDateTimeISO(zone).toPlainDate(); } catch { return undefined; }
}
const positive = (value: string) => /^[1-9]\d{0,6}$/.test(value) ? Number(value) : undefined;

/**
 * TODO-R69: an RFC 5545 RRULE → reiPanel schedule and end, or undefined when it cannot be expressed exactly.
 * BYMONTH/BYMONTHDAY are only accepted when they restate the anchor, since the anchor already fixes them.
 */
function parseRule(text: string, anchor: Temporal.PlainDate, zone: string): { schedule: Schedule; end: End } | undefined {
  const parts = new Map<string, string>();
  for (const part of text.split(';')) {
    const [key, value, extra] = part.split('=');
    if (!key || value === undefined || extra !== undefined || !KNOWN.has(key) || parts.has(key)) return undefined;
    parts.set(key, value);
  }
  const unit = FREQ[parts.get('FREQ') as keyof typeof FREQ];
  const interval = parts.has('INTERVAL') ? positive(parts.get('INTERVAL')!) : 1;
  if (!unit || interval === undefined) return undefined;
  const month = parts.get('BYMONTH'), day = parts.get('BYMONTHDAY'), byDay = parts.get('BYDAY');
  if (month !== undefined && (unit !== 'year' || positive(month) !== anchor.month)) return undefined;
  if (day !== undefined && (unit === 'day' || unit === 'week' || positive(day) !== anchor.day)) return undefined;
  let schedule: Schedule;
  if (byDay !== undefined) {
    const days = byDay.split(',').map((code) => WEEKDAYS.indexOf(code) + 1);
    if (unit !== 'week' || days.some((value) => value === 0)) return undefined;
    schedule = { unit, interval, weekdays: days };
  } else schedule = { unit, interval };

  let end: End = { kind: 'never' };
  const count = parts.get('COUNT'), until = parts.get('UNTIL');
  if (count !== undefined && until !== undefined) return undefined;
  if (count !== undefined) {
    const value = positive(count); if (value === undefined) return undefined;
    end = { kind: 'count', count: value };
  } else if (until !== undefined) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(until);
    if (!match) return undefined;
    const [, y, m, d, hh, mm, ss, utc] = match;
    const date = utc ? localDate(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`, zone) : (() => {
      try { return Temporal.PlainDate.from(`${y}-${m}-${d}`); } catch { return undefined; }
    })();
    if (!date) return undefined;
    end = { kind: 'until', date: date.toString() };
  }
  return { schedule, end };
}

/** Dida's private `LUNAR:FREQ=YEARLY;INTERVAL=n;BYMONTH=m;BYMONTHDAY=d`, where month/day are lunar (CALENDAR-R29). */
function parseLunarRule(text: string): { schedule: CalendarRecurrenceRule['schedule']; end: End } | undefined {
  const parts = new Map(text.split(';').map((part) => part.split('=') as [string, string]));
  if ([...parts.keys()].some((key) => !['FREQ', 'INTERVAL', 'BYMONTH', 'BYMONTHDAY', 'WKST'].includes(key)) || parts.get('FREQ') !== 'YEARLY') return undefined;
  const interval = parts.has('INTERVAL') ? positive(parts.get('INTERVAL')!) : 1;
  const month = positive(parts.get('BYMONTH') ?? ''), day = positive(parts.get('BYMONTHDAY') ?? '');
  if (interval === undefined || month === undefined || day === undefined) return undefined;
  return { schedule: { unit: 'lunar-year', interval, month, day }, end: { kind: 'never' } };
}

/** TODO-R67—R69: what to create in reiPanel for one Dida task, or why it is skipped. */
export function decideDidaImport(task: DidaTask, target: 'calendar' | 'task'): DidaDecision {
  const remindersDropped = (task.reminders?.length ?? 0) > 0;
  const skip = (reason: DidaSkipReason): DidaDecision => ({ kind: 'skip', reason, remindersDropped: false });
  const flag = task.repeatFlag?.trim();
  if (!flag) return skip('not-recurring');
  const lunar = flag.startsWith('LUNAR:');
  // CALENDAR-R29: only calendar events can repeat by the lunar calendar.
  if (lunar && target === 'task') return skip('lunar');
  if (task.isAllDay !== true) return skip('timed');
  const zone = task.timeZone || 'Asia/Shanghai';
  const title = [...(task.title ?? '').trim()].slice(0, target === 'calendar' ? 200 : 500).join('');
  const start = task.startDate ?? task.dueDate;
  const anchor = start ? localDate(start, zone) : undefined;
  if (!title || !anchor) return skip('invalid');
  const due = task.dueDate ? localDate(task.dueDate, zone) : anchor;
  if (!due || !due.equals(anchor)) return skip('multi-day');
  if (!lunar && !flag.startsWith('RRULE:')) return skip('unsupported-rule');
  const parsed = lunar ? parseLunarRule(flag.slice('LUNAR:'.length)) : parseRule(flag.slice('RRULE:'.length), anchor, zone);
  if (!parsed) return skip('unsupported-rule');
  const date = anchor.toString();

  if (target === 'calendar') {
    const rule = calendarRecurrenceRuleSchema.safeParse(parsed);
    if (!rule.success) return skip('unsupported-rule');
    return { kind: 'calendar', remindersDropped, event: { title, markdown: task.content || task.desc || '',
      time: { kind: 'all-day', startDate: date, endDate: date }, recurrenceRule: rule.data } };
  }
  const rule = recurrenceRuleSchema.safeParse({ mode: 'fixed', anchor: 'due', ...parsed });
  if (!rule.success) return skip('unsupported-rule');
  return { kind: 'task', remindersDropped, task: { title, date }, rule: rule.data };
}
