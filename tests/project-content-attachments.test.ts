import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TaskStore } from '../src/core/task-store';
import { AttachmentCoordinator } from '../src/core/attachment-coordinator';
import { TaskAttachments } from '../src/core/task-attachments';
import { ProjectContentAttachments } from '../src/core/project-content-attachments';
import { AttachmentFiles } from '../src/core/attachment-files';
import type { ContentOwner } from '../src/contracts/project-content';
import type { Result } from '../src/contracts/result';
import { parseProjectContentReply, parseProjectContentCoreReply, validateProjectContentInput,
  validateProjectContentCoreInput } from '../src/contracts/project-content-wire';

const id = (n: number) => '54000000-0000-4000-8000-' + String(n).padStart(12, '0');
const taskId = id(1), projectId = id(2), documentId = id(3);
const project: ContentOwner = { kind: 'project', id: projectId }, document: ContentOwner = { kind: 'document', id: documentId };
const now = '2026-10-19T05:00:00.000Z';
const take = <T>(result: Result<T>): T => { assert.ok(result.ok, JSON.stringify(result)); return result.value; };
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
async function setup(t: TestContext) {
  const temporary = path.resolve('.cache/project-attachments-unit'); mkdirSync(temporary, { recursive: true });
  const dir = mkdtempSync(path.join(temporary, 'files-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite'), root = path.join(dir, 'assets');
  const store = new TaskStore({ databasePath, now: () => now }); t.after(() => store.close());
  const coordinator = new AttachmentCoordinator(store.notes, root, () => now); await coordinator.initialize();
  const tasks = new TaskAttachments(store.notes, coordinator), contents = new ProjectContentAttachments(store.projectContent, coordinator);
  take(store.create({ id: taskId, title: '任务' })); take(store.createProject({ id: projectId, name: '项目' }));
  take(contents.createDocument({ id: documentId, projectId, title: '文档' }));
  const source = path.join(dir, 'source.txt'); await writeFile(source, 'shared lifecycle');
  const importTask = (attachmentId: string, expectedRevision = 1) => tasks.importFile({ taskId, attachmentId, expectedRevision, originalName: 'task.txt', sourcePath: source });
  const importContent = (owner: ContentOwner, attachmentId: string, expectedRevision = 1) => contents.importFile({ owner, attachmentId, expectedRevision, originalName: 'content.txt', sourcePath: source });
  return { dir, databasePath, root, source, store, coordinator, tasks, contents, importTask, importContent };
}

test('task, project note and document imports share durable files and preserve every referenced owner on startup', async (t) => {
  const { databasePath, root, source, store, importTask, importContent, contents } = await setup(t);
  const results = await Promise.all([importTask(id(11)), importContent(project, id(12)), importContent(document, id(13))]);
  results.forEach((result) => take<unknown>(result));
  assert.equal(take(contents.getNote({ projectId })).revision, 2);
  assert.equal(take(contents.getDocument({ id: documentId })).revision, 2);
  assert.equal(take(contents.listDocuments({ projectId })).items[0]!.id, documentId);
  const disk = new AttachmentFiles(root); await disk.initialize();
  const copied = await disk.stage(id(14), source);
  take(store.projectContent.stage(document, 2, { id: id(14), originalName: 'interrupted.txt', ...copied, createdAt: now }));
  await disk.publish(id(14));
  await mkdir(path.join(root, '.staging', id(15))); await writeFile(path.join(root, '.staging', id(15), 'content'), 'partial');
  store.close(); rmSync(source);
  const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  const recover = t.mock.method(reopened.notes, 'cleanupCandidates');
  const coordinator = new AttachmentCoordinator(reopened.notes, root);
  await Promise.all([coordinator.initialize(), coordinator.initialize()]);
  assert.equal(recover.mock.calls.filter((call) => call.arguments[0] === 'startup').length, 1);
  const tasks = new TaskAttachments(reopened.notes, coordinator), restarted = new ProjectContentAttachments(reopened.projectContent, coordinator);
  const resolved = await Promise.all([tasks.resolveFile({ taskId, attachmentId: id(11) }),
    restarted.resolveFile({ owner: project, attachmentId: id(12) }), restarted.resolveFile({ owner: document, attachmentId: id(13) })]);
  for (const result of resolved) assert.equal(await readFile(take(result).path, 'utf8'), 'shared lifecycle');
  assert.deepEqual((await readdir(root)).sort(), ['.staging', id(11), id(12), id(13)].sort());
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.equal(code(await restarted.resolveFile({ owner: project, attachmentId: id(13) })), 'CONTENT_ATTACHMENT_NOT_FOUND');
});

test('deletion and note cleanup wait for an in-flight import from another owner', async (t) => {
  const { root, store, tasks, contents, coordinator, importTask, importContent } = await setup(t);
  take(await importContent(project, id(12))); take(await importContent(document, id(13)));
  let signal!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => { signal = resolve; });
  const proceed = new Promise<void>((resolve) => { release = resolve; });
  const rename = fsPromises.rename;
  const target = path.join(await fsPromises.realpath(root), id(11));
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], destination: Parameters<typeof rename>[1]) => {
    if (destination === target) { signal(); await proceed; }
    return rename(from, destination);
  });
  const importing = importTask(id(11)); await reached;
  const deleting = contents.deleteDocument({ id: documentId, expectedRevision: 2 });
  const saving = contents.saveNote({ projectId, expectedRevision: 2, markdown: 'saved', removeAttachmentIds: [id(12)] });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(take(store.projectContent.getDocument({ id: documentId })).attachments.length, 1);
    assert.equal(take(store.projectContent.getNote({ projectId })).attachments.length, 1);
    assert.equal(await readFile(path.join(root, id(13), 'content'), 'utf8'), 'shared lifecycle');
  } finally { release(); }
  assert.equal(take(await importing).note.attachments.length, 1);
  assert.deepEqual(take(await deleting), { id: documentId, projectId, cleanupPending: false });
  const saved = take(await saving); assert.equal(saved.content.markdown, 'saved'); assert.deepEqual(saved.content.attachments, []);
  await coordinator.drain();
  assert.equal(await readFile(take(await tasks.resolveFile({ taskId, attachmentId: id(11) })).path, 'utf8'), 'shared lifecycle');
  assert.deepEqual((await readdir(root)).sort(), ['.staging', id(11)].sort());
  assert.equal(code(contents.getDocument({ id: documentId })), 'DOCUMENT_NOT_FOUND');
});

test('failed document cleanup reports committed deletion and is retried by a task no-op save', async (t) => {
  const { root, databasePath, tasks, contents, importContent } = await setup(t);
  take(await importContent(document, id(13)));
  const target = path.join(await fsPromises.realpath(root), id(13));
  const remove = fsPromises.rm; let deny = true;
  t.mock.method(fsPromises, 'rm', async (...args: Parameters<typeof remove>) => {
    if (args[0] === target && deny) throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return remove(...args);
  });
  const deleted = take(await contents.deleteDocument({ id: documentId, expectedRevision: 2 }));
  assert.deepEqual(deleted, { id: documentId, projectId, cleanupPending: true });
  assert.equal(code(contents.getDocument({ id: documentId })), 'DOCUMENT_NOT_FOUND');
  assert.equal(await readFile(path.join(target, 'content'), 'utf8'), 'shared lifecycle');
  const db = new Database(databasePath, { readonly: true }); t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(13)), { state: 'deleting' });
  deny = false;
  const retried = take(await tasks.save({ taskId, expectedRevision: 1, markdown: '' }));
  assert.equal(retried.cleanupPending, false); assert.equal(retried.note.revision, 1);
  assert.equal(db.prepare('SELECT id FROM assets WHERE id = ?').get(id(13)), undefined);
  assert.deepEqual(await readdir(root), ['.staging']);
});

for (const owner of [project, document]) test(owner.kind + ' publication rechecks revision and removes its failed copy without affecting another owner', async (t) => {
  const { root, store, tasks, contents, importTask, importContent } = await setup(t);
  take(await importTask(id(11)));
  const target = path.join(await fsPromises.realpath(root), id(12));
  const rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], destination: Parameters<typeof rename>[1]) => {
    await rename(from, destination);
    if (destination === target) {
      if (owner.kind === 'project') take(store.projectContent.saveNote({ projectId, expectedRevision: 1, markdown: 'concurrent' }));
      else take(store.projectContent.updateDocument({ id: documentId, expectedRevision: 1, changes: { title: 'concurrent' } }));
    }
  });
  assert.equal(code(await importContent(owner, id(12))), owner.kind === 'project' ? 'PROJECT_CONFLICT' : 'DOCUMENT_CONFLICT');
  assert.deepEqual(take(store.projectContent.get(owner)).attachments, []);
  assert.deepEqual((await readdir(root)).sort(), ['.staging', id(11)].sort());
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.equal(await readFile(take(await tasks.resolveFile({ taskId, attachmentId: id(11) })).path, 'utf8'), 'shared lifecycle');
  if (owner.kind === 'document') {
    const updated = take(await contents.updateDocument({ id: documentId, expectedRevision: 2, changes: { markdown: 'body' } }));
    assert.equal(updated.content.markdown, 'body'); assert.equal(updated.cleanupPending, false);
  }
});

test('content wire separates public file grants from private paths and validates committed reply shapes', () => {
  const selectionId = id(99), input = { owner: project, attachmentId: id(11), expectedRevision: 1, selectionId };
  assert.equal(validateProjectContentInput('importAttachment', input).ok, true);
  assert.equal(code(validateProjectContentInput('importAttachment', { ...input, sourcePath: '/private/file' })), 'VALIDATION_ERROR');
  assert.equal(validateProjectContentCoreInput('projectContent.importFile', { owner: project, attachmentId: id(11), expectedRevision: 1,
    originalName: 'file.txt', sourcePath: '/private/file' }).ok, true);
  assert.equal(code(validateProjectContentCoreInput('projectContent.resolveFile', { taskId, attachmentId: id(11) })), 'VALIDATION_ERROR');
  const deleted = { ok: true, value: { id: documentId, projectId, cleanupPending: true } };
  assert.deepEqual(parseProjectContentReply('deleteDocument', deleted), deleted);
  assert.deepEqual(parseProjectContentCoreReply('projectContent.deleteDocument', deleted), deleted);
  assert.equal(parseProjectContentCoreReply('projectContent.deleteDocument', { ok: true, value: { id: documentId, projectId } }), undefined);
  const note = { kind: 'project', projectId, revision: 1, markdown: '', attachments: [] };
  const document = { kind: 'document', id: documentId, projectId, title: 'doc', revision: 1, markdown: '', attachments: [], createdAt: now, updatedAt: now };
  const write = (content: unknown) => ({ ok: true, value: { content, cleanupPending: false } });
  assert.equal(parseProjectContentReply('saveNote', write(document)), undefined);
  assert.equal(parseProjectContentReply('updateDocument', write(note)), undefined);
  assert.equal(parseProjectContentCoreReply('projectContent.saveNote', write(document)), undefined);
  assert.equal(parseProjectContentCoreReply('projectContent.updateDocument', write(note)), undefined);
});

test('restoring a version after restart restores removed attachment bytes, preserves later versions, and rejects stale or foreign-project restores', async t => {
  const { databasePath, root, store, contents, importContent } = await setup(t);
  const scope = { projectId, id: documentId };
  take(await importContent(document, id(13)));
  take(await contents.updateDocument({ ...scope, expectedRevision: 2, source: 'mcp', changes: { title: '调整', category: 'design', markdown: '设计', removeAttachmentIds: [id(13)] } }));
  assert.equal(code(await contents.resolveFile({ owner: document, attachmentId: id(13) })), 'CONTENT_ATTACHMENT_NOT_FOUND');
  store.close();
  const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  const coordinator = new AttachmentCoordinator(reopened.notes, root); await coordinator.initialize();
  const history = new ProjectContentAttachments(reopened.projectContent, coordinator);
  const latest = take(history.listDocumentVersions({ ...scope, limit: 1 }));
  assert.equal(latest.nextBefore, 3); assert.equal(latest.items[0]!.source, 'mcp');
  assert.deepEqual(take(history.listDocumentVersions({ ...scope, beforeRevision: 3 })).items.map(v => v.revision), [2,1]);
  assert.equal(code(history.restoreDocumentVersion({ ...scope, projectId: id(9), revision: 2, expectedRevision: 3 })), 'DOCUMENT_NOT_FOUND');
  assert.equal(code(history.restoreDocumentVersion({ ...scope, revision: 2, expectedRevision: 2 })), 'DOCUMENT_CONFLICT');
  const restored = take(history.restoreDocumentVersion({ ...scope, revision: 2, expectedRevision: 3 }));
  assert.deepEqual(restored.attachments.map(a => a.id), [id(13)]); assert.equal(restored.title, '文档');
  assert.equal(restored.markdown, ''); assert.equal(restored.revision, 4);
  assert.equal(await readFile(take(await history.resolveFile({ owner: document, attachmentId: id(13) })).path, 'utf8'), 'shared lifecycle');
  assert.equal(take(history.getDocumentVersion({ ...scope, revision: 3 })).markdown, '设计');
  assert.equal(take(history.getDocumentVersion({ ...scope, revision: 4 })).restoredFrom, 2);
  take(await history.deleteDocument({ id: documentId, expectedRevision: 4 }));
  assert.deepEqual(await readdir(root), ['.staging']);
});
