import assert from 'node:assert/strict';
import test from 'node:test';
import { projectCalendar, projectToday } from '../src/core/schedule-projection';
import type { ScheduleSources } from '../src/core/schedule-projection';
import { calendarQuerySchema, calendarSnapshotSchema, todaySnapshotSchema } from '../src/contracts/schedule';
import type { ScheduleTask } from '../src/contracts/schedule';
import type { ReleaseVolume } from '../src/contracts/releases';

const id = (n: number) => `5eb00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-11-01T01:00:00.000Z';
const volume = (n: number, releaseDate: string, extra: Partial<ReleaseVolume> = {}): ReleaseVolume => ({ id: id(n), title: `作品${n}`, volume: '1',
  releaseDate, state: 'scheduled', editionConfirmed: false, excluded: false, taskId: null, taskGenerated: false, revision: 1, ...extra });
const task = (n: number, date: string, extra: Partial<ScheduleTask> = {}): ScheduleTask => ({ id: id(n), title: `任务${n}`, projectId: null,
  planned: { kind: 'date', date }, due: null, recurrence: null, canUndoRecurrence: false, source: null, status: 'open', completedAt: null,
  createdAt: at, updatedAt: at, revision: 1, ...extra } as ScheduleTask);

// Volume 10 has its open task, 11 a completed task whose date was left behind by a later reschedule (RSS-R27),
// 12 is canceled without a task, 13 is excluded, 14 falls outside the range; task 30 is an ordinary task.
const releaseTask = (n: number, date: string, volumeId: string, extra: Partial<ScheduleTask> = {}) =>
  task(n, date, { source: { kind: 'release', volumeId, canceled: false }, ...extra });
const t20 = releaseTask(20, '2026-11-01', id(10)), t21 = releaseTask(21, '2026-10-30', id(11), { status: 'completed', completedAt: at } as Partial<ScheduleTask>);
const sources: ScheduleSources = {
  tasks: [t20, t21, task(30, '2026-11-01')], events: [], milestones: [], projects: [],
  releases: [
    { release: volume(10, '2026-11-01', { taskId: t20.id, taskGenerated: true }), task: t20 },
    { release: volume(11, '2026-11-01', { taskId: t21.id, taskGenerated: true }), task: t21 },
    { release: volume(12, '2026-11-02', { state: 'canceled' }), task: null },
    { release: volume(13, '2026-11-01', { excluded: true }), task: null },
    { release: volume(14, '2026-12-01'), task: null },
  ],
};
const query = (extra: object = {}) => calendarQuerySchema.parse({ startDate: '2026-10-25', endDate: '2026-11-05', timeZone: 'Asia/Tokyo', ...extra });

test('calendar shows releases as their own entries and never repeats release tasks as task entries (RSS-R30, AE10)', () => {
  const snapshot = calendarSnapshotSchema.parse(projectCalendar(sources, query()));
  assert.deepEqual(snapshot.entries.map(entry => entry.key), [
    `task:${id(30)}:2026-11-01`, `release:${id(10)}:2026-11-01`, `release:${id(11)}:2026-11-01`, `release:${id(12)}:2026-11-02`]);
  const completed = snapshot.entries.find(entry => entry.kind === 'release' && entry.release.id === id(11));
  assert.ok(completed?.kind === 'release' && completed.task?.status === 'completed');
  // Releases have no project: hidden for a single project, shown for unassigned, absent when the type is off.
  assert.equal(projectCalendar(sources, query({ project: { kind: 'project', projectId: id(99) } })).entries.length, 0);
  assert.equal(projectCalendar(sources, query({ project: { kind: 'unassigned' } })).entries.filter(entry => entry.kind === 'release').length, 3);
  assert.deepEqual(projectCalendar(sources, query({ types: ['task'] })).entries.map(entry => entry.kind), ['task']);
  assert.equal(calendarSnapshotSchema.safeParse({ ...snapshot, entries: [{ ...snapshot.entries[1]!, date: '2026-11-02',
    key: `release:${id(10)}:2026-11-02` }] }).success, false, 'a release entry must sit on its release date');
});

test('today keeps releases of the day in their own partition and release tasks out of every task group (RSS-R3, R12)', () => {
  const day = todaySnapshotSchema.parse(projectToday(sources, { date: '2026-11-01', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual(day.releases.map(entry => [entry.release.id, entry.task?.status ?? null]), [[id(10), 'open'], [id(11), 'completed']]);
  assert.deepEqual(day.todayTasks.map(entry => entry.task.id), [id(30)]);
  assert.deepEqual([day.overdueTasks, day.completedTasks], [[], []]);
  // The next day the open release task is not an old task; the canceled release shows with its mark.
  const next = todaySnapshotSchema.parse(projectToday(sources, { date: '2026-11-02', timeZone: 'Asia/Tokyo' }));
  assert.deepEqual(next.overdueTasks.map(entry => entry.task.id), [id(30)]);
  assert.deepEqual(next.releases.map(entry => [entry.release.id, entry.release.state]), [[id(12), 'canceled']]);
  assert.equal(todaySnapshotSchema.safeParse({ ...day, todayTasks: [...day.todayTasks, { task: t20, project: null }] }).success, false);
});
