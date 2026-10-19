import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { holidaySeeds } from '../src/core/holiday-seeds';
import type { Result } from '../src/contracts/result';
import { calendarSnapshotSchema, todaySnapshotSchema } from '../src/contracts/schedule';
import { holidaySnapshotSchema } from '../src/contracts/holidays';

const date = '2026-01-04', timeZone = 'America/Los_Angeles';
const range = { startDate: date, endDate: date };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };

test('shared workspace exposes holidays, and Today/Calendar share the same civil-date classification', async () => {
  const workspace = createMockWorkspaceClient();
  assert.ok(workspace.holidays, 'Workspace must expose the holidays client.');
  const direct = take(await workspace.holidays.query(range));
  const today = take(await workspace.schedule.today({ date, timeZone }));
  const calendar = take(await workspace.schedule.calendar({ ...range, timeZone }));
  assert.deepEqual(today.holidays, direct);
  assert.deepEqual(calendar.holidays, direct);
  assert.equal(direct.days[0]!.kind, 'makeup-workday');
  assert.equal(direct.days[0]!.isWorkday, true);
  assert.equal(calendarSnapshotSchema.safeParse(calendar).success, true);
  assert.equal(todaySnapshotSchema.safeParse(today).success, true);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, holidays: { ...direct, startDate: '2026-01-03' } }).success, false);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, holidays: null }).success, false);
});

test('aggregate snapshots reject independently valid holiday metadata for another date', async () => {
  const workspace = createMockWorkspaceClient();
  const otherDate = take(await workspace.holidays.query({ startDate: '2026-01-03', endDate: '2026-01-03' }));
  const today = take(await workspace.schedule.today({ date, timeZone }));
  const calendar = take(await workspace.schedule.calendar({ ...range, timeZone }));
  assert.equal(holidaySnapshotSchema.safeParse(otherDate).success, true);
  assert.equal(calendarSnapshotSchema.safeParse({ ...calendar, holidays: otherDate }).success, false);
  assert.equal(todaySnapshotSchema.safeParse({ ...today, holidays: otherDate }).success, false);
});

test('holiday metadata is global and independently selectable even under an archived project filter', async () => {
  const workspace = createMockWorkspaceClient();
  const project = take(await workspace.projects.create({ id: '99000000-0000-4000-8000-000000000001', name: '假期不属于项目' }));
  take(await workspace.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
  const filter = { ...range, timeZone, project: { kind: 'project' as const, projectId: project.id } };
  const calendar = take(await workspace.schedule.calendar({ ...filter, types: ['holiday'] }));
  assert.deepEqual(calendar.entries, []);
  assert.equal(calendar.holidays!.days[0]!.kind, 'makeup-workday');
  assert.equal(take(await workspace.schedule.calendar({ ...filter, types: [] })).holidays, null);
  assert.equal(take(await workspace.schedule.calendar({ ...filter, types: ['task'] })).holidays, null);
  assert.equal(take(await workspace.schedule.today({ date, timeZone })).holidays.days[0]!.kind, 'makeup-workday');
});

test('missing annual data remains explicitly unknown in both aggregate queries', async () => {
  const workspace = createMockWorkspaceClient({ holidays: { initialYears: [] } });
  assert.equal(take(await workspace.schedule.today({ date, timeZone })).holidays.days[0]!.isWorkday, null);
  assert.deepEqual(take(await workspace.schedule.calendar({ ...range, timeZone })).holidays!.days[0]!.missingYears, [2026]);
});

test('a source correction refreshes both aggregates, emits their invalidation, and leaves user dates intact', async () => {
  const revised = structuredClone(holidaySeeds[1]!.data);
  revised.days.push({ date: '2026-10-20', name: '测试公告修订', isOffDay: true });
  const workspace = createMockWorkspaceClient({ holidays: { loadYear: () => ({ ok: true, data: revised }) } });
  const task = take(await workspace.tasks.create({ id: '99000000-0000-4000-8000-000000000002', title: '保持原安排',
    planned: { kind: 'date', date: '2026-10-20' } }));
  const changes: string[] = [];
  const off = workspace.schedule.subscribe((event) => changes.push(event.type));
  take(await workspace.holidays.refresh({ years: [2026] }));
  assert.deepEqual(changes, ['holidays.changed']);
  assert.equal(take(await workspace.schedule.today({ date: '2026-10-20', timeZone })).holidays.days[0]!.kind, 'holiday');
  assert.equal(take(await workspace.schedule.calendar({ startDate: '2026-10-20', endDate: '2026-10-20', timeZone })).holidays!.days[0]!.kind, 'holiday');
  assert.deepEqual(take(await workspace.tasks.get({ id: task.id })), task);
  off();
  take(await workspace.holidays.refresh({ years: [2026] }));
  assert.deepEqual(changes, ['holidays.changed']);
});
