import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fsPromises, { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { TaskNotesHost } from '../src/main/task-notes-host';
import type { AttachmentHostPorts } from '../src/main/task-notes-host';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { success } from '../src/contracts/result';
import type { Result } from '../src/contracts/result';
import type { CalendarEvent, CalendarEventsClient } from '../src/contracts/calendar-events';

const id = (n: number) => '66000000-0000-4000-8000-' + String(n).padStart(12, '0');
const eventId = id(1), imageId = id(2), now = '2026-10-19T05:00:00.000Z';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
const lookup = { eventId, imageId };
async function setup(t: TestContext) {
  const temporary = path.resolve('.cache/recurrence-u4a'); mkdirSync(temporary, { recursive: true });
  const dir = mkdtempSync(path.join(temporary, 'host-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'assets'), filename = path.join(root, imageId, 'content'), source = path.join(dir, 'image.png');
  await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, pixel); await writeFile(source, pixel);
  const attachment = { id: imageId, originalName: 'image.png', byteLength: pixel.length, mediaType: 'image/png' as const,
    sha256: createHash('sha256').update(pixel).digest('hex'), createdAt: now };
  const event: CalendarEvent = { recurrence: null, id: eventId, projectId: null, title: '日历', revision: 2, createdAt: now, updatedAt: now,
    time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' }, markdown: '', images: [attachment] };
  const requests: { operation: string; input: unknown }[] = [], reveals: string[] = [], links: string[] = [];
  let clock = 0, selection: string[] | null = [source], exportPath: string | null = path.join(dir, 'export.png');
  const ports: AttachmentHostPorts = {
    request: async (operation, input) => {
      requests.push({ operation, input });
      if (operation === 'calendarEvents.resolveFile') {
        const request = input as typeof lookup;
        return request.eventId === eventId && request.imageId === imageId ? success({ path: filename, attachment })
          : { ok: false, error: { code: 'CALENDAR_IMAGE_NOT_FOUND', ...request, writeOutcome: 'not_committed', message: '图片不存在。' } };
      }
      if (operation === 'calendarEvents.importFile' || operation === 'calendarEvents.update') return success({ event, cleanupPending: false });
      if (operation === 'calendarEvents.delete') return success({ id: eventId, projectId: null, cleanupPending: false });
      if (operation === 'calendarEvents.list') { const { images: _images, markdown: _markdown, ...summary } = event; return success({ items: [summary], nextCursor: null }); }
      return success(event);
    },
    chooseFiles: async () => selection, chooseExport: async () => exportPath,
    reveal: (value) => { reveals.push(value); }, openLink: async (value) => { links.push(value); }, isWindowAlive: () => true,
  };
  const host = new TaskNotesHost(ports, root, () => clock); t.after(() => host.close());
  const client = (windowId = 1) => createCalendarEventsClient({ invoke: (operation, input) => host.requestCalendarEvents(windowId, operation, input), onChanged: () => () => {} });
  return { dir, root, filename, source, host, client, ports, requests, reveals, links, destination: exportPath,
    expire: () => { clock += 31 * 60 * 1000; }, setSelection: (value: string[] | null) => { selection = value; },
    setExport: (value: string | null) => { exportPath = value; } };
}
async function pick(client: CalendarEventsClient) {
  const picked = take(await client.chooseImages());
  return { eventId, imageId, expectedRevision: 1, selectionId: picked.files[0]!.selectionId };
}

test('calendar chooser grants hide paths, share attachment capabilities, bind windows, expire and release', async (t) => {
  const { host, client, dir, requests, expire, setSelection } = await setup(t);
  const picked = take(await host.request(1, 'chooseFiles', {})); assert.ok('files' in picked);
  assert.equal(JSON.stringify(picked).includes(dir), false);
  const input = { eventId, imageId, expectedRevision: 1, selectionId: picked.files[0]!.selectionId };
  assert.equal(code(await client(2).importImage(input)), 'SELECTION_EXPIRED');
  assert.equal(code(await host.requestCalendarEvents(1, 'importImage', { ...input, sourcePath: '/etc/passwd' })), 'VALIDATION_ERROR');
  take(await client().importImage(input));
  const imported = requests.find((entry) => entry.operation === 'calendarEvents.importFile');
  assert.ok(imported); assert.deepEqual(Object.keys(imported.input as object).sort(), ['eventId', 'expectedRevision', 'fingerprint', 'imageId', 'originalName', 'sourcePath']);
  assert.equal(code(await client().importImage(input)), 'SELECTION_EXPIRED');
  const expired = await pick(client()); expire(); assert.equal(code(await client().importImage(expired)), 'SELECTION_EXPIRED');
  const released = await pick(client()); host.releaseWindow(1); assert.equal(code(await client().importImage(released)), 'SELECTION_EXPIRED');
  setSelection(null); assert.deepEqual(take(await client().chooseImages()), { canceled: true, files: [] });
  setSelection(Array.from({ length: 51 }, () => '/unused')); assert.equal(code(await client().chooseImages()), 'FILE_OPERATION_FAILED');
});

test('calendar previews use exact event ownership, private token URLs and release pending responses', async (t) => {
  const { host, client, dir, ports } = await setup(t);
  const preview = take(await client().getPreview(lookup));
  assert.equal(preview.url.includes(dir), false); assert.equal(new URL(preview.url).pathname, `/calendar-event/${eventId}/${imageId}`);
  const response = await host.imageResponse(new Request(preview.url)); assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff'); assert.deepEqual(Buffer.from(await response.arrayBuffer()), pixel);
  assert.equal((await host.imageResponse(new Request(preview.url.replace(eventId, id(9))))).status, 404);
  assert.equal((await host.imageResponse(new Request(preview.url.replace(/token=.*/, 'token=guessed')))).status, 403);
  assert.equal((await host.imageResponse(new Request(preview.url, { method: 'POST' }))).status, 403);
  const otherWindow = take(await client(2).getPreview(lookup)); host.releaseWindow(1);
  assert.equal((await host.imageResponse(new Request(preview.url))).status, 403);
  let signal!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => { signal = resolve; }), proceed = new Promise<void>((resolve) => { release = resolve; });
  const request = ports.request;
  t.mock.method(ports, 'request', async (operation: Parameters<typeof request>[0], input: unknown) => { signal(); await proceed; return request(operation, input); });
  const pending = host.imageResponse(new Request(otherWindow.url)); await reached; host.releaseWindow(2); release();
  assert.equal((await pending).status, 403);
});

test('calendar image export and reveal use internal copies and restricted links', async (t) => {
  const { client, destination, filename, reveals, links, setExport } = await setup(t);
  assert.deepEqual(take(await client().exportImage(lookup)), { canceled: false }); assert.deepEqual(await readFile(destination), pixel);
  take(await client().revealImage(lookup)); assert.deepEqual(reveals, [filename]);
  setExport(filename); assert.equal(code(await client().exportImage(lookup)), 'FILE_OPERATION_FAILED');
  setExport(null); assert.deepEqual(take(await client().exportImage(lookup)), { canceled: true });
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi']) assert.equal(code(await client().openLink({ url })), 'VALIDATION_ERROR');
  take(await client().openLink({ url: 'https://example.com' })); assert.deepEqual(links, ['https://example.com']);
  await writeFile(filename, Buffer.alloc(pixel.length)); setExport(destination);
  assert.equal(code(await client().exportImage(lookup)), 'FILE_CHANGED'); assert.deepEqual(await readFile(destination), pixel);
});

test('calendar host close waits for an export already publishing and rejects new work', async (t) => {
  const { client, host, destination, dir } = await setup(t);
  let signal!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => { signal = resolve; }), proceed = new Promise<void>((resolve) => { release = resolve; });
  const rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], to: Parameters<typeof rename>[1]) => {
    if (to === destination) { signal(); await proceed; } return rename(from, to);
  });
  const exporting = client().exportImage(lookup); await reached;
  try {
    let closed = false; const closing = host.close().then(() => { closed = true; });
    await new Promise<void>((resolve) => setImmediate(resolve)); assert.equal(closed, false);
    assert.equal(code(await client().get({ id: eventId })), 'CORE_UNAVAILABLE'); release();
    assert.deepEqual(take(await exporting), { canceled: false }); await closing;
    assert.deepEqual(await readFile(destination), pixel); assert.equal((await readdir(dir)).some((name) => name.startsWith('.reipanel-export-')), false);
  } finally { release(); await exporting; }
});

test('calendar host close during export chooser cancels later publication', async (t) => {
  const { host, client, ports, destination } = await setup(t);
  let signal!: () => void, release!: (value: string) => void;
  const reached = new Promise<void>((resolve) => { signal = resolve; }), choice = new Promise<string>((resolve) => { release = resolve; });
  t.mock.method(ports, 'chooseExport', () => { signal(); return choice; });
  const exporting = client().exportImage(lookup); await reached; await host.close(); release(destination);
  assert.deepEqual(take(await exporting), { canceled: true }); await assert.rejects(readFile(destination), { code: 'ENOENT' });
});

test('calendar malformed and interrupted replies preserve unknown writes, unavailable reads and consume uncertain grants', async (t) => {
  const { host, client, ports } = await setup(t);
  for (const interrupted of [false, true]) {
    ports.request = async () => { if (interrupted) throw new Error('transport interrupted'); return success({}); };
    const calendar = client(), input = await pick(calendar);
    assert.equal(code(await calendar.get({ id: eventId })), 'CORE_UNAVAILABLE');
    assert.equal(code(await calendar.list()), 'CORE_UNAVAILABLE');
    assert.equal(code(await calendar.create({ id: eventId, title: '日历', time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' } })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await calendar.update({ id: eventId, expectedRevision: 1, changes: { title: '修改' } })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await calendar.delete({ id: eventId, expectedRevision: 1 })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await calendar.importImage(input)), 'OUTCOME_UNKNOWN');
    assert.equal(code(await calendar.importImage(input)), 'SELECTION_EXPIRED');
    assert.equal(code(await host.requestCalendarEvents(1, 'getPreview', lookup)), 'CORE_UNAVAILABLE');
    const direct = createCalendarEventsClient({ invoke: async () => ports.request('calendarEvents.get', {}), onChanged: () => () => {} });
    assert.equal(code(await direct.exportImage(lookup)), 'OUTCOME_UNKNOWN'); assert.equal(code(await direct.get({ id: eventId })), 'CORE_UNAVAILABLE');
  }
});

test('calendar client validates change events and returns the transport unsubscribe function', () => {
  let notify!: (event: unknown) => void, unsubscribed = false;
  const client = createCalendarEventsClient({ invoke: async () => undefined, onChanged: (listener) => { notify = listener; return () => { unsubscribed = true; }; } });
  const seen: unknown[] = [], unsubscribe = client.subscribe((event) => { seen.push(event); });
  notify({ type: 'calendar-event.changed', eventId, projectId: null, revision: 2, reason: 'image' });
  notify({ type: 'calendar-event.changed', eventId, revision: 2, reason: 'image' });
  notify({ type: 'task.changed', taskId: eventId, revision: 2, reason: 'notes' });
  assert.equal(seen.length, 1); unsubscribe(); assert.equal(unsubscribed, true);
});

for (const scope of ['all', 'this', 'future'] as const) test(`calendar image import forwards ${scope} target through file selection`, async (t) => {
  const { client, requests } = await setup(t);
  const calendar = client(), selected = await pick(calendar);
  const target = scope === 'all' ? { scope } : { scope, occurrence: { segmentId: 3, originalDate: '2026-10-20' } };
  take(await calendar.importImage({ ...selected, target }));
  const imported = requests.find((request) => request.operation === 'calendarEvents.importFile');
  assert.ok(imported); assert.deepEqual((imported.input as { target: unknown }).target, target);
  assert.notEqual((imported.input as { target: unknown }).target, target);
});

test('calendar host independently rejects schema-valid occurrence writes and mismatched root reads', async (t) => {
  const { host, client, ports } = await setup(t);
  const event = take(await client().get({ id: eventId }));
  const occurrence = { segmentId: 1, originalDate: '2026-10-20' };
  const instance = { ...event, recurrence: { rule: null, occurrence, detached: true,
    coverage: { missingYears: [], dateRangeExceeded: false } } };
  ports.request = async () => success(instance);
  assert.equal(code(await host.requestCalendarEvents(1, 'get', { id: eventId })), 'CORE_UNAVAILABLE');
  ports.request = async () => success({ event: instance, cleanupPending: false });
  assert.equal(code(await host.requestCalendarEvents(1, 'update', { id: eventId, expectedRevision: 1,
    target: { scope: 'this', occurrence }, changes: { title: '修改' } })), 'OUTCOME_UNKNOWN');
  const selected = await pick(client());
  assert.equal(code(await host.requestCalendarEvents(1, 'importImage', { ...selected, target: { scope: 'this', occurrence } })), 'OUTCOME_UNKNOWN');
  assert.equal(code(await client().importImage(selected)), 'SELECTION_EXPIRED');
});
