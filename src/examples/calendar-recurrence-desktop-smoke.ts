import type { ReiPanelBridge } from '../contracts/desktop';
import type { Result } from '../contracts/result';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';

type Bridge = Pick<Extract<ReiPanelBridge, { mode: 'tasks' }>, 'calendarEvents' | 'schedule'>;
const eventId = '94000000-0000-4000-8000-000000000001';
const imageId = '94000000-0000-4000-8000-000000000002';
const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
const future = { scope: 'future' as const, occurrence: { segmentId: 1, originalDate: '2026-10-21' } };
const range = { startDate: '2026-10-19', endDate: '2026-10-25', timeZone: 'Asia/Taipei', types: ['event' as const] };
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

export async function runCalendarRecurrenceDesktopSmoke(c: Bridge, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], revisions = new Set<number>(), aggregate = new Set<number>();
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push('calendar recurrence: ' + name); };
  let wake = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (revision: number) => new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Repeated calendar notification timed out')), 12_000);
    wake = () => { if (revisions.has(revision) && aggregate.has(revision)) { clearTimeout(timer); resolve(); } };
    wake();
  });
  const off = [c.calendarEvents.subscribe((event) => { if (event.eventId === eventId) { revisions.add(event.revision); wake(); } }),
    c.schedule.subscribe((event) => { if (event.type === 'calendar-event.changed' && event.eventId === eventId) { aggregate.add(event.revision); wake(); } })];
  const entries = async () => take(await c.schedule.calendar(range)).entries.filter((entry) => entry.kind === 'event' && entry.event.id === eventId);
  try {
    if (testing.run === 2) {
      const root = take(await c.calendarEvents.get({ id: eventId }));
      const instance = take(await c.calendarEvents.get({ id: eventId, occurrence }));
      check('series, exception and scoped image survive restart', root.revision === 4 && root.images.length === 0
        && instance.images[0]?.id === imageId && instance.time.kind === 'all-day' && instance.time.startDate === '2026-10-25');
      if (testing.role === 'driver') check('managed scoped image exports without original source',
        !take(await c.calendarEvents.exportImage({ eventId, imageId })).canceled);
    }
    if (testing.role === 'observer') {
      await testing.observerReady('calendar-recurrence');
      await wait(testing.run === 1 ? 4 : 5);
      check('both subscriptions invalidate across real windows', true);
      const rows = await entries();
      const dates = rows.map((entry) => entry.date).sort();
      if (testing.run === 1) {
        check('moved and future instances have distinct stable identities', JSON.stringify(dates) === JSON.stringify(['2026-10-19', '2026-10-21', '2026-10-22', '2026-10-25'])
          && new Set(rows.map((entry) => entry.key)).size === 4
          && rows.some((entry) => entry.kind === 'event' && entry.date === '2026-10-21' && entry.event.title === '后续日程'));
        const instance = take(await c.calendarEvents.get({ id: eventId, occurrence }));
        check('scoped image belongs to the original occurrence after it moves', instance.images[0]?.id === imageId
          && take(await c.calendarEvents.getPreview({ eventId, imageId })).url.startsWith('reipanel-asset:'));
        const stale = await c.calendarEvents.update({ id: eventId, expectedRevision: 3, target: { scope: 'this', occurrence }, changes: { title: 'stale' } });
        check('all scopes share the root optimistic revision', !stale.ok && stale.error.code === 'CALENDAR_EVENT_CONFLICT');
        await testing.observerReady('calendar-recurrence-read');
      } else {
        check('future deletion follows nominal order and retains an earlier moved instance', JSON.stringify(dates) === JSON.stringify(['2026-10-19', '2026-10-25']));
        take(await c.calendarEvents.delete({ id: eventId, expectedRevision: 5, target: { scope: 'all' } }));
      }
    } else {
      await testing.waitForObserver('calendar-recurrence');
      if (testing.run === 1) {
        take(await c.calendarEvents.create({ id: eventId, title: '每日日程', time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' },
          recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 4 } } }));
        take(await c.calendarEvents.update({ id: eventId, expectedRevision: 1, target: { scope: 'this', occurrence },
          changes: { time: { kind: 'all-day', startDate: '2026-10-25', endDate: '2026-10-25' }, title: '移动的单次日程' } }));
        const selection = take(await c.calendarEvents.chooseImages()).files[0]!;
        const imported = take(await c.calendarEvents.importImage({ eventId, expectedRevision: 2, imageId,
          selectionId: selection.selectionId, target: { scope: 'this', occurrence } }));
        check('scoped import returns canonical root and updated revision', imported.event.revision === 3 && imported.event.images.length === 0);
        take(await c.calendarEvents.update({ id: eventId, expectedRevision: 3, target: future, changes: { title: '后续日程' } }));
        await testing.waitForObserver('calendar-recurrence-read');
        check('another window reads the committed repeated series', (await entries()).length === 4);
      } else {
        const rows = await entries();
        const boundary = rows.find((entry) => entry.kind === 'event' && entry.date === '2026-10-21');
        if (boundary?.kind !== 'event' || !boundary.event.recurrence?.occurrence) throw new Error('Missing future segment');
        take(await c.calendarEvents.delete({ id: eventId, expectedRevision: 4, target: { scope: 'future', occurrence: boundary.event.recurrence.occurrence } }));
        await wait(6);
        const absent = await c.calendarEvents.get({ id: eventId });
        check('whole-series deletion removes the aggregate after cross-window acknowledgement', !absent.ok && absent.error.code === 'CALENDAR_EVENT_NOT_FOUND');
      }
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off.forEach((unsubscribe) => unsubscribe()); }
}
