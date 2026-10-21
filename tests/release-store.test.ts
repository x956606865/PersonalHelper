import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { IcsEvent } from '../src/core/release-ics';
import type { Result } from '../src/contracts/result';
import type { ReleaseRefreshStatus } from '../src/contracts/releases';

const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };
// Synthetic address shaped like Google's; not a real calendar.
const url = 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-0123456789abcdef/basic.ics';
const ev = (uid: string, summary: string, date: string, extra: Partial<IcsEvent> = {}): IcsEvent =>
  ({ uid, summary, date, description: '', url: null, cancelled: false, ...extra });
const ok = (at: string, eventCount: number): ReleaseRefreshStatus => ({ at, outcome: 'ok', eventCount });

function setup(t: TestContext) {
  const root = path.resolve('.cache/release-store'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const databasePath = path.join(directory, 'tasks.sqlite');
  const events: CoreChangeEvent[] = [];
  const record = (event: CoreChangeEvent) => events.push(event);
  const open = () => new TaskStore({ databasePath, timeZone: () => 'Asia/Taipei', onChanged: record, onOrganizationChanged: record, onResourceChanged: record });
  let store = open();
  t.after(() => { store.close(); rmSync(directory, { force: true, recursive: true }); });
  return { get store() { return store; }, events, databasePath, reopen: () => { store.close(); store = open(); } };
}
const releaseTasks = (store: TaskStore) => take(store.list({ status: 'all', limit: 100 })).items.filter(task => task.source?.kind === 'release');

test('the source keeps only a mask outward, and clearing it keeps first access, volumes and tasks (RSS-R19, A7)', (t) => {
  const { store } = setup(t);
  const empty = take(store.releases.getSource());
  assert.deepEqual(empty, { configured: false, maskedUrl: null, firstAccessDate: null, lastRefresh: null, revision: 1 });
  assert.equal(error(store.releases.setSource({ url: 'https://example.com/x.ics', expectedRevision: 1 })).code, 'VALIDATION_ERROR');
  const set = take(store.releases.setSource({ url, expectedRevision: 1 }));
  assert.ok(set.configured && !JSON.stringify(set).includes('0123456789abcdef'));
  assert.equal(store.releases.sourceUrl(), url);
  assert.equal(error(store.releases.setSource({ url, expectedRevision: 1 })).code, 'RELEASE_SOURCE_CONFLICT');
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-10-21')], ok('2026-10-21T01:00:00.000Z', 1), '2026-10-21'));
  const cleared = take(store.releases.clearSource({ expectedRevision: 2 }));
  assert.deepEqual([cleared.configured, cleared.firstAccessDate], [false, '2026-10-21']);
  assert.equal(store.releases.sourceUrl(), null);
  assert.equal(take(store.releases.listVolumes({ startDate: '2026-10-01', endDate: '2026-12-31' })).length, 1);
  assert.equal(releaseTasks(store).length, 1);
});

test('first refresh fixes the access date and creates one task per due volume in the 作品发售 list (AE8)', (t) => {
  const context = setup(t);
  const { store, events } = context;
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  const snapshot = [ev('old', '旧作品 3', '2026-10-31'), ev('today', '某作品 14', '2026-11-01', { description: 'https://www.amazon.co.jp/dp/B0ABCDEFGH' }),
    ev('today-2', '某作品 第14巻', '2026-11-04'), ev('future', '別作品 2', '2026-11-02'), ev('chapter', '某作品（話売り）#27', '2026-11-01')];
  const report = take(store.releases.applySnapshot(snapshot, ok('2026-11-01T01:00:00.000Z', snapshot.length), '2026-11-01'));
  assert.equal(report.createdTasks, 1);
  assert.equal(take(store.releases.getSource()).firstAccessDate, '2026-11-01');
  const volumes = take(store.releases.listVolumes({ startDate: '2026-10-01', endDate: '2026-12-31' }));
  assert.deepEqual(volumes.map(volume => [volume.title, volume.volume, volume.releaseDate, volume.editionConfirmed, volume.taskGenerated]),
    [['旧作品', '3', '2026-10-31', false, false], ['某作品', '14', '2026-11-01', true, true], ['別作品', '2', '2026-11-02', false, false]]);
  const [task] = releaseTasks(store);
  assert.ok(task);
  assert.equal(task.title, '某作品 14');
  assert.deepEqual(task.planned, { kind: 'date', date: '2026-11-01' });
  assert.deepEqual(task.source, { kind: 'release', volumeId: volumes[1]!.id, canceled: false });
  assert.equal(task.projectId, null);
  const list = take(store.listLists({ projectId: null })).items.find(item => item.id === task.listIds[0]);
  assert.equal(list?.name, '作品发售');
  assert.ok(events.some(event => event.type === 'task.changed' && event.reason === 'created'));
  assert.ok(events.some(event => event.type === 'releases.changed' && event.reason === 'refreshed'));

  // The same snapshot again creates nothing; a day later the 11-02 volume is due; restart keeps everything.
  assert.equal(take(store.releases.applySnapshot(snapshot, ok('2026-11-01T07:00:00.000Z', snapshot.length), '2026-11-01')).createdTasks, 0);
  context.reopen();
  assert.equal(take(context.store.releases.applyTasks('2026-11-02')).createdTasks, 1);
  assert.equal(take(context.store.releases.applyTasks('2026-11-02')).createdTasks, 0);
  assert.deepEqual(releaseTasks(context.store).map(item => item.title).sort(), ['別作品 2', '某作品 14']);
});

test('open tasks follow reschedules, completed ones do not, cancellation marks without completing, and gone tasks never return (AE9)', (t) => {
  const { store, databasePath } = setup(t);
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-11-01'), ev('b', '別作品 2', '2026-11-01')], ok('2026-11-01T01:00:00.000Z', 2), '2026-11-01'));
  const byTitle = (title: string) => releaseTasks(store).find(task => task.title === title)!;
  const other = byTitle('別作品 2');
  take(store.setCompleted({ id: other.id, expectedRevision: other.revision, completed: true }));
  // Both slip by one day, which is still today or earlier.
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-10-31'), ev('b', '別作品 2', '2026-10-31')], ok('2026-11-01T07:00:00.000Z', 2), '2026-11-01'));
  assert.deepEqual(byTitle('某作品 14').planned, { kind: 'date', date: '2026-10-31' }, 'open task follows the new date');
  assert.deepEqual([byTitle('別作品 2').status, byTitle('別作品 2').planned], ['completed', { kind: 'date', date: '2026-11-01' }], 'completed task stays');

  take(store.releases.applySnapshot([ev('a', '【発売中止】某作品 14', '2026-10-31'), ev('b', '別作品 2', '2026-10-31')], ok('2026-11-01T13:00:00.000Z', 2), '2026-11-01'));
  assert.deepEqual([byTitle('某作品 14').status, byTitle('某作品 14').source?.canceled], ['open', true]);
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-10-31'), ev('b', '別作品 2', '2026-10-31')], ok('2026-11-01T19:00:00.000Z', 2), '2026-11-01'));
  const first = byTitle('某作品 14');
  assert.equal(first.source?.canceled, false, 'A8: the mark clears when the release returns');

  // Tasks cannot be deleted through the contract yet; remove one in SQL to model it and prove no regeneration.
  const raw = new Database(databasePath); raw.pragma('foreign_keys=ON');
  raw.prepare('DELETE FROM task_list_items WHERE task_id = ?').run(first.id);
  raw.prepare('DELETE FROM tasks WHERE id = ?').run(first.id);
  raw.close();
  assert.equal(take(store.releases.applyTasks('2026-11-03')).createdTasks, 0);
  assert.equal(releaseTasks(store).length, 1);
});

test('failures keep previous results; exclusion hides without touching tasks; a deleted list is not recreated (A4, A5)', (t) => {
  const { store } = setup(t);
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-11-01'), ev('b', '別作品 2', '2026-11-05')], ok('2026-11-01T01:00:00.000Z', 2), '2026-11-01'));
  take(store.releases.recordFailure({ at: '2026-11-01T07:00:00.000Z', outcome: 'network', eventCount: null }));
  assert.equal(take(store.releases.getSource()).lastRefresh?.outcome, 'network');
  const volumes = take(store.releases.listVolumes({ startDate: '2026-11-01', endDate: '2026-11-30' }));
  assert.equal(volumes.length, 2);
  const later = volumes.find(volume => volume.releaseDate === '2026-11-05')!;
  assert.equal(error(store.releases.setExcluded({ volumeId: later.id, excluded: true, expectedRevision: later.revision + 1 })).code, 'RELEASE_VOLUME_CONFLICT');
  const excluded = take(store.releases.setExcluded({ volumeId: later.id, excluded: true, expectedRevision: later.revision }));
  assert.equal(excluded.excluded, true);
  assert.equal(take(store.releases.applyTasks('2026-11-06')).createdTasks, 0, 'excluded volumes never get tasks');

  const [task] = releaseTasks(store);
  const list = take(store.getList({ id: task!.listIds[0]! }));
  take(store.deleteList({ id: list.id, expectedRevision: list.revision }));
  take(store.releases.setExcluded({ volumeId: later.id, excluded: false, expectedRevision: excluded.revision }));
  assert.equal(take(store.releases.applyTasks('2026-11-06')).createdTasks, 1);
  const created = releaseTasks(store).find(item => item.title === '別作品 2')!;
  assert.deepEqual(created.listIds, [], 'A5: the deleted list is not recreated');
  assert.ok(!take(store.listLists({ projectId: null })).items.some(item => item.name === '作品发售'));
});
