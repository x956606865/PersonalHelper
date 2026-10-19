import assert from 'node:assert/strict';
import test from 'node:test';
import { createHolidaysClient } from '../src/client/holidays-client';
import type { HolidayChangedEvent, HolidayQuery, HolidaySnapshot, HolidayYearStatus } from '../src/contracts/holidays';
import type { Result } from '../src/contracts/result';

const query = { startDate: '2026-10-10', endDate: '2026-10-10' };
const year: HolidayYearStatus = { year: 2026, availability: 'available', origin: 'bundled', version: 'a'.repeat(64),
  papers: ['https://www.gov.cn/zhengce/content/202511/content_7046381.htm'],
  updatedAt: '2026-10-19T17:01:18.000Z', lastCheckedAt: null, lastError: null };
const snapshot: HolidaySnapshot = { ...query, years: [year], days: [{ date: query.startDate,
  kind: 'makeup-workday', name: '国庆节', isWorkday: true, sourceYears: [2026], missingYears: [] }] };
const code = (result: Result<unknown>) => result.ok ? 'OK' : result.error.code;

test('holiday client validates inputs before transport and returns detached matching replies', async () => {
  const calls: { operation: string; input: unknown }[] = [];
  const client = createHolidaysClient({ invoke: async (operation, input) => {
    calls.push({ operation, input }); return { ok: true, value: operation === 'query' ? snapshot : { years: [year] } };
  }, onChanged: () => () => {} });
  assert.equal(code(await client.query({ ...query, ignored: true } as HolidayQuery)), 'VALIDATION_ERROR');
  assert.equal(code(await client.refresh({ years: [2026, 2026] })), 'VALIDATION_ERROR');
  assert.equal(calls.length, 0);
  const reply = await client.query(query);
  assert.deepEqual(reply, { ok: true, value: snapshot });
  if (reply.ok) reply.value.days[0]!.name = '外部改动';
  assert.equal(snapshot.days[0]!.name, '国庆节');
  assert.deepEqual(await client.refresh({ years: [2026] }), { ok: true, value: { years: [year] } });
  assert.deepEqual(calls, [{ operation: 'query', input: query }, { operation: 'refresh', input: { years: [2026] } }]);
});

test('holiday client distinguishes uncertain refreshes from failed reads and rejects unrelated valid replies', async () => {
  const unrelated = { ...snapshot, startDate: '2026-10-11', endDate: '2026-10-11',
    days: [{ date: '2026-10-11', kind: 'weekend', name: null, isWorkday: false, sourceYears: [2026], missingYears: [] }] };
  for (const reply of [undefined, { ok: true, value: {} }, { ok: true, value: unrelated }]) {
    const client = createHolidaysClient({ invoke: async () => reply, onChanged: () => () => {} });
    const result = await client.query(query);
    assert.ok(!result.ok && result.error.code === 'CORE_UNAVAILABLE' && result.error.writeOutcome === 'not_committed');
  }
  for (const reply of [undefined, { ok: true, value: {} }, { ok: true, value: { years: [{ ...year, year: 2025 }] } }]) {
    const client = createHolidaysClient({ invoke: async () => reply, onChanged: () => () => {} });
    const result = await client.refresh({ years: [2026] });
    assert.ok(!result.ok && result.error.code === 'OUTCOME_UNKNOWN' && result.error.writeOutcome === 'unknown');
  }
  const client = createHolidaysClient({ invoke: async () => { throw new Error('disconnected'); }, onChanged: () => () => {} });
  assert.equal(code(await client.query(query)), 'CORE_UNAVAILABLE');
  assert.equal(code(await client.refresh({ years: [2026] })), 'OUTCOME_UNKNOWN');
  const rejected = { ok: false as const, error: { code: 'STORAGE_UNAVAILABLE' as const, writeOutcome: 'not_committed' as const, message: '缓存不可用' } };
  const unavailable = createHolidaysClient({ invoke: async () => rejected, onChanged: () => () => {} });
  assert.deepEqual(await unavailable.refresh({ years: [2026] }), rejected);
  const reordered = createHolidaysClient({ invoke: async () => ({ ok: true, value: { years: [year, { ...year, year: 2025 }] } }), onChanged: () => () => {} });
  assert.equal(code(await reordered.refresh({ years: [2025, 2026] })), 'OK');
});

test('holiday client snapshots inputs before transport and isolates validated subscribers', async () => {
  const handlers = new Set<(event: unknown) => void>();
  let finish: ((value: unknown) => void) | undefined;
  const client = createHolidaysClient({ invoke: async () => new Promise((resolve) => { finish = resolve; }),
    onChanged: (listener) => { handlers.add(listener); return () => { handlers.delete(listener); }; } });
  const input = { ...query }, pending = client.query(input);
  input.endDate = '2026-10-11'; finish!({ ok: true, value: snapshot });
  assert.equal(code(await pending), 'OK');
  const events: HolidayChangedEvent[] = [], originalError = console.error;
  let failures = 0;
  console.error = () => { failures++; };
  const offThrowing = client.subscribe(() => { throw new Error('view failed'); });
  const off = client.subscribe((event) => events.push(event));
  const emit = (event: unknown) => { for (const listener of handlers) listener(event); };
  try {
    emit({ type: 'holidays.changed', year: 0, reason: 'checked' });
    emit({ type: 'holidays.changed', year: 2026, reason: 'removed' });
    emit({ type: 'holidays.changed', year: 2026, reason: 'updated' });
    emit({ type: 'holidays.changed', year: 2026, reason: 'checked' });
    assert.deepEqual(events.map((event) => event.reason), ['updated', 'checked']);
    assert.equal(failures, 2);
    off(); off(); offThrowing();
    assert.equal(handlers.size, 0);
  } finally { off(); offThrowing(); console.error = originalError; }
});
