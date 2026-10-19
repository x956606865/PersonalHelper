import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CalendarEventStore } from '../src/core/calendar-event-store';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent, ResourcePorts } from '../src/core/project-resource-ports';
import type { CalendarEventTime, CalendarImage } from '../src/contracts/calendar-events';
import type { Result } from '../src/contracts/result';
import { ATTACHMENT_MAX_BYTES } from '../src/contracts/task-notes';

const id = (n: number) => '71000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-10-19T03:00:00.000Z';
const allDay: CalendarEventTime = { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' };
const timed: CalendarEventTime = { kind: 'timed', startInstant: '2026-10-19T23:00:00.000Z',
  endInstant: '2026-10-20T01:00:00.000Z', timeZone: 'America/Los_Angeles' };
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>): string => { if (result.ok) assert.fail('Expected rejection'); return result.error.code; };
const candidate = (n: number): CalendarImage => ({ id: id(n), originalName: '资料.png', byteLength: 12,
  mediaType: 'image/png', sha256: 'a'.repeat(64), createdAt: now });
const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: 'STORAGE_UNAVAILABLE',
  writeOutcome: 'not_committed', message: 'Fixture transaction rolled back.' } });

function connect(databasePath: string) {
  const tasks = new TaskStore({ databasePath, now: () => now });
  const db = new Database(databasePath); db.pragma('foreign_keys = ON');
  const observer = new Database(databasePath, { readonly: true });
  const events: CoreChangeEvent[] = []; let timestamp = now, writeCount = 0;
  const ports: ResourcePorts = { db, now: () => timestamp,
    findProject: (projectId) => tasks.getProject({ id: projectId }),
    findTask: (taskId) => tasks.get({ id: taskId }),
    read: (work) => { try { return db.transaction(work)(); } catch { return unavailable(); } },
    transaction: (work) => {
      const pending: CoreChangeEvent[] = [];
      try {
        db.exec('BEGIN IMMEDIATE');
        const result = work(() => { writeCount++; }, pending);
        db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
        if (result.ok) for (const event of pending) {
          assert.equal(db.inTransaction, false);
          if (event.type === 'calendar-event.changed') {
            const row = observer.prepare('SELECT revision FROM calendar_events WHERE id = ?').get(event.eventId);
            assert.deepEqual(row, event.reason === 'deleted' ? undefined : { revision: event.revision });
          }
          events.push(event);
        }
        return result;
      } catch {
        if (db.inTransaction) db.exec('ROLLBACK');
        return unavailable();
      }
    },
  };
  return { tasks, db, events, calendar: new CalendarEventStore(ports), writes: () => writeCount,
    advance: () => { timestamp = '2026-10-20T03:00:00.000Z'; },
    close: () => { if (db.open) db.close(); if (observer.open) observer.close(); tasks.close(); } };
}
function setup(t: TestContext) {
  const root = path.resolve('.cache/recurrence-u2'); mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, 'fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite');
  const fixture = connect(databasePath); t.after(fixture.close);
  take(fixture.tasks.createProject({ id: id(1), name: '项目 A' }));
  take(fixture.tasks.createProject({ id: id(2), name: '项目 B' }));
  return { ...fixture, databasePath };
}

test('calendar CRUD persists Markdown, inclusive all-day ranges and actual instants across restart', (t) => {
  const { calendar, events, databasePath, close, advance } = setup(t);
  const markdown = '# 计划\n\n保留  空格、中文与[链接](https://example.com)\n';
  const created = take(calendar.create({ id: id(11), title: '  同名日程  ', time: allDay, markdown }));
  assert.deepEqual(created, { id: id(11), projectId: null, title: '同名日程', time: allDay,
    markdown, images: [], recurrence: null, revision: 1, createdAt: now, updatedAt: now });
  take(calendar.create({ id: id(12), title: created.title, time: allDay }));
  assert.deepEqual(events[0], { type: 'calendar-event.changed', eventId: id(11), projectId: null, revision: 1, reason: 'created' });
  assert.equal(code(calendar.create({ id: id(11), title: '重复 ID', time: timed })), 'CALENDAR_EVENT_ALREADY_EXISTS');
  advance();
  const changed = take(calendar.update({ id: id(11), expectedRevision: 1, changes: { time: timed, title: '跨午夜会议' } }));
  assert.deepEqual(changed.time, timed); assert.equal(changed.revision, 2); assert.equal(changed.markdown, markdown);
  assert.equal(changed.createdAt, now); assert.equal(changed.updatedAt, '2026-10-20T03:00:00.000Z');
  const ranged: CalendarEventTime = { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-22' };
  const final = take(calendar.update({ id: id(11), expectedRevision: 2, changes: { time: ranged } }));
  close(); const reopened = connect(databasePath); t.after(reopened.close);
  assert.deepEqual(take(reopened.calendar.get({ id: id(11) })), final);
  assert.deepEqual(take(reopened.calendar.delete({ id: id(11), expectedRevision: 3 })), { id: id(11), projectId: null });
  assert.equal(code(reopened.calendar.get({ id: id(11) })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.deepEqual(reopened.events.at(-1), { type: 'calendar-event.changed', eventId: id(11), projectId: null, revision: 4, reason: 'deleted' });
});

test('no-op writes preserve revision, timestamp and events but stale no-ops conflict', (t) => {
  const { calendar, events, advance, writes } = setup(t);
  const original = take(calendar.create({ id: id(11), title: '日程', time: timed }));
  advance(); const before = writes();
  assert.deepEqual(take(calendar.update({ id: id(11), expectedRevision: 1,
    changes: { title: ' 日程 ', markdown: '', projectId: null, time: { ...timed }, removeImageIds: [] } })), original);
  assert.equal(writes(), before); assert.equal(events.length, 1);
  const updated = take(calendar.update({ id: id(11), expectedRevision: 1, changes: { markdown: '新正文' } }));
  const stale = calendar.update({ id: id(11), expectedRevision: 1, changes: { markdown: updated.markdown } });
  assert.equal(code(stale), 'CALENDAR_EVENT_CONFLICT');
  if (!stale.ok && stale.error.code === 'CALENDAR_EVENT_CONFLICT') {
    assert.equal(stale.error.eventId, id(11)); assert.equal(stale.error.expectedRevision, 1);
    assert.equal(stale.error.currentRevision, 2); assert.equal(stale.error.writeOutcome, 'not_committed');
  }
  assert.equal(code(calendar.delete({ id: id(11), expectedRevision: 1 })), 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(take(calendar.get({ id: id(11) })), updated); assert.equal(events.length, 2);
});

test('project transfers change only the event and reject missing projects atomically', (t) => {
  const { tasks, calendar, events } = setup(t);
  const projects = [take(tasks.getProject({ id: id(1) })), take(tasks.getProject({ id: id(2) }))];
  take(calendar.create({ id: id(11), projectId: id(1), title: '项目日程', time: allDay }));
  const moved = take(calendar.update({ id: id(11), expectedRevision: 1, changes: { projectId: id(2) } }));
  assert.equal(moved.projectId, id(2)); assert.equal(moved.revision, 2);
  assert.deepEqual(events.at(-1), { type: 'calendar-event.changed', eventId: id(11), projectId: id(2), revision: 2, reason: 'updated' });
  assert.equal(code(calendar.update({ id: id(11), expectedRevision: 2, changes: { projectId: id(99), markdown: '不能保存' } })), 'PROJECT_NOT_FOUND');
  assert.deepEqual(take(calendar.get({ id: id(11) })), moved);
  const detached = take(calendar.update({ id: id(11), expectedRevision: 2, changes: { projectId: null } }));
  assert.equal(detached.projectId, null); assert.equal(detached.revision, 3);
  assert.deepEqual([take(tasks.getProject({ id: id(1) })), take(tasks.getProject({ id: id(2) }))], projects);
  assert.equal(code(calendar.create({ id: id(12), projectId: id(99), title: '不存在的项目', time: allDay })), 'PROJECT_NOT_FOUND');
  assert.equal(code(calendar.get({ id: id(12) })), 'CALENDAR_EVENT_NOT_FOUND');
});

test('archived project events can be created, read, edited and deleted while lists default to hiding them', (t) => {
  const { tasks, calendar } = setup(t);
  take(tasks.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  take(calendar.create({ id: id(11), projectId: id(1), title: '归档后创建', time: allDay }));
  take(calendar.create({ id: id(12), projectId: id(2), title: '活跃项目', time: allDay }));
  take(calendar.create({ id: id(13), title: '独立日程', time: allDay }));
  assert.deepEqual(take(calendar.list()).items.map((item) => item.id), [id(13), id(12)]);
  assert.deepEqual(take(calendar.list({ includeArchived: true })).items.map((item) => item.id), [id(13), id(12), id(11)]);
  assert.deepEqual(take(calendar.list({ project: { kind: 'unassigned' } })).items.map((item) => item.id), [id(13)]);
  assert.deepEqual(take(calendar.list({ project: { kind: 'project', projectId: id(1) } })).items, []);
  assert.deepEqual(take(calendar.list({ project: { kind: 'project', projectId: id(1) }, includeArchived: true })).items.map((item) => item.id), [id(11)]);
  assert.deepEqual(take(calendar.list({ project: { kind: 'project', projectId: id(2) } })).items.map((item) => item.id), [id(12)]);
  assert.equal(take(calendar.get({ id: id(11) })).title, '归档后创建');
  take(calendar.update({ id: id(11), expectedRevision: 1, changes: { markdown: '归档后修改' } }));
  take(calendar.delete({ id: id(11), expectedRevision: 2 }));
  assert.equal(take(tasks.getProject({ id: id(1) })).status, 'archived');
  assert.equal(take(tasks.getProject({ id: id(1) })).revision, 2);
});

test('list pages contain metadata only, order by updatedAt/id descending and bind cursor filters', (t) => {
  const { calendar, advance } = setup(t);
  for (let n = 11; n <= 14; n++) take(calendar.create({ id: id(n), title: '日程 ' + n, time: allDay, markdown: '正文 ' + n }));
  advance(); take(calendar.update({ id: id(11), expectedRevision: 1, changes: { markdown: '更新正文' } }));
  const first = take(calendar.list({ limit: 2 }));
  assert.deepEqual(first.items.map((item) => item.id), [id(11), id(14)]);
  assert.ok(first.items.every((item) => !('markdown' in item) && !('images' in item)));
  assert.deepEqual(first.nextCursor, { project: { kind: 'all' }, includeArchived: false, updatedAt: now, id: id(14) });
  const second = take(calendar.list({ limit: 2, cursor: first.nextCursor }));
  assert.deepEqual(second.items.map((item) => item.id), [id(13), id(12)]); assert.equal(second.nextCursor, null);
  assert.equal(code(calendar.list({ includeArchived: true, cursor: first.nextCursor })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.list({ project: { kind: 'unassigned' }, cursor: first.nextCursor })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.list({ project: { kind: 'project', projectId: id(99) } })), 'PROJECT_NOT_FOUND');
});

test('image staging is invisible, publication touches the event, and Markdown marker removal retains images', (t) => {
  const { calendar, events, databasePath, close, advance } = setup(t);
  take(calendar.create({ id: id(11), title: '图片日程', time: allDay }));
  take(calendar.create({ id: id(12), title: '其他日程', time: allDay }));
  const count = events.length;
  take(calendar.checkImport(id(11), 1, id(101))); take(calendar.stage(id(11), 1, candidate(101)));
  assert.equal(events.length, count); assert.deepEqual(take(calendar.get({ id: id(11) })).images, []);
  assert.equal(code(calendar.resolve({ eventId: id(11), imageId: id(101) })), 'CALENDAR_IMAGE_NOT_FOUND');
  assert.equal(code(calendar.stage(id(12), 1, candidate(101))), 'CALENDAR_IMAGE_ALREADY_EXISTS');
  advance(); const published = take(calendar.publish(id(11), 1, id(101)));
  assert.equal(published.revision, 2); assert.equal(published.updatedAt, '2026-10-20T03:00:00.000Z');
  assert.deepEqual(published.images, [candidate(101)]);
  assert.deepEqual(events.at(-1), { type: 'calendar-event.changed', eventId: id(11), projectId: null, revision: 2, reason: 'image' });
  assert.deepEqual(take(calendar.resolve({ eventId: id(11), imageId: id(101) })), candidate(101));
  assert.equal(code(calendar.resolve({ eventId: id(12), imageId: id(101) })), 'CALENDAR_IMAGE_NOT_FOUND');
  assert.equal(code(calendar.checkImport(id(12), 1, id(101))), 'CALENDAR_IMAGE_ALREADY_EXISTS');
  take(calendar.update({ id: id(11), expectedRevision: 2, changes: { markdown: `![资料](attachment:${id(101)})` } }));
  const unmarked = take(calendar.update({ id: id(11), expectedRevision: 3, changes: { markdown: '' } }));
  assert.deepEqual(unmarked.images, [candidate(101)]);
  close(); const reopened = connect(databasePath); t.after(reopened.close);
  assert.deepEqual(take(reopened.calendar.get({ id: id(11) })), unmarked);
});

test('explicit image removal and direct event deletion queue only owned assets and preserve other resources', (t) => {
  const { calendar, tasks, db, events } = setup(t);
  take(tasks.create({ id: id(21), title: '保留任务', projectId: id(1) }));
  take(tasks.notes.stage(id(21), 1, candidate(101))); take(tasks.notes.publish(id(21), 1, id(101)));
  const projectOwner = { kind: 'project' as const, id: id(1) };
  take(tasks.projectContent.stage(projectOwner, 1, candidate(102))); take(tasks.projectContent.publish(projectOwner, 1, id(102)));
  take(tasks.projectContent.createDocument({ id: id(31), projectId: id(1), title: '保留文档' }));
  const documentOwner = { kind: 'document' as const, id: id(31) };
  take(tasks.projectContent.stage(documentOwner, 1, candidate(103))); take(tasks.projectContent.publish(documentOwner, 1, id(103)));
  take(calendar.create({ id: id(11), projectId: id(1), title: '待删日程', time: allDay }));
  take(calendar.create({ id: id(12), title: '保留日程', time: allDay }));
  for (const imageId of [101, 102, 103]) assert.equal(code(calendar.checkImport(id(11), 1, id(imageId))), 'CALENDAR_IMAGE_ALREADY_EXISTS');
  take(calendar.stage(id(12), 1, candidate(106))); take(calendar.publish(id(12), 1, id(106)));
  take(calendar.stage(id(11), 1, candidate(104))); take(calendar.publish(id(11), 1, id(104)));
  take(calendar.stage(id(11), 2, candidate(105))); const attached = take(calendar.publish(id(11), 2, id(105)));
  assert.equal(code(calendar.update({ id: id(11), expectedRevision: 3,
    changes: { markdown: '不能保存', removeImageIds: [id(104), id(106)] } })), 'CALENDAR_IMAGE_NOT_FOUND');
  assert.deepEqual(take(calendar.get({ id: id(11) })), attached);
  const removed = take(calendar.update({ id: id(11), expectedRevision: 3, changes: { removeImageIds: [id(104)] } }));
  assert.deepEqual(removed.images.map((item) => item.id), [id(105)]); assert.equal(removed.revision, 4);
  assert.equal(code(calendar.resolve({ eventId: id(11), imageId: id(104) })), 'CALENDAR_IMAGE_NOT_FOUND');
  const projectBefore = take(tasks.getProject({ id: id(1) })), taskBefore = take(tasks.get({ id: id(21) }));
  take(calendar.delete({ id: id(11), expectedRevision: 4 }));
  assert.deepEqual(events.at(-1), { type: 'calendar-event.changed', eventId: id(11), projectId: id(1), revision: 5, reason: 'deleted' });
  assert.deepEqual(take(tasks.notes.cleanupCandidates()), [id(104), id(105)]);
  assert.deepEqual(take(tasks.getProject({ id: id(1) })), projectBefore); assert.deepEqual(take(tasks.get({ id: id(21) })), taskBefore);
  assert.deepEqual(take(tasks.projectContent.get(documentOwner)).attachments, [candidate(103)]);
  assert.deepEqual(take(calendar.get({ id: id(12) })).images, [candidate(106)]);
  assert.deepEqual(db.prepare('SELECT * FROM calendar_event_images WHERE event_id = ?').all(id(11)), []);
  for (const imageId of [101, 102, 103, 106]) assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(imageId)), { state: 'ready' });
});

test('publication rechecks CAS and rolls back failed writes without leaking images, revisions or events', (t) => {
  const { calendar, db, events } = setup(t);
  take(calendar.create({ id: id(11), title: '日程', time: allDay }));
  take(calendar.stage(id(11), 1, candidate(101)));
  const current = take(calendar.update({ id: id(11), expectedRevision: 1, changes: { markdown: '并发更新' } }));
  const count = events.length;
  assert.equal(code(calendar.publish(id(11), 1, id(101))), 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(101)), { state: 'staging' });
  db.exec("CREATE TRIGGER fail_calendar_revision BEFORE UPDATE OF revision ON calendar_events BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
  assert.equal(code(calendar.publish(id(11), 2, id(101))), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(101)), { state: 'staging' });
  assert.deepEqual(take(calendar.get({ id: id(11) })), current); assert.equal(events.length, count);
  db.exec('DROP TRIGGER fail_calendar_revision');
  const attached = take(calendar.publish(id(11), 2, id(101)));
  db.exec("CREATE TRIGGER fail_calendar_delete BEFORE DELETE ON calendar_events BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
  assert.equal(code(calendar.delete({ id: id(11), expectedRevision: 3 })), 'STORAGE_UNAVAILABLE');
  assert.deepEqual(take(calendar.get({ id: id(11) })), attached);
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(101)), { state: 'ready' });
  assert.equal(events.length, count + 1);
});

test('only supported image metadata up to 100 MiB and 50 published images is accepted', (t) => {
  const { calendar, db, events } = setup(t);
  take(calendar.create({ id: id(11), title: '日程', time: allDay }));
  assert.equal(code(calendar.stage(id(11), 1, { ...candidate(999), byteLength: ATTACHMENT_MAX_BYTES + 1 })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.stage(id(11), 1, { ...candidate(999), mediaType: 'application/octet-stream' } as never)), 'VALIDATION_ERROR');
  assert.deepEqual(db.prepare('SELECT count(*) AS count FROM assets').get(), { count: 0 }); assert.equal(events.length, 1);
  const types = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
  for (let n = 0; n < 50; n++) {
    const asset = { ...candidate(100 + n), mediaType: types[n % types.length]!, byteLength: ATTACHMENT_MAX_BYTES };
    take(calendar.stage(id(11), n + 1, asset));
    const published = take(calendar.publish(id(11), n + 1, asset.id));
    assert.equal(published.images.length, n + 1); assert.equal(published.revision, n + 2);
  }
  assert.equal(code(calendar.checkImport(id(11), 51, id(999))), 'CALENDAR_IMAGE_LIMIT');
  assert.equal(code(calendar.stage(id(11), 51, candidate(999))), 'CALENDAR_IMAGE_LIMIT');
});

test('strict entrypoints reject malformed input and identify missing events', (t) => {
  const { calendar } = setup(t);
  assert.equal(code(calendar.create({ id: id(11), title: '日程', time: { ...allDay, endDate: '2026-10-18' } })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.create({ id: id(11), title: '日程', time: { ...timed, endInstant: timed.kind === 'timed' ? timed.startInstant : '' } })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.create({ id: id(11), title: '日程', time: allDay, reminder: true })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.get({ id: id(11), extra: true })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.update({ id: id(11), expectedRevision: 1, changes: {} })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.delete({ id: id(11), expectedRevision: 0 })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.list({ limit: 0 })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.checkImport('bad', 1, id(101))), 'VALIDATION_ERROR');
  assert.equal(code(calendar.stage(id(11), 0, candidate(101))), 'VALIDATION_ERROR');
  assert.equal(code(calendar.publish(id(11), 1, 'bad')), 'VALIDATION_ERROR');
  assert.equal(code(calendar.resolve({ eventId: id(11), imageId: id(101), extra: true })), 'VALIDATION_ERROR');
  assert.equal(code(calendar.get({ id: id(99) })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(code(calendar.update({ id: id(99), expectedRevision: 1, changes: { title: '标题' } })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(code(calendar.delete({ id: id(99), expectedRevision: 1 })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(code(calendar.resolve({ eventId: id(99), imageId: id(101) })), 'CALENDAR_EVENT_NOT_FOUND');
});
