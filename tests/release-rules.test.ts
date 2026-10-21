import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyRelease, decideTasks, deriveVolumes, reconcileEvents, releaseTaskTitle, volumeIdentity } from '../src/core/release-rules';
import type { ReleaseEventRecord, ReleaseTaskView, ReleaseVolumeRecord } from '../src/core/release-rules';
import type { IcsEvent } from '../src/core/release-ics';

const ev = (uid: string, summary: string, date: string, extra: Partial<IcsEvent> = {}): IcsEvent =>
  ({ uid, summary, date, description: '', url: null, cancelled: false, ...extra });
const kindle = 'https://www.amazon.co.jp/dp/B0ABCDEFGH';
const paper = 'https://www.amazon.co.jp/某作品/dp/4088838661/ref=x';
let ids = 0;
const newId = () => `5e800000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
const hours = (base: string, h: number) => new Date(Date.parse(base) + h * 3_600_000).toISOString();
const T0 = '2026-10-21T00:00:00.000Z';

function sync(events: ReleaseEventRecord[], volumes: ReleaseVolumeRecord[], snapshot: IcsEvent[], now: string) {
  const nextEvents = reconcileEvents(events, snapshot, now);
  return { events: nextEvents, volumes: deriveVolumes(nextEvents, volumes, newId) };
}

test('chapters and recognizable print are excluded; unknown editions stay in; cancellation is explicit only (AE3)', () => {
  const cases: [string, Partial<IcsEvent>, { included: boolean; edition: string; chapter: boolean; cancelled: boolean }][] = [
    ['某作品（話売り）#27', {}, { included: false, edition: 'unknown', chapter: true, cancelled: false }],
    ['某作品【単話】（111）', {}, { included: false, edition: 'unknown', chapter: true, cancelled: false }],
    ['某作品 分冊版 3', {}, { included: false, edition: 'unknown', chapter: true, cancelled: false }],
    ['某作品 14', { description: `Amazon: ${paper}` }, { included: false, edition: 'print', chapter: false, cancelled: false }],
    ['某作品 14', { description: `Amazon: ${kindle}` }, { included: true, edition: 'digital', chapter: false, cancelled: false }],
    ['某作品 14 (Kindle版)', { description: paper }, { included: true, edition: 'digital', chapter: false, cancelled: false }],
    ['某作品 14', {}, { included: true, edition: 'unknown', chapter: false, cancelled: false }],
    ['【発売中止】某作品 14', {}, { included: true, edition: 'unknown', chapter: false, cancelled: true }],
    ['某作品 14', { cancelled: true }, { included: true, edition: 'unknown', chapter: false, cancelled: true }],
  ];
  for (const [summary, extra, expected] of cases)
    assert.deepEqual(classifyRelease(ev('u', summary, '2026-11-01', extra)), expected, summary);
});

test('volume identity ignores width, spacing and edition words; events without a number stand alone (RSS-R24)', () => {
  const key = volumeIdentity('某作品 14', 'a').key;
  for (const variant of ['某作品14', '某作品 第14巻', '某作品 14巻', '某作品（14）', '某作品 14 特装版', '某作品【限定版】 14', '某作品 １４', '某作品 14 (Kindle版)', '某作品 014'])
    assert.equal(volumeIdentity(variant, 'b').key, key, variant);
  assert.deepEqual(volumeIdentity('某作品 14', 'a'), { key, title: '某作品', volume: '14' });
  assert.notEqual(volumeIdentity('某作品 15', 'a').key, key);
  assert.deepEqual(volumeIdentity('某作品 画集', 'uid-9'), { key: 'uid:uid-9', title: '某作品 画集', volume: null });
  assert.equal(releaseTaskTitle({ title: '某作品', volume: '14' }), '某作品 14');
});

test('platforms merge to the earliest live date; reschedules, cancellations, removal and return follow RSS-R11/R15/R16/R26', () => {
  let state = sync([], [], [ev('kindle', '某作品 14', '2026-11-03', { description: kindle }), ev('other', '某作品 第14巻', '2026-11-01')], T0);
  assert.equal(state.volumes.length, 1);
  assert.deepEqual(pick(state.volumes[0]!), { releaseDate: '2026-11-01', state: 'scheduled', editionConfirmed: true, revision: 1 });

  // AE5: the earlier platform slips past the other one; the other date now wins.
  state = sync(state.events, state.volumes, [ev('kindle', '某作品 14', '2026-11-03', { description: kindle }), ev('other', '某作品 14', '2026-11-05')], hours(T0, 6));
  assert.deepEqual(pick(state.volumes[0]!), { releaseDate: '2026-11-03', state: 'scheduled', editionConfirmed: true, revision: 2 });

  // AE7: one platform canceled, the other still counts; both canceled makes the volume canceled.
  state = sync(state.events, state.volumes, [ev('kindle', '【発売中止】某作品 14', '2026-11-03'), ev('other', '某作品 14', '2026-11-05')], hours(T0, 12));
  assert.equal(state.volumes[0]!.releaseDate, '2026-11-05');
  state = sync(state.events, state.volumes, [ev('kindle', '【発売中止】某作品 14', '2026-11-03'), ev('other', '某作品 14', '2026-11-05', { cancelled: true })], hours(T0, 18));
  assert.deepEqual([state.volumes[0]!.state, state.volumes[0]!.releaseDate], ['canceled', '2026-11-03']);

  // AE6: two misses change nothing; a third within 48 hours still does not; after 48 hours the volume is removed.
  const lone = sync([], [], [ev('solo', '別作品 2', '2026-12-01')], T0);
  let gone = sync(lone.events, lone.volumes, [], hours(T0, 6));
  gone = sync(gone.events, gone.volumes, [], hours(T0, 12));
  gone = sync(gone.events, gone.volumes, [], hours(T0, 18));
  assert.equal(gone.volumes[0]!.state, 'scheduled');
  gone = sync(gone.events, gone.volumes, [], hours(T0, 49));
  assert.deepEqual([gone.volumes[0]!.state, gone.volumes[0]!.releaseDate], ['removed', '2026-12-01']);
  // A8: the event returns with a date and the volume resumes under the same id.
  const back = sync(gone.events, gone.volumes, [ev('solo', '別作品 2', '2026-12-08')], hours(T0, 60));
  assert.deepEqual([back.volumes[0]!.id, back.volumes[0]!.state, back.volumes[0]!.releaseDate], [gone.volumes[0]!.id, 'scheduled', '2026-12-08']);
  // Excluded events never form volumes.
  assert.deepEqual(sync([], [], [ev('ch', '某作品（話売り）#27', '2026-11-01')], T0).volumes, []);
});

test('tasks are created once from the first-access date, follow reschedules until done, and carry cancellation (AE8/AE9)', () => {
  const volume = (over: Partial<ReleaseVolumeRecord>): ReleaseVolumeRecord => ({ id: newId(), key: over.key ?? 'k', title: '某作品', volume: '14',
    releaseDate: '2026-11-01', state: 'scheduled', editionConfirmed: false, excluded: false, taskId: null, taskGenerated: false, revision: 1, ...over });
  const none = new Map<string, ReleaseTaskView>();
  const before = volume({ releaseDate: '2026-10-31' }), onDay = volume({ releaseDate: '2026-11-01' }), future = volume({ releaseDate: '2026-11-02' });
  // First access on 11-01: earlier releases never get tasks; the same day does; the future waits.
  assert.deepEqual(decideTasks([before, onDay, future], none, '2026-11-01', '2026-11-01').map(a => [a.type, a.volumeId]), [['create', onDay.id]]);
  // Learned on 11-03 about an 11-02 release: created late with the real date.
  assert.deepEqual(decideTasks([future], none, '2026-11-03', '2026-11-01'), [{ type: 'create', volumeId: future.id, title: '某作品 14', date: '2026-11-02' }]);
  assert.deepEqual(decideTasks([onDay], none, '2026-11-01', null), [], 'no task before the first successful refresh');
  for (const state of ['canceled', 'removed'] as const) assert.deepEqual(decideTasks([volume({ state })], none, '2026-11-05', '2026-10-01'), []);
  assert.deepEqual(decideTasks([volume({ excluded: true })], none, '2026-11-05', '2026-10-01'), []);

  const taskId = 'task-1';
  const generated = (over: Partial<ReleaseVolumeRecord>) => volume({ taskGenerated: true, taskId, ...over });
  const view = (over: Partial<ReleaseTaskView>) => new Map([[taskId, { status: 'open', plannedDate: '2026-11-01', canceled: false, ...over } as ReleaseTaskView]]);
  assert.deepEqual(decideTasks([generated({ releaseDate: '2026-11-04' })], view({}), '2026-11-05', '2026-10-01').map(a => a.type), ['reschedule']);
  assert.deepEqual(decideTasks([generated({ releaseDate: '2026-11-04' })], view({ status: 'completed' }), '2026-11-05', '2026-10-01'), []);
  assert.deepEqual(decideTasks([generated({})], none, '2026-11-05', '2026-10-01'), [], 'a deleted task is never regenerated');
  const canceled = generated({ state: 'canceled' });
  assert.deepEqual(decideTasks([canceled], view({}), '2026-11-05', '2026-10-01'), [{ type: 'setCanceled', volumeId: canceled.id, taskId, canceled: true }]);
  assert.deepEqual(decideTasks([generated({})], view({ canceled: true }), '2026-11-05', '2026-10-01').map(a => [a.type, 'canceled' in a && a.canceled]), [['setCanceled', false]]);
  assert.deepEqual(decideTasks([generated({ excluded: true, releaseDate: '2026-11-09' })], view({}), '2026-11-05', '2026-10-01'), [], 'A4: exclusion leaves the task as is');
});

function pick(volume: ReleaseVolumeRecord) {
  return { releaseDate: volume.releaseDate, state: volume.state, editionConfirmed: volume.editionConfirmed, revision: volume.revision };
}
