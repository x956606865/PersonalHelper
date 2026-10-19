import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { readFile, readdir, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CalendarEventImages } from '../src/core/calendar-event-images';
import { AttachmentCoordinator } from '../src/core/attachment-coordinator';
import { inspectSource } from '../src/core/attachment-files';
import Database from 'better-sqlite3';
import { CalendarEventStore } from '../src/core/calendar-event-store';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent, ResourcePorts } from '../src/core/project-resource-ports';
import type { CalendarEventStorePort } from '../src/core/calendar-event-ports';
import type { CalendarEvent, CalendarImage } from '../src/contracts/calendar-events';
import { success } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';
import { parseCalendarEventsCoreReply, parseCalendarEventsReply, validateCalendarEventsCoreInput,
  validateCalendarEventsInput } from '../src/contracts/calendar-events-wire';

const id = (n: number) => '65000000-0000-4000-8000-' + String(n).padStart(12, '0');
const eventId = id(1), imageId = id(2), now = '2026-10-19T05:00:00.000Z';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
const initial = (): CalendarEvent => ({ recurrence: null, id: eventId, title: '日历', projectId: null, revision: 1, markdown: '', images: [],
  time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' }, createdAt: now, updatedAt: now });

async function setup(t: TestContext) {
  const temporary = path.resolve('.cache/recurrence-u2'); mkdirSync(temporary, { recursive: true });
  const dir = mkdtempSync(path.join(temporary, 'images-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'assets'), source = path.join(dir, 'looks-like.png');
  let event = initial(), rejectPublish = false, publishedEvents = 0, stageCalls = 0;
  const assets = new Map<string, CalendarImage>();
  const pending = new Set<string>();
  const conflict = (): Result<never> => ({ ok: false, error: { code: 'CALENDAR_EVENT_CONFLICT', eventId,
    expectedRevision: 1, currentRevision: 2, writeOutcome: 'not_committed', message: '事件已改变。' } });
  const store: CalendarEventStorePort = {
    create: () => success(event), get: () => success(event), list: () => success({ items: [event], nextCursor: null }),
    update: () => { for (const asset of event.images) pending.add(asset.id); event = { ...event, revision: event.revision + 1, images: [] }; return success(event); },
    delete: () => { for (const asset of event.images) pending.add(asset.id); return success({ id: eventId, projectId: null }); },
    checkImport: () => success(event),
    stage: (_id, _revision, candidate) => { stageCalls++; assets.set(candidate.id, candidate); return success(candidate); },
    publish: (_id, _revision, assetId) => {
      if (rejectPublish) return conflict();
      event = { ...event, revision: event.revision + 1, images: [...event.images, assets.get(assetId)!] };
      publishedEvents++; return success(event);
    },
    resolve: (input) => {
      const lookup = input as { eventId: string; imageId: string };
      const asset = lookup.eventId === eventId ? event.images.find((item) => item.id === lookup.imageId) : undefined;
      return asset ? success(asset) : { ok: false, error: { code: 'CALENDAR_IMAGE_NOT_FOUND', eventId: lookup.eventId,
        imageId: lookup.imageId, writeOutcome: 'not_committed', message: '图片不存在。' } };
    },
  };
  const coordinator = new AttachmentCoordinator({
    cleanupCandidates: (recovery) => {
      if (recovery) for (const assetId of assets.keys()) if (!event.images.some((item) => item.id === assetId)) pending.add(assetId);
      return success([...pending]);
    },
    finishCleanup: (assetId) => { pending.delete(assetId); assets.delete(assetId); return success(true); },
  }, root, () => now);
  await coordinator.initialize();
  const images = new CalendarEventImages(store, coordinator);
  const importFile = (assetId = imageId) => images.importFile({ eventId, expectedRevision: event.revision, imageId: assetId,
    originalName: 'looks-like.png', sourcePath: source });
  return { dir, root, source, images, store, coordinator, importFile,
    rejectPublish: () => { rejectPublish = true; }, state: () => ({ event, assets, publishedEvents, stageCalls }) };
}

test('calendar images reject non-image copied bytes before any metadata stage, revision or event', async (t) => {
  const { source, images, root, importFile, state } = await setup(t);
  for (const content of ['ordinary text', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', '%PDF-1.7']) {
    await writeFile(source, content);
    const rejected = await importFile(); assert.equal(code(rejected), 'VALIDATION_ERROR');
    if (!rejected.ok && rejected.error.code === 'VALIDATION_ERROR') {
      assert.ok(rejected.error.issues.some((issue) => issue.field === 'mediaType' && /PNG.*JPEG.*GIF.*WebP/i.test(issue.message)));
    }
    assert.equal(state().stageCalls, 0); assert.equal(state().assets.size, 0); assert.equal(state().publishedEvents, 0);
    assert.equal(take(images.get({ id: eventId })).revision, 1);
    assert.deepEqual(await readdir(root), ['.staging']); assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  }
});

test('calendar image imports detect all four allowed formats from bytes and resolve only the exact event owner', async (t) => {
  const { source, importFile, images, root } = await setup(t);
  const formats = [[pixel, 'image/png'], [Buffer.from([255, 216, 255, 224]), 'image/jpeg'],
    [Buffer.from('GIF89a' + '\0'.repeat(7)), 'image/gif'], [Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image/webp']] as const;
  for (const [index, [bytes, type]] of formats.entries()) {
    const assetId = id(index + 10); await writeFile(source, bytes);
    const imported = take(await importFile(assetId)); assert.equal(imported.cleanupPending, false);
    assert.equal(imported.event.images.at(-1)!.mediaType, type); assert.equal(imported.event.revision, index + 2);
    const resolved = take(await images.resolveFile({ eventId, imageId: assetId }));
    assert.deepEqual(await readFile(resolved.path), bytes);
    assert.equal(code(await images.resolveFile({ eventId: id(99), imageId: assetId })), 'CALENDAR_IMAGE_NOT_FOUND');
  }
  assert.equal(take(images.list()).items.length, 1);
  const deleted = take(await images.delete({ id: eventId, expectedRevision: 5 }));
  assert.deepEqual(deleted, { id: eventId, projectId: null, cleanupPending: false });
  assert.deepEqual(await readdir(root), ['.staging']);
});

test('calendar images clean failed publication copies and removed images through the shared coordinator', async (t) => {
  const { source, root, images, importFile, state, rejectPublish } = await setup(t);
  await writeFile(source, pixel); take(await importFile());
  rejectPublish(); assert.equal(code(await importFile(id(3))), 'CALENDAR_EVENT_CONFLICT');
  assert.equal(state().assets.has(id(3)), false); assert.equal(state().publishedEvents, 1);
  assert.deepEqual((await readdir(root)).sort(), ['.staging', imageId].sort());
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  const updated = take(await images.update({ id: eventId, expectedRevision: 2, changes: { removeImageIds: [imageId] } }));
  assert.equal(updated.cleanupPending, false); assert.deepEqual(updated.event.images, []);
  assert.deepEqual(await readdir(root), ['.staging']);
});

test('oversized image candidates fail before stage and leave no copied asset', async (t) => {
  const { source, importFile, root, state } = await setup(t);
  await writeFile(source, pixel); await truncate(source, 100 * 1024 * 1024 + 1);
  assert.equal(code(await importFile()), 'FILE_TOO_LARGE'); assert.equal(state().stageCalls, 0);
  assert.deepEqual(await readdir(root), ['.staging']); assert.deepEqual(await readdir(path.join(root, '.staging')), []);
});

test('a source changed after choosing cannot publish a calendar image', async (t) => {
  const { source, root, images, state } = await setup(t);
  await writeFile(source, pixel); const fingerprint = await inspectSource(source); await writeFile(source, 'changed');
  assert.equal(code(await images.importFile({ eventId, imageId, expectedRevision: 1, originalName: 'image.png', sourcePath: source, fingerprint })), 'FILE_CHANGED');
  assert.equal(state().stageCalls, 0); assert.deepEqual(await readdir(root), ['.staging']);
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
});

test('SQLite calendar imports preserve independent revisions and durable images, then clean conflicts and direct deletion', async (t) => {
  const temporary = path.resolve('.cache/recurrence-u2'); mkdirSync(temporary, { recursive: true });
  const dir = mkdtempSync(path.join(temporary, 'sqlite-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite'), root = path.join(dir, 'assets'), source = path.join(dir, 'image.png');
  function connect() {
    const tasks = new TaskStore({ databasePath, now: () => now }), db = new Database(databasePath); db.pragma('foreign_keys = ON');
    const events: CoreChangeEvent[] = [];
    const ports: ResourcePorts = { db, now: () => now, findProject: (id) => tasks.getProject({ id }), findTask: (id) => tasks.get({ id }),
      read: (work) => db.transaction(work)(), transaction: (work) => {
        const pending: CoreChangeEvent[] = []; db.exec('BEGIN IMMEDIATE');
        try { const result = work(() => {}, pending); db.exec(result.ok ? 'COMMIT' : 'ROLLBACK'); if (result.ok) events.push(...pending); return result; }
        catch (error) { if (db.inTransaction) db.exec('ROLLBACK'); throw error; }
      } };
    const calendar = new CalendarEventStore(ports), coordinator = new AttachmentCoordinator(tasks.notes, root, () => now);
    const close = () => { if (db.open) db.close(); tasks.close(); }; t.after(close);
    return { tasks, db, calendar, coordinator, images: new CalendarEventImages(calendar, coordinator), close, events };
  }
  const first = connect(); await first.coordinator.initialize();
  take(first.tasks.createProject({ id: id(20), name: '归档项目' })); take(first.tasks.setProjectArchived({ id: id(20), expectedRevision: 1, archived: true }));
  const project = take(first.tasks.getProject({ id: id(20) })), task = take(first.tasks.create({ id: id(21), title: '独立任务' }));
  take(first.images.create({ id: eventId, projectId: id(20), title: '事件', time: initial().time }));
  await writeFile(source, 'not an image');
  const input = { eventId, imageId, expectedRevision: 1, originalName: 'image.png', sourcePath: source };
  assert.equal(code(await first.images.importFile(input)), 'VALIDATION_ERROR');
  assert.deepEqual(first.db.prepare('SELECT COUNT(*) AS count FROM assets').get(), { count: 0 });
  assert.equal(take(first.images.get({ id: eventId })).revision, 1); assert.equal(first.events.length, 1);
  await writeFile(source, pixel); const imported = take(await first.images.importFile(input)); assert.equal(imported.event.revision, 2);
  assert.deepEqual(take(first.tasks.getProject({ id: id(20) })), project); assert.deepEqual(take(first.tasks.get({ id: id(21) })), task);
  first.close(); rmSync(source);
  const reopened = connect(); await reopened.coordinator.initialize();
  const resolved = take(await reopened.images.resolveFile({ eventId, imageId })); assert.deepEqual(await readFile(resolved.path), pixel);
  assert.deepEqual(take(reopened.images.get({ id: eventId })), imported.event);
  await writeFile(source, pixel); const failedId = id(22), target = path.join(await fsPromises.realpath(root), failedId);
  const rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], to: Parameters<typeof rename>[1]) => {
    await rename(from, to); if (to === target) take(reopened.calendar.update({ id: eventId, expectedRevision: 2, changes: { markdown: '并发修改' } }));
  });
  assert.equal(code(await reopened.images.importFile({ ...input, imageId: failedId, expectedRevision: 2 })), 'CALENDAR_EVENT_CONFLICT');
  assert.equal(reopened.db.prepare('SELECT id FROM assets WHERE id = ?').get(failedId), undefined);
  assert.deepEqual((await readdir(root)).sort(), ['.staging', imageId].sort());
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.deepEqual(take(await reopened.images.delete({ id: eventId, expectedRevision: 3 })), { id: eventId, projectId: id(20), cleanupPending: false });
  assert.equal(code(reopened.images.get({ id: eventId })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.deepEqual(await readdir(root), ['.staging']); assert.equal(reopened.db.prepare('SELECT id FROM assets').get(), undefined);
});

test('calendar wire keeps chooser grants public, paths private, and restricts reply images to allowed media', () => {
  const input = { eventId, imageId, expectedRevision: 1, selectionId: id(99) };
  assert.equal(validateCalendarEventsInput('importImage', input).ok, true);
  assert.equal(code(validateCalendarEventsInput('importImage', { ...input, sourcePath: '/private/file' })), 'VALIDATION_ERROR');
  assert.equal(validateCalendarEventsCoreInput('calendarEvents.importFile', { eventId, imageId, expectedRevision: 1,
    originalName: 'image.png', sourcePath: '/private/file' }).ok, true);
  assert.equal(code(validateCalendarEventsCoreInput('calendarEvents.resolveFile', { taskId: eventId, attachmentId: imageId })), 'VALIDATION_ERROR');
  const removed = success({ id: eventId, projectId: null, cleanupPending: true });
  assert.deepEqual(parseCalendarEventsReply('delete', removed), removed);
  assert.deepEqual(parseCalendarEventsCoreReply('calendarEvents.delete', removed), removed);
  assert.equal(parseCalendarEventsCoreReply('calendarEvents.delete', success({ id: eventId, projectId: null })), undefined);
  assert.equal(parseCalendarEventsReply('getPreview', success({ url: 'reipanel-asset://image/test', mediaType: 'application/octet-stream' })), undefined);
  const attachment = { id: imageId, originalName: 'invalid.svg', byteLength: 1, sha256: 'a'.repeat(64), mediaType: 'application/octet-stream', createdAt: now };
  assert.equal(parseCalendarEventsCoreReply('calendarEvents.resolveFile', success({ path: '/private/file', attachment })), undefined);
  assert.equal(parseCalendarEventsReply('get', success({ ...initial(), images: [attachment] })), undefined);
});

test('scoped imports carry the target through checks, staging and publication', async (t) => {
  const { source, images, store } = await setup(t); await writeFile(source, pixel);
  const target = { scope: 'this' as const, occurrence: { segmentId: 1, originalDate: '2026-10-20' } };
  const received: unknown[] = [];
  const check = store.checkImport.bind(store), stage = store.stage.bind(store), publish = store.publish.bind(store);
  store.checkImport = (...args) => { received.push(args[3]); return check(...args); };
  store.stage = (...args) => { received.push(args[3]); return stage(...args); };
  store.publish = (...args) => { received.push(args[3]); return publish(...args); };
  take(await images.importFile({ eventId, imageId, expectedRevision: 1, originalName: 'image.png', sourcePath: source, target }));
  assert.deepEqual(received, [target, target, target]);
});

test('series changes during copied-image publication reject the target and clean every staged file', async (t) => {
  const base = path.resolve('.cache/recurrence-u2'); mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'series-images-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite'), root = path.join(dir, 'assets'), source = path.join(dir, 'image.png');
  const tasks = new TaskStore({ databasePath, now: () => now }), db = new Database(databasePath); db.pragma('foreign_keys = ON');
  t.after(() => { db.close(); tasks.close(); });
  const events: CoreChangeEvent[] = [];
  const ports: ResourcePorts = { db, now: () => now, findProject: (id) => tasks.getProject({ id }), findTask: (id) => tasks.get({ id }),
    read: (work) => db.transaction(work)(), transaction: (work) => {
      const pending: CoreChangeEvent[] = []; db.exec('BEGIN IMMEDIATE');
      try { const result = work(() => {}, pending); db.exec(result.ok ? 'COMMIT' : 'ROLLBACK'); if (result.ok) events.push(...pending); return result; }
      catch (error) { if (db.inTransaction) db.exec('ROLLBACK'); throw error; }
    } };
  const calendar = new CalendarEventStore(ports), coordinator = new AttachmentCoordinator(tasks.notes, root, () => now);
  const images = new CalendarEventImages(calendar, coordinator); await coordinator.initialize(); await writeFile(source, pixel);
  take(calendar.create({ id: eventId, title: 'Series', time: initial().time,
    recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } } }));
  const target = { scope: 'this' as const, occurrence: { segmentId: 1, originalDate: '2026-10-20' } };
  const copiedPath = path.join(await fsPromises.realpath(root), imageId), rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], to: Parameters<typeof rename>[1]) => {
    await rename(from, to);
    if (to === copiedPath) take(calendar.update({ id: eventId, expectedRevision: 1, target: { scope: 'all' }, changes: { title: 'Other window' } }));
  });
  assert.equal(code(await images.importFile({ eventId, imageId, expectedRevision: 1, originalName: 'image.png', sourcePath: source, target })), 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(await readdir(root), ['.staging']); assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.equal(db.prepare('SELECT id FROM assets').get(), undefined);
  assert.equal(db.prepare('SELECT asset_id FROM calendar_event_images').get(), undefined);
  assert.equal(take(calendar.get({ id: eventId, occurrence: target.occurrence })).title, 'Other window');
  assert.equal(events.length, 2); assert.equal(take(calendar.get({ id: eventId })).revision, 2);
});
