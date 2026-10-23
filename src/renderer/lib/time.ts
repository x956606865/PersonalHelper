import { Temporal } from '@js-temporal/polyfill';
import { resolveLocalTaskTime, taskDateForDisplay } from '../../contracts/task-dates';
import type { TaskDate } from '../../contracts/task-dates';
import type { CalendarEventTime } from '../../contracts/calendar-events';
import type { TaskRecurrence } from '../../contracts/task-recurrence';
import type { CalendarRecurrenceRule } from '../../contracts/calendar-event-recurrence';
import type { Result } from '../../contracts/result';

export const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

export const currentZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const todayIn = (zone: string): string => Temporal.Now.plainDateISO(zone).toString();
export const nowTimeIn = (zone: string): string => Temporal.Now.plainTimeISO(zone).toString({ smallestUnit: 'minute' });
export const addDays = (date: string, days: number): string => Temporal.PlainDate.from(date).add({ days }).toString();
export const daysBetween = (from: string, to: string): number => Temporal.PlainDate.from(from).until(to).days;
export const weekday = (date: string): string => WEEKDAYS[Temporal.PlainDate.from(date).dayOfWeek - 1]!;

export function monthDay(date: string): string {
  const d = Temporal.PlainDate.from(date);
  return `${d.month} 月 ${d.day} 日`;
}

/** “今天 / 明天 / 昨天 / 10 月 23 日”, with the year only when it differs. */
export function relativeDay(date: string, today: string): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  const d = Temporal.PlainDate.from(date);
  return d.year === Temporal.PlainDate.from(today).year ? monthDay(date) : `${d.year} 年 ${monthDay(date)}`;
}

export function displayTaskDate(value: TaskDate, zone: string): { date: string; time: string | null } {
  const shown = taskDateForDisplay({ value, timeZone: zone });
  return shown.ok ? shown.value : { date: value.kind === 'date' ? value.date : value.instant.slice(0, 10), time: null };
}

export function taskDateLabel(value: TaskDate, zone: string, today: string): string {
  const { date, time } = displayTaskDate(value, zone);
  return relativeDay(date, today) + (time ? ` ${time}` : '');
}

export function eventTimes(time: CalendarEventTime, zone: string) {
  if (time.kind === 'all-day') return { allDay: true, startDate: time.startDate, endDate: time.endDate, start: null, end: null } as const;
  const start = Temporal.Instant.from(time.startInstant).toZonedDateTimeISO(zone);
  const end = Temporal.Instant.from(time.endInstant).toZonedDateTimeISO(zone);
  return { allDay: false, startDate: start.toPlainDate().toString(), endDate: end.toPlainDate().toString(),
    start: start.toPlainTime().toString({ smallestUnit: 'minute' }), end: end.toPlainTime().toString({ smallestUnit: 'minute' }) } as const;
}

/** Label for one day's view of an event: “全天”, “14:00 – 15:00”, or cross-day hints. */
export function eventRangeLabel(time: CalendarEventTime, zone: string, onDate: string): string {
  const t = eventTimes(time, zone);
  if (t.allDay) return t.startDate === t.endDate ? '全天' : `全天 · ${shortDate(t.startDate)} – ${shortDate(t.endDate)}`;
  const start = t.startDate === onDate ? t.start : `${shortDate(t.startDate)} ${t.start}`;
  const end = t.endDate === onDate ? t.end : `${shortDate(t.endDate)} ${t.end}`;
  return `${start} – ${end}`;
}
export const shortDate = (date: string): string => { const d = Temporal.PlainDate.from(date); return `${d.month}/${d.day}`; };

/** Builds a date-only or local-time task date. Ambiguous DST times pick the earlier instant and say so. */
export function buildTaskDate(date: string, time: string, zone: string): Result<{ value: TaskDate; note?: string }> {
  if (!time) return { ok: true, value: { value: { kind: 'date', date } } };
  const resolved = resolveLocalTaskTime({ localDateTime: `${date}T${time}`, timeZone: zone });
  if (!resolved.ok) return resolved;
  const r = resolved.value;
  if (r.kind === 'nonexistent') return { ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed',
    message: '这个时刻因夏令时调整不存在，请换一个时间。', issues: [{ field: 'time', message: '这个时刻因夏令时调整不存在，请换一个时间。' }] } };
  if (r.kind === 'ambiguous') return { ok: true, value: { value: r.choices[0], note: `这个时刻出现两次，已使用较早的一次（${r.offsets[0]}）。` } };
  return { ok: true, value: { value: r.value } };
}

/** Instant for a local wall-clock time in the display zone, for timed events. */
export function localInstant(date: string, time: string, zone: string): string {
  return Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(zone, { disambiguation: 'earlier' })
    .toInstant().toString({ fractionalSecondDigits: 3 });
}

const unitName = { day: '天', week: '周', month: '月', year: '年', workday: '个工作日' } as const;
export function taskRecurrenceLabel(recurrence: TaskRecurrence): string {
  const { rule } = recurrence;
  const s = rule.schedule;
  const every = s.interval === 1 ? (s.unit === 'day' ? '每天' : `每${unitName[s.unit]}`) : `每 ${s.interval} ${unitName[s.unit]}`;
  const days = s.unit === 'week' && s.weekdays ? ' ' + s.weekdays.map((d) => WEEKDAYS[d - 1]).join('、') : '';
  return rule.mode === 'after_completion' ? `完成后${every.replace('每', '隔')}` : every + days;
}
/** CALENDAR-R31: 8, 29 → “八月廿九”. */
function lunarMonthDay(month: number, day: number): string {
  const digits = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  const months = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
  const days = day <= 10 ? `初${digits[day]}` : day < 20 ? `十${digits[day - 10]}` : day === 20 ? '二十'
    : day < 30 ? `廿${digits[day - 20]}` : '三十';
  return `${months[month - 1]}月${days}`;
}
export function eventRecurrenceLabel(rule: CalendarRecurrenceRule): string {
  const s = rule.schedule;
  if (s.unit === 'workday') return s.interval === 1 ? '每个工作日' : `每 ${s.interval} 个工作日`;
  if (s.unit === 'lunar-year') return `${s.interval === 1 ? '每年' : `每 ${s.interval} 年`}农历${lunarMonthDay(s.month, s.day)}`;
  const every = s.interval === 1 ? (s.unit === 'day' ? '每天' : `每${unitName[s.unit]}`) : `每 ${s.interval} ${unitName[s.unit]}`;
  if (s.unit === 'week' && s.weekdays) return every + ' ' + s.weekdays.map((d) => WEEKDAYS[d - 1]).join('、');
  return every;
}
