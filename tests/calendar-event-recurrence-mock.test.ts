import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { calendarSnapshotSchema, todaySnapshotSchema } from '../src/contracts/schedule';
import type { Result } from '../src/contracts/result';
const id = (n: number) => `89000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const daily = { schedule: { unit: 'day' as const, interval: 1 }, end: { kind: 'count' as const, count: 3 } };
const time = (startDate: string, endDate = startDate) => ({ kind: 'all-day' as const, startDate, endDate });
const query = { startDate: '2026-10-22', endDate: '2026-10-22', timeZone: 'UTC', types: ['event' as const] };
test('three overlapping occurrences retain distinct calendar and Today identities', async () => {
  const c = createMockWorkspaceClient({ timeZone: () => 'UTC' });
  take(await c.calendarEvents.create({ id: id(1), title: 'Three days', time: time('2026-10-20', '2026-10-22'), recurrenceRule: daily }));
  const calendar = take(await c.schedule.calendar(query));
  assert.equal(calendar.entries.length, 3);
  assert.equal(new Set(calendar.entries.map(e => e.key)).size, 3);
  assert.equal(calendarSnapshotSchema.safeParse(calendar).success, true);
  const today = take(await c.schedule.today({ date: query.startDate, timeZone: 'UTC' }));
  assert.equal(today.events.length, 3);
  assert.equal(todaySnapshotSchema.safeParse(today).success, true);
});

test('moved instances remain addressable and filter by their actual project after root archive', async () => {
  const c = createMockWorkspaceClient({ timeZone: () => 'UTC' });
  let project = take(await c.projects.create({ id: id(2), name: 'Archived root' }));
  const active = take(await c.projects.create({ id: id(3), name: 'Actual project' }));
  let root = take(await c.calendarEvents.create({ id: id(1), projectId: project.id, title: 'Series', time: time('2026-10-20'), recurrenceRule: daily }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'this', occurrence },
    changes: { projectId: active.id, title: 'Moved', time: time('2026-11-02') } })).event;
  assert.equal(root.title, 'Series'); assert.equal(root.recurrence!.occurrence, null);
  project = take(await c.projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
  const moved = take(await c.calendarEvents.get({ id: root.id, occurrence }));
  assert.equal(moved.title, 'Moved'); assert.equal(moved.projectId, active.id);
  const november = { ...query, startDate: '2026-11-02', endDate: '2026-11-02', project: { kind: 'project' as const, projectId: active.id } };
  assert.equal(take(await c.schedule.calendar(november)).entries.length, 1);
  assert.equal(take(await c.schedule.calendar(query)).entries.length, 0);
  take(await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision, target: { scope: 'future', occurrence: { segmentId: 1, originalDate: '2026-10-21' } } }));
  assert.equal(take(await c.schedule.calendar(november)).entries.length, 1, 'earlier origin moved forward survives future deletion');
  root = take(await c.calendarEvents.get({ id: root.id }));
  take(await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision, target: { scope: 'this', occurrence } }));
  assert.equal(take(await c.schedule.calendar(november)).entries.length, 0);
});

test('workday recurrence uses cached makeup Saturdays without holiday decoration; refresh changes projection only', async () => {
  const options: import('../src/mocks/workspace').MockWorkspaceOptions = { timeZone: () => 'UTC' };
  const c = createMockWorkspaceClient(options);
  const root = take(await c.calendarEvents.create({ id: id(1), title: 'Workdays', time: time('2026-10-09'), recurrenceRule:
    { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 3 } } }));
  const range = { ...query, startDate: '2026-10-09', endDate: '2026-10-12' };
  const before = take(await c.schedule.calendar(range));
  assert.deepEqual(before.entries.map(e => e.date), ['2026-10-09', '2026-10-10', '2026-10-12']);
  assert.equal(before.holidays, null); assert.deepEqual(before.recurrenceCoverage, { missingYears: [], dateRangeExceeded: false });
  const { holidaySeeds } = await import('../src/core/holiday-seeds');
  const data = structuredClone(holidaySeeds.find(seed => seed.data.year === 2026)!.data);
  data.days.find(day => day.date === '2026-10-10')!.isOffDay = true;
  options.holidays = { loadYear: () => ({ ok: true, data }) };
  take(await c.holidays.refresh({ years: [2026] }));
  assert.deepEqual(take(await c.schedule.calendar(range)).entries.map(e => e.date), ['2026-10-09', '2026-10-12']);
  assert.equal(take(await c.calendarEvents.get({ id: root.id })).revision, root.revision);
});

test('missing counted workday prefix is explicit and unresolved writes do not mutate', async () => {
  const c = createMockWorkspaceClient({ timeZone: () => 'UTC', holidays: { initialYears: [] } });
  const root = take(await c.calendarEvents.create({ id: id(1), title: 'Unknown', time: time('2025-10-20'), recurrenceRule:
    { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 300 } } }));
  const snapshot = take(await c.schedule.calendar(query));
  assert.equal(snapshot.holidays, null); assert.deepEqual(snapshot.recurrenceCoverage.missingYears, [2025]);
  const failure = await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision,
    target: { scope: 'this', occurrence: { segmentId: 1, originalDate: query.startDate } }, changes: { title: 'Cannot resolve' } });
  assert.equal(failure.ok, false); if (!failure.ok) assert.equal(failure.error.code, 'CALENDAR_RECURRENCE_COVERAGE');
  assert.deepEqual(take(await c.calendarEvents.get({ id: root.id })), root);
  assert.deepEqual(take(await c.schedule.calendar({ ...query, types: [] })).recurrenceCoverage, { missingYears: [], dateRangeExceeded: false });
});

test('single-instance images share root ownership, retain other references and release only final reference', async () => {
  const { sampleNoteFiles } = await import('../src/mocks/task-notes-fixtures');
  const c = createMockWorkspaceClient({ timeZone: () => 'UTC', attachmentFiles: sampleNoteFiles().slice(0, 1) });
  let root = take(await c.calendarEvents.create({ id: id(1), title: 'Images', time: time('2026-10-20'), recurrenceRule: daily }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-21' }, target = { scope: 'this' as const, occurrence };
  const selected = take(await c.calendarEvents.chooseImages());
  assert.equal(selected.canceled, false);
  const selectionId = selected.files[0]!.selectionId;
  root = take(await c.calendarEvents.importImage({ eventId: root.id, expectedRevision: root.revision, target, imageId: id(9), selectionId })).event;
  assert.equal(root.images.length, 0);
  assert.equal(take(await c.calendarEvents.get({ id: root.id, occurrence })).images.length, 1);
  assert.equal((await c.calendarEvents.getPreview({ eventId: root.id, imageId: id(9) })).ok, true);
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'all' }, changes: { title: 'All title' } })).event;
  assert.equal(take(await c.calendarEvents.get({ id: root.id, occurrence })).images.length, 1);
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'all' }, changes: { removeImageIds: [id(9)] } })).event;
  assert.equal(take(await c.calendarEvents.get({ id: root.id, occurrence })).images.length, 0);
  const missing = await c.calendarEvents.getPreview({ eventId: root.id, imageId: id(9) });
  assert.equal(missing.ok, false); if (!missing.ok) assert.equal(missing.error.code, 'CALENDAR_IMAGE_NOT_FOUND');
});

test('fixtures reject shared image ownership and missing series references, and outputs remain detached', async () => {
  const { sampleCalendarRecurrenceWorkspace, sampleCalendarRecurrenceIds } = await import('../src/mocks/calendar-event-recurrence-fixtures');
  const fixture = sampleCalendarRecurrenceWorkspace(), c = createMockWorkspaceClient(fixture);
  assert.equal(take(await c.schedule.calendar(query)).entries.length, 3);
  const moved = take(await c.calendarEvents.get({ id: sampleCalendarRecurrenceIds.moved, occurrence: { segmentId: 1, originalDate: '2026-10-20' } }));
  moved.title = 'Outside mutation';
  assert.notEqual(take(await c.calendarEvents.get({ id: moved.id, occurrence: moved.recurrence!.occurrence! })).title, moved.title);
  const invalid = sampleCalendarRecurrenceWorkspace();
  invalid.initialCalendarSeries![0]!.state!.segments[0]!.template.imageIds.push(id(99));
  assert.throws(() => createMockWorkspaceClient(invalid), /image ownership/);
  const duplicate = sampleCalendarRecurrenceWorkspace();
  const image = { id: id(98), originalName: 'photo.png', byteLength: 8, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: '2026-10-20T00:00:00.000Z' };
  for (const aggregate of duplicate.initialCalendarSeries!.slice(0, 2)) {
    aggregate.images.push(image); aggregate.root.images.push(image); aggregate.state!.segments[0]!.template.imageIds.push(image.id);
  }
  assert.throws(() => createMockWorkspaceClient(duplicate), /image ownership/);
});

test('no-op scope writes retain revisions; failed imports preserve selection, pool, state and notifications', async () => {
  const { sampleNoteFiles } = await import('../src/mocks/task-notes-fixtures');
  const options: import('../src/mocks/workspace').MockWorkspaceOptions = { timeZone: () => 'UTC', attachmentFiles: sampleNoteFiles().slice(0, 1) };
  const c = createMockWorkspaceClient(options);
  let root = take(await c.calendarEvents.create({ id: id(1), title: 'Stable', time: time('2026-10-20'), recurrenceRule: daily }));
  const changes: unknown[] = []; const off = c.calendarEvents.subscribe(change => changes.push(change));
  const occurrence = { segmentId: 1, originalDate: '2026-10-21' };
  for (const target of [{ scope: 'all' as const }, { scope: 'this' as const, occurrence }, { scope: 'future' as const, occurrence }]) {
    const unchanged = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target, changes: { title: 'Stable' } })).event;
    assert.equal(unchanged.revision, root.revision);
  }
  const selected = take(await c.calendarEvents.chooseImages()), selectionId = selected.files[0]!.selectionId;
  const input = { eventId: root.id, expectedRevision: root.revision, target: { scope: 'this' as const, occurrence }, imageId: id(9), selectionId };
  const before = take(await c.schedule.calendar({ ...query, startDate: '2026-10-20' }));
  let clockCalls = 0;
  options.now = () => { if (++clockCalls === 2) throw new Error('Injected publication failure'); return '2026-10-20T00:00:00.000Z'; };
  const failed = await c.calendarEvents.importImage(input);
  assert.equal(failed.ok, false); if (!failed.ok) assert.equal(failed.error.code, 'STORAGE_UNAVAILABLE');
  delete options.now;
  assert.deepEqual(take(await c.schedule.calendar({ ...query, startDate: '2026-10-20' })), before);
  assert.deepEqual(take(await c.calendarEvents.get({ id: root.id })), root);
  assert.equal(changes.length, 0);
  root = take(await c.calendarEvents.importImage(input)).event;
  assert.equal(root.revision, 2);
  assert.equal(take(await c.calendarEvents.get({ id: root.id, occurrence })).images.length, 1);
  assert.equal(changes.length, 1); off();
});

test('monthly cancellation consumes original count and recurrence-off retains detached edits', async () => {
  const c = createMockWorkspaceClient({ timeZone: () => 'UTC' });
  let root = take(await c.calendarEvents.create({ id: id(1), title: 'Month end', time: time('2026-01-31'), recurrenceRule:
    { schedule: { unit: 'month', interval: 1, on: { kind: 'month-days', days: [31] } }, end: { kind: 'count', count: 3 } } }));
  take(await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision,
    target: { scope: 'this', occurrence: { segmentId: 1, originalDate: '2026-03-31' } } }));
  root = take(await c.calendarEvents.get({ id: root.id }));
  assert.equal(take(await c.schedule.calendar({ ...query, startDate: '2026-05-31', endDate: '2026-05-31' })).entries.length, 1);
  assert.equal(take(await c.schedule.calendar({ ...query, startDate: '2026-07-31', endDate: '2026-07-31' })).entries.length, 0);
  const occurrence = { segmentId: 1, originalDate: '2026-05-31' };
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'this', occurrence }, changes: { title: 'Keep me' } })).event;
  root = take(await c.calendarEvents.update({ id: root.id, expectedRevision: root.revision, target: { scope: 'all' }, changes: { recurrenceRule: null } })).event;
  const detached = take(await c.calendarEvents.get({ id: root.id, occurrence }));
  assert.equal(detached.title, 'Keep me'); assert.equal(detached.recurrence!.detached, true);
  assert.equal(take(await c.schedule.calendar({ ...query, startDate: '2026-05-31', endDate: '2026-05-31' })).entries.length, 1);
  const rejected = await c.calendarEvents.delete({ id: root.id, expectedRevision: root.revision, target: { scope: 'future', occurrence } });
  assert.equal(rejected.ok, false); if (!rejected.ok) assert.equal(rejected.error.code, 'CALENDAR_RECURRENCE_SCOPE');
});
