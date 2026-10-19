import assert from 'node:assert/strict';
import test from 'node:test';
import { projectHolidays, missingHolidayYear, holidayYearsForRange } from '../src/core/holiday-projection';
import { parseHolidayDataset, makeHolidayYear, holidayDatasetVersion } from '../src/core/holiday-data';
import { holidaySeeds } from '../src/core/holiday-seeds';

const query = (date: string) => ({ startDate: date, endDate: date });
const seedRecords = holidaySeeds.map((seed) => makeHolidayYear(seed.data, 'bundled', seed.version, seed.verifiedAt));
const read = (date: string, records = seedRecords) => projectHolidays(query(date), records).days[0]!;

test('bundled version hashes describe the normalized data actually shipped', async () => {
  for (const seed of holidaySeeds) assert.equal(await holidayDatasetVersion(seed.data), seed.version);
});

test('actual annual notices override weekday/weekend rules and preserve civil dates', () => {
  assert.deepEqual([read('2026-01-04').kind, read('2026-01-04').isWorkday, read('2026-01-04').name],
    ['makeup-workday', true, '元旦']);
  assert.deepEqual([read('2026-10-01').kind, read('2026-10-01').isWorkday], ['holiday', false]);
  assert.deepEqual([read('2026-10-19').kind, read('2026-10-19').isWorkday], ['weekday', true]);
  assert.deepEqual([read('2026-10-18').kind, read('2026-10-18').isWorkday], ['weekend', false]);
  assert.equal(read('2026-09-20').isWorkday, true);
  assert.equal(read('2025-10-11').isWorkday, true);
});

test('missing annual coverage and December next-year coverage never assert a workday', () => {
  assert.deepEqual([read('2030-01-07').kind, read('2030-01-07').isWorkday, read('2030-01-07').missingYears],
    ['unknown', null, [2030]]);
  assert.deepEqual([read('2026-12-28').kind, read('2026-12-28').missingYears], ['unknown', [2027]]);
  assert.equal(read('2025-12-29').kind, 'weekday');
  assert.deepEqual(holidayYearsForRange({ startDate: '2026-12-31', endDate: '2027-01-01' }), [2026, 2027]);
  assert.deepEqual(missingHolidayYear(2030).status, { year: 2030, availability: 'missing', origin: null, version: null,
    papers: [], updatedAt: null, lastCheckedAt: null, lastError: null });
});

test('later notice can confirm a previous December date without the earlier annual file', () => {
  const data = parseHolidayDataset({ year: 2027, papers: ['https://www.gov.cn/example.htm'],
    days: [{ name: '元旦', date: '2026-12-31', isOffDay: true }] }, 2027);
  const next = makeHolidayYear(data, 'remote', 'b'.repeat(64), '2026-10-20T00:00:00.000Z');
  assert.deepEqual([read('2026-12-31', [next]).kind, read('2026-12-31', [next]).sourceYears], ['holiday', [2027]]);
  assert.equal(read('2026-12-30', [next]).isWorkday, null);
  const earlier = makeHolidayYear(parseHolidayDataset({ year: 2026, papers: ['https://www.gov.cn/older.htm'],
    days: [{ name: '旧记录', date: '2026-12-31', isOffDay: false }] }, 2026), 'remote', 'a'.repeat(64), '2026-10-20T00:00:00.000Z');
  assert.equal(read('2026-12-31', [next, earlier]).kind, 'holiday');
});

test('range includes every date exactly once and exposes only the required year metadata', () => {
  const snapshot = projectHolidays({ startDate: '2026-09-30', endDate: '2026-10-02' }, seedRecords);
  assert.deepEqual(snapshot.days.map((day) => day.date), ['2026-09-30', '2026-10-01', '2026-10-02']);
  assert.deepEqual(snapshot.years.map((year) => year.year), [2026]);
  assert.equal(projectHolidays(query('0001-01-01'), []).days[0]!.isWorkday, null);
  assert.equal(projectHolidays(query('9999-12-31'), []).days[0]!.isWorkday, null);
  snapshot.years[0]!.papers.length = 0;
  assert.equal(seedRecords[1]!.status.papers.length, 1);
});
