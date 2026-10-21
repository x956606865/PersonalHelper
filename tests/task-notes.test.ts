import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import type { Result } from '../src/contracts/result';
import type { TaskChangedEvent } from '../src/contracts/tasks';

const id = '51000000-0000-4000-8000-000000000001';
const now = '2026-10-19T05:00:00.000Z';
function take<T>(result: Result<T>): T { assert.ok(result.ok, JSON.stringify(result)); return result.value; }

test('task notes persist Markdown separately and share task conflict/event/undo semantics', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-notes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'data', 'workspace.sqlite');
  const events: TaskChangedEvent[] = [];
  const store = new TaskStore({ databasePath, now: () => now, onChanged: (event) => events.push(event) });
  t.after(() => store.close());
  take(store.create({ id, title: '资料任务', planned: { kind: 'date', date: '2026-10-19' } }));
  assert.deepEqual(take(store.notes.get({ taskId: id })), { taskId: id, revision: 1, markdown: '', attachments: [] });
  const markdown = '# 背景\n\n保留  空格与[链接](https://example.com)\n';
  const note = take(store.notes.save({ taskId: id, expectedRevision: 1, markdown }));
  assert.equal(note.markdown, markdown); assert.equal(note.revision, 2);
  assert.equal(events.at(-1)!.reason, 'notes');
  const conflict = store.notes.save({ taskId: id, expectedRevision: 1, markdown: '旧窗口' });
  assert.equal(!conflict.ok && conflict.error.code, 'CONFLICT');
  assert.deepEqual(take(store.notes.get({ taskId: id })), note);
  assert.deepEqual(take(store.notes.save({ taskId: id, expectedRevision: 2, markdown })), note);
  assert.equal(events.length, 2);
  let task = take(store.setRecurrence({ id, expectedRevision: 2,
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } } }));
  task = take(store.setCompleted({ id, expectedRevision: task.revision, completed: true }));
  assert.equal(task.canUndoRecurrence, true);
  assert.equal(take(store.notes.get({ taskId: id })).markdown, markdown);
  const edited = take(store.notes.save({ taskId: id, expectedRevision: task.revision, markdown: '更新背景' }));
  assert.equal(take(store.get({ id })).canUndoRecurrence, false);
  store.close();
  const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  assert.deepEqual(take(reopened.notes.get({ taskId: id })), edited);
});

import { writeFile, readFile, mkdir, readdir, truncate, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { detectAttachmentMediaType } from '../src/core/attachment-content';
import { TaskAttachments } from '../src/core/task-attachments';
import { AttachmentCoordinator } from '../src/core/attachment-coordinator';
import { AttachmentFiles, copyAttachment, inspectSource } from '../src/core/attachment-files';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { ATTACHMENT_MAX_BYTES } from '../src/contracts/task-notes';
import type { TestContext } from 'node:test';
const assetId = (n: number) => '52000000-0000-4000-8000-' + String(n).padStart(12, '0');
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const code = (result: Result<unknown>) => result.ok ? undefined : result.error.code;
async function setupFiles(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-attachments-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'data', 'workspace.sqlite'), root = path.join(dir, 'assets');
  const events: TaskChangedEvent[] = [];
  const store = new TaskStore({ databasePath, now: () => now, onChanged: (event) => events.push(event) });
  t.after(() => store.close());
  const coordinator = new AttachmentCoordinator(store.notes, root, () => now); await coordinator.initialize();
  const files = new TaskAttachments(store.notes, coordinator);
  take(store.create({ id, title: '附件任务', planned: { kind: 'date', date: '2026-10-19' } }));
  const source = path.join(dir, '原文件.png'); await writeFile(source, pixel);
  return { dir, databasePath, root, store, files, source, events };
}

test('managed attachment copy survives source deletion and restart, preview is byte-sniffed, save/removal is atomic', async (t) => {
  const { dir, databasePath, root, store, files, source } = await setupFiles(t);
  const imported = take(await files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '原文件.png', sourcePath: source }));
  assert.equal(imported.note.revision, 2); assert.equal(imported.note.attachments.length, 1);
  const asset = imported.note.attachments[0]!;
  assert.equal(asset.mediaType, 'image/png'); assert.equal(asset.sha256, createHash('sha256').update(pixel).digest('hex'));
  rmSync(source);
  let resolved = take(await files.resolveFile({ taskId: id, attachmentId: assetId(1) }));
  assert.deepEqual(await readFile(resolved.path), pixel);
  const body = `![图片](attachment:${asset.id})`;
  take(await files.save({ taskId: id, expectedRevision: 2, markdown: body }));
  // Removing only the Markdown image does not unlink the file.
  const withoutImage = take(await files.save({ taskId: id, expectedRevision: 3, markdown: '' }));
  assert.equal(withoutImage.note.attachments.length, 1);
  store.close();
  const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  const coordinator = new AttachmentCoordinator(reopened.notes, root); await coordinator.initialize();
  const restarted = new TaskAttachments(reopened.notes, coordinator);
  resolved = take(await restarted.resolveFile({ taskId: id, attachmentId: assetId(1) }));
  const exported = path.join(dir, '另存.png'); await copyAttachment(resolved.path, exported);
  assert.deepEqual(await readFile(exported), pixel);
  const removed = take(await restarted.save({ taskId: id, expectedRevision: 4, markdown: '保留正文', removeAttachmentIds: [asset.id] }));
  assert.equal(removed.cleanupPending, false); assert.equal(removed.note.markdown, '保留正文'); assert.deepEqual(removed.note.attachments, []);
  assert.equal(code(await restarted.resolveFile({ taskId: id, attachmentId: asset.id })), 'ATTACHMENT_NOT_FOUND');
  assert.deepEqual(await readdir(root), ['.staging']);
  assert.deepEqual(await readFile(exported), pixel);
});

test('copy checks regular files, actual size, selected-file fingerprint and file signatures', async (t) => {
  const { dir, root, files, source } = await setupFiles(t);
  const input = { taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '伪装.png', sourcePath: source };
  const selected = await inspectSource(source); await writeFile(source, 'changed');
  assert.equal(code(await files.importFile({ ...input, fingerprint: selected })), 'FILE_CHANGED');
  const linked = path.join(dir, 'link.png'); await symlink(source, linked);
  assert.equal(code(await files.importFile({ ...input, sourcePath: linked })), 'FILE_UNAVAILABLE');
  assert.equal(code(await files.importFile({ ...input, sourcePath: dir })), 'FILE_UNAVAILABLE');
  await truncate(source, ATTACHMENT_MAX_BYTES + 1);
  assert.equal(code(await files.importFile(input)), 'FILE_TOO_LARGE');
  await writeFile(source, '<svg onload="alert(1)"></svg>');
  const result = take(await files.importFile(input));
  assert.equal(result.note.attachments[0]!.mediaType, 'application/octet-stream');
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.equal(detectAttachmentMediaType(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00')), 'image/gif');
  assert.equal(detectAttachmentMediaType(Buffer.from([255, 216, 255])), 'image/jpeg');
  assert.equal(detectAttachmentMediaType(Buffer.from('RIFFxxxxWEBPVP8 ')), 'image/webp');
  assert.equal(detectAttachmentMediaType(Buffer.from('GIF')), 'application/octet-stream');
});

test('edits during file I/O conflict at publish and leave neither a visible attachment nor an orphan copy', async (t) => {
  const { root, files, source, store } = await setupFiles(t);
  const pending = files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '图片.png', sourcePath: source });
  await Promise.resolve();
  take(store.update({ id, expectedRevision: 1, changes: { title: '另一窗口编辑' } }));
  assert.equal(code(await pending), 'CONFLICT');
  assert.equal(take(store.notes.get({ taskId: id })).attachments.length, 0);
  assert.deepEqual(await readdir(root), ['.staging']);
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
});

test('SQL failure after file publication rolls back task and relation, and cleans the unpublished file', async (t) => {
  const { databasePath, root, files, source, store, events } = await setupFiles(t);
  const db = new Database(databasePath); t.after(() => db.close());
  db.exec("CREATE TRIGGER fail_attachment BEFORE INSERT ON task_attachments BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
  const result = await files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '图片.png', sourcePath: source });
  assert.equal(code(result), 'STORAGE_UNAVAILABLE');
  assert.equal(take(store.get({ id })).revision, 1); assert.equal(events.length, 1);
  assert.deepEqual(take(store.notes.get({ taskId: id })).attachments, []);
  assert.equal((db.prepare('SELECT count(*) AS n FROM assets').get() as { n: number }).n, 0);
  assert.deepEqual(await readdir(root), ['.staging']);
});

test('startup cleans both interrupted publication and partial staging while preserving ready referenced copies', async (t) => {
  const { databasePath, root, files, source, store } = await setupFiles(t);
  take(await files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '保留.png', sourcePath: source }));
  const disk = new AttachmentFiles(root); await disk.initialize();
  const copied = await disk.stage(assetId(2), source);
  take(store.notes.stage(id, 2, { id: assetId(2), originalName: '中断.png', ...copied, createdAt: now }));
  await disk.publish(assetId(2));
  await mkdir(path.join(root, '.staging', assetId(3))); await writeFile(path.join(root, '.staging', assetId(3), 'content'), 'partial');
  store.close();
  const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  const coordinator = new AttachmentCoordinator(reopened.notes, root); await coordinator.initialize();
  const restarted = new TaskAttachments(reopened.notes, coordinator);
  assert.deepEqual((await readdir(root)).sort(), ['.staging', assetId(1)].sort());
  assert.deepEqual(await readdir(path.join(root, '.staging')), []);
  assert.deepEqual(await readFile(take(await restarted.resolveFile({ taskId: id, attachmentId: assetId(1) })).path), pixel);
  assert.equal(take(reopened.notes.get({ taskId: id })).revision, 2);
});

test('attachment ownership and 50-file limit are enforced; stale or invalid removal preserves body and files', async (t) => {
  const { files, source, store } = await setupFiles(t);
  await writeFile(source, '');
  for (let n = 1; n <= 50; n++) {
    const note = take(await files.importFile({ taskId: id, expectedRevision: n, attachmentId: assetId(n), originalName: '空文件', sourcePath: source }));
    assert.equal(note.note.attachments.length, n);
  }
  assert.equal(code(await files.importFile({ taskId: id, expectedRevision: 51, attachmentId: assetId(51), originalName: '超额', sourcePath: source })), 'ATTACHMENT_LIMIT');
  const other = assetId(99); take(store.create({ id: other, title: '其他任务' }));
  assert.equal(code(await files.resolveFile({ taskId: other, attachmentId: assetId(1) })), 'ATTACHMENT_NOT_FOUND');
  assert.equal(code(await files.save({ taskId: id, expectedRevision: 1, markdown: '旧值', removeAttachmentIds: [assetId(1)] })), 'CONFLICT');
  assert.equal(code(await files.save({ taskId: id, expectedRevision: 51, markdown: '不能保存', removeAttachmentIds: [assetId(51)] })), 'ATTACHMENT_NOT_FOUND');
  const note = take(store.notes.get({ taskId: id })); assert.equal(note.markdown, ''); assert.equal(note.attachments.length, 50); assert.equal(note.revision, 51);
});

test('schema 4 upgrade preserves existing records and a failed schema 5 upgrade rolls back', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reipanel-notes-migrate-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new Database(path.join(dir, 'v4.sqlite')); t.after(() => db.close()); db.pragma('foreign_keys = ON');
  migrateTaskDatabase(db, taskMigrations.slice(0, 4));
  db.prepare('INSERT INTO tasks (id, title, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?)').run(id, '旧任务', now, now, 9);
  const before = db.prepare('SELECT * FROM tasks').all(); const history = db.prepare('SELECT * FROM schema_migrations').all();
  assert.throws(() => migrateTaskDatabase(db, [...taskMigrations.slice(0, 4), taskMigrations[4]! + '\nINSERT INTO absent_table VALUES(1);']));
  assert.equal(db.pragma('user_version', { simple: true }), 4); assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'task_notes'").get(), undefined);
  migrateTaskDatabase(db); assert.equal(db.pragma('user_version', { simple: true }), taskMigrations.length);
  // Schema 14 adds tasks.source_json, NULL for existing rows.
  assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before.map((row) => ({ ...(row as object), source_json: null })));
  assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version <= 4').all(), history);
});

test('final publication rejects a task revision changed after the attachment directory is published', async (t) => {
  const { databasePath, root, files, source, store, events } = await setupFiles(t);
  const rename = fsPromises.rename;
  const publishedDirectory = path.join(await fsPromises.realpath(root), assetId(1));
  let directoryPublished = false;
  t.mock.method(fsPromises, 'rename', async (from: Parameters<typeof rename>[0], destination: Parameters<typeof rename>[1]) => {
    await rename(from, destination);
    if (destination === publishedDirectory) {
      directoryPublished = true;
      take(store.update({ id, expectedRevision: 1, changes: { title: '发布期间的新编辑' } }));
    }
  });
  const result = await files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '图片.png', sourcePath: source });
  assert.equal(directoryPublished, true);
  assert.equal(code(result), 'CONFLICT');
  const task = take(store.get({ id })); assert.equal(task.title, '发布期间的新编辑'); assert.equal(task.revision, 2);
  assert.deepEqual(take(store.notes.get({ taskId: id })).attachments, []);
  assert.equal(events.filter((event) => event.reason === 'notes').length, 0);
  const db = new Database(databasePath, { readonly: true }); t.after(() => db.close());
  assert.equal((db.prepare('SELECT count(*) AS n FROM assets').get() as { n: number }).n, 0);
  assert.deepEqual(await readdir(root), ['.staging']);
  assert.deepEqual(await readFile(source), pixel);
});

test('failed physical deletion preserves the saved note and retries cleanup without another task edit', async (t) => {
  const { databasePath, root, files, source, store, events } = await setupFiles(t);
  take(await files.importFile({ taskId: id, expectedRevision: 1, attachmentId: assetId(1), originalName: '图片.png', sourcePath: source }));
  const remove = fsPromises.rm; let denyDeletion = true;
  const publishedDirectory = path.join(await fsPromises.realpath(root), assetId(1));
  t.mock.method(fsPromises, 'rm', async (...args: Parameters<typeof remove>) => {
    if (args[0] === publishedDirectory && denyDeletion)
      throw Object.assign(new Error('Injected deletion denial'), { code: 'EACCES' });
    return remove(...args);
  });
  const saved = take(await files.save({ taskId: id, expectedRevision: 2, markdown: '保留新的正文', removeAttachmentIds: [assetId(1)] }));
  assert.equal(saved.cleanupPending, true); assert.equal(saved.note.markdown, '保留新的正文');
  assert.equal(saved.note.revision, 3); assert.deepEqual(saved.note.attachments, []);
  assert.equal(code(await files.resolveFile({ taskId: id, attachmentId: assetId(1) })), 'ATTACHMENT_NOT_FOUND');
  assert.deepEqual(await readFile(path.join(root, assetId(1), 'content')), pixel);
  const db = new Database(databasePath, { readonly: true }); t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(assetId(1)), { state: 'deleting' });
  const eventCount = events.length; denyDeletion = false;
  const retried = take(await files.save({ taskId: id, expectedRevision: 3, markdown: '保留新的正文' }));
  assert.equal(retried.cleanupPending, false); assert.deepEqual(retried.note, saved.note);
  assert.equal(events.length, eventCount); assert.equal(take(store.get({ id })).revision, 3);
  assert.equal((db.prepare('SELECT count(*) AS n FROM assets').get() as { n: number }).n, 0);
  assert.deepEqual(await readdir(root), ['.staging']); assert.deepEqual(await readFile(source), pixel);
});
