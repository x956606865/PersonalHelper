import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CalendarEventStore } from '../src/core/calendar-event-store';
import { migrateTaskDatabase } from '../src/core/task-migrations';
import type { CoreChangeEvent, ResourcePorts } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';
import { makeHolidayYear } from '../src/core/holiday-data';
import type { HolidayRepository } from '../src/core/holiday-data';
import type { CalendarRecurrenceTarget } from '../src/contracts/calendar-event-recurrence';
import { expandCalendarAggregate } from '../src/core/calendar-event-recurrence';
import type { UpdateCalendarEventChanges } from '../src/contracts/calendar-events';

const id = (n: number) => `74000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-20T01:00:00.000Z';
const time = (date: string) => ({ kind: 'all-day' as const, startDate: date, endDate: date });
const rule = { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 5 } } as const;
const target = (date: string, scope: 'this' | 'future' = 'this'): Extract<CalendarRecurrenceTarget, { occurrence: unknown }> => ({ scope, occurrence: { segmentId: 1, originalDate: date } });
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
function setup(t: TestContext, options?: ConstructorParameters<typeof CalendarEventStore>[1]) {
  const base = path.resolve('.cache/recurrence-u2'); mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'db-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite');
  const connect = () => {
    const db = new Database(databasePath); db.pragma('foreign_keys = ON'); migrateTaskDatabase(db);
    const events: CoreChangeEvent[] = [];
    const ports: ResourcePorts = { db, now: () => now,
      findProject: (projectId) => db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)
        ? { ok: true, value: {} as never } : { ok: false, error: { code: 'PROJECT_NOT_FOUND', projectId, writeOutcome: 'not_committed', message: 'Missing project' } },
      findTask: () => { throw new Error('unused'); }, read: (work) => db.transaction(work)(),
      transaction: (work) => {
        const pending: CoreChangeEvent[] = []; db.exec('BEGIN IMMEDIATE');
        try { const result = work(() => {}, pending); db.exec(result.ok ? 'COMMIT' : 'ROLLBACK'); if (result.ok) events.push(...pending); return result; }
        catch { if (db.inTransaction) db.exec('ROLLBACK'); return { ok: false, error: { code: 'STORAGE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'Rolled back' } }; }
      } };
    const close = () => { if (db.open) db.close(); }; t.after(close);
    return { db, events, calendar: new CalendarEventStore(ports, options), close };
  };
  return { ...connect(), connect };
}

test('series persists moved immutable occurrences and deletes by original position across restart', (t) => {
  const { calendar, close, connect } = setup(t);
  const created = take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  assert.deepEqual(created.recurrence?.rule, rule);
  const moved = take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-20'), changes: { time: time('2026-11-02'), title: 'Moved' } }));
  assert.equal(moved.title, 'Daily'); assert.equal(moved.revision, 2);
  take(calendar.delete({ id: id(1), expectedRevision: 2, target: target('2026-10-22', 'future') }));
  close(); const reopened = connect();
  assert.equal(take(reopened.calendar.get({ id: id(1), occurrence: target('2026-10-20').occurrence })).title, 'Moved');
  assert.equal(code(reopened.calendar.get({ id: id(1), occurrence: target('2026-10-22').occurrence })), 'CALENDAR_OCCURRENCE_NOT_FOUND');
  assert.equal(take(reopened.calendar.series()).length, 1);
});

for (const moved of [true, false]) test(`future explicit time persists the selected ${moved ? 'moved' : 'metadata-only'} exception and its references across reopen`, t => {
  const { calendar, db, events, close, connect } = setup(t, { timeZone: () => 'UTC' });
  db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)').run(id(2), 'Selected project', 'other', now, now);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-19'), recurrenceRule: rule }));
  take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-20'),
    changes: { title: 'Selected', projectId: id(2), markdown: 'Selected body', ...(moved ? { time: time('2026-10-25') } : {}) } }));
  const image = { id: id(10), originalName: 'selected.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: now };
  take(calendar.stage(id(1), 2, image, target('2026-10-20')));
  take(calendar.publish(id(1), 2, image.id, target('2026-10-20')));
  const count = events.length;
  const updated = take(calendar.update({ id: id(1), expectedRevision: 3, target: target('2026-10-20', 'future'), changes: { time: time('2026-10-27') } }));
  assert.equal(updated.revision, 4); assert.equal(events.length, count + 1);
  close(); const reopened = connect().calendar;
  const selected = take(reopened.get({ id: id(1), occurrence: target('2026-10-20').occurrence }));
  assert.deepEqual(selected.time, time('2026-10-27'));
  assert.deepEqual(selected.recurrence?.occurrence, target('2026-10-20').occurrence);
  assert.equal(selected.title, 'Selected'); assert.equal(selected.projectId, id(2)); assert.equal(selected.markdown, 'Selected body');
  assert.deepEqual(selected.images, [image]);
  assert.equal(take(reopened.resolve({ eventId: id(1), imageId: image.id })).id, image.id);
  const expanded = expandCalendarAggregate(take(reopened.series())[0]!,
    { startDate: '2026-10-19', endDate: '2026-10-31', timeZone: 'UTC' }, { timeZone: 'UTC', holidays: [] });
  const selectedEntries = expanded.events.filter(event => event.recurrence?.occurrence?.segmentId === 1
    && event.recurrence.occurrence.originalDate === '2026-10-20');
  assert.deepEqual(selectedEntries, [selected]);
  assert.equal(expanded.events.filter(event => event.time.kind === 'all-day' && event.time.startDate === '2026-10-27').length, 1);
});

for (const scenario of ['binding conflict', 'missing workdays', 'unmatched seed', 'deleted future bound'] as const)
  test(`selected future time rejection preserves all stored state and notifications: ${scenario}`, t => {
    const { calendar, db, events } = setup(t, { timeZone: () => 'UTC' });
    take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
    take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-21'), changes: { time: time('2026-10-25') } }));
    let revision = 2;
    if (scenario === 'binding conflict') {
      take(calendar.update({ id: id(1), expectedRevision: revision++, target: target('2026-10-22'), changes: { title: 'Other exception' } }));
    } else if (scenario === 'deleted future bound') {
      take(calendar.delete({ id: id(1), expectedRevision: revision++, target: target('2026-10-23', 'future') }));
    }
    const changes: UpdateCalendarEventChanges = { time: time(scenario === 'binding conflict' ? '2026-10-22' : '2026-10-27') };
    if (scenario === 'missing workdays') changes.recurrenceRule = { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 3 } };
    if (scenario === 'unmatched seed') changes.recurrenceRule = { schedule: { unit: 'week', interval: 1, weekdays: [1] }, end: { kind: 'count', count: 3 } };
    const snapshot = () => ['calendar_events', 'calendar_event_recurrences', 'calendar_event_recurrence_projects', 'calendar_event_images', 'assets']
      .map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const before = snapshot(), count = events.length;
    const rejected = calendar.update({ id: id(1), expectedRevision: revision, target: target('2026-10-21', 'future'), changes });
    assert.equal(code(rejected), scenario === 'binding conflict' ? 'CALENDAR_RECURRENCE_CONFLICT'
      : scenario === 'missing workdays' ? 'CALENDAR_RECURRENCE_COVERAGE' : 'VALIDATION_ERROR');
    assert.deepEqual(snapshot(), before); assert.equal(events.length, count);
    assert.equal(take(calendar.get({ id: id(1) })).revision, revision);
    assert.deepEqual(take(calendar.get({ id: id(1), occurrence: target('2026-10-21').occurrence })).time, time('2026-10-25'));
  });

test('series no-op and stale writes preserve state and notifications; failed split rolls back every table', (t) => {
  const { calendar, db, events } = setup(t);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  const snapshot = () => ({ root: db.prepare('SELECT * FROM calendar_events').all(), state: db.prepare('SELECT * FROM calendar_event_recurrences').all(), projects: db.prepare('SELECT * FROM calendar_event_recurrence_projects').all() });
  const before = snapshot();
  assert.equal(take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-22', 'future'), changes: { title: 'Daily' } })).revision, 1);
  assert.deepEqual(snapshot(), before); assert.equal(events.length, 1);
  db.exec("CREATE TRIGGER fail_split BEFORE UPDATE ON calendar_event_recurrences BEGIN SELECT RAISE(ABORT, 'failure after root update'); END");
  assert.equal(code(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-22', 'future'), changes: { title: 'Future' } })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(snapshot(), before); assert.equal(events.length, 1);
  db.exec('DROP TRIGGER fail_split');
  take(calendar.update({ id: id(1), expectedRevision: 1, target: { scope: 'all' }, changes: { title: 'New' } }));
  assert.equal(code(calendar.update({ id: id(1), expectedRevision: 1, target: { scope: 'all' }, changes: { title: 'New' } })), 'CALENDAR_EVENT_CONFLICT');
  assert.equal(events.length, 2);
});

test('exception project references survive restart and restrict deletion until scoped removal', (t) => {
  const { calendar, db, close, connect } = setup(t);
  db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)').run(id(2), 'Exception only', 'other', now, now);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-21'), changes: { projectId: id(2) } }));
  assert.throws(() => db.prepare('DELETE FROM projects WHERE id=?').run(id(2)), /FOREIGN KEY/);
  close(); const reopened = connect();
  assert.equal(take(reopened.calendar.get({ id: id(1), occurrence: target('2026-10-21').occurrence })).projectId, id(2));
  take(reopened.calendar.delete({ id: id(1), expectedRevision: 2, target: target('2026-10-21') }));
  assert.equal(reopened.db.prepare('DELETE FROM projects WHERE id=?').run(id(2)).changes, 1);
  assert.equal(reopened.events.at(-1)?.type, 'calendar-event.changed');
  assert.equal((reopened.events.at(-1) as { reason: string }).reason, 'updated');
});

test('image pool preserves historical and explicit references until their final removal', (t) => {
  const { calendar, db } = setup(t);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  const image = { id: id(10), originalName: 'image.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: now };
  take(calendar.stage(id(1), 1, image, { scope: 'all' }));
  take(calendar.publish(id(1), 1, id(10), { scope: 'all' }));
  take(calendar.update({ id: id(1), expectedRevision: 2, target: target('2026-10-21'), changes: { title: 'Override' } }));
  take(calendar.update({ id: id(1), expectedRevision: 3, target: target('2026-10-22', 'future'), changes: { removeImageIds: [id(10)] } }));
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id=?').get(id(10)), { state: 'ready' });
  assert.equal(take(calendar.get({ id: id(1), occurrence: target('2026-10-21').occurrence })).images.length, 1);
  const aggregate = take(calendar.series())[0]!;
  const future = aggregate.state!.segments[1]!;
  assert.equal(take(calendar.get({ id: id(1), occurrence: { segmentId: future.id, originalDate: '2026-10-22' } })).images.length, 0);
  take(calendar.update({ id: id(1), expectedRevision: 4, target: target('2026-10-20'), changes: { removeImageIds: [id(10)] } }));
  assert.equal(take(calendar.resolve({ eventId: id(1), imageId: id(10) })).id, id(10));
  take(calendar.update({ id: id(1), expectedRevision: 5, target: { scope: 'all' }, changes: { removeImageIds: [id(10)] } }));
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id=?').get(id(10)), { state: 'deleting' });
  assert.equal(db.prepare('SELECT * FROM calendar_event_images').get(), undefined);
});

test('scoped image imports return canonical root and whole-pool removal reaches exception-only assets', (t) => {
  const { calendar, db } = setup(t);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  const image = { id: id(10), originalName: 'image.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: now };
  assert.equal(code(calendar.checkImport(id(1), 1, id(10))), 'CALENDAR_RECURRENCE_SCOPE');
  take(calendar.stage(id(1), 1, image, target('2026-10-21')));
  const published = take(calendar.publish(id(1), 1, id(10), target('2026-10-21')));
  assert.equal(published.recurrence?.occurrence, null); assert.equal(published.images.length, 0); assert.equal(published.revision, 2);
  assert.equal(take(calendar.get({ id: id(1), occurrence: target('2026-10-21').occurrence })).images[0]?.id, id(10));
  take(calendar.update({ id: id(1), expectedRevision: 2, target: { scope: 'all' }, changes: { removeImageIds: [id(10)] } }));
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id=?').get(id(10)), { state: 'deleting' });
});

test('recurrence-off retains edited detached occurrences, explicit titles and series storage', (t) => {
  const { calendar, close, connect } = setup(t);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-21'), changes: { title: 'Keep me' } }));
  take(calendar.update({ id: id(1), expectedRevision: 2, target: { scope: 'all' }, changes: { title: 'Root', recurrenceRule: null } }));
  close(); const reopened = connect();
  const detached = take(reopened.calendar.get({ id: id(1), occurrence: target('2026-10-21').occurrence }));
  assert.equal(detached.title, 'Keep me'); assert.equal(detached.recurrence?.detached, true);
  assert.equal(take(reopened.calendar.series()).length, 1);
  assert.equal(code(reopened.calendar.delete({ id: id(1), expectedRevision: 3, target: target('2026-10-21', 'future') })), 'CALENDAR_RECURRENCE_SCOPE');
});

test('unknown workday seed saves coverage but unknown virtual target rejects without a write', (t) => {
  const { calendar, db, events } = setup(t);
  const workdays = { schedule: { unit: 'workday', interval: 2 }, end: { kind: 'count', count: 3 } };
  const created = take(calendar.create({ id: id(1), title: 'Workday', time: time('2026-10-20'), recurrenceRule: workdays }));
  assert.deepEqual(created.recurrence?.coverage.missingYears, [2026]);
  const before = db.prepare('SELECT * FROM calendar_event_recurrences').all();
  assert.equal(code(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-22'), changes: { title: 'Unknown' } })), 'CALENDAR_RECURRENCE_COVERAGE');
  assert.deepEqual(db.prepare('SELECT * FROM calendar_event_recurrences').all(), before);
  assert.equal(take(calendar.get({ id: id(1) })).revision, 1); assert.equal(events.length, 1);
});

test('colliding old exception identities reject structural edits without changing state, images or revision', (t) => {
  const { calendar, db, events } = setup(t);
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-21'), changes: { title: 'First identity' } }));
  take(calendar.update({ id: id(1), expectedRevision: 2, target: target('2026-10-22', 'future'), changes: { time: time('2026-10-20') } }));
  const second = { scope: 'this' as const, occurrence: { segmentId: 2, originalDate: '2026-10-21' } };
  const image = { id: id(10), originalName: 'image.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: now };
  take(calendar.stage(id(1), 3, image, second)); take(calendar.publish(id(1), 3, id(10), second));
  const snapshot = () => ['calendar_events', 'calendar_event_recurrences', 'calendar_event_images', 'assets'].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot(), count = events.length;
  const rejected = calendar.update({ id: id(1), expectedRevision: 4, target: { scope: 'all' }, changes: { recurrenceRule: rule } });
  assert.equal(code(rejected), 'CALENDAR_RECURRENCE_CONFLICT');
  if (!rejected.ok && rejected.error.code === 'CALENDAR_RECURRENCE_CONFLICT') assert.deepEqual(rejected.error.occurrenceKeys, ['1:2026-10-21', '2:2026-10-21']);
  assert.deepEqual(snapshot(), before); assert.equal(events.length, count);
});

test('injected holiday cache covers a new seed and inherited workday rules moved into a later year', (t) => {
  const requested: number[][] = [];
  const records = [2026, 2027].map((year) => makeHolidayYear({ year, papers: ['https://www.gov.cn/zhengce/content/202610/content_1234567.htm'],
    days: [{ date: `${year}-10-24`, name: '补班', isOffDay: false }] }, 'bundled', 'a'.repeat(64), now));
  const holidays: HolidayRepository = { readYears: (years) => { requested.push([...years]); return { ok: true, value: records.filter((record) => years.includes(record.status.year)) }; },
    query: () => { throw new Error('No query/network'); }, replaceYear: () => { throw new Error('No write'); }, recordFailure: () => { throw new Error('No write'); } };
  const { calendar } = setup(t, { timeZone: () => 'Asia/Shanghai', holidays });
  const workdays = { schedule: { unit: 'workday', interval: 1 }, end: { kind: 'count', count: 3 } };
  take(calendar.create({ id: id(1), title: 'Saturday makeup', time: time('2026-10-24'), recurrenceRule: workdays }));
  assert.deepEqual(take(calendar.get({ id: id(1), occurrence: { segmentId: 1, originalDate: '2026-10-24' } })).recurrence?.coverage.missingYears, []);
  take(calendar.update({ id: id(1), expectedRevision: 1, target: { scope: 'all' }, changes: { time: time('2027-01-04') } }));
  assert.ok(requested.some((years) => years.includes(2027)));
  assert.deepEqual(take(calendar.get({ id: id(1) })).recurrence?.coverage.missingYears, []);
});

test('future image import preserves earlier views and moved identity across reopen', (t) => {
  const { calendar, close, connect } = setup(t, { timeZone: () => 'UTC' });
  take(calendar.create({ id: id(1), title: 'Daily', time: time('2026-10-20'), recurrenceRule: rule }));
  take(calendar.update({ id: id(1), expectedRevision: 1, target: target('2026-10-22'), changes: { time: time('2026-11-02'), title: 'Moved' } }));
  const image = { id: id(10), originalName: 'future.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'b'.repeat(64), createdAt: now };
  take(calendar.stage(id(1), 2, image, target('2026-10-21', 'future')));
  take(calendar.publish(id(1), 2, image.id, target('2026-10-21', 'future')));
  close(); const reopened = connect().calendar;
  assert.equal(take(reopened.get({ id: id(1), occurrence: target('2026-10-20').occurrence })).images.length, 0);
  for (const date of ['2026-10-21', '2026-10-23']) assert.deepEqual(take(reopened.get({ id: id(1), occurrence: { segmentId: 2, originalDate: date } })).images, [image]);
  const moved = take(reopened.get({ id: id(1), occurrence: target('2026-10-22').occurrence }));
  assert.deepEqual(moved.time, time('2026-11-02')); assert.equal(moved.title, 'Moved');
  assert.deepEqual(moved.recurrence?.occurrence, target('2026-10-22').occurrence); assert.deepEqual(moved.images, [image]);
});

test('future deletion of the first slot sends deleted in both SQLite and Mock', async t => {
  const { createMockWorkspaceClient } = await import('../src/mocks/workspace');
  const { calendar, events } = setup(t);
  const mock = createMockWorkspaceClient({ timeZone: () => 'UTC' }).calendarEvents;
  const mockEvents: unknown[] = []; mock.subscribe(event => mockEvents.push(event));
  const input = { id: id(1), title: 'Delete all future', time: time('2026-10-20'), recurrenceRule: rule };
  take(calendar.create(input)); take(await mock.create(input));
  const deletion = { id: id(1), expectedRevision: 1, target: target('2026-10-20', 'future') };
  take(calendar.delete(deletion)); take(await mock.delete(deletion));
  assert.equal(code(calendar.get({ id: id(1) })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(code(await mock.get({ id: id(1) })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.deepEqual(events.at(-1), mockEvents.at(-1));
  assert.equal((events.at(-1) as { reason: string }).reason, 'deleted');
});

for (const scenario of ['moved future seed', 'multi-year prefix'] as const) test(`cached workday changes cover ${scenario} in SQLite and Mock`, async t => {
  const { createMockWorkspaceClient } = await import('../src/mocks/workspace');
  const records = [2023, 2024, 2025, 2026, 2027, 2028].map(year => makeHolidayYear({ year,
    papers: ['https://www.gov.cn/zhengce/content/202610/content_1234567.htm'], days: [{ date: `${year}-01-01`, name: 'New year', isOffDay: true }] }, 'bundled', 'a'.repeat(64), now));
  const holidays: HolidayRepository = { readYears: years => ({ ok: true, value: records.filter(record => years.includes(record.status.year)) }),
    query: () => { throw new Error('unused'); }, replaceYear: () => { throw new Error('unused'); }, recordFailure: () => { throw new Error('unused'); } };
  const { calendar } = setup(t, { timeZone: () => 'UTC', holidays });
  const mock = createMockWorkspaceClient({ timeZone: () => 'UTC', holidays: { initialYears: records } }).calendarEvents;
  const clients = [mock, { create: async (input: unknown) => calendar.create(input), get: async (input: unknown) => calendar.get(input),
    update: async (input: unknown) => { const result = calendar.update(input); return result.ok ? { ok: true as const, value: { event: result.value } } : result; } }];
  for (const client of clients) {
    const isMoved = scenario === 'moved future seed';
    take(await client.create({ id: id(1), title: scenario, time: time(isMoved ? '2026-10-19' : '2023-01-02'),
      recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } } }));
    take(await client.update({ id: id(1), expectedRevision: 1, target: target('2026-10-20'),
      changes: isMoved ? { time: time('2028-01-04') } : { title: 'Explicit' } }));
    take(await client.update({ id: id(1), expectedRevision: 2, target: isMoved ? target('2026-10-20', 'future') : { scope: 'all' },
      changes: { recurrenceRule: { schedule: { unit: 'workday', interval: isMoved ? 1 : 2 }, end: isMoved ? { kind: 'count', count: 3 } : { kind: 'never' } } } }));
    const selected = take(await client.get({ id: id(1), occurrence: target('2026-10-20').occurrence }));
    assert.deepEqual(selected.recurrence?.coverage.missingYears, []);
    if (isMoved) assert.deepEqual(selected.time, time('2028-01-04')); else assert.equal(selected.title, 'Explicit');
  }
});

test('series hydration batches reads across one hundred roots and keeps scoped image views', t => {
  const { calendar, db } = setup(t, { timeZone: () => 'UTC' });
  for (let n = 1; n <= 100; n++) take(calendar.create({ id: id(n), title: `Series ${n}`, time: time('2026-10-20'), recurrenceRule: rule }));
  const image = { id: id(1000), originalName: 'one.png', byteLength: 12, mediaType: 'image/png' as const, sha256: 'a'.repeat(64), createdAt: now };
  take(calendar.stage(id(1), 1, image, target('2026-10-21'))); take(calendar.publish(id(1), 1, image.id, target('2026-10-21')));
  let reads = 0; const prepare = db.prepare.bind(db);
  t.mock.method(db, 'prepare', (sql: string) => { if (/^SELECT/i.test(sql.trim())) reads++; return prepare(sql); });
  const aggregates = take(calendar.series());
  assert.equal(aggregates.length, 100); assert.equal(aggregates[0]?.root.images.length, 0);
  assert.deepEqual(aggregates[0]?.images, [image]);
  assert.ok(reads <= 5, `hydrating a set of roots should use bounded reads, observed ${reads}`);
});
