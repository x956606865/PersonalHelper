import { calendarEventSchema } from '../contracts/calendar-events';
import type { CalendarRecurrenceRule } from '../contracts/calendar-event-recurrence';
import { createCalendarAggregate, updateCalendarAggregate } from '../core/calendar-event-recurrence';
import { makeHolidayYear } from '../core/holiday-data';
import { holidaySeeds } from '../core/holiday-seeds';
import type { Result } from '../contracts/result';
import type { MockWorkspaceOptions } from './workspace';

export const sampleCalendarRecurrenceContext = { date: '2026-10-22', timeZone: 'Asia/Shanghai' };
export const sampleCalendarRecurrenceIds = {
  overlapping: '8a000000-0000-4000-8000-000000000001', moved: '8a000000-0000-4000-8000-000000000002',
  workdays: '8a000000-0000-4000-8000-000000000003', active: '8a000000-0000-4000-8000-000000000004',
  archived: '8a000000-0000-4000-8000-000000000005',
};
const timestamp = '2026-10-20T01:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error.message); return result.value; };
/** Overlap, moved immutable identity, actual-project archive filtering and a makeup Saturday. */
export function sampleCalendarRecurrenceWorkspace(): MockWorkspaceOptions {
  const ids = sampleCalendarRecurrenceIds;
  const holidays = holidaySeeds.map(seed => makeHolidayYear(seed.data, 'bundled', seed.version, seed.verifiedAt));
  const context = { timeZone: sampleCalendarRecurrenceContext.timeZone, holidays };
  const daily: CalendarRecurrenceRule = { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } };
  const root = (id: string, title: string, startDate: string, endDate = startDate, projectId: string | null = null) =>
    calendarEventSchema.parse({ id, title, projectId, time: { kind: 'all-day', startDate, endDate }, markdown: '', images: [],
      revision: 1, createdAt: timestamp, updatedAt: timestamp });
  const overlapping = take(createCalendarAggregate(root(ids.overlapping, '三天安排，每日重复', '2026-10-20', '2026-10-22'), daily, context));
  let moved = take(createCalendarAggregate(root(ids.moved, '归档项目系列', '2026-10-20', '2026-10-20', ids.archived), daily, context));
  moved = take(updateCalendarAggregate(moved, { scope: 'this', occurrence: { segmentId: 1, originalDate: '2026-10-20' } },
    { title: '移到十一月的单次安排', projectId: ids.active, time: { kind: 'all-day', startDate: '2026-11-02', endDate: '2026-11-02' } }, context));
  const workdays = take(createCalendarAggregate(root(ids.workdays, '工作日与补班安排', '2026-10-09'),
    { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 3 } }, context));
  const project = (id: string, archived: boolean) => ({ id, name: archived ? '已归档项目' : '活动项目', category: 'other' as const,
    revision: 1, createdAt: timestamp, updatedAt: timestamp,
    ...(archived ? { status: 'archived' as const, archivedAt: timestamp } : { status: 'active' as const, archivedAt: null }) });
  return { now: () => timestamp, timeZone: () => context.timeZone, holidays: { initialYears: holidays },
    initialProjects: [project(ids.active, false), project(ids.archived, true)], initialCalendarSeries: [overlapping, moved, workdays] };
}
