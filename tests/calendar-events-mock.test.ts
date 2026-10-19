import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { MockWorkspaceOptions } from '../src/mocks/workspace';
import type { CalendarEvent, CalendarEventChangedEvent } from '../src/contracts/calendar-events';
import type { Result } from '../src/contracts/result';
import { sampleNoteFiles } from '../src/mocks/task-notes-fixtures';
import { ATTACHMENT_MAX_BYTES } from '../src/contracts/task-notes';
import { sampleCalendarEventsWorkspace } from '../src/mocks/calendar-event-fixtures';

const id = (n: number) => `57000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const timestamp = '2026-10-19T05:00:00.000Z';
const allDay = { kind: 'all-day' as const, startDate: '2026-10-19', endDate: '2026-10-20' };
const timed = { kind: 'timed' as const, startInstant: '2026-10-19T15:00:00.000Z', endInstant: '2026-10-19T17:00:00.000Z', timeZone: 'Asia/Taipei' };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
const project = (n: number, archived = false) => ({ id: id(n), name: `项目 ${n}`, category: 'software' as const,
  ...(archived ? { status: 'archived' as const, archivedAt: timestamp } : { status: 'active' as const, archivedAt: null }),
  revision: 1, createdAt: timestamp, updatedAt: timestamp });
const event = (n: number, fields: Partial<CalendarEvent> = {}): CalendarEvent => ({ id: id(n), projectId: null,
  title: `日程 ${n}`, recurrence: null, time: allDay, markdown: '', images: [], revision: 1, createdAt: timestamp, updatedAt: timestamp, ...fields });
const image = (n: number) => ({ id: id(n), originalName: '图片.png', byteLength: sampleNoteFiles()[0]!.bytes.length,
  mediaType: 'image/png' as const, sha256: '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5', createdAt: timestamp });

test('shared calendar CRUD keeps independent revisions and emits only committed changes', async () => {
  const workspace = createMockWorkspaceClient({ initialProjects: [project(1), project(2, true)], now: () => timestamp });
  assert.ok(workspace.calendarEvents, 'shared workspace must expose calendarEvents');
  const calendar = workspace.calendarEvents;
  const events: CalendarEventChangedEvent[] = [];
  const unsubscribe = calendar.subscribe((value) => events.push(value));
  let current = take(await calendar.create({ id: id(10), title: ' 全天 ', time: allDay }));
  assert.equal(current.title, '全天'); assert.equal(current.projectId, null); assert.equal(current.revision, 1);
  assert.equal(code(await calendar.create({ id: current.id, title: '重复', time: allDay })), 'CALENDAR_EVENT_ALREADY_EXISTS');
  current = take(await calendar.update({ id: current.id, expectedRevision: 1, changes: { projectId: id(1), time: timed, markdown: '# 正文' } })).event;
  assert.equal(current.revision, 2); assert.deepEqual(current.time, timed);
  assert.equal(take(await workspace.projects.get({ id: id(1) })).revision, 1);
  assert.equal(code(await calendar.update({ id: current.id, expectedRevision: 1, changes: { markdown: current.markdown } })), 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(take(await calendar.update({ id: current.id, expectedRevision: 2, changes: { markdown: current.markdown, time: timed } })).event, current);
  assert.equal(code(await calendar.update({ id: current.id, expectedRevision: 2, changes: { projectId: id(999) } })), 'PROJECT_NOT_FOUND');
  current = take(await calendar.update({ id: current.id, expectedRevision: 2, changes: { projectId: id(2), time: allDay } })).event;
  assert.equal(take(await workspace.projects.get({ id: id(2) })).revision, 1);
  assert.equal(code(await calendar.delete({ id: current.id, expectedRevision: 2 })), 'CALENDAR_EVENT_CONFLICT');
  assert.deepEqual(take(await calendar.delete({ id: current.id, expectedRevision: 3 })), { id: current.id, projectId: id(2), cleanupPending: false });
  assert.equal(code(await calendar.get({ id: current.id })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(code(await calendar.delete({ id: current.id, expectedRevision: 4 })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.deepEqual(events.map(({ reason, revision }) => ({ reason, revision })), [
    { reason: 'created', revision: 1 }, { reason: 'updated', revision: 2 }, { reason: 'updated', revision: 3 }, { reason: 'deleted', revision: 4 },
  ]);
  unsubscribe();
  take(await calendar.create({ id: id(11), projectId: id(2), title: '归档项目仍可创建', time: allDay }));
  assert.equal(events.length, 4);
});

test('calendar summary pages sort updatedAt/id descending and bind filters, including archive defaults', async () => {
  const calendar = createMockWorkspaceClient({ initialProjects: [project(1), project(2, true)], initialCalendarEvents: [
    event(10), event(11, { projectId: id(1), markdown: '正文不在摘要', images: [image(30)] }),
    event(12, { projectId: id(2) }), event(13, { updatedAt: '2026-10-19T06:00:00.000Z' }),
  ] }).calendarEvents;
  const first = take(await calendar.list({ limit: 1 }));
  assert.deepEqual(first.items.map((item) => item.id), [id(13)]);
  assert.ok(first.nextCursor);
  const second = take(await calendar.list({ limit: 1, cursor: first.nextCursor }));
  assert.deepEqual(second.items.map((item) => item.id), [id(11)]);
  assert.equal('markdown' in second.items[0]!, false); assert.equal('images' in second.items[0]!, false);
  const third = take(await calendar.list({ limit: 1, cursor: second.nextCursor }));
  assert.deepEqual(third.items.map((item) => item.id), [id(10)]); assert.equal(third.nextCursor, null);
  assert.equal(code(await calendar.list({ project: { kind: 'unassigned' }, cursor: first.nextCursor })), 'VALIDATION_ERROR');
  assert.equal(code(await calendar.list({ includeArchived: true, cursor: first.nextCursor })), 'VALIDATION_ERROR');
  assert.deepEqual(take(await calendar.list({ project: { kind: 'unassigned' } })).items.map((item) => item.id), [id(13), id(10)]);
  assert.deepEqual(take(await calendar.list({ project: { kind: 'project', projectId: id(2) } })).items, []);
  assert.deepEqual(take(await calendar.list({ project: { kind: 'project', projectId: id(2) }, includeArchived: true })).items.map((item) => item.id), [id(12)]);
  assert.deepEqual(take(await calendar.list({ includeArchived: true })).items.map((item) => item.id), [id(13), id(12), id(11), id(10)]);
  assert.equal(code(await calendar.list({ project: { kind: 'project', projectId: id(999) } })), 'PROJECT_NOT_FOUND');
});

test('calendar image imports sniff retained bytes, enforce ownership, and retain files when only markers disappear', async () => {
  const source = sampleNoteFiles()[0]!;
  const originalBytes = new Uint8Array(source.bytes);
  const workspace = createMockWorkspaceClient({ initialCalendarEvents: [event(10), event(11)],
    attachmentFiles: [{ ...source, originalName: 'disguised.txt' }], now: () => timestamp });
  source.bytes.fill(0);
  const calendar = workspace.calendarEvents;
  const selected = take(await calendar.chooseImages()).files[0]!;
  let current = take(await calendar.importImage({ eventId: id(10), imageId: id(30), expectedRevision: 1, selectionId: selected.selectionId })).event;
  assert.equal(current.images[0]!.mediaType, 'image/png'); assert.equal(current.images[0]!.originalName, 'disguised.txt');
  assert.equal(current.images[0]!.sha256, image(30).sha256);
  const lookup = { eventId: id(10), imageId: id(30) };
  const preview = take(await calendar.getPreview(lookup));
  assert.deepEqual(Uint8Array.from(atob(preview.url.split(',')[1]!), (char) => char.charCodeAt(0)), originalBytes);
  assert.deepEqual(take(await calendar.revealImage(lookup)), { done: true });
  assert.deepEqual(take(await calendar.exportImage(lookup)), { canceled: false });
  assert.equal(code(await calendar.getPreview({ ...lookup, eventId: id(11) })), 'CALENDAR_IMAGE_NOT_FOUND');
  current = take(await calendar.update({ id: id(10), expectedRevision: current.revision, changes: { markdown: `![图片](attachment:${id(30)})` } })).event;
  current = take(await calendar.update({ id: id(10), expectedRevision: current.revision, changes: { markdown: '' } })).event;
  assert.equal(current.images.length, 1); assert.deepEqual(take(await calendar.getPreview(lookup)), preview);
  assert.equal(code(await calendar.update({ id: id(10), expectedRevision: current.revision,
    changes: { markdown: '不得写入', removeImageIds: [id(30), id(31)] } })), 'CALENDAR_IMAGE_NOT_FOUND');
  assert.deepEqual(take(await calendar.get({ id: id(10) })), current);
  current = take(await calendar.update({ id: id(10), expectedRevision: current.revision, changes: { removeImageIds: [id(30)] } })).event;
  assert.deepEqual(current.images, []); assert.equal(code(await calendar.getPreview(lookup)), 'CALENDAR_IMAGE_NOT_FOUND');
  assert.equal(code(await calendar.importImage({ eventId: id(11), expectedRevision: 1, imageId: id(31), selectionId: selected.selectionId })), 'SELECTION_EXPIRED');
  assert.equal(code(await calendar.openLink({ url: 'javascript:alert(1)' })), 'VALIDATION_ERROR');
  assert.deepEqual(take(await calendar.openLink({ url: 'https://example.com' })), { done: true });
});

test('all four asset owners reject global image ID collisions without changing the original copy', async () => {
  for (const firstOwner of ['task', 'project', 'document', 'calendar'] as const) {
    const workspace = createMockWorkspaceClient({ attachmentFiles: [sampleNoteFiles()[0]!], now: () => timestamp });
    take(await workspace.projects.create({ id: id(1), name: '项目', category: 'software' }));
    take(await workspace.tasks.create({ id: id(2), title: '任务' }));
    take(await workspace.projectContent.createDocument({ id: id(3), projectId: id(1), title: '文档' }));
    take(await workspace.calendarEvents.create({ id: id(4), title: '日程', time: allDay }));
    const selected = async () => take(await workspace.calendarEvents.chooseImages()).files[0]!.selectionId;
    const importInto = async (owner: typeof firstOwner, expectedRevision: number) => {
      const selectionId = await selected();
      if (owner === 'task') return workspace.taskNotes.importAttachment({ taskId: id(2), attachmentId: id(30), expectedRevision, selectionId });
      if (owner === 'calendar') return workspace.calendarEvents.importImage({ eventId: id(4), imageId: id(30), expectedRevision, selectionId });
      return workspace.projectContent.importAttachment({ owner: { kind: owner, id: id(owner === 'project' ? 1 : 3) },
        attachmentId: id(30), expectedRevision, selectionId });
    };
    assert.ok((await importInto(firstOwner, 1)).ok);
    for (const owner of ['task', 'project', 'document', 'calendar'] as const) {
      const result = await importInto(owner, owner === firstOwner ? 2 : 1);
      assert.equal(code(result), owner === 'task' ? 'ATTACHMENT_ALREADY_EXISTS'
        : owner === 'calendar' ? 'CALENDAR_IMAGE_ALREADY_EXISTS' : 'CONTENT_ATTACHMENT_ALREADY_EXISTS');
    }
    const asset = firstOwner === 'task' ? take(await workspace.taskNotes.get({ taskId: id(2) })).attachments[0]
      : firstOwner === 'calendar' ? take(await workspace.calendarEvents.get({ id: id(4) })).images[0]
      : firstOwner === 'project' ? take(await workspace.projectContent.getNote({ projectId: id(1) })).attachments[0]
      : take(await workspace.projectContent.getDocument({ id: id(3) })).attachments[0];
    assert.equal(asset!.sha256, image(30).sha256);
  }
});

test('deleting an event cleans its images while other owner copies remain accessible', async () => {
  const workspace = createMockWorkspaceClient({ attachmentFiles: [sampleNoteFiles()[0]!], cleanupPending: true, now: () => timestamp });
  take(await workspace.projects.create({ id: id(1), name: '项目', category: 'software' }));
  take(await workspace.tasks.create({ id: id(2), title: '任务' }));
  take(await workspace.projectContent.createDocument({ id: id(3), projectId: id(1), title: '文档' }));
  take(await workspace.calendarEvents.create({ id: id(4), title: '日程', time: allDay }));
  const selected = async () => take(await workspace.calendarEvents.chooseImages()).files[0]!.selectionId;
  take(await workspace.taskNotes.importAttachment({ taskId: id(2), attachmentId: id(30), expectedRevision: 1, selectionId: await selected() }));
  take(await workspace.projectContent.importAttachment({ owner: { kind: 'project', id: id(1) }, attachmentId: id(31), expectedRevision: 1, selectionId: await selected() }));
  take(await workspace.projectContent.importAttachment({ owner: { kind: 'document', id: id(3) }, attachmentId: id(32), expectedRevision: 1, selectionId: await selected() }));
  take(await workspace.calendarEvents.importImage({ eventId: id(4), imageId: id(33), expectedRevision: 1, selectionId: await selected() }));
  assert.equal(take(await workspace.calendarEvents.delete({ id: id(4), expectedRevision: 2 })).cleanupPending, true);
  assert.equal(code(await workspace.calendarEvents.getPreview({ eventId: id(4), imageId: id(33) })), 'CALENDAR_EVENT_NOT_FOUND');
  assert.equal(take(await workspace.taskNotes.getPreview({ taskId: id(2), attachmentId: id(30) })).mediaType, 'image/png');
  for (const [kind, ownerId, attachmentId] of [['project', id(1), id(31)], ['document', id(3), id(32)]] as const)
    assert.equal(take(await workspace.projectContent.getPreview({ owner: { kind, id: ownerId }, attachmentId })).mediaType, 'image/png');
  assert.equal(take(await workspace.projects.get({ id: id(1) })).revision, 2);
  // Removed image IDs can be reused because their ownership and bytes were released.
  take(await workspace.calendarEvents.create({ id: id(5), title: '新的日程', time: allDay }));
  take(await workspace.calendarEvents.importImage({ eventId: id(5), imageId: id(33), expectedRevision: 1, selectionId: await selected() }));
  assert.equal(take(await workspace.calendarEvents.update({ id: id(5), expectedRevision: 2, changes: { removeImageIds: [id(33)] } })).cleanupPending, true);
});

test('only four sniffed image types import; unsupported input does not consume the selection', async () => {
  const files = [sampleNoteFiles()[0]!, { originalName: 'jpeg.txt', bytes: new Uint8Array([255, 216, 255]) },
    { originalName: 'gif.txt', bytes: new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x00\x00\x00') },
    { originalName: 'webp.txt', bytes: new TextEncoder().encode('RIFFxxxxWEBPVP8 ') },
    { originalName: 'unsafe.png', bytes: new TextEncoder().encode('<svg onload="alert(1)"></svg>') }];
  const workspace = createMockWorkspaceClient({ initialCalendarEvents: [event(10)], attachmentFiles: files, now: () => timestamp });
  const selected = take(await workspace.calendarEvents.chooseImages()).files;
  for (let index = 0; index < 4; index++) {
    const result = take(await workspace.calendarEvents.importImage({ eventId: id(10), imageId: id(30 + index),
      expectedRevision: index + 1, selectionId: selected[index]!.selectionId }));
    assert.equal(result.event.images.at(-1)!.mediaType, ['image/png', 'image/jpeg', 'image/gif', 'image/webp'][index]);
  }
  const rejected = { eventId: id(10), imageId: id(34), expectedRevision: 5, selectionId: selected[4]!.selectionId };
  assert.equal(code(await workspace.calendarEvents.importImage(rejected)), 'VALIDATION_ERROR');
  assert.equal(code(await workspace.calendarEvents.importImage(rejected)), 'VALIDATION_ERROR');
  assert.equal(take(await workspace.calendarEvents.get({ id: id(10) })).revision, 5);
  const task = take(await workspace.tasks.create({ id: id(20), title: '可接收一般附件' }));
  const imported = take(await workspace.taskNotes.importAttachment({ taskId: task.id, attachmentId: id(34),
    expectedRevision: task.revision, selectionId: selected[4]!.selectionId }));
  assert.equal(imported.note.attachments[0]!.mediaType, 'application/octet-stream');
});

test('calendar size and image-count limits apply to memory chooser and each event', async () => {
  const calendar = createMockWorkspaceClient({ initialCalendarEvents: [event(10, { images: Array.from({ length: 50 }, (_, i) => image(i + 100)) })],
    attachmentFiles: [sampleNoteFiles()[0]!] }).calendarEvents;
  const selectionId = take(await calendar.chooseImages()).files[0]!.selectionId;
  assert.equal(code(await calendar.importImage({ eventId: id(10), imageId: id(30), expectedRevision: 1, selectionId })), 'CALENDAR_IMAGE_LIMIT');
  const fiftyOne = createMockWorkspaceClient({ attachmentFiles: Array.from({ length: 51 }, () => sampleNoteFiles()[0]!) }).calendarEvents;
  assert.equal(code(await fiftyOne.chooseImages()), 'FILE_OPERATION_FAILED');
  const tooLarge = createMockWorkspaceClient({ attachmentFiles: [{ originalName: 'large.png', bytes: new Uint8Array(ATTACHMENT_MAX_BYTES + 1) }] }).calendarEvents;
  assert.equal(code(await tooLarge.chooseImages()), 'FILE_TOO_LARGE');
  assert.deepEqual(take(await createMockWorkspaceClient().calendarEvents.chooseImages()), { canceled: true, files: [] });
});

test('failures and stale imports preserve event state, bytes, selections and notifications', async () => {
  let failClock = false;
  const options: MockWorkspaceOptions = { initialCalendarEvents: [event(10, { images: [image(30)] })],
    initialAttachmentBytes: { [id(30)]: sampleNoteFiles()[0]!.bytes }, attachmentFiles: [sampleNoteFiles()[0]!],
    now: () => { if (failClock) throw new Error('Injected clock failure'); return timestamp; } };
  const calendar = createMockWorkspaceClient(options).calendarEvents;
  const events: CalendarEventChangedEvent[] = []; calendar.subscribe((value) => events.push(value));
  const before = take(await calendar.get({ id: id(10) }));
  const selectionId = take(await calendar.chooseImages()).files[0]!.selectionId;
  const input = { eventId: id(10), imageId: id(31), expectedRevision: 1, selectionId };
  failClock = true;
  assert.equal(code(await calendar.update({ id: id(10), expectedRevision: 1, changes: { markdown: '未提交', removeImageIds: [id(30)] } })), 'STORAGE_UNAVAILABLE');
  assert.equal(code(await calendar.importImage(input)), 'STORAGE_UNAVAILABLE');
  failClock = false;
  assert.deepEqual(take(await calendar.get({ id: id(10) })), before);
  assert.equal(take(await calendar.getPreview({ eventId: id(10), imageId: id(30) })).mediaType, 'image/png');
  assert.equal(events.length, 0);
  options.failure = 'CORE_UNAVAILABLE';
  assert.equal(code(await calendar.delete({ id: id(10), expectedRevision: 1 })), 'CORE_UNAVAILABLE');
  options.failure = undefined;
  take(await calendar.update({ id: id(10), expectedRevision: 1, changes: { title: '新标题' } }));
  assert.equal(code(await calendar.importImage(input)), 'CALENDAR_EVENT_CONFLICT');
  take(await calendar.importImage({ ...input, expectedRevision: 2 }));
  assert.deepEqual(events.map((value) => value.reason), ['updated', 'image']);
  const overflow = createMockWorkspaceClient({ initialCalendarEvents: [event(12, { revision: Number.MAX_SAFE_INTEGER })] }).calendarEvents;
  assert.equal(code(await overflow.delete({ id: id(12), expectedRevision: Number.MAX_SAFE_INTEGER })), 'STORAGE_UNAVAILABLE');
  assert.equal(take(await overflow.get({ id: id(12) })).revision, Number.MAX_SAFE_INTEGER);
});

test('concurrent writes have one winner, replacement selections expire, and returned objects are detached', async () => {
  const calendar = createMockWorkspaceClient({ initialCalendarEvents: [event(10)], attachmentFiles: [sampleNoteFiles()[0]!], latencyMs: 2 }).calendarEvents;
  const oldSelection = take(await calendar.chooseImages()).files[0]!.selectionId;
  take(await calendar.chooseImages());
  assert.equal(code(await calendar.importImage({ eventId: id(10), imageId: id(30), expectedRevision: 1, selectionId: oldSelection })), 'SELECTION_EXPIRED');
  const results = await Promise.all(['一', '二'].map((title) => calendar.update({ id: id(10), expectedRevision: 1, changes: { title } })));
  assert.equal(results.filter((value) => value.ok).length, 1);
  assert.equal(results.filter((value) => code(value) === 'CALENDAR_EVENT_CONFLICT').length, 1);
  const read = take(await calendar.get({ id: id(10) })); read.title = '外部修改'; read.time = timed;
  const reread = take(await calendar.get({ id: id(10) }));
  assert.notEqual(reread.title, read.title); assert.deepEqual(reread.time, allDay);
});

test('calendar fixtures cover all-day, timed, cross-day, project and missing-image cases', async () => {
  const fixture = sampleCalendarEventsWorkspace();
  const calendar = createMockWorkspaceClient(fixture).calendarEvents;
  const events = fixture.initialCalendarEvents!;
  assert.ok(events.some((item) => item.time.kind === 'all-day' && item.time.startDate !== item.time.endDate));
  assert.ok(events.some((item) => item.time.kind === 'timed'));
  assert.ok(events.some((item) => item.projectId === null)); assert.ok(events.some((item) => item.projectId !== null));
  assert.ok(take(await calendar.chooseImages()).files.length > 0);
  for (const item of events) {
    assert.deepEqual(take(await calendar.get({ id: item.id })), item);
    for (const asset of item.images) {
      const result = await calendar.getPreview({ eventId: item.id, imageId: asset.id });
      if (fixture.missingAttachmentIds!.includes(asset.id)) assert.equal(code(result), 'FILE_UNAVAILABLE');
      else assert.equal(take(result).mediaType, asset.mediaType);
    }
  }
  assert.throws(() => createMockWorkspaceClient({ initialCalendarEvents: [event(10, { projectId: id(1) })] }));
  assert.throws(() => createMockWorkspaceClient({ initialCalendarEvents: [event(10), event(10)] }));
  assert.throws(() => createMockWorkspaceClient({ initialCalendarEvents: [event(10, { images: [image(30)] }), event(11, { images: [image(30)] })] }));
});
