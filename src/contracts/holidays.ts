import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import type { Result } from './result';
import { civilDateSchema, instantSchema } from './task-dates';

export const HOLIDAYS_CONTRACT_VERSION = '0.1.0' as const;
export const HOLIDAY_MAX_QUERY_DAYS = 366;
export const holidayYearSchema = z.number().int().min(1).max(9999);
const uniqueYears = z.array(holidayYearSchema).max(3).refine((years) => new Set(years).size === years.length, '年度不能重复。');
const rangeFields = { startDate: civilDateSchema, endDate: civilDateSchema };
function validRange(value: { startDate: string; endDate: string }): boolean {
  if (!civilDateSchema.safeParse(value.startDate).success || !civilDateSchema.safeParse(value.endDate).success) return false;
  const days = Temporal.PlainDate.from(value.startDate).until(value.endDate).days;
  return days >= 0 && days < HOLIDAY_MAX_QUERY_DAYS;
}
export const holidayQuerySchema = z.strictObject(rangeFields).refine(validRange, '范围必须包含 1 至 366 个民用日期。');
export const holidayRefreshSchema = z.strictObject({ years: uniqueYears.refine((years) => years.length > 0, '请选择年度。') });
export type HolidayQuery = z.infer<typeof holidayQuerySchema>;
export type HolidayRefreshInput = z.infer<typeof holidayRefreshSchema>;

export const holidayPaperSchema = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['www.gov.cn', 'gov.cn'].includes(url.hostname)
      && !url.username && !url.password && !url.port;
  } catch { return false; }
}, '来源必须是中国政府网的 HTTPS 公告网址。');
export const holidayRefreshErrorSchema = z.enum(['network', 'not-found', 'invalid-data']);
export type HolidayRefreshError = z.infer<typeof holidayRefreshErrorSchema>;
export const holidayYearStatusSchema = z.strictObject({
  year: holidayYearSchema, availability: z.enum(['available', 'missing']), origin: z.enum(['bundled', 'remote']).nullable(),
  version: z.string().regex(/^[a-f0-9]{64}$/).nullable(), papers: z.array(holidayPaperSchema).max(20),
  updatedAt: instantSchema.nullable(), lastCheckedAt: instantSchema.nullable(), lastError: holidayRefreshErrorSchema.nullable(),
}).refine((status) => status.availability === 'available'
  ? status.origin !== null && status.version !== null && status.updatedAt !== null && status.papers.length > 0
  : status.origin === null && status.version === null && status.updatedAt === null && status.papers.length === 0,
'年度可用性必须与缓存元数据一致。').refine((status) => status.lastError === null || status.lastCheckedAt !== null,
'失败检查必须包含检查时间。');
export type HolidayYearStatus = z.infer<typeof holidayYearStatusSchema>;

export const holidayDaySchema = z.strictObject({
  date: civilDateSchema, kind: z.enum(['holiday', 'makeup-workday', 'weekday', 'weekend', 'unknown']),
  name: z.string().trim().min(1).max(100).nullable(), isWorkday: z.boolean().nullable(),
  sourceYears: uniqueYears, missingYears: uniqueYears,
}).refine((day) => {
  if (day.kind === 'unknown') return day.isWorkday === null && day.name === null && day.missingYears.length > 0;
  if (day.missingYears.length || !day.sourceYears.length || day.isWorkday !== ['weekday', 'makeup-workday'].includes(day.kind)) return false;
  return (day.kind === 'holiday' || day.kind === 'makeup-workday') ? day.name !== null : day.name === null;
}, '日期分类、工作日结果、名称和完整性必须一致。');
export type HolidayDay = z.infer<typeof holidayDaySchema>;

/** Annual title years needed to confirm ordinary dates; December can be changed by the next notice. */
export function holidayYearsForDate(date: string): number[] {
  const year = Number(date.slice(0, 4));
  return date.slice(5, 7) === '12' && year < 9999 ? [year, year + 1] : [year];
}
export const holidaySnapshotSchema = z.strictObject({ ...rangeFields,
  days: z.array(holidayDaySchema).min(1).max(HOLIDAY_MAX_QUERY_DAYS), years: z.array(holidayYearStatusSchema).min(1).max(3),
}).refine(validRange, '节假日范围无效。').refine((snapshot) => {
  if (!validRange(snapshot)) return false;
  const expectedYears = new Set<number>();
  const first = Temporal.PlainDate.from(snapshot.startDate);
  const count = first.until(snapshot.endDate).days + 1;
  if (snapshot.days.length !== count) return false;
  const statuses = new Map(snapshot.years.map((status) => [status.year, status]));
  if (statuses.size !== snapshot.years.length) return false;
  for (let i = 0; i < count; i++) {
    const day = snapshot.days[i]!, date = first.add({ days: i }).toString();
    if (day.date !== date) return false;
    const required = holidayYearsForDate(date);
    required.forEach((year) => expectedYears.add(year));
    if (day.sourceYears.some((year) => !required.includes(year) || statuses.get(year)?.availability !== 'available')
      || day.missingYears.some((year) => !required.includes(year) || statuses.get(year)?.availability !== 'missing')) return false;
    if (day.kind === 'weekday' || day.kind === 'weekend') {
      if (day.sourceYears.length !== required.length || required.some((year) => !day.sourceYears.includes(year))) return false;
      if (day.isWorkday !== (first.add({ days: i }).dayOfWeek <= 5)) return false;
    }
    if (day.kind === 'unknown' && required.some((year) => !day.sourceYears.includes(year) && !day.missingYears.includes(year))) return false;
  }
  return snapshot.years.length === expectedYears.size && snapshot.years.every((year, index) =>
    expectedYears.has(year.year) && (index === 0 || snapshot.years[index - 1]!.year < year.year));
}, '快照必须完整覆盖范围，日期和来源年度必须一致。');
export type HolidaySnapshot = z.infer<typeof holidaySnapshotSchema>;
export const holidayRefreshReportSchema = z.strictObject({ years: z.array(holidayYearStatusSchema).min(1).max(3) })
  .refine((report) => new Set(report.years.map((year) => year.year)).size === report.years.length, '刷新结果年度不能重复。');
export type HolidayRefreshReport = z.infer<typeof holidayRefreshReportSchema>;
export const holidayChangedEventSchema = z.strictObject({ type: z.literal('holidays.changed'),
  year: holidayYearSchema, reason: z.enum(['updated', 'checked']) });
export type HolidayChangedEvent = z.infer<typeof holidayChangedEventSchema>;

/** Subscribe before querying. Refresh may partially succeed by year; inspect each lastError. */
export interface HolidaysClient {
  query(input: HolidayQuery): Promise<Result<HolidaySnapshot>>;
  refresh(input: HolidayRefreshInput): Promise<Result<HolidayRefreshReport>>;
  subscribe(listener: (event: HolidayChangedEvent) => void): () => void;
}
