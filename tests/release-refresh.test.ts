import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ReleaseRefresh } from '../src/core/release-refresh';
import type { ReleaseRefreshOptions } from '../src/core/release-refresh';
import type { Result } from '../src/contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
// Synthetic addresses shaped like Google's; no real calendar is contacted.
const token = '0123456789abcdef0123456789abcdef';
const url = `https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-${token}/basic.ics`;
const otherUrl = url.replace(token, 'fedcba9876543210fedcba9876543210');
const calendar = (...events: [string, string, string][]) => ['BEGIN:VCALENDAR', 'X-WR-TIMEZONE:Asia/Tokyo',
  ...events.flatMap(([uid, date, summary]) => ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`, `SUMMARY:${summary}`, 'END:VEVENT']),
  'END:VCALENDAR', ''].join('\r\n');
const calendarResponse = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, ...init });

function setup(t: TestContext, fetcher: typeof fetch, options: Partial<ReleaseRefreshOptions> = {}) {
  const root = path.resolve('.cache/release-refresh'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'Asia/Tokyo' });
  let today = '2026-11-01';
  const refresh = new ReleaseRefresh(store.releases, { fetcher, today: () => today, timeoutMs: 200, ...options });
  const errors: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
  t.after(async () => { await refresh.close(); store.close(); rmSync(directory, { force: true, recursive: true }); });
  const volumes = () => take(store.releases.listVolumes({ startDate: '2026-01-01', endDate: '2026-12-31' }));
  const tasks = () => take(store.list({ status: 'all', limit: 100 })).items.filter(task => task.source !== null);
  return { store, refresh, errors, volumes, tasks, setToday: (value: string) => { today = value; } };
}

test('setting the address refreshes at once; failures keep the last good result and never reveal the address (RSS-R20, A2)', async (t) => {
  const responses: (() => Promise<Response>)[] = [];
  const seen: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return abortableResponse(next(), init?.signal);
  }) as typeof fetch;
  const { store, refresh, errors, volumes, tasks } = setup(t, fetcher, { maxBytes: 4096 });
  const missing = await refresh.refresh();
  assert.ok(!missing.ok && missing.error.code === 'RELEASE_SOURCE_MISSING');

  responses.push(async () => calendarResponse(calendar(['a', '2026-11-01', '某作品 14'], ['b', '2026-11-03', '別作品 2'])));
  take(refresh.setSource({ url, expectedRevision: 1 }));
  const first = await refresh.refresh();
  assert.equal(take(first).status.outcome, 'ok');
  assert.equal(take(first).status.eventCount, 2);
  assert.deepEqual(seen, [url]);
  assert.equal(volumes().length, 2);
  assert.equal(tasks().length, 1);

  const failures: [() => Promise<Response>, string][] = [
    [async () => calendarResponse('oops', { status: 500 }), 'http'],
    [async () => { throw new TypeError('fetch failed'); }, 'network'],
    [() => new Promise<Response>(() => {}), 'network'],
    [async () => calendarResponse(calendar(['x', '2026-11-05', '大作品 1']).padEnd(5000, ' ')), 'invalid-data'],
    [async () => calendarResponse(new Uint8Array([0x42, 0x45, 0xff, 0xfe])), 'invalid-data'],
    [async () => calendarResponse('<html>sign in</html>'), 'invalid-data'],
  ];
  for (const [response, outcome] of failures) {
    responses.push(response);
    const report = take(await refresh.refresh());
    assert.deepEqual([report.status.outcome, report.status.eventCount], [outcome, null]);
    assert.equal(take(store.releases.getSource()).lastRefresh?.outcome, outcome);
    assert.equal(volumes().length, 2, `${outcome} must keep the previous volumes`);
  }
  assert.ok(errors.length >= failures.length);
  assert.ok(errors.every(line => !line.includes(token) && !line.includes('calendar.google.com')), 'the address leaked into logs');
});

test('callers share one download, and a download superseded by a new address is neither applied nor recorded', async (t) => {
  let release!: (response: Response) => void;
  const calls: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(String(input));
    if (String(input) === url) return abortableResponse(new Promise<Response>(resolve => { release = resolve; }), init?.signal);
    return calendarResponse(calendar(['new', '2026-11-01', '新作品 1']));
  }) as typeof fetch;
  const { store, refresh, volumes } = setup(t, fetcher);
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  const one = refresh.refresh(), two = refresh.refresh();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(calls, [url], 'concurrent refreshes must share one download');
  take(refresh.setSource({ url: otherUrl, expectedRevision: 2 }));
  release(calendarResponse(calendar(['old', '2026-11-01', '旧作品 1'])));
  await Promise.all([one, two]);
  const settled = await refresh.refresh();
  assert.equal(take(settled).status.outcome, 'ok');
  assert.deepEqual(volumes().map(volume => volume.title), ['新作品']);
  assert.equal(take(store.releases.getSource()).lastRefresh?.outcome, 'ok');
});

test('a new local date generates due tasks once; timers refresh periodically and stop on close (RSS-R32, A6)', async (t) => {
  let fetches = 0;
  const fetcher = (async () => { fetches++; return calendarResponse(calendar(['a', '2026-11-01', '某作品 14'], ['b', '2026-11-02', '別作品 2'])); }) as typeof fetch;
  const { store, refresh, tasks, setToday } = setup(t, fetcher, { intervalMs: 40, dayCheckMs: 15 });
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  refresh.start();
  await waitFor(() => tasks().length === 1, 'startup refresh creates the task due today');
  const before = fetches;
  await waitFor(() => fetches >= before + 2, 'periodic refreshes');
  setToday('2026-11-02');
  await waitFor(() => tasks().length === 2, 'date change creates the next task');
  assert.equal(refresh.checkDay(), null, 'same day: nothing to do');
  assert.equal(take(refresh.checkDay(true)!).createdTasks, 0);
  await refresh.close();
  const stopped = fetches;
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(fetches, stopped, 'timers kept running after close');
  const closed = await refresh.refresh();
  assert.ok(!closed.ok && closed.error.code === 'CORE_UNAVAILABLE');
});

function abortableResponse(response: Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    response.then(resolve, reject);
  });
}
async function waitFor(check: () => boolean, label: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`); await new Promise(r => setTimeout(r, 10)); }
}
