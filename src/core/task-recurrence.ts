import { Temporal } from '@js-temporal/polyfill';
import { civilDateSchema, taskDateSchema, timeZoneSchema } from '../contracts/task-dates';
import type { TaskDate } from '../contracts/task-dates';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { Task, UpdateTaskInput } from '../contracts/tasks';
import type { RecurrenceRule, TaskRecurrence } from '../contracts/task-recurrence';

export const currentTimeZone = (): string => timeZoneSchema.parse(new Intl.DateTimeFormat().resolvedOptions().timeZone);
const invalid = (field: string, message: string): Result<never> => ({ ok: false, error: {
  code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }],
} });
export const recurrenceError = (taskId: string, code: 'RECURRENCE_DATE_RANGE' | 'RECURRENCE_UNDO_UNAVAILABLE'): Result<never> => ({
  ok: false, error: { code, taskId, writeOutcome: 'not_committed', message: code === 'RECURRENCE_DATE_RANGE'
    ? '下一期日期超出支持范围（0001—9999），请调整重复规则或结束条件。' : '最近一次完成已被后续编辑取代，无法撤销。' },
});
function local(value: TaskDate, zone: string): { date: Temporal.PlainDate; time: string | null } {
  if (value.kind === 'date') return { date: Temporal.PlainDate.from(value.date), time: null };
  const zoned = Temporal.Instant.from(value.instant).toZonedDateTimeISO(zone);
  return { date: zoned.toPlainDate(), time: zoned.toPlainTime().toString({ fractionalSecondDigits: 3 }) };
}
function template(task: Task, rule: RecurrenceRule, zone: string): Result<TaskRecurrence> {
  const value = task[rule.anchor];
  if (!value) return invalid('rule.anchor', '请先设置作为重复基准的日期。');
  const anchor = local(value, zone);
  if (!civilDateSchema.safeParse(anchor.date.toString()).success) return recurrenceError(task.id, 'RECURRENCE_DATE_RANGE');
  const other = task[rule.anchor === 'planned' ? 'due' : 'planned'];
  const companion = other ? local(other, zone) : null;
  if (companion && !civilDateSchema.safeParse(companion.date.toString()).success) return recurrenceError(task.id, 'RECURRENCE_DATE_RANGE');
  return success({ rule, anchorDate: anchor.date.toString(), anchorTime: anchor.time,
    companion: companion ? { dayOffset: anchor.date.until(companion.date).days, time: companion.time } : null,
    scheduledDate: anchor.date.toString(), completedCount: 0, ended: false });
}
export function changeRecurrence(task: Task, rule: RecurrenceRule | null, zone: string): Result<Task> {
  if (rule === null) return success({ ...task, recurrence: null });
  const state = template(task, rule, zone);
  return state.ok ? success({ ...task, recurrence: state.value }) : state;
}
export function changeTaskDetails(task: Task, changes: UpdateTaskInput['changes'], scope: UpdateTaskInput['recurrenceScope'], zone: string): Result<Task> {
  const patch = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  const next = { ...task, ...patch };
  if (!task.recurrence || JSON.stringify([task.planned, task.due]) === JSON.stringify([next.planned, next.due])) return success(next);
  if (!scope) return invalid('recurrenceScope', '修改重复任务日期时，请明确仅本期或重新设置后续日期。');
  if (!next[task.recurrence.rule.anchor]) return invalid('changes', '重复任务需要保留基准日期；清除前请先取消重复。');
  if (scope === 'current') return success(next);
  const state = template(next, task.recurrence.rule, zone);
  return state.ok ? success({ ...next, recurrence: { ...state.value,
    completedCount: task.recurrence.completedCount, ended: task.recurrence.ended } }) : state;
}
function add(date: Temporal.PlainDate, schedule: RecurrenceRule['schedule'], periods: number): Temporal.PlainDate {
  const n = schedule.interval * periods;
  switch (schedule.unit) {
    case 'day': return date.add({ days: n });
    case 'week': return date.add({ weeks: n });
    case 'month': return date.add({ months: n });
    case 'year': return date.add({ years: n });
  }
}
function generated(date: Temporal.PlainDate, time: string | null, zone: string): TaskDate {
  const day = civilDateSchema.parse(date.toString());
  if (time === null) return { kind: 'date', date: day };
  return taskDateSchema.parse({ kind: 'datetime', timeZone: zone,
    instant: date.toPlainDateTime(time).toZonedDateTime(zone, { disambiguation: 'compatible' })
      .toInstant().toString({ fractionalSecondDigits: 3 }) });
}
function fixedNext(state: TaskRecurrence, timestamp: string, zone: string): { date: Temporal.PlainDate; value: TaskDate } | null {
  const anchor = Temporal.PlainDate.from(state.anchorDate);
  const now = Temporal.Instant.from(timestamp).toZonedDateTimeISO(zone).toPlainDate();
  const current = Temporal.PlainDate.from(state.scheduledDate);
  const threshold = Temporal.PlainDate.compare(now, current) > 0 ? now : current;
  const schedule = state.rule.schedule;
  let start = anchor;
  let elapsed: number;
  if (schedule.unit === 'week') {
    start = anchor.subtract({ days: anchor.dayOfWeek - 1 });
    elapsed = Math.floor(start.until(threshold).days / (schedule.interval * 7));
  } else if (schedule.unit === 'day') elapsed = Math.floor(anchor.until(threshold).days / schedule.interval);
  else if (schedule.unit === 'month') elapsed = Math.floor(((threshold.year - anchor.year) * 12 + threshold.month - anchor.month) / schedule.interval);
  else elapsed = Math.floor((threshold.year - anchor.year) / schedule.interval);
  // Jump directly near the threshold, then inspect at most three cycle boundaries.
  // Clock gaps can shift a candidate but never change the stored original template.
  for (let period = Math.max(0, elapsed); period <= Math.max(0, elapsed) + 2; period++) {
    const base = add(start, schedule, period);
    const candidates = schedule.unit === 'week'
      ? (schedule.weekdays ?? [anchor.dayOfWeek]).map((day) => base.add({ days: day - 1 })) : [base];
    for (const date of candidates) {
      if (Temporal.PlainDate.compare(date, current) <= 0) continue;
      if (state.rule.end.kind === 'until' && Temporal.PlainDate.compare(date, state.rule.end.date) > 0) return null;
      const value = generated(date, state.anchorTime, zone);
      if (value.kind === 'date' ? value.date > now.toString() : value.instant > timestamp) return { date, value };
    }
  }
  throw new RangeError('No future recurrence within candidate boundaries.');
}
function nextOccurrence(state: TaskRecurrence, timestamp: string, zone: string): { date: Temporal.PlainDate; value: TaskDate } | null {
  if (state.rule.end.kind === 'until' && state.scheduledDate >= state.rule.end.date) return null;
  if (state.rule.mode === 'fixed') return fixedNext(state, timestamp, zone);
  const completion = Temporal.Instant.from(timestamp).toZonedDateTimeISO(zone);
  const date = add(completion.toPlainDate(), state.rule.schedule, 1);
  if (state.rule.end.kind === 'until' && Temporal.PlainDate.compare(date, state.rule.end.date) > 0) return null;
  return { date, value: generated(date, state.anchorTime === null ? null
    : completion.toPlainTime().toString({ fractionalSecondDigits: 3 }), zone) };
}

export interface RecurrenceTransition { task: Task; undo: Task | null }
/** Called after any aggregate mutation that may complete a parent. No history or background generation. */
export function applyRecurrenceCompletion(before: Task, changed: Task, timestamp: string, zone: string): Result<RecurrenceTransition> {
  const state = changed.recurrence;
  if (!state || state.ended || before.status !== 'open' || changed.status !== 'completed') return success({ task: changed, undo: null });
  try {
    const completedCount = state.completedCount + 1;
    if (!Number.isSafeInteger(completedCount)) return recurrenceError(before.id, 'RECURRENCE_DATE_RANGE');
    const next = state.rule.end.kind === 'count' && completedCount >= state.rule.end.count ? null : nextOccurrence(state, timestamp, zone);
    const undo = { ...before, canUndoRecurrence: false };
    if (!next) return success({ undo, task: { ...changed, recurrence: { ...state, completedCount, ended: true } } });
    const companion = state.companion ? generated(next.date.add({ days: state.companion.dayOffset }), state.companion.time, zone) : null;
    const task: Task = { ...changed, status: 'open', completedAt: null,
      planned: state.rule.anchor === 'planned' ? next.value : companion,
      due: state.rule.anchor === 'due' ? next.value : companion,
      subtasks: changed.subtasks.map((item) => ({ ...item, status: 'open', completedAt: null, updatedAt: timestamp })),
      recurrence: { ...state, scheduledDate: next.date.toString(), completedCount, ended: false } };
    return success({ task, undo });
  } catch { return recurrenceError(before.id, 'RECURRENCE_DATE_RANGE'); }
}
