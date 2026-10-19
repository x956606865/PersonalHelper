import { z } from 'zod';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { instantSchema } from '../contracts/task-dates';
import { holidayQuerySchema, holidayYearSchema, holidayYearStatusSchema } from '../contracts/holidays';
import type { HolidayChangedEvent, HolidayRefreshError, HolidayRefreshInput, HolidayRefreshReport, HolidayYearStatus, HolidaysClient } from '../contracts/holidays';
import { createHolidaysClient } from '../client/holidays-client';
import { holidayDatasetVersion, makeHolidayYear, parseHolidayDataset } from '../core/holiday-data';
import type { HolidayRepository, HolidayYearRecord } from '../core/holiday-data';
import { holidayYearsForRange, missingHolidayYear, projectHolidays } from '../core/holiday-projection';
import { holidaySeeds } from '../core/holiday-seeds';

export type MockHolidayResponse = { ok: true; data: unknown } | { ok: false; error: HolidayRefreshError };
export interface MockHolidaysOptions {
  initialYears?: readonly HolidayYearRecord[];
  latencyMs?: number;
  failure?: 'STORAGE_UNAVAILABLE' | 'CORE_UNAVAILABLE';
  now?: () => string;
  /** Mutable injection point for UI demos and recovery; omitted uses bundled fixtures, never the network. */
  loadYear?: (year: number) => MockHolidayResponse | Promise<MockHolidayResponse>;
}

/** The client and repository share one cache; Workspace Schedule reads the synchronous repository. */
export function createMockHolidays(options: MockHolidaysOptions = {}): { client: HolidaysClient; repository: HolidayRepository } {
  const latency = options.latencyMs ?? 0;
  if (!Number.isFinite(latency) || latency < 0 || latency > 60_000) throw new Error('Invalid mock latency.');
  const now = () => instantSchema.parse((options.now ?? (() => new Date().toISOString()))());
  const records = new Map<number, HolidayYearRecord>();
  for (const candidate of options.initialYears ?? holidaySeeds.map((seed) => makeHolidayYear(seed.data, 'bundled', seed.version, seed.verifiedAt))) {
    const status = holidayYearStatusSchema.parse(candidate.status);
    const data = candidate.data === null ? null : parseHolidayDataset(candidate.data, status.year);
    if (records.has(status.year) || (data === null) !== (status.availability === 'missing')
      || (data !== null && JSON.stringify(data.papers) !== JSON.stringify(status.papers))) throw new Error('Invalid mock holiday year.');
    records.set(status.year, { data, status });
  }
  const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: options.failure ?? 'STORAGE_UNAVAILABLE',
    writeOutcome: 'not_committed', message: '模拟节假日核心或缓存不可用。' } });
  const listeners = new Set<(event: HolidayChangedEvent) => void>();
  function emit(event: HolidayChangedEvent): void {
    const subscriptions = [...listeners];
    queueMicrotask(() => {
      for (const listener of subscriptions) if (listeners.has(listener)) {
        try { listener(structuredClone(event)); } catch (error) { console.error('Mock holiday subscriber failed:', error); }
      }
    });
  }
  const repository: HolidayRepository = {
    query: (input) => {
      const query = validate(holidayQuerySchema, input); if (!query.ok) return query;
      if (options.failure) return unavailable();
      return success(projectHolidays(query.value, holidayYearsForRange(query.value).map((year) => records.get(year) ?? missingHolidayYear(year))));
    },
    readYears: (years) => {
      const parsed = validate(z.array(holidayYearSchema), years); if (!parsed.ok) return parsed;
      if (options.failure) return unavailable();
      return success(parsed.value.map((year) => structuredClone(records.get(year) ?? missingHolidayYear(year))));
    },
    replaceYear: (raw, version, checkedAt) => {
      if (options.failure) return unavailable();
      const data = parseHolidayDataset(raw, raw.year), previous = records.get(data.year);
      const changed = previous?.status.version !== version;
      const next = changed ? makeHolidayYear(data, 'remote', version, checkedAt) : structuredClone(previous!);
      next.status = holidayYearStatusSchema.parse({ ...next.status, lastCheckedAt: checkedAt, lastError: null });
      records.set(data.year, next);
      emit({ type: 'holidays.changed', year: data.year, reason: changed ? 'updated' : 'checked' });
      return success(structuredClone(next.status));
    },
    recordFailure: (year, error, checkedAt) => {
      if (options.failure) return unavailable();
      const previous = records.get(year) ?? missingHolidayYear(year);
      const next = { data: previous.data, status: holidayYearStatusSchema.parse({ ...previous.status, lastCheckedAt: checkedAt, lastError: error }) };
      records.set(year, next);
      emit({ type: 'holidays.changed', year, reason: 'checked' });
      return success(structuredClone(next.status));
    },
  };
  const delay = () => latency ? new Promise<void>((resolve) => setTimeout(resolve, latency)) : Promise.resolve();
  const pending = new Map<number, Promise<Result<HolidayYearStatus>>>();
  function refreshYear(year: number): Promise<Result<HolidayYearStatus>> {
    const existing = pending.get(year); if (existing) return existing;
    const work = (async (): Promise<Result<HolidayYearStatus>> => {
      await delay();
      if (options.failure) return unavailable();
      let response: MockHolidayResponse;
      try {
        const seed = holidaySeeds.find((item) => item.data.year === year);
        response = options.loadYear ? await options.loadYear(year)
          : seed ? { ok: true, data: seed.data } : { ok: false, error: 'not-found' };
      } catch { response = { ok: false, error: 'network' }; }
      const checkedAt = now();
      if (!response.ok) return repository.recordFailure(year, response.error, checkedAt);
      let data, version;
      try {
        data = parseHolidayDataset(response.data, year);
        version = await holidayDatasetVersion(data);
      } catch { return repository.recordFailure(year, 'invalid-data', checkedAt); }
      return repository.replaceYear(data, version, checkedAt);
    })().catch(() => unavailable<HolidayYearStatus>());
    pending.set(year, work);
    void work.then(() => { pending.delete(year); });
    return work;
  }
  async function refresh(input: HolidayRefreshInput): Promise<Result<HolidayRefreshReport>> {
    const results = await Promise.all(input.years.map(refreshYear));
    const failure = results.find((result) => !result.ok);
    if (failure && !failure.ok) {
      if (results.some((result) => result.ok)) return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
        message: '部分年度可能已刷新，请重新读取缓存。' } };
      return failure;
    }
    return success({ years: results.flatMap((result) => result.ok ? [structuredClone(result.value)] : []) });
  }
  const client = createHolidaysClient({
    invoke: async (operation, input) => {
      if (operation === 'refresh') return refresh(input as HolidayRefreshInput);
      await delay(); return repository.query(input);
    },
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return { client, repository };
}
