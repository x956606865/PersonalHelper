import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ReleaseRefresh } from '../src/core/release-refresh';
import { createReleasesClient } from '../src/client/releases-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { IcsEvent } from '../src/core/release-ics';
import type { ReleasesClient } from '../src/contracts/releases';
import type { ReleasesOperation } from '../src/contracts/releases-wire';
import type { TodaySnapshot } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const url = 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-0123456789abcdef/basic.ics';
const snapshots: IcsEvent[][] = [
  [{ uid: 'a', summary: '某作品 14', date: '2026-11-01', description: '', url: null, cancelled: false },
    { uid: 'b', summary: '某作品 第14巻', date: '2026-11-04', description: 'https://www.amazon.co.jp/dp/B0ABCDEFGH', url: null, cancelled: false },
    { uid: 'c', summary: '別作品 2', date: '2026-11-03', description: '', url: null, cancelled: false },
    { uid: 'd', summary: '別作品（話売り）#9', date: '2026-11-01', description: '', url: null, cancelled: false }],
  [{ uid: 'a', summary: '【発売中止】某作品 14', date: '2026-11-01', description: '', url: null, cancelled: false },
    { uid: 'b', summary: '某作品 第14巻', date: '2026-11-04', description: '', url: null, cancelled: false },
    { uid: 'c', summary: '別作品 2', date: '2026-11-02', description: '', url: null, cancelled: false }],
];
const ics = (events: IcsEvent[]) => ['BEGIN:VCALENDAR', ...events.flatMap(event => ['BEGIN:VEVENT', `UID:${event.uid}`,
  `DTSTART;VALUE=DATE:${event.date.replaceAll('-', '')}`, `SUMMARY:${event.summary}`, ...(event.description ? [`DESCRIPTION:${event.description}`] : []),
  'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');

async function scenario(releases: ReleasesClient, today: (date: string) => Promise<TodaySnapshot>, step: (n: number) => void) {
  const out: unknown[] = [];
  step(0);
  out.push(take(await releases.setSource({ url, expectedRevision: 1 })).maskedUrl);
  out.push(take(await releases.refresh()).status.eventCount);
  const volumes = () => releases.listVolumes({ startDate: '2026-10-01', endDate: '2026-12-31' });
  out.push(take(await volumes()).map(v => [v.title, v.volume, v.releaseDate, v.state, v.editionConfirmed, v.taskGenerated]));
  out.push((await today('2026-11-01')).releases.map(entry => [entry.release.title, entry.task?.title ?? null, entry.task?.source]));
  step(1);
  out.push(take(await releases.refresh()).createdTasks);
  const after = take(await volumes());
  out.push(after.map(v => [v.title, v.releaseDate, v.state, v.taskGenerated]));
  const other = after.find(v => v.title === '別作品')!;
  out.push(take(await releases.setExcluded({ volumeId: other.id, excluded: true, expectedRevision: other.revision })).excluded);
  const conflict = await releases.setExcluded({ volumeId: other.id, excluded: false, expectedRevision: other.revision });
  out.push(conflict.ok ? 'ok' : conflict.error.code);
  out.push((await today('2026-11-02')).releases.length);
  return JSON.parse(JSON.stringify(out, (key, value) => key === 'volumeId' ? 'id' : value)) as unknown[];
}

test('Mock and the real core give the same release results for the same feed and dates', async (t) => {
  const root = path.resolve('.cache/release-parity'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'Asia/Tokyo' });
  let current = 0;
  const refresh = new ReleaseRefresh(store.releases, { today: () => '2026-11-01',
    fetcher: (async () => new Response(ics(snapshots[current]!))) as typeof fetch });
  t.after(async () => { await refresh.close(); store.close(); rmSync(directory, { force: true, recursive: true }); });
  const real = createReleasesClient({ onChanged: () => () => {}, invoke: async (operation: ReleasesOperation, input) => {
    switch (operation) {
      case 'releases.getSource': return store.releases.getSource(input);
      case 'releases.setSource': return refresh.setSource(input);
      case 'releases.clearSource': return store.releases.clearSource(input);
      case 'releases.refresh': return refresh.refresh();
      case 'releases.listVolumes': return store.releases.listVolumes(input);
      case 'releases.setExcluded': return store.releases.setExcluded(input);
    }
  } });
  const realResult = await scenario(real, async date => take(store.schedule.today({ date, timeZone: 'Asia/Tokyo' })), n => { current = n; });

  let mockStep = 0;
  const mock = createMockWorkspaceClient({ timeZone: () => 'Asia/Tokyo', releases: { feed: () => snapshots[mockStep]!, today: () => '2026-11-01' } });
  const mockResult = await scenario(mock.releases, async date => take(await mock.schedule.today({ date, timeZone: 'Asia/Tokyo' })), n => { mockStep = n; });
  assert.deepEqual(mockResult, realResult);
  assert.deepEqual(realResult.slice(1, 3), [4, [['某作品', '14', '2026-11-01', 'scheduled', true, true], ['別作品', '2', '2026-11-03', 'scheduled', false, false]]]);
});
