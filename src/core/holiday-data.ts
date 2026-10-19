import { z } from 'zod';
import { civilDateSchema } from '../contracts/task-dates';
import { holidayPaperSchema, holidayYearSchema, holidayYearStatusSchema } from '../contracts/holidays';
import type { HolidayYearStatus, HolidayRefreshError, HolidaySnapshot } from '../contracts/holidays';
import type { Result } from '../contracts/result';

export const holidaySourceUrl = (year: number) => `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${holidayYearSchema.parse(year)}.json`;
const datasetSchema = z.object({ year: holidayYearSchema, papers: z.array(holidayPaperSchema).min(1).max(20),
  days: z.array(z.strictObject({ date: civilDateSchema, name: z.string().trim().min(1).max(100), isOffDay: z.boolean() })).min(1).max(397),
}).refine((data) => new Set(data.days.map((day) => day.date)).size === data.days.length
  && data.days.every((day) => Number(day.date.slice(0, 4)) === data.year
    || (Number(day.date.slice(0, 4)) === data.year - 1 && day.date.slice(5, 7) === '12')),
'日期必须唯一且属于本年或上一年十二月。');
export type HolidayDataset = z.infer<typeof datasetSchema>;
export interface HolidayYearRecord { data: HolidayDataset | null; status: HolidayYearStatus }
export function parseHolidayDataset(raw: unknown, expectedYear: number): HolidayDataset {
  const data = datasetSchema.parse(raw);
  if (data.year !== expectedYear) throw new Error('HOLIDAY_YEAR_MISMATCH');
  return { year: data.year, papers: [...new Set(data.papers)].sort(), days: data.days.sort((a, b) => a.date.localeCompare(b.date)) };
}
/** Hash only normalized business data: upstream schema/id metadata and ordering do not change the version. */
export async function holidayDatasetVersion(data: HolidayDataset): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export function makeHolidayYear(data: HolidayDataset, origin: 'bundled' | 'remote', version: string, updatedAt: string): HolidayYearRecord {
  return { data: structuredClone(data), status: holidayYearStatusSchema.parse({ year: data.year, availability: 'available',
    origin, version, papers: data.papers, updatedAt, lastCheckedAt: origin === 'remote' ? updatedAt : null, lastError: null }) };
}
/** Shared service boundary used by SQLite and the browser Mock; never exposes an arbitrary URL. */
export interface HolidayRepository {
  query(input: unknown): Result<HolidaySnapshot>;
  readYears(years: readonly number[]): Result<HolidayYearRecord[]>;
  replaceYear(data: HolidayDataset, version: string, checkedAt: string): Result<HolidayYearStatus>;
  recordFailure(year: number, error: HolidayRefreshError, checkedAt: string): Result<HolidayYearStatus>;
}
