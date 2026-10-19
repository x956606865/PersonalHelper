import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { TaskAttachments } from '../src/core/task-attachments';
import { AttachmentCoordinator } from '../src/core/attachment-coordinator';
import { ProjectContentAttachments } from '../src/core/project-content-attachments';
import { createProjectContentClient } from '../src/client/project-content-client';
import { TaskCore } from '../src/main/task-core';
import { TaskNotesHost } from '../src/main/task-notes-host';
import { createTaskNotesClient } from '../src/client/task-notes-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { TaskNotesClient } from '../src/contracts/task-notes';
import type { Result } from '../src/contracts/result';
import type { TestContext } from 'node:test';

const id = '53000000-0000-4000-8000-000000000001';
const assetId = '53000000-0000-4000-8000-000000000002';
const projectId = '53000000-0000-4000-8000-000000000003';
const documentId = '53000000-0000-4000-8000-000000000004';
const documentAssetId = '53000000-0000-4000-8000-000000000005';
const projectOwner = { kind: 'project', id: projectId } as const;
const documentOwner = { kind: 'document', id: documentId } as const;
const now = '2026-10-19T05:00:00.000Z';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
async function hostSetup(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-notes-host-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'data', 'workspace.sqlite'); const store = new TaskStore({ databasePath, now: () => now }); t.after(() => store.close());
  const coordinator = new AttachmentCoordinator(store.notes, path.join(dir, 'assets'), () => now); await coordinator.initialize();
  const files = new TaskAttachments(store.notes, coordinator);
  const contents = new ProjectContentAttachments(store.projectContent, coordinator);
  take(store.createProject({ id: projectId, name: '原生能力项目' }));
  take(contents.createDocument({ id: documentId, projectId, title: '原生能力文档' }));
  take(store.create({ id, title: '原生能力任务' }));
  const source = path.join(dir, '图片.png'); await writeFile(source, pixel);
  const destination = path.join(dir, 'export.png'); const reveals: string[] = [], links: string[] = [];
  let clock = 0, alive = true, selection: string[] | null = [source], exportPath: string | null = destination;
  const host = new TaskNotesHost({
    request: async (operation, input) => {
      switch (operation) { case 'taskNotes.get': return files.get(input); case 'taskNotes.save': return files.save(input);
        case 'taskNotes.importFile': return files.importFile(input); case 'taskNotes.resolveFile': return files.resolveFile(input);
        case 'projectContent.getNote': return contents.getNote(input); case 'projectContent.saveNote': return contents.saveNote(input);
        case 'projectContent.createDocument': return contents.createDocument(input); case 'projectContent.getDocument': return contents.getDocument(input);
        case 'projectContent.listDocuments': return contents.listDocuments(input); case 'projectContent.updateDocument': return contents.updateDocument(input);
        case 'projectContent.deleteDocument': return contents.deleteDocument(input);
        case 'projectContent.importFile': return contents.importFile(input); case 'projectContent.resolveFile': return contents.resolveFile(input); }
    },
    chooseFiles: async () => selection, chooseExport: async () => exportPath, reveal: (file) => { reveals.push(file); },
    openLink: async (url) => { links.push(url); }, isWindowAlive: () => alive,
  }, path.join(dir, 'assets'), () => clock);
  const client = (windowId = 1) => createTaskNotesClient((operation, input) => host.request(windowId, operation, input));
  const contentClient = (windowId = 1) => createProjectContentClient({
    invoke: (operation, input) => host.requestContent(windowId, operation, input), onChanged: () => () => {},
  });
  return { dir, source, destination, store, files, contents, host, client, contentClient, reveals, links,
    setSelection: (value: string[] | null) => { selection = value; }, setExport: (value: string | null) => { exportPath = value; },
    expire: () => { clock += 31 * 60 * 1000; }, closeWindow: () => { alive = false; host.releaseWindow(1); } };
}
async function importOne(client: TaskNotesClient) {
  const picked = take(await client.chooseFiles()); assert.equal(picked.canceled, false);
  return take(await client.importAttachment({ taskId: id, expectedRevision: 1, attachmentId: assetId, selectionId: picked.files[0]!.selectionId }));
}

test('native file grants hide paths, bind to their window, expire, and require an explicit chooser', async (t) => {
  const { host, client, dir, expire, setSelection } = await hostSetup(t);
  const picked = take(await client().chooseFiles()); assert.equal(JSON.stringify(picked).includes(dir), false);
  const input = { taskId: id, expectedRevision: 1, attachmentId: assetId, selectionId: picked.files[0]!.selectionId };
  assert.equal(code(await client(2).importAttachment(input)), 'SELECTION_EXPIRED');
  assert.equal(code(await host.request(1, 'importAttachment', { ...input, sourcePath: '/etc/passwd' })), 'VALIDATION_ERROR');
  expire(); assert.equal(code(await client().importAttachment(input)), 'SELECTION_EXPIRED');
  setSelection(null); assert.deepEqual(take(await client().chooseFiles()), { canceled: true, files: [] });
});

test('preview streams only linked raster images, refuses ungranted/traversal URLs and stops after removal or window close', async (t) => {
  const { host, client, closeWindow } = await hostSetup(t); await importOne(client());
  const preview = take(await client().getPreview({ taskId: id, attachmentId: assetId }));
  const response = await host.imageResponse(new Request(preview.url));
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff'); assert.deepEqual(Buffer.from(await response.arrayBuffer()), pixel);
  assert.equal((await host.imageResponse(new Request(preview.url.replace(/token=.*/, 'token=guessed')))).status, 403);
  assert.equal((await host.imageResponse(new Request(preview.url, { method: 'POST' }))).status, 403);
  assert.equal((await host.imageResponse(new Request(preview.url.replace('/' + id + '/', '/..%2F..%2Fetc/')))).status, 403);
  const foreign = new Request(preview.url) as Request & { initiatorOrigin: string }; foreign.initiatorOrigin = 'https://example.com';
  assert.equal((await host.imageResponse(foreign)).status, 403);
  take(await client().save({ taskId: id, expectedRevision: 2, markdown: '', removeAttachmentIds: [assetId] }));
  assert.equal((await host.imageResponse(new Request(preview.url))).status, 404);
  closeWindow(); assert.equal((await host.imageResponse(new Request(preview.url))).status, 403);
});

test('export preserves bytes and user cancellation; Finder and external links use restricted capabilities', async (t) => {
  const { client, destination, source, reveals, links, setExport, files } = await hostSetup(t); await importOne(client());
  await writeFile(destination, 'previous');
  assert.deepEqual(take(await client().exportAttachment({ taskId: id, attachmentId: assetId })), { canceled: false });
  assert.deepEqual(await readFile(destination), pixel);
  setExport(null); assert.deepEqual(take(await client().exportAttachment({ taskId: id, attachmentId: assetId })), { canceled: true });
  take(await client().revealAttachment({ taskId: id, attachmentId: assetId }));
  assert.equal(reveals.length, 1); assert.notEqual(reveals[0], source);
  setExport(reveals[0]!); assert.equal(code(await client().exportAttachment({ taskId: id, attachmentId: assetId })), 'FILE_OPERATION_FAILED');
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'reipanel-asset://image/foo'])
    assert.equal(code(await client().openLink({ url })), 'VALIDATION_ERROR');
  take(await client().openLink({ url: 'https://example.com/docs' })); assert.deepEqual(links, ['https://example.com/docs']);
  const resolved = take(await files.resolveFile({ taskId: id, attachmentId: assetId }));
  await writeFile(resolved.path, Buffer.alloc(pixel.length, 1)); setExport(destination);
  assert.equal(code(await client().exportAttachment({ taskId: id, attachmentId: assetId })), 'FILE_CHANGED');
  assert.deepEqual(await readFile(destination), pixel, 'failed export never damages the previous destination');
});

for (const engine of ['Mock', 'SQLite'] as const) test(engine + ': notes client preserves exact text, conflicts and attachment retention through the same API', async (t) => {
  let client: TaskNotesClient;
  if (engine === 'Mock') {
    const workspace = createMockWorkspaceClient({ now: () => now, attachmentFiles: [{ originalName: '图片.png', bytes: pixel }] });
    take(await workspace.tasks.create({ id, title: '任务' })); client = workspace.taskNotes;
  } else client = (await hostSetup(t)).client();
  const imported = await importOne(client); assert.equal(imported.note.revision, 2);
  const markdown = `# 备注\n\n![图](attachment:${assetId})\n`;
  const saved = take(await client.save({ taskId: id, expectedRevision: 2, markdown })); assert.equal(saved.note.revision, 3);
  assert.equal(code(await client.save({ taskId: id, expectedRevision: 2, markdown: '旧值' })), 'CONFLICT');
  assert.deepEqual(take(await client.get({ taskId: id })), saved.note);
  assert.equal(take(await client.save({ taskId: id, expectedRevision: 3, markdown })).note.revision, 3);
  assert.equal(take(await client.save({ taskId: id, expectedRevision: 3, markdown: '' })).note.attachments.length, 1);
  assert.deepEqual(take(await client.save({ taskId: id, expectedRevision: 4, markdown: '', removeAttachmentIds: [assetId] })).note.attachments, []);
  assert.equal(code(await client.getPreview({ taskId: id, attachmentId: assetId })), 'ATTACHMENT_NOT_FOUND');
});

test('Worker transports notes and real copies across restart without exposing internal file operations to the public client', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-notes-worker-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite'), source = path.join(dir, 'source.txt'); await writeFile(source, 'persistent');
  const make = () => new TaskCore({ workerPath: path.resolve('.cache/core-tests/tasks-worker.cjs'), databasePath, onChanged: () => {} });
  const first = make(); t.after(() => first.close()); take(await first.info());
  take(await first.request('create', { id, title: '跨进程' }));
  take(await first.request('taskNotes.save', { taskId: id, expectedRevision: 1, markdown: '持久备注' }));
  take(await first.request('taskNotes.importFile', { taskId: id, expectedRevision: 2, attachmentId: assetId, originalName: 'source.txt', sourcePath: source }));
  assert.equal(await first.close(), true); rmSync(source);
  const second = make(); t.after(() => second.close()); take(await second.info());
  const raw = take(await second.request('taskNotes.get', { taskId: id })); assert.ok('markdown' in raw && 'attachments' in raw);
  assert.equal(raw.markdown, '持久备注'); assert.equal(raw.revision, 3); assert.equal(raw.attachments[0]!.id, assetId);
  const resolved = take(await second.request('taskNotes.resolveFile', { taskId: id, attachmentId: assetId })); assert.ok('path' in resolved);
  assert.equal(await readFile(resolved.path, 'utf8'), 'persistent');
});

test('closing the notes host waits for an in-progress export and rejects new operations', async (t) => {
  const { host, client, destination, dir } = await hostSetup(t); await importOne(client());
  let signalPublish!: () => void, releasePublish!: () => void;
  const reachedPublish = new Promise<void>((resolve) => { signalPublish = resolve; });
  const allowPublish = new Promise<void>((resolve) => { releasePublish = resolve; });
  const rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (source: Parameters<typeof rename>[0], target: Parameters<typeof rename>[1]) => {
    if (target === destination) { signalPublish(); await allowPublish; }
    return rename(source, target);
  });
  const exporting = client().exportAttachment({ taskId: id, attachmentId: assetId });
  await reachedPublish;
  try {
    let closed = false;
    const closing = host.close().then(() => { closed = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(closed, false, 'shutdown cannot finish while export publication is pending');
    assert.equal(code(await client().get({ taskId: id })), 'CORE_UNAVAILABLE');
    releasePublish();
    assert.deepEqual(take(await exporting), { canceled: false });
    await closing;
    assert.deepEqual(await readFile(destination), pixel);
    assert.equal((await fsPromises.readdir(dir)).some((name) => name.startsWith('.reipanel-export-')), false);
  } finally { releasePublish(); await exporting; }
});


test('closing during the export chooser cancels later publication without waiting for the dialog', async (t) => {
  const { dir, files, client, destination } = await hostSetup(t); await importOne(client());
  let signalChooser!: () => void, selectDestination!: (value: string) => void;
  const chooserOpened = new Promise<void>((resolve) => { signalChooser = resolve; });
  const choice = new Promise<string>((resolve) => { selectDestination = resolve; });
  const host = new TaskNotesHost({
    request: async (_operation, input) => files.resolveFile(input),
    chooseFiles: async () => [], chooseExport: () => { signalChooser(); return choice; },
    reveal: () => {}, openLink: async () => {}, isWindowAlive: () => true,
  }, path.join(dir, 'assets'));
  const exporting = host.request(1, 'exportAttachment', { taskId: id, attachmentId: assetId });
  await chooserOpened;
  await host.close();
  selectDestination(destination);
  assert.deepEqual(take(await exporting), { canceled: true });
  await assert.rejects(readFile(destination), { code: 'ENOENT' });
  assert.equal((await fsPromises.readdir(dir)).some((name) => name.startsWith('.reipanel-export-')), false);
});

test('content imports share window-bound chooser grants with task notes and retain expiration and source checks', async (t) => {
  const { host, client, contentClient, dir, expire, source } = await hostSetup(t);
  const picked = take(await client().chooseFiles());
  const input = { owner: projectOwner, expectedRevision: 1, attachmentId: assetId, selectionId: picked.files[0]!.selectionId };
  assert.equal(JSON.stringify(picked).includes(dir), false);
  assert.equal(code(await contentClient(2).importAttachment(input)), 'SELECTION_EXPIRED');
  assert.equal(code(await host.requestContent(1, 'importAttachment', { ...input, sourcePath: '/etc/passwd' })), 'VALIDATION_ERROR');
  const imported = take(await contentClient().importAttachment(input));
  assert.equal(imported.content.kind, 'project'); assert.equal(imported.content.attachments[0]!.id, assetId);
  assert.equal(code(await contentClient().importAttachment(input)), 'SELECTION_EXPIRED');
  const selected = take(await contentClient().chooseFiles());
  const documentInput = { owner: documentOwner, expectedRevision: 1, attachmentId: documentAssetId, selectionId: selected.files[0]!.selectionId };
  expire(); assert.equal(code(await contentClient().importAttachment(documentInput)), 'SELECTION_EXPIRED');
  const changed = take(await contentClient().chooseFiles()); await writeFile(source, 'changed');
  assert.equal(code(await contentClient().importAttachment({ ...documentInput, selectionId: changed.files[0]!.selectionId })), 'FILE_CHANGED');
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi'])
    assert.equal(code(await contentClient().openLink({ url })), 'VALIDATION_ERROR');
});

test('content previews resolve the exact project or document owner and export bytes without leaking file paths', async (t) => {
  const { host, contentClient, dir, destination, reveals } = await hostSetup(t);
  const client = contentClient();
  for (const [owner, attachmentId] of [[projectOwner, assetId], [documentOwner, documentAssetId]] as const) {
    const chosen = take(await client.chooseFiles());
    take(await client.importAttachment({ owner, attachmentId, expectedRevision: 1, selectionId: chosen.files[0]!.selectionId }));
    const preview = take(await client.getPreview({ owner, attachmentId }));
    assert.equal(preview.url.includes(dir), false);
    assert.equal(new URL(preview.url).pathname, `/${owner.kind}/${owner.id}/${attachmentId}`);
    const response = await host.imageResponse(new Request(preview.url));
    assert.equal(response.status, 200); assert.deepEqual(Buffer.from(await response.arrayBuffer()), pixel);
    assert.equal((await host.imageResponse(new Request(preview.url.replace(/token=.*/, 'token=guessed')))).status, 403);
    const wrongOwner = preview.url.replace(`/${owner.kind}/${owner.id}/`, `/${owner.kind === 'project' ? 'document' : 'project'}/${owner.kind === 'project' ? documentId : projectId}/`);
    assert.equal((await host.imageResponse(new Request(wrongOwner))).status, 404);
  }
  take(await client.revealAttachment({ owner: projectOwner, attachmentId: assetId })); assert.equal(reveals.length, 1);
  take(await client.exportAttachment({ owner: documentOwner, attachmentId: documentAssetId })); assert.deepEqual(await readFile(destination), pixel);
  const preview = take(await client.getPreview({ owner: documentOwner, attachmentId: documentAssetId }));
  const removed = take(await client.deleteDocument({ id: documentId, expectedRevision: 2 })); assert.equal(removed.cleanupPending, false);
  assert.equal((await host.imageResponse(new Request(preview.url))).status, 404);
  const projectPreview = take(await client.getPreview({ owner: projectOwner, attachmentId: assetId }));
  host.releaseWindow(1);
  assert.equal((await host.imageResponse(new Request(projectPreview.url))).status, 403);
});

test('releasing a window while content preview resolution is pending revokes the image response', async (t) => {
  const { host, contentClient, contents } = await hostSetup(t);
  const client = contentClient(), chosen = take(await client.chooseFiles());
  take(await client.importAttachment({ owner: projectOwner, attachmentId: assetId, expectedRevision: 1, selectionId: chosen.files[0]!.selectionId }));
  const preview = take(await client.getPreview({ owner: projectOwner, attachmentId: assetId }));
  let signal!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => { signal = resolve; });
  const proceed = new Promise<void>((resolve) => { release = resolve; });
  const resolve = contents.resolveFile.bind(contents);
  t.mock.method(contents, 'resolveFile', async (input: unknown) => { signal(); await proceed; return resolve(input); });
  const response = host.imageResponse(new Request(preview.url)); await reached;
  host.releaseWindow(1); release();
  assert.equal((await response).status, 403);
});

test('closing during a content export chooser cancels publication and revokes all content capabilities', async (t) => {
  const { dir, contents, contentClient, destination } = await hostSetup(t);
  const client = contentClient(), chosen = take(await client.chooseFiles());
  take(await client.importAttachment({ owner: documentOwner, attachmentId: documentAssetId, expectedRevision: 1, selectionId: chosen.files[0]!.selectionId }));
  let signal!: () => void, choose!: (value: string) => void;
  const opened = new Promise<void>((resolve) => { signal = resolve; });
  const choice = new Promise<string>((resolve) => { choose = resolve; });
  const host = new TaskNotesHost({
    request: async (_operation, input) => contents.resolveFile(input),
    chooseFiles: async () => [], chooseExport: () => { signal(); return choice; },
    reveal: () => {}, openLink: async () => {}, isWindowAlive: () => true,
  }, path.join(dir, 'assets'));
  const exporting = host.requestContent(1, 'exportAttachment', { owner: documentOwner, attachmentId: documentAssetId });
  await opened; await host.close(); choose(destination);
  assert.deepEqual(take(await exporting), { canceled: true });
  assert.equal(code(await host.requestContent(1, 'chooseFiles', {})), 'CORE_UNAVAILABLE');
  await assert.rejects(readFile(destination), { code: 'ENOENT' });
  assert.equal((await fsPromises.readdir(dir)).some((name) => name.startsWith('.reipanel-export-')), false);
});

test('malformed or interrupted core replies preserve unknown write outcomes and unavailable reads', async () => {
  for (const interrupted of [false, true]) {
    const host = new TaskNotesHost({
      request: async () => { if (interrupted) throw new Error('transport interrupted'); return { ok: true, value: {} }; },
      chooseFiles: async () => [], chooseExport: async () => null,
      reveal: () => {}, openLink: async () => {}, isWindowAlive: () => true,
    }, path.resolve('.cache/project-attachments-unit'));
    assert.equal(code(await host.requestContent(1, 'getNote', { projectId })), 'CORE_UNAVAILABLE');
    assert.equal(code(await host.requestContent(1, 'saveNote', { projectId, expectedRevision: 1, markdown: 'write' })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await host.requestContent(1, 'createDocument', { id: documentId, projectId, title: 'write' })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await host.requestContent(1, 'updateDocument', { id: documentId, expectedRevision: 1, changes: { title: 'write' } })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await host.requestContent(1, 'deleteDocument', { id: documentId, expectedRevision: 1 })), 'OUTCOME_UNKNOWN');
    assert.equal(code(await host.request(1, 'save', { taskId: id, expectedRevision: 1, markdown: 'write' })), 'OUTCOME_UNKNOWN');
    await host.close();
  }
});
