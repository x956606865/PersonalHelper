import type { ReiPanelBridge } from '../contracts/desktop';
import type { Result } from '../contracts/result';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';

type Bridge = Pick<Extract<ReiPanelBridge, { mode: 'tasks' }>, 'holidays' | 'schedule'>;
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
// Outside the startup refresh's 2025–2027 window; only this smoke's driver checks this year.
const refreshYear = 2024, refreshRange = { startDate: '2024-01-01', endDate: '2024-01-01' };

export async function runHolidaysDesktopSmoke(c: Bridge, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], off: (() => void)[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error('holidays: ' + name); checks.push('holidays: ' + name); };
  let direct = false, aggregate = false, wake = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitForBoth = () => direct && aggregate ? Promise.resolve() : new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Holiday cross-window notifications timed out.')), 12_000);
    wake = () => { if (direct && aggregate) { clearTimeout(timer); wake = () => {}; resolve(); } };
  });
  try {
    off.push(c.holidays.subscribe((event) => { if (event.year === refreshYear) { direct = true; wake(); } }));
    off.push(c.schedule.subscribe((event) => { if (event.type === 'holidays.changed' && event.year === refreshYear) { aggregate = true; wake(); } }));
    const range = { startDate: '2026-01-04', endDate: '2026-01-04' }, timeZone = 'America/Los_Angeles';
    const cached = take(await c.holidays.query(range));
    check('bundled makeup workday is available through the real preload', cached.days[0]?.kind === 'makeup-workday' && cached.days[0].isWorkday === true);
    const holiday = take(await c.holidays.query({ startDate: '2026-10-01', endDate: '2026-10-01' }));
    check('national holiday overrides the weekday rule', holiday.days[0]?.kind === 'holiday' && holiday.days[0].isWorkday === false);
    const today = take(await c.schedule.today({ date: range.startDate, timeZone }));
    const calendar = take(await c.schedule.calendar({ ...range, timeZone, types: ['holiday'], project: { kind: 'unassigned' } }));
    check('Today and Calendar expose identical global holiday days', JSON.stringify(today.holidays.days) === JSON.stringify(cached.days)
      && JSON.stringify(calendar.holidays?.days) === JSON.stringify(cached.days) && calendar.entries.length === 0);
    check('Calendar can hide holiday metadata', take(await c.schedule.calendar({ ...range, timeZone, types: [] })).holidays === null);
    const unknown = take(await c.holidays.query({ startDate: '0001-01-01', endDate: '0001-01-01' }));
    check('missing annual data remains unknown', unknown.days[0]?.kind === 'unknown' && unknown.days[0].isWorkday === null);
    if (testing.run === 2) {
      const restored = take(await c.holidays.query(refreshRange)).years[0]!;
      check('annual check metadata survives a full process restart', restored.lastCheckedAt !== null);
    }
    if (testing.role === 'observer') {
      await testing.observerReady('holidays');
      await waitForBoth();
      const refreshed = take(await c.holidays.query(refreshRange));
      check('observer receives holiday and schedule invalidations across windows', direct && aggregate);
      check('observer reads committed annual refresh metadata', refreshed.years[0]!.lastCheckedAt !== null);
      await testing.observerReady('holidays-refreshed');
    } else {
      await testing.waitForObserver('holidays');
      const report = take(await c.holidays.refresh({ years: [refreshYear] }));
      check('manual refresh returns an annual status even when the network fails', report.years[0]?.year === refreshYear
        && report.years[0].lastCheckedAt !== null);
      await testing.waitForObserver('holidays-refreshed');
      const refreshed = take(await c.holidays.query(refreshRange));
      check('driver reads the exact committed refresh result', JSON.stringify(refreshed.years) === JSON.stringify(report.years));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off.forEach((unsubscribe) => unsubscribe()); }
}
