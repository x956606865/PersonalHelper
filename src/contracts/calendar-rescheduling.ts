import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { calendarEventSchema, calendarEventTimeSchema, updateCalendarEventSchema } from './calendar-events';
import type { CalendarEvent, CalendarEventTime, CalendarEventsClient } from './calendar-events';
import { calendarRecurrenceRuleSchema } from './calendar-event-recurrence';
import type { CalendarRecurrenceRule } from './calendar-event-recurrence';
import { calendarSnapshotSchema } from './schedule';
import type { CalendarSnapshot } from './schedule';
import { civilDateSchema, timeZoneSchema, taskDateSchema, resolvePreciseLocalTaskTime } from './task-dates';
import type { LocalTimeResolution, TaskDate, TimedTaskDate } from './task-dates';
import { updateTaskSchema } from './tasks';
import type { UpdateTaskInput } from './tasks';
import { success, validate } from './result';
import type { Result } from './result';

export const CALENDAR_RESCHEDULING_CONTRACT_VERSION = '0.1.0' as const;
export type RescheduleTimeField = 'planned' | 'due' | 'start';
type TaskRole = 'planned' | 'due';
type TaskDates = Partial<Record<TaskRole, TaskDate>>;
export interface CalendarRescheduleInput {
  snapshot: CalendarSnapshot;
  entryKey: string;
  grabbedDate: string;
  targetDate: string;
  timeZone: string;
  taskRole?: TaskRole | 'both';
  taskScope?: 'current' | 'series';
  eventScope?: 'this' | 'future' | 'all';
  rootEvent?: CalendarEvent;
  recurrenceRule?: CalendarRecurrenceRule | null;
  timeChoices?: Partial<Record<RescheduleTimeField, 'earlier' | 'later'>>;
  /** Explicit replacement clock HH:mm:ss.SSS; target date and event duration are retained. */
  timeOverrides?: Partial<Record<RescheduleTimeField, string>>;
}
export type CalendarReschedulePreparation =
  | { kind: 'noop' }
  | { kind: 'needs-choice'; choice: 'task-role' | 'task-scope' | 'event-scope'; options: string[] }
  | { kind: 'needs-root'; eventId: string; expectedRevision: number }
  | { kind: 'needs-time'; fields: { field: RescheduleTimeField; localDateTime: string; resolution: LocalTimeResolution }[] }
  | { kind: 'ready'; source: 'task'; update: UpdateTaskInput; warnings: string[];
    preview: { before: TaskDates; after: TaskDates; scope: 'single' | 'current' | 'series'; basis: 'entry' } }
  | { kind: 'ready'; source: 'event'; update: Parameters<CalendarEventsClient['update']>[0]; warnings: string[];
    preview: { before: CalendarEventTime; after: CalendarEventTime; scope: 'single' | 'this' | 'future' | 'all'; basis: 'entry' | 'root' } };

const clockSchema = z.string().regex(/^\d{2}:\d{2}:\d{2}\.\d{3}$/).refine((value) => {
  try { return Temporal.PlainTime.from(value).toString({ fractionalSecondDigits: 3 }) === value; }
  catch { return false; }
});
const choiceSchema = z.enum(['earlier', 'later']).optional();
const inputSchema = z.strictObject({ snapshot: calendarSnapshotSchema, entryKey: z.string(), grabbedDate: civilDateSchema,
  targetDate: civilDateSchema, timeZone: timeZoneSchema, taskRole: z.enum(['planned', 'due', 'both']).optional(),
  taskScope: z.enum(['current', 'series']).optional(), eventScope: z.enum(['this', 'future', 'all']).optional(),
  rootEvent: calendarEventSchema.optional(), recurrenceRule: calendarRecurrenceRuleSchema.nullable().optional(),
  timeChoices: z.strictObject({ planned: choiceSchema, due: choiceSchema, start: choiceSchema }).optional(),
  timeOverrides: z.strictObject({ planned: clockSchema.optional(), due: clockSchema.optional(), start: clockSchema.optional() }).optional(),
});
const invalid = (field: string, message: string): Result<never> => ({ ok: false, error: {
  code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }],
} });
const displayDate = (value: TaskDate, zone: string): string => value.kind === 'date' ? value.date
  : Temporal.Instant.from(value.instant).toZonedDateTimeISO(zone).toPlainDate().toString();

function timedEventOnDate(time: Extract<CalendarEventTime, { kind: 'timed' }>, date: string, zone: string): boolean {
  const day = Temporal.PlainDate.from(date);
  const from = day.toZonedDateTime('UTC').toInstant();
  const until = day.add({ days: 1 }).toZonedDateTime('UTC').toInstant();
  const start = Temporal.Instant.from(time.startInstant).epochNanoseconds;
  const end = Temporal.Instant.from(time.endInstant).epochNanoseconds;
  // Like Schedule projection, intersect each offset period: midnight rollbacks can split a civil day.
  let cursor = from.subtract({ hours: 24 }).toZonedDateTimeISO(zone);
  const limit = until.add({ hours: 24 });
  while (cursor.epochNanoseconds < limit.epochNanoseconds) {
    const transition = cursor.getTimeZoneTransition('next');
    const boundary = transition === null || transition.epochNanoseconds > limit.epochNanoseconds
      ? limit : transition.toInstant();
    const offset = BigInt(cursor.offsetNanoseconds);
    const first = [cursor.epochNanoseconds, from.epochNanoseconds - offset, start].reduce((a, b) => a > b ? a : b);
    const last = [boundary.epochNanoseconds, until.epochNanoseconds - offset, end].reduce((a, b) => a < b ? a : b);
    if (first < last) return true;
    cursor = boundary.toZonedDateTimeISO(zone);
  }
  return false;
}

/** Pure browser preparation. Ready validates dates/shape only; source update validates recurrence and revision atomically.
 * Keep this snapshot and its revision fixed while resolving choices. A changed view/source invalidates the draft.
 */
export function prepareCalendarReschedule(input: CalendarRescheduleInput): Result<CalendarReschedulePreparation> {
  const parsed = validate(inputSchema, input);
  if (!parsed.ok) return parsed;
  try { return prepare(parsed.value); }
  catch (error) {
    // Temporal arithmetic can leave the public 0001..9999 range at either endpoint.
    if (error instanceof RangeError) return invalid('targetDate', '移动后的日期或时刻超出支持范围。');
    throw error;
  }
}

function prepare(input: CalendarRescheduleInput): Result<CalendarReschedulePreparation> {
  const { snapshot, grabbedDate, targetDate, timeZone } = input;
  if (snapshot.timeZone !== timeZone) return invalid('timeZone', '显示时区已变化，请重新开始改期。');
  const entry = snapshot.entries.find((item) => item.key === input.entryKey);
  if (!entry || entry.date !== grabbedDate) return invalid('entryKey', '必须使用快照中的条目及其显示日期。');
  // Release dates come from the source calendar (RSS-R30); they are never moved here.
  if (entry.kind === 'milestone' || entry.kind === 'release') return invalid('entryKey', '此来源不支持日历改期。');
  if (entry.kind === 'task') {
    const actualRoles = (['planned', 'due'] as const).filter((role) => {
      const date = entry.task[role]; return date !== null && displayDate(date, timeZone) === grabbedDate;
    });
    if (actualRoles.join() !== entry.roles.join()) return invalid('entryKey', '任务角色必须与实际显示日期一致。');
  } else {
    const time = entry.event.time;
    const visible = time.kind === 'all-day' ? grabbedDate >= time.startDate && grabbedDate <= time.endDate
      : timedEventOnDate(time, grabbedDate, timeZone);
    if (!visible) return invalid('grabbedDate', '被抓取日期不在日程的显示范围中。');
  }
  if (grabbedDate === targetDate) return success({ kind: 'noop' });
  const days = Temporal.PlainDate.from(grabbedDate).until(targetDate).days;
  const pending: Extract<CalendarReschedulePreparation, { kind: 'needs-time' }>['fields'] = [];
  function move(value: TaskDate, field: RescheduleTimeField): Result<TaskDate | null> {
    if (value.kind === 'date') {
      if (input.timeOverrides?.[field] !== undefined || input.timeChoices?.[field] !== undefined)
        return invalid(field, '仅日期字段不能选择钟点。');
      return validate(taskDateSchema, { kind: 'date', date: Temporal.PlainDate.from(value.date).add({ days }).toString() });
    }
    const zoned = Temporal.Instant.from(value.instant).toZonedDateTimeISO(timeZone);
    const date = zoned.toPlainDate().add({ days }).toString();
    const valid = validate(civilDateSchema, date); if (!valid.ok) return valid;
    const clock = input.timeOverrides?.[field] ?? zoned.toPlainTime().toString({ fractionalSecondDigits: 3 });
    const localDateTime = `${date}T${clock}`;
    const result = resolvePreciseLocalTaskTime({ localDateTime, timeZone });
    if (!result.ok) return result;
    const resolution = result.value, choice = input.timeChoices?.[field];
    let resolved: TimedTaskDate;
    if (resolution.kind === 'resolved') resolved = resolution.value;
    else if (resolution.kind === 'ambiguous' && choice !== undefined) resolved = resolution.choices[choice === 'earlier' ? 0 : 1];
    else { pending.push({ field, localDateTime, resolution }); return success(null); }
    return validate(taskDateSchema, { ...resolved, timeZone: value.timeZone });
  }
  if (entry.kind === 'task') {
    if (input.eventScope !== undefined || input.rootEvent !== undefined || input.recurrenceRule !== undefined)
      return invalid('eventScope', '任务改期不能使用日程选项。');
    if (input.timeChoices?.start !== undefined || input.timeOverrides?.start !== undefined)
      return invalid('start', '任务改期应按计划或截止字段选择时间。');
    if (entry.roles.length === 2 && input.taskRole === undefined)
      return success({ kind: 'needs-choice', choice: 'task-role', options: ['planned', 'due', 'both'] });
    const roles: TaskRole[] = input.taskRole === 'both' ? ['planned', 'due'] : [input.taskRole ?? entry.roles[0]!];
    if (roles.some((role) => !entry.roles.includes(role))) return invalid('taskRole', '只能修改当前条目包含的日期字段。');
    if (entry.task.recurrence !== null && input.taskScope === undefined)
      return success({ kind: 'needs-choice', choice: 'task-scope', options: ['current', 'series'] });
    if (entry.task.recurrence === null && input.taskScope !== undefined) return invalid('taskScope', '普通任务不需要重复范围。');
    const before: TaskDates = {}, after: TaskDates = {};
    for (const role of roles) {
      const original = entry.task[role]!;
      before[role] = original;
      const moved = move(original, role); if (!moved.ok) return moved;
      if (moved.value !== null) after[role] = moved.value;
    }
    if (pending.length) return success({ kind: 'needs-time', fields: pending });
    const update = validate(updateTaskSchema, { id: entry.task.id, expectedRevision: entry.task.revision, changes: after,
      ...(input.taskScope === undefined ? {} : { recurrenceScope: input.taskScope }) });
    if (!update.ok) return update;
    return success({ kind: 'ready', source: 'task', update: update.value, warnings: [],
      preview: { before, after, scope: input.taskScope ?? 'single', basis: 'entry' } });
  }
  if (input.taskRole !== undefined || input.taskScope !== undefined)
    return invalid('taskRole', '日程改期不能使用任务选项。');
  for (const field of ['planned', 'due'] as const) {
    if (input.timeChoices?.[field] !== undefined || input.timeOverrides?.[field] !== undefined)
      return invalid(field, '日程改期只解析开始钟点。');
  }
  const { event } = entry;
  const recurring = event.recurrence !== null;
  if (recurring && input.eventScope === undefined) return success({ kind: 'needs-choice', choice: 'event-scope',
    options: event.recurrence!.detached ? ['this', 'all'] : ['this', 'future', 'all'] });
  if (!recurring && input.eventScope !== undefined) return invalid('eventScope', '普通日程不需要重复范围。');
  if (!recurring && input.recurrenceRule !== undefined) return invalid('recurrenceRule', '改期只能修正重复日程的本次及以后或全部规则。');
  if (event.recurrence?.detached && input.eventScope === 'future') return invalid('eventScope', '独立例外不能修改本次及以后。');
  if (input.eventScope === 'this' && input.recurrenceRule !== undefined) return invalid('recurrenceRule', '仅本次不能修改重复规则。');
  let original = event.time;
  if (input.eventScope === 'all') {
    const root = input.rootEvent;
    if (root === undefined) return success({ kind: 'needs-root', eventId: event.id, expectedRevision: event.revision });
    if (root.id !== event.id || root.revision !== event.revision || root.recurrence?.occurrence != null)
      return invalid('rootEvent', '根详情必须与抓取时的身份和版本一致，不能使用实例详情。');
    original = root.time;
  }
  let after: CalendarEventTime;
  if (original.kind === 'all-day') {
    const start = move({ kind: 'date', date: original.startDate }, 'start'); if (!start.ok) return start;
    after = { kind: 'all-day', startDate: (start.value as Extract<TaskDate, { kind: 'date' }>).date,
      endDate: Temporal.PlainDate.from(original.endDate).add({ days }).toString() };
  } else {
    const start = move({ kind: 'datetime', instant: original.startInstant, timeZone: original.timeZone }, 'start');
    if (!start.ok) return start;
    if (pending.length) return success({ kind: 'needs-time', fields: pending });
    const startInstant = (start.value as TimedTaskDate).instant;
    const duration = Temporal.Instant.from(original.endInstant).epochNanoseconds - Temporal.Instant.from(original.startInstant).epochNanoseconds;
    after = { kind: 'timed', startInstant,
      endInstant: Temporal.Instant.fromEpochNanoseconds(Temporal.Instant.from(startInstant).epochNanoseconds + duration).toString({ fractionalSecondDigits: 3 }),
      timeZone: original.timeZone };
  }
  const time = validate(calendarEventTimeSchema, after); if (!time.ok) return time;
  const scope = input.eventScope;
  const target = scope === undefined ? undefined : scope === 'all' ? { scope } : { scope, occurrence: event.recurrence!.occurrence! };
  const update = validate(updateCalendarEventSchema, { id: event.id, expectedRevision: event.revision,
    ...(target === undefined ? {} : { target }), changes: { time: time.value,
      ...(input.recurrenceRule === undefined ? {} : { recurrenceRule: input.recurrenceRule }) } });
  if (!update.ok) return update;
  const warnings = scope === 'all' || scope === 'future'
    ? ['这会重设重复模板；已有单次时间覆盖按来源规则保留，不保证逐项平移。', '重复规则、结束边界和覆盖范围仍由来源保存接口验证；未自动改写星期或次数。'] : [];
  return success({ kind: 'ready', source: 'event', update: update.value, warnings,
    preview: { before: original, after: time.value, scope: scope ?? 'single', basis: scope === 'all' ? 'root' : 'entry' } });
}
