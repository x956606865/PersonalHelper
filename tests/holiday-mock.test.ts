import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockHolidays } from '../src/mocks/holidays';
import type { MockHolidaysOptions } from '../src/mocks/holidays';
import { sampleHolidays, sampleHolidayQuery } from '../src/mocks/holiday-fixtures';
import { runHolidaysExample } from '../src/examples/holidays-client';
import { holidaySeeds } from '../src/core/holiday-seeds';
import { makeHolidayYear } from '../src/core/holiday-data';
import type { Result } from '../src/contracts/result';
import type { HolidayChangedEvent, HolidaysClient } from '../src/contracts/holidays';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? 'OK' : result.error.code;
const checkedAt = '2026-10-20T01:00:00.000Z';
const seed = holidaySeeds.find((value) => value.data.year === 2026)!;
const date = '2026-10-10', query = { startDate: date, endDate: date };

test('holiday mock uses bundled classifications and reports unknown coverage without reading its source', async () => {
  let reads = 0;
  const { client, repository } = createMockHolidays({ loadYear: () => { reads++; throw new Error('query must not fetch'); } });
  const days = take(await client.query({ startDate: '2026-10-01', endDate: '2026-10-11' })).days;
  assert.equal(days[0]!.kind, 'holiday');
  assert.equal(days[9]!.kind, 'makeup-workday');
  assert.equal(days[10]!.kind, 'weekend');
  assert.equal(reads, 0);
  assert.deepEqual(take(repository.query(query)), take(await client.query(query)));
  const missing = take(await client.query({ startDate: '2027-01-01', endDate: '2027-01-01' }));
  assert.deepEqual(missing.days[0], { date: '2027-01-01', kind: 'unknown', name: null, isWorkday: null, sourceYears: [], missingYears: [2027] });
  assert.equal(missing.years[0]!.availability, 'missing');
  const december = take(await client.query({ startDate: '2026-12-15', endDate: '2026-12-15' }));
  assert.deepEqual(december.days[0]!.sourceYears, [2026]);
  assert.deepEqual(december.days[0]!.missingYears, [2027]);
  assert.equal(take(await createMockHolidays({ initialYears: [] }).client.query(query)).days[0]!.kind, 'unknown');
});

test('holiday mock owns seeds, read replies and pending input before latency', async () => {
  const initial = [makeHolidayYear(seed.data, 'bundled', seed.version, seed.verifiedAt)];
  const options: MockHolidaysOptions = { initialYears: initial, latencyMs: 3 };
  const { client, repository } = createMockHolidays(options);
  initial[0]!.data!.days.length = 0;
  const input = { ...query }, pending = client.query(input);
  input.startDate = '2027-01-01';
  const value = take(await pending);
  assert.equal(value.startDate, date);
  value.days[0]!.kind = 'unknown'; value.years[0]!.papers.length = 0;
  const records = take(repository.readYears([2026])); records[0]!.data!.days.length = 0;
  assert.equal(take(await client.query(query)).days[0]!.kind, 'makeup-workday');
  assert.equal(take(repository.readYears([2026]))[0]!.data!.days.length > 0, true);
  options.failure = 'STORAGE_UNAVAILABLE';
  assert.equal(code(await client.query({ ...query, endDate: 'invalid' })), 'VALIDATION_ERROR');
  assert.equal(code(await client.refresh({ years: [] })), 'VALIDATION_ERROR');
  assert.equal(code(await client.query(query)), 'STORAGE_UNAVAILABLE');
  assert.equal(code(await client.refresh({ years: [2026] })), 'STORAGE_UNAVAILABLE');
  delete options.failure;
  assert.equal(code(await client.query(query)), 'OK');
});

test('holiday mock preserves cached content and metadata on refresh failures then replaces a correction', async () => {
  const options = sampleHolidays('failed-cached');
  const { client, repository } = createMockHolidays(options);
  const before = take(repository.readYears([2026]))[0]!;
  const events: HolidayChangedEvent[] = [];
  const off = client.subscribe((event) => events.push(event));
  for (const error of ['network', 'not-found', 'invalid-data'] as const) {
    options.loadYear = () => ({ ok: false, error });
    const status = take(await client.refresh({ years: [2026] })).years[0]!;
    assert.equal(status.lastError, error); assert.equal(status.lastCheckedAt, checkedAt);
    assert.equal(status.version, before.status.version); assert.equal(status.updatedAt, before.status.updatedAt);
    assert.deepEqual(take(repository.readYears([2026]))[0]!.data, before.data);
  }
  options.loadYear = () => ({ ok: true, data: { ...seed.data, days: [] } });
  assert.equal(take(await client.refresh({ years: [2026] })).years[0]!.lastError, 'invalid-data');
  options.loadYear = () => { throw new Error('simulated transport failure'); };
  assert.equal(take(await client.refresh({ years: [2026] })).years[0]!.lastError, 'network');
  options.loadYear = sampleHolidays('correction').loadYear;
  const corrected = take(await client.refresh({ years: [2026] })).years[0]!;
  assert.equal(corrected.lastError, null); assert.equal(corrected.origin, 'remote');
  assert.equal(corrected.updatedAt, checkedAt); assert.notEqual(corrected.version, before.status.version);
  assert.equal(take(await client.query(query)).days[0]!.kind, 'holiday');
  assert.equal(events.filter((event) => event.reason === 'updated').length, 1);
  assert.equal(events.filter((event) => event.reason === 'checked').length, 5);
  corrected.papers.length = 0;
  assert.equal(take(repository.readYears([2026]))[0]!.status.papers.length > 0, true);
  off(); off(); await client.refresh({ years: [2026] });
  assert.equal(events.length, 6);
});

test('unchanged refresh keeps bundled origin and content timestamp while a mixed result retains individual errors', async () => {
  const { client } = createMockHolidays(sampleHolidays('mixed'));
  const before = take(await client.query(query)).years[0]!;
  const report = take(await client.refresh({ years: [2025, 2026, 2027] }));
  assert.deepEqual(report.years.map((status) => [status.year, status.lastError]), [[2025, null], [2026, 'network'], [2027, 'not-found']]);
  assert.equal(report.years[0]!.origin, 'bundled');
  assert.equal(report.years[1]!.version, before.version);
  assert.equal(report.years[1]!.updatedAt, before.updatedAt);
  const normal = createMockHolidays(sampleHolidays('normal')).client;
  const same = take(await normal.refresh({ years: [2026] })).years[0]!;
  assert.equal(same.origin, 'bundled'); assert.equal(same.updatedAt, seed.verifiedAt);
  assert.equal(same.lastCheckedAt, checkedAt); assert.equal(same.lastError, null);
});

test('overlapping refreshes coalesce each year and own the selected years before latency', async () => {
  const calls: number[] = [];
  const options: MockHolidaysOptions = { now: () => checkedAt, latencyMs: 3, loadYear: async (year) => {
    calls.push(year); await new Promise((resolve) => setTimeout(resolve, 5));
    return { ok: true, data: holidaySeeds.find((value) => value.data.year === year)!.data };
  } };
  const { client } = createMockHolidays(options);
  const input = { years: [2025, 2026] };
  const first = client.refresh(input), second = client.refresh({ years: [2026] });
  input.years.splice(0, 2, 2027);
  const [one, two] = await Promise.all([first, second]);
  assert.deepEqual(take(one).years.map((status) => status.year), [2025, 2026]);
  assert.deepEqual(take(two).years.map((status) => status.year), [2026]);
  assert.deepEqual(calls.sort(), [2025, 2026]);
  take(one).years[1]!.papers.length = 0;
  assert.equal(take(two).years[0]!.papers.length > 0, true);
});

test('fixture scenarios and executable example report missing data, refresh errors and cleanup', async () => {
  for (const scenario of ['normal', 'missing', 'failed-cached', 'correction', 'slow', 'mixed'] as const) {
    const { client } = createMockHolidays(sampleHolidays(scenario));
    const before = take(await client.query(sampleHolidayQuery));
    if (scenario === 'missing') assert.equal(before.days[0]!.kind, 'unknown');
    let subscriptions = 0;
    const calls: string[] = [], messages: string[] = [];
    const observed: HolidaysClient = { ...client, query: (input) => { calls.push('query'); return client.query(input); },
      subscribe: (listener) => { calls.push('subscribe'); subscriptions++; const off = client.subscribe(listener);
        return () => { subscriptions--; off(); }; } };
    await runHolidaysExample(observed, (message) => messages.push(message));
    assert.equal(calls[0], 'subscribe'); assert.equal(subscriptions, 0);
    assert.ok(messages.includes('已取消节假日订阅'));
    if (scenario === 'missing') assert.ok(messages.includes('该年节假日安排尚未获取'));
    if (scenario === 'failed-cached') assert.ok(messages.includes('刷新未完成，继续使用已有缓存'));
  }
});

test('example handles interrupted reads or refreshes and always disposes its subscription', async () => {
  for (const operation of ['query', 'refresh'] as const) {
    const { client } = createMockHolidays();
    let subscribed = false;
    const messages: string[] = [];
    const interrupted: HolidaysClient = { ...client, [operation]: async () => ({ ok: false,
      error: operation === 'query'
        ? { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'read failed' }
        : { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'refresh uncertain' } }),
      subscribe: () => { subscribed = true; return () => { subscribed = false; }; } };
    await runHolidaysExample(interrupted, (message) => messages.push(message));
    assert.equal(subscribed, false);
    assert.ok(messages.includes(operation === 'query' ? '节假日查询失败，可保留日期范围后重试' : '刷新结果无法确认，重新读取缓存'));
    assert.ok(messages.includes('已取消节假日订阅'));
  }
});
