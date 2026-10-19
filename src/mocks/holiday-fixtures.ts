import { holidaySeeds } from '../core/holiday-seeds';
import type { MockHolidaysOptions } from './holidays';

export const sampleHolidayQuery = { startDate: '2026-10-01', endDate: '2026-10-12' };
export type HolidayScenario = 'normal' | 'missing' | 'failed-cached' | 'correction' | 'slow' | 'mixed';

/** Corrections here are synthetic UI fixtures, not a real change to a State Council notice. */
export function sampleHolidays(scenario: HolidayScenario = 'normal'): MockHolidaysOptions {
  return {
    now: () => '2026-10-20T01:00:00.000Z',
    ...(scenario === 'missing' ? { initialYears: [] } : {}),
    ...(scenario === 'slow' ? { latencyMs: 30 } : {}),
    loadYear: (year) => {
      if (scenario === 'failed-cached' || (scenario === 'mixed' && year === 2026)) return { ok: false, error: 'network' };
      const seed = holidaySeeds.find((item) => item.data.year === year);
      if (!seed || scenario === 'missing') return { ok: false, error: 'not-found' };
      const data = structuredClone(seed.data);
      if (scenario === 'correction' && year === 2026) {
        const day = data.days.find((item) => item.date === '2026-10-10')!;
        day.isOffDay = true; day.name = '模拟修订假日';
      }
      return { ok: true, data };
    },
  };
}
