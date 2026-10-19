import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { calendarQuerySchema, calendarSnapshotSchema, todayQuerySchema, todaySnapshotSchema } from './schedule';
import type { CalendarSnapshot, TodaySnapshot } from './schedule';

export const scheduleOperationSchema = z.enum(['calendar', 'today']);
export type ScheduleOperation = z.infer<typeof scheduleOperationSchema>;
export const scheduleCoreOperationSchema = z.enum(['schedule.calendar', 'schedule.today']);
export type ScheduleCoreOperation = z.infer<typeof scheduleCoreOperationSchema>;
export const scheduleChannels = { calendar: 'schedule:calendar', today: 'schedule:today' } as const;
export type ScheduleReply = Result<CalendarSnapshot | TodaySnapshot>;
const replies = { calendar: resultSchema(calendarSnapshotSchema), today: resultSchema(todaySnapshotSchema) };
export function validateScheduleInput(operation: ScheduleOperation, input: unknown): Result<unknown> {
  return operation === 'calendar' ? validate(calendarQuerySchema, input) : validate(todayQuerySchema, input);
}
export function parseScheduleReply(operation: ScheduleOperation, input: unknown): ScheduleReply | undefined {
  const parsed = replies[operation].safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function validateScheduleCoreInput(operation: ScheduleCoreOperation, input: unknown): Result<unknown> {
  return validateScheduleInput(operation === 'schedule.calendar' ? 'calendar' : 'today', input);
}
export function parseScheduleCoreReply(operation: ScheduleCoreOperation, input: unknown): ScheduleReply | undefined {
  return parseScheduleReply(operation === 'schedule.calendar' ? 'calendar' : 'today', input);
}
