import assert from 'node:assert/strict';
import test from 'node:test';
import { holidayQuerySchema, holidayRefreshSchema, holidaySnapshotSchema, holidayDaySchema } from '../src/contracts/holidays';
import { parseHolidayDataset } from '../src/core/holiday-data';
import { projectHolidays } from '../src/core/holiday-projection';

test('holiday query and refresh have bounded, explicit civil date and year inputs', () => {
  assert.equal(holidayQuerySchema.safeParse({ startDate: '2024-01-01', endDate: '2024-12-31' }).success, true);
  for (const input of [{ startDate: '2024-01-01', endDate: '2025-01-01' },
    { startDate: '2026-02-29', endDate: '2026-02-29' }, { startDate: '2026-01-02', endDate: '2026-01-01' },
    { startDate: '2026-01-01', endDate: '2026-01-01', timeZone: 'UTC' }])
    assert.equal(holidayQuerySchema.safeParse(input).success, false);
  assert.equal(holidayRefreshSchema.safeParse({ years: [2025, 2026, 2027] }).success, true);
  for (const years of [[], [2026, 2026], [0], [10000], [2024, 2025, 2026, 2027]])
    assert.equal(holidayRefreshSchema.safeParse({ years }).success, false);
  assert.equal(holidayRefreshSchema.safeParse({ years: [2026], url: 'https://example.com' }).success, false);
});

test('source decoder rejects wrong year, duplicate dates, invalid dates and unsupported source URLs', () => {
  const data = { year: 2026, papers: ['https://www.gov.cn/notice.htm'],
    days: [{ name: '元旦', date: '2026-01-01', isOffDay: true }] };
  assert.deepEqual(parseHolidayDataset(data, 2026), data);
  for (const candidate of [{ ...data, year: 2025 }, { ...data, days: [] },
    { ...data, days: [...data.days, ...data.days] }, { ...data, papers: ['https://www.gov.cn.evil.test/notice'] },
    { ...data, papers: ['https://user@www.gov.cn/notice'] }, { ...data, papers: ['javascript:alert(1)'] },
    ...['2026-02-29', '2024-12-31', '2025-11-30', '2027-01-01'].map((date) => ({ ...data, days: [{ ...data.days[0], date }] })),
  ]) assert.throws(() => parseHolidayDataset(candidate, 2026));
  assert.equal(parseHolidayDataset({ ...data, days: [{ ...data.days[0], date: '2025-12-31' }] }, 2026).days.length, 1);
});

test('snapshot validation rejects missing dates, contradictory classifications and mismatched coverage', () => {
  const snapshot = projectHolidays({ startDate: '2030-01-01', endDate: '2030-01-02' }, []);
  assert.equal(holidaySnapshotSchema.safeParse(snapshot).success, true);
  assert.equal(holidaySnapshotSchema.safeParse({ ...snapshot, days: snapshot.days.slice(0, 1) }).success, false);
  assert.equal(holidaySnapshotSchema.safeParse({ ...snapshot, days: [snapshot.days[0], snapshot.days[0]] }).success, false);
  assert.equal(holidaySnapshotSchema.safeParse({ ...snapshot, years: [] }).success, false);
  assert.equal(holidayDaySchema.safeParse({ ...snapshot.days[0], isWorkday: true }).success, false);
  assert.equal(holidayDaySchema.safeParse({ ...snapshot.days[0], missingYears: [] }).success, false);
});
