import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { holidayQuerySchema, holidayRefreshSchema, holidaySnapshotSchema, holidayRefreshReportSchema } from './holidays';
import type { HolidaySnapshot, HolidayRefreshReport } from './holidays';

export const holidayOperationSchema = z.enum(['query', 'refresh']);
export type HolidayOperation = z.infer<typeof holidayOperationSchema>;
export const holidayCoreOperationSchema = z.enum(['holidays.query', 'holidays.refresh']);
export type HolidayCoreOperation = z.infer<typeof holidayCoreOperationSchema>;
export const holidayChannels = { query: 'holidays:query', refresh: 'holidays:refresh', changed: 'holidays:changed' } as const;
export type HolidayReply = Result<HolidaySnapshot | HolidayRefreshReport>;
const replies = { query: resultSchema(holidaySnapshotSchema), refresh: resultSchema(holidayRefreshReportSchema) };
export function validateHolidayInput(operation: HolidayOperation, input: unknown): Result<unknown> {
  return operation === 'query' ? validate(holidayQuerySchema, input) : validate(holidayRefreshSchema, input);
}
export function parseHolidayReply(operation: HolidayOperation, input: unknown): HolidayReply | undefined {
  const parsed = replies[operation].safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function validateHolidayCoreInput(operation: HolidayCoreOperation, input: unknown): Result<unknown> {
  return validateHolidayInput(operation === 'holidays.query' ? 'query' : 'refresh', input);
}
export function parseHolidayCoreReply(operation: HolidayCoreOperation, input: unknown): HolidayReply | undefined {
  return parseHolidayReply(operation === 'holidays.query' ? 'query' : 'refresh', input);
}
