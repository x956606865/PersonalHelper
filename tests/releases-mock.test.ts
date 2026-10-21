import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { createReleasesClient } from '../src/client/releases-client';
import type { IcsEvent } from '../src/core/release-ics';
import type { ReleaseRefreshStatus, ReleasesChanged } from '../src/contracts/releases';
import type { Result } from '../src/contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
// Synthetic address shaped like Google's.
const url = 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-0123456789abcdef/basic.ics';
const ev = (uid: string, summary: string, date: string): IcsEvent => ({ uid, summary, date, description: '', url: null, cancelled: false });
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('Mock releases refresh after a new address, generate tasks once and feed the today partition', async () => {
  let feed: readonly IcsEvent[] | Exclude<ReleaseRefreshStatus['outcome'], 'ok'> = [ev('a', '某作品 14', '2026-11-01'), ev('b', '別作品 2', '2026-11-03')];
  const workspace = createMockWorkspaceClient({ timeZone: () => 'Asia/Tokyo', releases: { feed: () => feed, today: () => '2026-11-01' } });
  const events: ReleasesChanged[] = [];
  workspace.releases.subscribe(event => events.push(event));
  assert.equal((await workspace.releases.refresh()).ok, false);
  const source = take(await workspace.releases.setSource({ url, expectedRevision: 1 }));
  assert.ok(source.configured && !JSON.stringify(source).includes('0123456789abcdef'));
  await settle();
  assert.equal(take(await workspace.releases.getSource()).firstAccessDate, '2026-11-01');
  const tasks = take(await workspace.tasks.list({ status: 'all' })).items;
  assert.deepEqual(tasks.map(task => [task.title, task.source?.kind]), [['某作品 14', 'release']]);
  const list = take(await workspace.taskLists.list({ projectId: null })).items.find(item => item.id === tasks[0]!.listIds[0]);
  assert.equal(list?.name, '作品发售');
  const today = take(await workspace.schedule.today({ date: '2026-11-01', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual([today.releases.map(entry => entry.task?.title), today.todayTasks.length], [['某作品 14'], 0]);
  assert.equal(take(await workspace.releases.refresh()).createdTasks, 0);

  feed = 'network';
  assert.equal(take(await workspace.releases.refresh()).status.outcome, 'network');
  assert.equal(take(await workspace.releases.listVolumes({ startDate: '2026-11-01', endDate: '2026-11-30' })).length, 2);
  assert.deepEqual([...new Set(events.map(event => event.reason))].sort(), ['refreshed', 'source']);
});

test('the releases client keeps the address out of replies and settles lost writes as unknown', async () => {
  const leaky = createReleasesClient({ onChanged: () => () => {}, invoke: async () => ({ ok: true, value: {
    configured: true, maskedUrl: url, firstAccessDate: null, lastRefresh: null, revision: 2 } }) });
  const leaked = await leaky.setSource({ url, expectedRevision: 1 });
  assert.ok(!leaked.ok && leaked.error.code === 'OUTCOME_UNKNOWN', 'a reply echoing the address must be rejected');
  const lost = createReleasesClient({ onChanged: () => () => {}, invoke: async () => { throw new Error('gone'); } });
  const refresh = await lost.refresh();
  assert.ok(!refresh.ok && refresh.error.code === 'OUTCOME_UNKNOWN');
  const read = await lost.listVolumes({ startDate: '2026-11-01', endDate: '2026-11-30' });
  assert.ok(!read.ok && read.error.code === 'CORE_UNAVAILABLE');
  const invalid = await lost.setSource({ url: 'https://example.com/a.ics', expectedRevision: 1 });
  assert.ok(!invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
});
