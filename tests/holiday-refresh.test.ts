import assert from 'node:assert/strict';
import test from 'node:test';
import { HolidayRefresh } from '../src/core/holiday-refresh';
import { holidayDatasetVersion, makeHolidayYear, parseHolidayDataset } from '../src/core/holiday-data';
import type { HolidayRepository, HolidayYearRecord } from '../src/core/holiday-data';
import { missingHolidayYear, projectHolidays } from '../src/core/holiday-projection';
import { holidayQuerySchema, holidayRefreshReportSchema } from '../src/contracts/holidays';
import { success, validate } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';

const now = '2026-10-20T03:00:00.000Z';
const paper = 'https://www.gov.cn/zhengce/content/202511/content_7046381.htm';
const raw = (year = 2026) => ({ year, papers: [paper], days: [{ date: `${year}-10-01`, name: '国庆节', isOffDay: true }] });
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
function memory() {
  const records = new Map<number, HolidayYearRecord>(); let writes = 0, reads = 0;
  const repository: HolidayRepository = {
    query(input) { reads++; const parsed = validate(holidayQuerySchema, input); return parsed.ok
      ? success(projectHolidays(parsed.value, [...records.values()])) : parsed; },
    readYears(years) { reads++; return success(years.map((year) => structuredClone(records.get(year) ?? missingHolidayYear(year)))); },
    replaceYear(data, version, checkedAt) {
      writes++; const before = records.get(data.year), record = before?.status.version === version ? structuredClone(before)
        : makeHolidayYear(data, 'remote', version, checkedAt);
      record.status.lastCheckedAt = checkedAt; record.status.lastError = null; records.set(data.year, record);
      return success(structuredClone(record.status));
    },
    recordFailure(year, error, checkedAt) {
      writes++; const record = structuredClone(records.get(year) ?? missingHolidayYear(year));
      record.status.lastError = error; record.status.lastCheckedAt = checkedAt; records.set(year, record);
      return success(structuredClone(record.status));
    },
  };
  return { records, repository, writes: () => writes, reads: () => reads };
}
const response = (year = 2026) => Response.json(raw(year));
const fetcher = (work: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): typeof fetch => work;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

test('refresh fixes the source URL, disallows redirects, validates input and stores normalized content', async () => {
  const fixture = memory(); let calls = 0;
  const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(async (url, init) => {
    calls++; assert.equal(url, 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json');
    assert.equal(init?.redirect, 'error'); assert.ok(init?.signal); return response();
  }) });
  assert.equal((await refresh.refresh({ years: [2026], url: 'https://example.com' })).ok, false); assert.equal(calls, 0);
  const report = take(await refresh.refresh({ years: [2026] })); holidayRefreshReportSchema.parse(report);
  assert.equal(calls, 1); assert.equal(report.years[0]!.lastCheckedAt, now); assert.equal(report.years[0]!.origin, 'remote');
  assert.equal(report.years[0]!.version, await holidayDatasetVersion(parseHolidayDataset(raw(), 2026)));
  await refresh.close();
});

test('same-year in-flight requests coalesce and cache queries finish while the network is pending', async () => {
  const fixture = memory(), pending = deferred<Response>(); let calls = 0;
  const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(async () => { calls++; return pending.promise; }) });
  const first = refresh.refresh({ years: [2026] }), second = refresh.refresh({ years: [2026] });
  assert.equal(take(refresh.query({ startDate: '2026-10-01', endDate: '2026-10-01' })).days[0]!.kind, 'unknown');
  assert.equal(calls, 1); pending.resolve(response());
  assert.deepEqual(await first, await second); assert.equal(fixture.writes(), 1);
  await refresh.refresh({ years: [2026] }); assert.equal(calls, 2); await refresh.close();
});

test('per-year source, 404, parse, body and network failures are recorded without replacing cached data', async () => {
  const cases: [string, () => Promise<Response>, 'network' | 'not-found' | 'invalid-data'][] = [
    ['404', async () => new Response(null, { status: 404 }), 'not-found'],
    ['server failure', async () => new Response(null, { status: 500 }), 'network'],
    ['offline', async () => { throw new Error('offline'); }, 'network'],
    ['JSON', async () => new Response('{'), 'invalid-data'],
    ['wrong year', async () => response(2025), 'invalid-data'],
    ['foreign paper', async () => Response.json({ ...raw(), papers: ['https://example.com/notice'] }), 'invalid-data'],
    ['duplicate day', async () => Response.json({ ...raw(), days: [...raw().days, ...raw().days] }), 'invalid-data'],
    ['oversized header', async () => new Response('{}', { headers: { 'content-length': '1048577' } }), 'invalid-data'],
    ['oversized stream', async () => new Response(new Uint8Array(1048577)), 'invalid-data'],
    ['broken stream', async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('body disconnected')); } })), 'network'],
  ];
  for (const [name, work, expected] of cases) {
    const fixture = memory(), data = parseHolidayDataset(raw(), 2026);
    fixture.records.set(2026, makeHolidayYear(data, 'bundled', await holidayDatasetVersion(data), now));
    const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(work) });
    const status = take(await refresh.refresh({ years: [2026] })).years[0]!;
    assert.equal(status.lastError, expected, name); assert.equal(status.origin, 'bundled', name);
    assert.deepEqual(fixture.records.get(2026)!.data, data, name); await refresh.close();
  }
});

test('automatic checks cover adjacent years once per 24 hours, recover clock rollback and manual checks bypass age', async () => {
  const fixture = memory(); let clock = now; const requested: number[] = [];
  const refresh = new HolidayRefresh(fixture.repository, { now: () => clock, fetcher: fetcher(async (url) => {
    const year = Number(String(url).match(/\/(\d+)\.json$/)![1]); requested.push(year); return response(year);
  }) });
  take(await refresh.refreshDue(2026)); assert.deepEqual(requested, [2025, 2026, 2027]);
  clock = '2026-10-21T02:59:59.999Z'; take(await refresh.refreshDue(2026)); assert.equal(requested.length, 3);
  clock = '2026-10-21T03:00:00.000Z'; take(await refresh.refreshDue(2026)); assert.equal(requested.length, 6);
  clock = '2026-10-19T03:00:00.000Z'; take(await refresh.refreshDue(2026)); assert.equal(requested.length, 9);
  take(await refresh.refresh({ years: [2026] })); assert.equal(requested.length, 10); await refresh.close();
});

test('multi-year network failures are normal reports and partial storage writes never claim not committed', async () => {
  const fixture = memory();
  const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(async (url) =>
    String(url).endsWith('/2027.json') ? new Response(null, { status: 404 }) : response(2026)) });
  const report = take(await refresh.refresh({ years: [2026, 2027] }));
  assert.equal(report.years[0]!.availability, 'available'); assert.equal(report.years[1]!.lastError, 'not-found');
  await refresh.close();
  const broken = { ...fixture.repository, replaceYear: (...args: Parameters<HolidayRepository['replaceYear']>) => args[0].year === 2027
    ? { ok: false as const, error: { code: 'STORAGE_UNAVAILABLE' as const, writeOutcome: 'not_committed' as const, message: 'failure' } }
    : fixture.repository.replaceYear(...args) };
  const partial = new HolidayRefresh(broken, { now: () => now, fetcher: fetcher(async (url) => response(String(url).endsWith('/2027.json') ? 2027 : 2026)) });
  const failed = await partial.refresh({ years: [2026, 2027] });
  assert.equal(failed.ok, false); if (!failed.ok) { assert.equal(failed.error.code, 'OUTCOME_UNKNOWN'); assert.equal(failed.error.writeOutcome, 'unknown'); }
  await partial.close();
});

test('an uncertain annual commit remains uncertain when another year definitely rolled back', async () => {
  const fixture = memory();
  const repository: HolidayRepository = { ...fixture.repository,
    replaceYear: (data) => data.year === 2026
      ? { ok: false, error: { code: 'STORAGE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'Rolled back.' } }
      : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'Commit could not be confirmed.' } },
  };
  const refresh = new HolidayRefresh(repository, { now: () => now, fetcher: fetcher(async (url) =>
    response(String(url).endsWith('/2027.json') ? 2027 : 2026)) });
  const result = await refresh.refresh({ years: [2026, 2027] });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.writeOutcome, 'unknown');
  await refresh.close();
});

test('a total timeout includes a body that never finishes', async () => {
  const fixture = memory(); let signal: AbortSignal | null | undefined;
  const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(async (_url, init) => {
    signal = init?.signal; return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); } }));
  }) });
  const started = Date.now(), report = take(await refresh.refresh({ years: [2026] }));
  assert.equal(report.years[0]!.lastError, 'network'); assert.equal(signal?.aborted, true);
  assert.ok(Date.now() - started < 7000); await refresh.close();
});

test('close aborts and drains an uncooperative pending fetch; late responses cannot touch the repository', async () => {
  const fixture = memory(), pending = deferred<Response>(); let signal: AbortSignal | null | undefined;
  const refresh = new HolidayRefresh(fixture.repository, { now: () => now, fetcher: fetcher(async (_url, init) => {
    signal = init?.signal; return pending.promise;
  }) });
  const running = refresh.refresh({ years: [2026] }); await refresh.close();
  const result = await running; assert.equal(result.ok, false); assert.equal(signal?.aborted, true);
  const reads = fixture.reads(); assert.equal(fixture.writes(), 0);
  pending.resolve(response()); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.writes(), 0); assert.equal(fixture.reads(), reads);
  assert.equal((await refresh.refresh({ years: [2026] })).ok, false);
  assert.equal((await refresh.refreshDue(2026)).ok, false);
  assert.equal(refresh.query({ startDate: '2026-10-01', endDate: '2026-10-01' }).ok, false);
  assert.equal(fixture.reads(), reads); await refresh.close();
});
