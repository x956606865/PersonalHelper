import { holidayRefreshSchema, holidayYearSchema } from '../contracts/holidays';
import type { HolidayRefreshError, HolidayRefreshReport, HolidaySnapshot, HolidayYearStatus } from '../contracts/holidays';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { instantSchema } from '../contracts/task-dates';
import { holidayDatasetVersion, holidaySourceUrl, parseHolidayDataset } from './holiday-data';
import type { HolidayRepository } from './holiday-data';

const DAY_MS = 24 * 60 * 60 * 1000, TIMEOUT_MS = 5000, MAX_BYTES = 1024 * 1024;
const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed',
  message: '节假日服务已关闭。' } });
const uncertain = <T>(): Result<T> => ({ ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
  message: '部分年度可能已更新，请重新读取节假日状态。' } });
class SourceFailure extends Error { constructor(readonly kind: HolidayRefreshError) { super(kind); } }

/** Abort also settles injected fetchers and streams that do not observe the standard fetch signal. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then((value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error) => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) { signal.removeEventListener('abort', abort); abort(); }
  });
}

async function readBody(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    void response.body?.cancel().catch(() => {}); throw new SourceFailure('invalid-data');
  }
  if (!response.body) throw new SourceFailure('invalid-data');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0, complete = false;
  try {
    while (true) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) { complete = true; break; }
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BYTES) throw new SourceFailure('invalid-data');
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
    catch { throw new SourceFailure('invalid-data'); }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Network updates are separate from synchronous cache queries and coalesce by annual source. */
export class HolidayRefresh {
  private readonly inFlight = new Map<number, { controller: AbortController; promise: Promise<Result<HolidayYearStatus>> }>();
  private readonly now: () => string;
  private readonly fetcher: typeof fetch;
  private closed = false;

  constructor(private readonly repository: HolidayRepository, options: { now?: () => string; fetcher?: typeof fetch } = {}) {
    this.now = () => instantSchema.parse((options.now ?? (() => new Date().toISOString()))());
    this.fetcher = options.fetcher ?? fetch;
  }

  query(input: unknown): Result<HolidaySnapshot> {
    return this.closed ? unavailable() : this.repository.query(input);
  }

  async refresh(input: unknown): Promise<Result<HolidayRefreshReport>> {
    if (this.closed) return unavailable();
    const parsed = validate(holidayRefreshSchema, input); if (!parsed.ok) return parsed;
    const results = await Promise.all(parsed.value.years.map((year) => this.refreshYear(year)));
    const failed = results.find((result) => !result.ok);
    if (failed && !failed.ok) return results.some((result) => result.ok || result.error.writeOutcome === 'unknown') ? uncertain() : failed;
    return success({ years: results.map((result) => {
      if (!result.ok) throw new Error('Expected all annual updates to succeed.');
      return structuredClone(result.value);
    }) });
  }

  async refreshDue(year: number): Promise<Result<HolidayRefreshReport>> {
    if (this.closed) return unavailable();
    const parsed = validate(holidayYearSchema, year); if (!parsed.ok) return parsed;
    const years = [year - 1, year, year + 1].filter((value) => value >= 1 && value <= 9999);
    const current = this.repository.readYears(years); if (!current.ok) return current;
    const timestamp = Date.parse(this.now());
    const due = current.value.filter(({ status }) => status.lastCheckedAt === null
      || timestamp - Date.parse(status.lastCheckedAt) >= DAY_MS || timestamp < Date.parse(status.lastCheckedAt)).map(({ status }) => status.year);
    if (!due.length) return success({ years: current.value.map(({ status }) => status) });
    const refreshed = await this.refresh({ years: due }); if (!refreshed.ok) return refreshed;
    const statuses = new Map(refreshed.value.years.map((status) => [status.year, status]));
    return success({ years: current.value.map(({ status }) => statuses.get(status.year) ?? status) });
  }

  private refreshYear(year: number): Promise<Result<HolidayYearStatus>> {
    const existing = this.inFlight.get(year); if (existing) return existing.promise;
    const controller = new AbortController();
    const promise = this.fetchYear(year, controller).finally(() => { this.inFlight.delete(year); });
    this.inFlight.set(year, { controller, promise }); return promise;
  }

  private async fetchYear(year: number, controller: AbortController): Promise<Result<HolidayYearStatus>> {
    const timer = setTimeout(() => controller.abort(new Error('Holiday source timeout.')), TIMEOUT_MS);
    try {
      let data, version;
      try {
        const response = await abortable(this.fetcher(holidaySourceUrl(year), { signal: controller.signal, redirect: 'error' }), controller.signal);
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new SourceFailure(response.status === 404 ? 'not-found' : 'network');
        }
        const raw = await readBody(response, controller.signal);
        try { data = parseHolidayDataset(raw, year); } catch { throw new SourceFailure('invalid-data'); }
        version = await abortable(holidayDatasetVersion(data), controller.signal);
      } catch (error) {
        if (this.closed) return unavailable();
        return this.repository.recordFailure(year, error instanceof SourceFailure ? error.kind : 'network', this.now());
      }
      if (this.closed) return unavailable();
      return this.repository.replaceYear(data, version, this.now());
    } finally { clearTimeout(timer); }
  }

  /** The Worker awaits this before closing SQLite, so no pending network continuation can write later. */
  async close(): Promise<void> {
    this.closed = true;
    const running = [...this.inFlight.values()];
    for (const { controller } of running) controller.abort(new Error('Holiday service closing.'));
    await Promise.allSettled(running.map(({ promise }) => promise));
  }
}
