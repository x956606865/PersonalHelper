import type { CalendarEventsClient } from '../contracts/calendar-events';
import { newCalendarEventId } from '../contracts/calendar-events';
import type { ScheduleClient } from '../contracts/schedule';
import type { Result } from '../contracts/result';
import { createMockWorkspaceClient } from '../mocks/workspace';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
/** Same public calls work with the browser Mock and window.reiPanel. */
export async function runCalendarRecurrenceExample(
  client: { calendarEvents: CalendarEventsClient; schedule: ScheduleClient } = createMockWorkspaceClient(),
  log: (message: string, value?: unknown) => void = console.log,
): Promise<void> {
  const id = newCalendarEventId(), c = client.calendarEvents;
  const range = { startDate: '2026-10-01', endDate: '2026-10-31', timeZone: 'Asia/Taipei', types: ['event' as const] };
  let invalidated = false;
  const off = client.schedule.subscribe(() => { invalidated = true; });
  const read = async () => {
    let snapshot;
    do { invalidated = false; snapshot = take(await client.schedule.calendar(range)); } while (invalidated);
    log('查询范围内的实例与缺失年度', { entries: snapshot.entries.filter((entry) => entry.kind === 'event' && entry.event.id === id),
      recurrenceCoverage: snapshot.recurrenceCoverage });
    return snapshot;
  };
  try {
    let root = take(await c.create({ id, title: '每周复盘', time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' },
      recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [1, 3] }, end: { kind: 'count', count: 4 } } }));
    const first = (await read()).entries.find((entry) => entry.kind === 'event' && entry.event.id === id && entry.date === '2026-10-21');
    if (first?.kind !== 'event' || !first.event.recurrence?.occurrence) throw new Error('Expected recurring instance');
    const occurrence = first.event.recurrence.occurrence;
    const selected = take(await c.get({ id, occurrence }));
    root = take(await c.update({ id, expectedRevision: selected.revision, target: { scope: 'this', occurrence },
      changes: { title: '本次提前一天', time: { kind: 'all-day', startDate: '2026-10-20', endDate: '2026-10-20' } } })).event;
    log('写入返回系列根；按原始实例身份重读单次详情', { root, selected: take(await c.get({ id, occurrence })) });
    root = take(await c.update({ id, expectedRevision: root.revision, target: { scope: 'future', occurrence },
      changes: { markdown: '从选中实例的原始顺序开始更新后续。' } })).event;
    await read();
    root = take(await c.get({ id }));
    take(await c.update({ id, expectedRevision: root.revision, target: { scope: 'all' }, changes: { title: '统一系列标题' } }));
    log('整系列元数据更新保留单次已覆盖的标题');
    await read();
  } finally { off(); }
}
