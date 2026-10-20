import type { TasksClient } from '../contracts/tasks';
import { newCalendarEventId } from '../contracts/calendar-events';
import type { CalendarEventsClient } from '../contracts/calendar-events';
import type { Result } from '../contracts/result';
import { newTaskId } from '../contracts/result';

export const reschedulingExampleQuery = { startDate: '2026-10-01', endDate: '2026-10-31', timeZone: 'UTC', types: ['task' as const, 'event' as const] };
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
const time = (date: string) => ({ kind: 'all-day' as const, startDate: date, endDate: date });

export async function createCalendarReschedulingFixtures(clients: { tasks: TasksClient; calendarEvents: CalendarEventsClient }) {
  const taskId = newTaskId(), eventId = newCalendarEventId(), weeklyId = newCalendarEventId();
  take(await clients.tasks.create({ id: taskId, title: '改期示例：计划与截止', planned: { kind: 'date', date: '2026-10-20' },
    due: { kind: 'datetime', instant: '2026-10-20T18:30:17.123Z', timeZone: 'Asia/Taipei' } }));
  const event = take(await clients.calendarEvents.create({ id: eventId, title: '改期示例：每日', time: time('2026-10-19'),
    recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 4 } } }));
  take(await clients.calendarEvents.update({ id: eventId, expectedRevision: event.revision,
    target: { scope: 'this', occurrence: { segmentId: 1, originalDate: '2026-10-20' } },
    changes: { time: time('2026-10-25'), markdown: '保留这次覆盖的正文。' } }));
  take(await clients.calendarEvents.create({ id: weeklyId, title: '改期示例：周一', time: time('2026-10-19'),
    recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 3 } } }));
  return { taskId, eventId, weeklyId };
}
