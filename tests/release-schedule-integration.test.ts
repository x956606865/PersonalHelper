import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import type { IcsEvent } from '../src/core/release-ics';
import type { Result } from '../src/contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const url = 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-0123456789abcdef/basic.ics';
const ev = (uid: string, summary: string, date: string): IcsEvent => ({ uid, summary, date, description: '', url: null, cancelled: false });

test('stored releases reach the calendar and today with their task, and completion carries through (AE10)', (t) => {
  const root = path.resolve('.cache/release-schedule'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const store = new TaskStore({ databasePath: path.join(directory, 'tasks.sqlite'), timeZone: () => 'Asia/Tokyo' });
  t.after(() => { store.close(); rmSync(directory, { force: true, recursive: true }); });
  take(store.releases.setSource({ url, expectedRevision: 1 }));
  take(store.releases.applySnapshot([ev('a', '某作品 14', '2026-11-01'), ev('b', '別作品 2', '2026-11-03')],
    { at: '2026-11-01T01:00:00.000Z', outcome: 'ok', eventCount: 2 }, '2026-11-01'));
  take(store.create({ id: '5ec00000-0000-4000-8000-000000000001', title: '普通任务', planned: { kind: 'date', date: '2026-11-01' } }));

  const calendar = take(store.schedule.calendar({ startDate: '2026-10-28', endDate: '2026-11-04', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual(calendar.entries.map(entry => entry.kind === 'release' ? [entry.kind, entry.release.title, entry.task?.title ?? null]
    : [entry.kind, entry.kind === 'task' ? entry.task.title : '']), [['task', '普通任务'], ['release', '某作品', '某作品 14'], ['release', '別作品', null]]);

  let today = take(store.schedule.today({ date: '2026-11-01', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual(today.todayTasks.map(entry => entry.task.title), ['普通任务']);
  const entry = today.releases[0]!;
  assert.equal(entry.release.title, '某作品');
  take(store.setCompleted({ id: entry.task!.id, expectedRevision: entry.task!.revision, completed: true }));
  today = take(store.schedule.today({ date: '2026-11-01', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual([today.releases[0]?.task?.status, today.completedTasks.length], ['completed', 0], 'completed release stays in its partition only');

  // Excluding a volume removes it from both views; the next day the release is gone and nothing becomes an old task.
  const later = take(store.releases.listVolumes({ startDate: '2026-11-03', endDate: '2026-11-03' }))[0]!;
  take(store.releases.setExcluded({ volumeId: later.id, excluded: true, expectedRevision: later.revision }));
  assert.equal(take(store.schedule.calendar({ startDate: '2026-11-03', endDate: '2026-11-03', timeZone: 'Asia/Tokyo' })).entries.length, 0);
  const next = take(store.schedule.today({ date: '2026-11-02', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual([next.releases.length, next.overdueTasks.map(item => item.task.title)], [0, ['普通任务']]);
});
