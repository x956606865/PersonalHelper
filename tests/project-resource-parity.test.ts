import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskCore } from '../src/main/task-core';
import { TaskNotesHost } from '../src/main/task-notes-host';
import { createTasksClient } from '../src/client/tasks-client';
import { createTaskNotesClient } from '../src/client/task-notes-client';
import { createOrganizationClients } from '../src/client/organization-client';
import { createProjectContentClient } from '../src/client/project-content-client';
import { createMilestonesClient } from '../src/client/milestones-client';
import { createCalendarEventsClient } from '../src/client/calendar-events-client';
import { sampleNoteFiles } from '../src/mocks/task-notes-fixtures';
import type { WorkspaceClient } from '../src/mocks/workspace';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T07:00:00.000Z';
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>): string => { assert.equal(result.ok, false); if (result.ok) throw new Error('Expected error'); return result.error.code; };

async function make(t: TestContext, backend: 'Mock' | 'Worker'): Promise<Pick<WorkspaceClient,
  'projects' | 'taskLists' | 'calendarEvents' | 'tasks' | 'taskNotes' | 'projectContent' | 'milestones'>> {
  if (backend === 'Mock') return createMockWorkspaceClient({ now: () => now, attachmentFiles: sampleNoteFiles() });
  const root = await mkdtemp(path.join(os.tmpdir(), 'reipanel-resource-parity-'));
  const files: string[] = [];
  for (const file of sampleNoteFiles()) {
    const source = path.join(root, file.originalName); await writeFile(source, file.bytes); files.push(source);
  }
  const listeners = new Set<(event: unknown) => void>();
  const emit = (event: unknown) => { for (const listener of listeners) listener(event); };
  const onChanged = (listener: (event: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const core = new TaskCore({ workerPath: path.resolve('.cache/core-tests/tasks-worker.cjs'), databasePath: path.join(root, 'db.sqlite'),
    onChanged: emit, onOrganizationChanged: emit, onResourceChanged: emit });
  const host = new TaskNotesHost({ request: (operation, input) => core.request(operation, input), chooseFiles: async () => files,
    chooseExport: async () => null, isWindowAlive: () => true, reveal: () => {}, openLink: async () => {} }, root);
  t.after(async () => { await host.close(); await core.close(); await rm(root, { force: true, recursive: true }); });
  take(await core.info());
  return { calendarEvents: createCalendarEventsClient({ invoke: (operation, input) => host.requestCalendarEvents(1, operation, input), onChanged }),
    tasks: createTasksClient({ invoke: (operation, input) => core.request(operation, input), onChanged }),
    ...createOrganizationClients({ invoke: (operation, input) => core.request(operation, input), onChanged }),
    taskNotes: createTaskNotesClient((operation, input) => host.request(1, operation, input)),
    projectContent: createProjectContentClient({ invoke: (operation, input) => host.requestContent(1, operation, input), onChanged }),
    milestones: createMilestonesClient({ invoke: (operation, input) => core.request(operation, input), onChanged }) };
}
for (const backend of ['Mock', 'Worker'] as const) {
test(backend + ' resource clients preserve notes and documents, search titles and keep archive editable', async (t) => {
  const c = await make(t, backend);
  const project = take(await c.projects.create({ id: id(1), name: '项目' }));
  assert.equal(take(await c.projectContent.getNote({ projectId: project.id })).markdown, '');
  const note = take(await c.projectContent.saveNote({ projectId: project.id, expectedRevision: 1, markdown: '# 项目背景' })).content;
  assert.equal(note.revision, 2);
  assert.equal(code(await c.projectContent.saveNote({ projectId: project.id, expectedRevision: 1, markdown: '# 项目背景' })), 'PROJECT_CONFLICT');
  take(await c.projectContent.createDocument({ id: id(10), projectId: project.id, title: 'ＡＢＣ', markdown: '仅正文 needle' }));
  take(await c.projectContent.createDocument({ id: id(11), projectId: project.id, title: 'ＡＢＣ' }));
  const first = take(await c.projectContent.listDocuments({ projectId: project.id, query: 'abc', limit: 1 }));
  assert.deepEqual(first.items.map((item) => item.id), [id(11)]);
  assert.equal('markdown' in first.items[0]!, false);
  const second = take(await c.projectContent.listDocuments({ projectId: project.id, query: 'abc', limit: 1, cursor: first.nextCursor }));
  assert.deepEqual(second.items.map((item) => item.id), [id(10)]);
  assert.equal(take(await c.projectContent.listDocuments({ projectId: project.id, query: 'needle' })).items.length, 0);
  take(await c.projects.setArchived({ id: project.id, expectedRevision: 2, archived: true }));
  take(await c.projectContent.updateDocument({ id: id(10), expectedRevision: 1, changes: { markdown: '归档后仍可编辑' } }));
  take(await c.projectContent.deleteDocument({ id: id(10), expectedRevision: 2 }));
  assert.equal(code(await c.projectContent.getDocument({ id: id(10) })), 'DOCUMENT_NOT_FOUND');
  assert.equal(take(await c.projectContent.getNote({ projectId: project.id })).markdown, '# 项目背景');
});

test(backend + ' milestones count only current parent state and unlink on both project moves', async (t) => {
  const c = await make(t, backend);
  take(await c.projects.create({ id: id(1), name: '第一项目' }));
  take(await c.projects.create({ id: id(2), name: '第二项目' }));
  take(await c.taskLists.create({ id: id(3), projectId: id(2), name: '清单' }));
  let task = take(await c.tasks.create({ id: id(10), projectId: id(1), title: '父任务', planned: { kind: 'date', date: '2026-10-19' } }));
  task = take(await c.tasks.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: id(11), title: '子任务' }));
  task = take(await c.tasks.setRecurrence({ id: task.id, expectedRevision: task.revision,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } } }));
  let milestone = take(await c.milestones.create({ id: id(20), projectId: id(1), title: '目标', taskIds: [task.id] }));
  take(await c.milestones.create({ id: id(21), projectId: id(1), title: '另一目标', taskIds: [task.id] }));
  assert.equal(code(await c.milestones.setTasks({ id: milestone.id, expectedRevision: 1, taskIds: [id(11)] })), 'NOT_FOUND');
  task = take(await c.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
  assert.deepEqual(take(await c.projects.getOverview({ id: id(1) })).tasks, { open: 1, completed: 0, total: 1 });
  assert.equal(take(await c.milestones.get({ id: milestone.id })).status, 'open');
  milestone = take(await c.milestones.setAchieved({ id: milestone.id, expectedRevision: 1, achieved: true }));
  assert.deepEqual(take(await c.projects.getOverview({ id: id(1) })).milestones, { open: 1, achieved: 1, total: 2 });
  assert.equal(take(await c.tasks.list({ view: { kind: 'milestone', milestoneId: milestone.id } })).items.length, 1);
  task = take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(2) }));
  assert.deepEqual(take(await c.milestones.get({ id: milestone.id })).taskIds, []);
  assert.equal(take(await c.milestones.get({ id: milestone.id })).revision, milestone.revision + 1);
  task = take(await c.tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: id(1) }));
  milestone = take(await c.milestones.setTasks({ id: milestone.id, expectedRevision: milestone.revision + 1, taskIds: [task.id] }));
  task = take(await c.tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: id(3), member: true }));
  assert.deepEqual(take(await c.milestones.get({ id: milestone.id })).taskIds, []);
  take(await c.milestones.delete({ id: milestone.id, expectedRevision: milestone.revision + 1 }));
  assert.equal(take(await c.tasks.get({ id: task.id })).projectId, id(2));
});

test(backend + ' attachments keep one owner across task/project/document and deletion leaves other copies accessible', async (t) => {
  const c = await make(t, backend);
  take(await c.projects.create({ id: id(1), name: '项目' }));
  take(await c.tasks.create({ id: id(10), title: '任务' }));
  take(await c.projectContent.createDocument({ id: id(20), projectId: id(1), title: '文档' }));
  const taskChoice = take(await c.taskNotes.chooseFiles()).files[0]!;
  take(await c.taskNotes.importAttachment({ taskId: id(10), expectedRevision: 1, attachmentId: id(30), selectionId: taskChoice.selectionId }));
  const projectChoice = take(await c.projectContent.chooseFiles()).files[0]!;
  assert.equal(code(await c.projectContent.importAttachment({ owner: { kind: 'project', id: id(1) }, expectedRevision: 1,
    attachmentId: id(30), selectionId: projectChoice.selectionId })), 'CONTENT_ATTACHMENT_ALREADY_EXISTS');
  take(await c.projectContent.importAttachment({ owner: { kind: 'project', id: id(1) }, expectedRevision: 1,
    attachmentId: id(31), selectionId: projectChoice.selectionId }));
  const docChoice = take(await c.projectContent.chooseFiles()).files[0]!;
  const document = take(await c.projectContent.importAttachment({ owner: { kind: 'document', id: id(20) }, expectedRevision: 1,
    attachmentId: id(32), selectionId: docChoice.selectionId })).content;
  assert.equal(document.attachments[0]!.mediaType, 'image/png');
  take(await c.projectContent.updateDocument({ id: id(20), expectedRevision: document.revision, changes: { markdown: '' } }));
  assert.equal(take(await c.projectContent.getDocument({ id: id(20) })).attachments.length, 1);
  const deleted = take(await c.projectContent.deleteDocument({ id: id(20), expectedRevision: document.revision }));
  assert.equal(deleted.cleanupPending, false);
  assert.equal(code(await c.projectContent.getPreview({ owner: { kind: 'document', id: id(20) }, attachmentId: id(32) })), 'DOCUMENT_NOT_FOUND');
  assert.equal(take(await c.projectContent.getPreview({ owner: { kind: 'project', id: id(1) }, attachmentId: id(31) })).mediaType, 'image/png');
  assert.equal(take(await c.taskNotes.getPreview({ taskId: id(10), attachmentId: id(30) })).mediaType, 'image/png');
});

test(backend + ' document title search and pagination preserve equivalent Unicode spellings', async (t) => {
  const c = await make(t, backend);
  take(await c.projects.create({ id: id(1), name: 'Unicode 搜索' }));
  take(await c.projectContent.createDocument({ id: id(10), projectId: id(1), title: 'J\u030c 计划' }));
  take(await c.projectContent.createDocument({ id: id(11), projectId: id(1), title: '\u01f0 计划' }));
  const queries = ['J\u030c', 'j\u030c', '\u01f0', 'Ｊ\u030c'];
  for (const [index, query] of queries.entries()) {
    const first = take(await c.projectContent.listDocuments({ projectId: id(1), query, limit: 1 }));
    assert.deepEqual(first.items.map((item) => item.id), [id(11)], 'equivalent titles share a search key');
    assert.ok(first.nextCursor, 'both equivalent spellings must match');
    const second = take(await c.projectContent.listDocuments({ projectId: id(1), query: queries[(index + 1) % queries.length],
      limit: 1, cursor: first.nextCursor }));
    assert.deepEqual(second.items.map((item) => item.id), [id(10)]);
    assert.equal(second.nextCursor, null);
  }
});
}
