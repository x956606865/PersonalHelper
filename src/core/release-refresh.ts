import { Temporal } from '@js-temporal/polyfill';
import { validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { setReleaseSourceSchema } from '../contracts/releases';
import type { ReleaseRefreshReport, ReleaseRefreshStatus, ReleaseSource } from '../contracts/releases';
import { instantSchema } from '../contracts/task-dates';
import { parseReleaseIcs } from './release-ics';
import type { ReleaseStore } from './release-store';
import { currentTimeZone } from './task-recurrence';

// RSS-R20 / A2 / A6.
export const RELEASE_REFRESH_DEFAULTS = { intervalMs: 6 * 60 * 60 * 1000, dayCheckMs: 60 * 1000, timeoutMs: 15_000, maxBytes: 10 * 1024 * 1024 };
type Failure = Exclude<ReleaseRefreshStatus['outcome'], 'ok'>;
class SourceFailure extends Error { constructor(readonly kind: Failure) { super(kind); } }

const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '作品发售服务已关闭。' } });
const missing = <T>(): Result<T> => ({ ok: false, error: { code: 'RELEASE_SOURCE_MISSING', writeOutcome: 'not_committed', message: '尚未设置 Google 日历私密地址。' } });

/** Settles on abort even when an injected fetcher ignores the signal. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** Reads at most `maxBytes`, then decodes strict UTF-8; anything else is invalid data, never a partial calendar. */
async function readCalendar(response: Response, signal: AbortSignal, maxBytes: number): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    void response.body?.cancel().catch(() => {}); throw new SourceFailure('invalid-data');
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0, complete = false;
  try {
    for (;;) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) { complete = true; break; }
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new SourceFailure('invalid-data');
      chunks.push(chunk.value);
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { throw new SourceFailure('invalid-data'); }
  if (!/^﻿?BEGIN:VCALENDAR/.test(text)) throw new SourceFailure('invalid-data');
  return text;
}

export interface ReleaseRefreshOptions {
  fetcher?: typeof fetch;
  now?: () => string;
  /** Mac local civil date (PLATFORM-R14). */
  today?: () => string;
  intervalMs?: number; dayCheckMs?: number; timeoutMs?: number; maxBytes?: number;
}

/**
 * Network and timing around ReleaseStore: one refresh at a time, every 6 hours and on demand; a local-date
 * check every minute that generates tasks when a release day arrives (RSS-R32). The address is never logged.
 */
export class ReleaseRefresh {
  private readonly fetcher: typeof fetch;
  private readonly now: () => string;
  private readonly today: () => string;
  private readonly settings: typeof RELEASE_REFRESH_DEFAULTS;
  private inFlight: { controller: AbortController; promise: Promise<Result<ReleaseRefreshReport>> } | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private lastDay: string | null = null;
  private closed = false;

  constructor(private readonly store: ReleaseStore, options: ReleaseRefreshOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.now = () => instantSchema.parse((options.now ?? (() => new Date().toISOString()))());
    this.today = options.today ?? (() => Temporal.Now.plainDateISO(currentTimeZone()).toString());
    this.settings = { ...RELEASE_REFRESH_DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([key]) => key in RELEASE_REFRESH_DEFAULTS)) };
  }

  /** Startup: generate due tasks, refresh once when a source exists, then keep both timers running. */
  start(): void {
    this.checkDay();
    if (this.store.sourceUrl() !== null) void this.refresh();
    this.timers.push(setInterval(() => { if (this.store.sourceUrl() !== null) void this.refresh(); }, this.settings.intervalMs));
    this.timers.push(setInterval(() => this.checkDay(), this.settings.dayCheckMs));
  }

  /** A6: also called by main on resume and time-zone change. Generates tasks only when the local date moved. */
  checkDay(force = false): Result<{ createdTasks: number }> | null {
    if (this.closed) return null;
    const today = this.today();
    if (!force && today === this.lastDay) return null;
    const result = this.store.applyTasks(today);
    if (result.ok) this.lastDay = today;
    else console.error('Release task check failed:', result.error.code);
    return result;
  }

  /** Setting a new address refreshes right away so the user sees the calendar without waiting six hours. */
  setSource(input: unknown): Result<ReleaseSource> {
    if (this.closed) return unavailable();
    const parsed = validate(setReleaseSourceSchema, input);
    const before = parsed.ok ? this.store.sourceUrl() : null;
    const result = this.store.setSource(input);
    if (result.ok && parsed.ok && before !== parsed.value.url) {
      this.inFlight?.controller.abort(new Error('Release source changed.'));
      this.inFlight = null;
      void this.refresh();
    }
    return result;
  }

  /** Concurrent callers share the refresh in flight. */
  refresh(): Promise<Result<ReleaseRefreshReport>> {
    if (this.closed) return Promise.resolve(unavailable());
    if (this.inFlight) return this.inFlight.promise;
    const url = this.store.sourceUrl();
    if (url === null) return Promise.resolve(missing());
    const controller = new AbortController();
    const promise = this.fetchOnce(url, controller).finally(() => { if (this.inFlight?.controller === controller) this.inFlight = null; });
    this.inFlight = { controller, promise };
    return promise;
  }

  private async fetchOnce(url: string, controller: AbortController): Promise<Result<ReleaseRefreshReport>> {
    const timer = setTimeout(() => controller.abort(new Error('Release source timeout.')), this.settings.timeoutMs);
    let text: string;
    try {
      const response = await abortable(this.fetcher(url, { signal: controller.signal, headers: { accept: 'text/calendar' } }), controller.signal);
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new SourceFailure('http'); }
      text = await readCalendar(response, controller.signal, this.settings.maxBytes);
    } catch (error) {
      clearTimeout(timer);
      if (this.closed) return unavailable();
      // Aborted because the address was replaced: the failure belongs to nobody.
      if (this.store.sourceUrl() !== url) return missing();
      const kind = error instanceof SourceFailure ? error.kind : 'network';
      console.error('Release refresh failed:', kind);
      return this.store.recordFailure({ at: this.now(), outcome: kind, eventCount: null });
    }
    clearTimeout(timer);
    if (this.closed) return unavailable();
    // A source replaced while downloading must not have its snapshot applied to the new address.
    if (this.store.sourceUrl() !== url) return missing();
    const parsed = parseReleaseIcs(text);
    const today = this.today();
    const result = this.store.applySnapshot(parsed.events, { at: this.now(), outcome: 'ok', eventCount: parsed.events.length }, today);
    if (result.ok) this.lastDay = today;
    return result;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    const running = this.inFlight;
    running?.controller.abort(new Error('Release service closing.'));
    await running?.promise.catch(() => undefined);
  }
}
