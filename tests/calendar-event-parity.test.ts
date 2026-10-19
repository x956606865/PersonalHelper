import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { TaskNotesHost } from '../src/main/task-notes-host';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { createTasksClient } from '../src/client/tasks-client';
import { createTaskNotesClient } from '../src/client/task-notes-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { createProjectContentClient } from '../src/client/project-content-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { WorkspaceClient } from '../src/mocks/workspace';
import { sampleNoteFiles } from '../src/mocks/task-notes-fixtures';
import type { Result } from '../src/contracts/result';
import type { CalendarEventChangedEvent } from '../src/contracts/calendar-events';

const id = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const allDay = { kind: 'all-day' as const, startDate: '2026-10-19', endDate: '2026-10-21' };
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>): string => { assert.equal(result.ok, false); if (result.ok) throw new Error('Expected error'); return result.error.code; };
type Clients = Pick<WorkspaceClient, 'calendarEvents' | 'projects' | 'taskNotes' | 'tasks' | 'projectContent'>;
async function make(t: TestContext, backend: 'Mock' | 'Worker'): Promise<Clients> {
  if (backend === 'Mock') return createMockWorkspaceClient({ attachmentFiles: sampleNoteFiles() });
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-calendar-parity-'));
  const sources: string[] = [];
  for (const file of sampleNoteFiles()) { const source = path.join(root, file.originalName); await writeFile(source, file.bytes); sources.push(source); }
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => { for (const listener of listeners) listener(event); };
  const onChanged = (listener: (event: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const core = new TaskCore({ workerPath: path.resolve('.cache/core-tests/tasks-worker.cjs'), databasePath: path.join(root, 'db.sqlite'),
    onChanged: emit, onOrganizationChanged: emit, onResourceChanged: emit });
  const host = new TaskNotesHost({ request: (operation, input) => core.request(operation, input), chooseFiles: async () => sources,
    chooseExport: async () => null, isWindowAlive: () => true, reveal: () => {}, openLink: async () => {} }, root);
  t.after(async () => { await host.close(); await core.close(); await rm(root, { force: true, recursive: true }); });
  take(await core.info());
  return { calendarEvents: createCalendarEventsClient({ invoke: (operation, input) => host.requestCalendarEvents(1, operation, input), onChanged }),
    tasks: createTasksClient({ invoke: (operation, input) => core.request(operation, input), onChanged }),
    projects: createOrganizationClients({ invoke: (operation, input) => core.request(operation, input), onChanged }).projects,
    taskNotes: createTaskNotesClient((operation, input) => host.request(1, operation, input)),
    projectContent: createProjectContentClient({ invoke: (operation, input) => host.requestContent(1, operation, input), onChanged }) };
}
for (const backend of ['Mock', 'Worker'] as const) {
  test(backend + ' calendar clients preserve time, CAS, project visibility and metadata pagination', async (t) => {
    const c = await make(t, backend), events: CalendarEventChangedEvent[] = [];
    const off = c.calendarEvents.subscribe((event) => events.push(event)); t.after(off);
    take(await c.projects.create({ id: id(1), name: '项目' }));
    take(await c.projects.create({ id: id(2), name: '目标' }));
    let event = take(await c.calendarEvents.create({ id: id(10), projectId: id(1), title: '  旅行  ', time: allDay, markdown: '# 行程' }));
    assert.equal(event.title, '旅行'); assert.equal(event.revision, 1);
    assert.equal(take(await c.calendarEvents.update({ id: event.id, expectedRevision: 1, changes: { time: allDay, removeImageIds: [] } })).event.revision, 1);
    const concurrent = await Promise.all(['方案甲', '方案乙'].map((title) => c.calendarEvents.update({ id: event.id, expectedRevision: 1, changes: { title } })));
    assert.equal(concurrent.filter((result) => result.ok).length, 1);
    assert.equal(code(concurrent.find((result) => !result.ok)!), 'CALENDAR_EVENT_CONFLICT');
    event = take(await c.calendarEvents.get({ id: event.id }));
    assert.equal(code(await c.calendarEvents.update({ id: event.id, expectedRevision: 1, changes: { title: event.title } })), 'CALENDAR_EVENT_CONFLICT');
    const timed = { kind: 'timed' as const, startInstant: '2026-10-19T15:00:00.000Z', endInstant: '2026-10-20T01:00:00.000Z', timeZone: 'Asia/Taipei' };
    event = take(await c.calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { projectId: id(2), time: timed } })).event;
    assert.deepEqual(event.time, timed); assert.equal(take(await c.projects.get({ id: id(2) })).revision, 1);
    take(await c.calendarEvents.create({ id: id(11), title: '独立单日', time: { ...allDay, endDate: allDay.startDate } }));
    const page = take(await c.calendarEvents.list({ limit: 1 })); assert.equal(page.items.length, 1); assert.ok(page.nextCursor);
    assert.equal('markdown' in page.items[0]!, false); assert.equal('images' in page.items[0]!, false);
    const next = take(await c.calendarEvents.list({ limit: 1, cursor: page.nextCursor }));
    assert.equal(new Set([...page.items, ...next.items].map((item) => item.id)).size, 2); assert.equal(next.nextCursor, null);
    assert.equal(code(await c.calendarEvents.list({ includeArchived: true, cursor: page.nextCursor })), 'VALIDATION_ERROR');
    take(await c.projects.setArchived({ id: id(2), expectedRevision: 1, archived: true }));
    assert.deepEqual(take(await c.calendarEvents.list()).items.map((item) => item.id), [id(11)]);
    assert.equal(take(await c.calendarEvents.list({ includeArchived: true })).items.length, 2);
    assert.equal(take(await c.calendarEvents.list({ project: { kind: 'unassigned' } })).items[0]!.id, id(11));
    assert.equal(take(await c.calendarEvents.list({ project: { kind: 'project', projectId: id(2) } })).items.length, 0);
    assert.equal(code(await c.calendarEvents.list({ project: { kind: 'project', projectId: id(99) } })), 'PROJECT_NOT_FOUND');
    event = take(await c.calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { markdown: '归档后编辑' } })).event;
    take(await c.calendarEvents.delete({ id: event.id, expectedRevision: event.revision }));
    assert.equal(code(await c.calendarEvents.get({ id: event.id })), 'CALENDAR_EVENT_NOT_FOUND');
    assert.deepEqual(events.filter((change) => change.eventId === event.id).map((change) => [change.revision, change.reason]),
      [[1, 'created'], [2, 'updated'], [3, 'updated'], [4, 'updated'], [5, 'deleted']]);
    off(); const count = events.length;
    take(await c.calendarEvents.create({ id: id(12), projectId: id(2), title: '归档后创建', time: allDay }));
    assert.equal(events.length, count);
  });

  test(backend + ' calendar images share exclusive ownership and deleting an event preserves other content', async (t) => {
    const c = await make(t, backend);
    take(await c.projects.create({ id: id(1), name: '项目' })); take(await c.tasks.create({ id: id(2), title: '任务' }));
    take(await c.projectContent.createDocument({ id: id(3), projectId: id(1), title: '文档' }));
    let event = take(await c.calendarEvents.create({ id: id(10), title: '图片日程', time: allDay }));
    let chosen = take(await c.calendarEvents.chooseImages()).files[0]!;
    event = take(await c.calendarEvents.importImage({ eventId: event.id, expectedRevision: 1, imageId: id(20), selectionId: chosen.selectionId })).event;
    const selection = take(await c.taskNotes.chooseFiles()).files[0]!;
    assert.equal(code(await c.taskNotes.importAttachment({ taskId: id(2), expectedRevision: 1, attachmentId: id(20), selectionId: selection.selectionId })), 'ATTACHMENT_ALREADY_EXISTS');
    take(await c.taskNotes.importAttachment({ taskId: id(2), expectedRevision: 1, attachmentId: id(21), selectionId: selection.selectionId }));
    for (const [owner, attachmentId] of [[{ kind: 'project' as const, id: id(1) }, id(22)], [{ kind: 'document' as const, id: id(3) }, id(23)]] as const) {
      const picked = take(await c.projectContent.chooseFiles()).files[0]!;
      assert.equal(code(await c.projectContent.importAttachment({ owner, expectedRevision: 1, attachmentId: id(20), selectionId: picked.selectionId })), 'CONTENT_ATTACHMENT_ALREADY_EXISTS');
      take(await c.projectContent.importAttachment({ owner, expectedRevision: 1, attachmentId, selectionId: picked.selectionId }));
    }
    chosen = take(await c.calendarEvents.chooseImages()).files[0]!;
    assert.equal(code(await c.calendarEvents.importImage({ eventId: event.id, expectedRevision: event.revision, imageId: id(21), selectionId: chosen.selectionId })), 'CALENDAR_IMAGE_ALREADY_EXISTS');
    const nonImage = take(await c.calendarEvents.chooseImages()).files[1]!;
    assert.equal(code(await c.calendarEvents.importImage({ eventId: event.id, expectedRevision: event.revision, imageId: id(24), selectionId: nonImage.selectionId })), 'VALIDATION_ERROR');
    assert.equal(take(await c.calendarEvents.get({ id: event.id })).revision, event.revision);
    event = take(await c.calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { markdown: `![图](attachment:${id(20)})` } })).event;
    event = take(await c.calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { markdown: '' } })).event;
    assert.equal(event.images.length, 1); assert.equal(take(await c.calendarEvents.getPreview({ eventId: event.id, imageId: id(20) })).mediaType, 'image/png');
    assert.equal(take(await c.calendarEvents.delete({ id: event.id, expectedRevision: event.revision })).cleanupPending, false);
    assert.equal(code(await c.calendarEvents.getPreview({ eventId: event.id, imageId: id(20) })), 'CALENDAR_EVENT_NOT_FOUND');
    assert.equal(take(await c.taskNotes.getPreview({ taskId: id(2), attachmentId: id(21) })).mediaType, 'image/png');
    for (const [owner, attachmentId] of [[{ kind: 'project' as const, id: id(1) }, id(22)], [{ kind: 'document' as const, id: id(3) }, id(23)]] as const)
      assert.equal(take(await c.projectContent.getPreview({ owner, attachmentId })).mediaType, 'image/png');
  });
}
