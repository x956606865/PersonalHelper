import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';
import type { ContentOwner } from '../src/contracts/project-content';
import { ATTACHMENT_MAX_BYTES } from '../src/contracts/task-notes';
import type { Attachment } from '../src/contracts/task-notes';

const id = (n: number) => '61000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-10-19T03:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: Result<unknown>): string => { if (result.ok) assert.fail('Expected rejection'); return result.error.code; };
const candidate = (n: number): Attachment => ({ id: id(n), originalName: '资料.png', byteLength: 12,
  mediaType: 'image/png', sha256: 'a'.repeat(64), createdAt: now });
function setup(t: TestContext) {
  const root = path.resolve('.cache/project-content-unit'); mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, 'fixture-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite');
  const events: CoreChangeEvent[] = []; let timestamp = now;
  const store = new TaskStore({ databasePath, now: () => timestamp, onChanged: (event) => events.push(event),
    onOrganizationChanged: (event) => events.push(event), onResourceChanged: (event) => events.push(event) });
  t.after(() => store.close());
  take(store.createProject({ id: id(1), name: '项目 A' }));
  return { store, content: store.projectContent, databasePath, events, advance: () => { timestamp = '2026-10-20T03:00:00.000Z'; } };
}

test('project Markdown persists verbatim, shares project CAS, and unchanged saves emit no event', (t) => {
  const { store, content, databasePath, events } = setup(t);
  assert.deepEqual(take(content.getNote({ projectId: id(1) })),
    { kind: 'project', projectId: id(1), revision: 1, markdown: '', attachments: [] });
  const markdown = '# 背景\n\n保留  空格、中文与[链接](https://example.com)\n';
  const saved = take(content.saveNote({ projectId: id(1), expectedRevision: 1, markdown }));
  assert.equal(saved.markdown, markdown); assert.equal(saved.revision, 2);
  assert.equal(take(store.getProject({ id: id(1) })).revision, 2);
  assert.deepEqual(events.at(-1), { type: 'project.changed', projectId: id(1), revision: 2, reason: 'notes' });
  const count = events.length;
  assert.deepEqual(take(content.saveNote({ projectId: id(1), expectedRevision: 2, markdown })), saved);
  assert.equal(events.length, count);
  assert.equal(code(content.saveNote({ projectId: id(1), expectedRevision: 1, markdown })), 'PROJECT_CONFLICT');
  take(store.updateProject({ id: id(1), expectedRevision: 2, changes: { name: '项目新名称' } }));
  assert.equal(code(content.saveNote({ projectId: id(1), expectedRevision: 2, markdown: '旧窗口' })), 'PROJECT_CONFLICT');
  const current = take(content.get({ kind: 'project', id: id(1) })); assert.equal(current.revision, 3);
  assert.equal(current.markdown, markdown);
  store.close(); const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  assert.deepEqual(take(reopened.projectContent.getNote({ projectId: id(1) })), current);
});

test('documents allow duplicate trimmed titles, keep independent revisions, and persist Markdown and no-ops', (t) => {
  const { store, content, events, databasePath, advance } = setup(t);
  const markdown = '正文\n\n  保留格式\n';
  const first = take(content.createDocument({ id: id(11), projectId: id(1), title: '  同名文档  ', markdown }));
  assert.equal(first.title, '同名文档'); assert.equal(first.markdown, markdown); assert.equal(first.revision, 1);
  const second = take(content.createDocument({ id: id(12), projectId: id(1), title: '同名文档' }));
  assert.equal(second.markdown, ''); assert.equal(take(store.getProject({ id: id(1) })).revision, 1);
  assert.equal(code(content.createDocument({ id: id(11), projectId: id(1), title: '重复 ID' })), 'DOCUMENT_ALREADY_EXISTS');
  take(content.saveNote({ projectId: id(1), expectedRevision: 1, markdown: '项目说明' }));
  const count = events.length; advance();
  assert.deepEqual(take(content.updateDocument({ id: first.id, expectedRevision: 1,
    changes: { title: ' 同名文档 ', markdown, removeAttachmentIds: [] } })), first);
  assert.equal(events.length, count);
  const updated = take(content.updateDocument({ id: first.id, expectedRevision: 1, changes: { title: '更新标题' } }));
  assert.equal(updated.revision, 2); assert.equal(updated.createdAt, first.createdAt); assert.notEqual(updated.updatedAt, first.updatedAt);
  assert.equal(updated.markdown, markdown); assert.equal(take(store.getProject({ id: id(1) })).revision, 2);
  assert.deepEqual(take(content.get({ kind: 'document', id: second.id })), second);
  assert.equal(code(content.updateDocument({ id: first.id, expectedRevision: 1, changes: { title: updated.title } })), 'DOCUMENT_CONFLICT');
  assert.deepEqual(events.at(-1), { type: 'project-document.changed', documentId: first.id,
    projectId: id(1), revision: 2, reason: 'updated' });
  store.close(); const reopened = new TaskStore({ databasePath }); t.after(() => reopened.close());
  assert.deepEqual(take(reopened.projectContent.getDocument({ id: first.id })), updated);
});

test('document lists return metadata ordered by updated time/id and use bound normalized title substring cursors', (t) => {
  const { store, content, advance } = setup(t);
  take(store.createProject({ id: id(2), name: '项目 B' }));
  for (const [n, title] of [[11, 'ＡＢＣ Guide'], [12, 'abc guide'], [13, 'Elsewhere'], [14, '100%_literal']] as const)
    take(content.createDocument({ id: id(n), projectId: id(1), title, markdown: 'secret body abc' }));
  take(content.createDocument({ id: id(20), projectId: id(2), title: 'abc' }));
  let page = take(content.listDocuments({ projectId: id(1), query: 'ＡｂＣ', limit: 1 }));
  assert.deepEqual(page.items.map((item) => item.id), [id(12)]);
  assert.deepEqual(Object.keys(page.items[0]!).sort(), ['createdAt', 'id', 'projectId', 'revision', 'title', 'updatedAt']);
  assert.equal(page.nextCursor?.query, 'abc');
  const last = take(content.listDocuments({ projectId: id(1), query: 'ABC', limit: 1, cursor: page.nextCursor }));
  assert.deepEqual(last.items.map((item) => item.id), [id(11)]); assert.equal(last.nextCursor, null);
  assert.equal(code(content.listDocuments({ projectId: id(2), query: 'abc', cursor: page.nextCursor })), 'VALIDATION_ERROR');
  assert.equal(code(content.listDocuments({ projectId: id(1), query: 'guide', cursor: page.nextCursor })), 'VALIDATION_ERROR');
  assert.deepEqual(take(content.listDocuments({ projectId: id(1), query: 'secret' })).items, []);
  assert.deepEqual(take(content.listDocuments({ projectId: id(1), query: '%_' })).items.map((item) => item.id), [id(14)]);
  advance(); take(content.updateDocument({ id: id(11), expectedRevision: 1, changes: { markdown: 'changed' } }));
  page = take(content.listDocuments({ projectId: id(1), limit: 2 }));
  assert.deepEqual(page.items.map((item) => item.id), [id(11), id(14)]);
  assert.deepEqual(take(content.listDocuments({ projectId: id(1), cursor: page.nextCursor })).items.map((item) => item.id), [id(13), id(12)]);
  take(content.updateDocument({ id: id(11), expectedRevision: 2, changes: { title: '改名' } }));
  assert.deepEqual(take(content.listDocuments({ projectId: id(1), query: 'abc' })).items.map((item) => item.id), [id(12)]);
});

test('archived projects still allow note edits and document creation, update, and deletion', (t) => {
  const { store, content } = setup(t);
  const project = take(store.setProjectArchived({ id: id(1), expectedRevision: 1, archived: true }));
  take(content.saveNote({ projectId: project.id, expectedRevision: project.revision, markdown: '归档后说明' }));
  const doc = take(content.createDocument({ id: id(11), projectId: project.id, title: '归档后创建' }));
  take(content.updateDocument({ id: doc.id, expectedRevision: 1, changes: { markdown: '归档后修改' } }));
  assert.equal(take(content.listDocuments({ projectId: project.id })).items.length, 1);
  assert.deepEqual(take(content.deleteDocument({ id: doc.id, expectedRevision: 2 })), { id: doc.id, projectId: project.id });
  assert.equal(take(store.getProject({ id: project.id })).status, 'archived');
});

test('attachments have global IDs and owner-scoped resolution; removals and document deletion mark only their assets', (t) => {
  const { store, content, databasePath, events } = setup(t);
  take(store.create({ id: id(21), title: '保留任务', projectId: id(1) }));
  take(store.notes.stage(id(21), 1, candidate(101))); take(store.notes.publish(id(21), 1, id(101)));
  take(content.createDocument({ id: id(11), projectId: id(1), title: '待删文档' }));
  const project: ContentOwner = { kind: 'project', id: id(1) }, document: ContentOwner = { kind: 'document', id: id(11) };
  assert.equal(code(content.checkImport(project, 1, id(101))), 'CONTENT_ATTACHMENT_ALREADY_EXISTS');
  const before = events.length;
  take(content.stage(project, 1, candidate(102)));
  assert.deepEqual(take(content.get(project)).attachments, []); assert.equal(events.length, before);
  assert.equal(code(content.stage(document, 1, candidate(102))), 'CONTENT_ATTACHMENT_ALREADY_EXISTS');
  take(content.publish(project, 1, id(102)));
  assert.equal(code(content.resolve({ owner: document, attachmentId: id(102) })), 'CONTENT_ATTACHMENT_NOT_FOUND');
  take(content.stage(document, 1, candidate(103))); take(content.publish(document, 1, id(103)));
  assert.deepEqual(events.at(-1), { type: 'project-document.changed', documentId: document.id,
    projectId: project.id, revision: 2, reason: 'attachment' });
  assert.deepEqual(take(content.resolve({ owner: document, attachmentId: id(103) })), candidate(103));
  assert.equal(code(store.notes.checkImport(id(21), 2, id(103))), 'ATTACHMENT_ALREADY_EXISTS');
  const marked = take(content.updateDocument({ id: document.id, expectedRevision: 2,
    changes: { markdown: `![资料](attachment:${id(103)})` } }));
  const unmarked = take(content.updateDocument({ id: document.id, expectedRevision: marked.revision, changes: { markdown: '' } }));
  assert.equal(unmarked.attachments.length, 1);
  assert.equal(code(content.updateDocument({ id: document.id, expectedRevision: unmarked.revision,
    changes: { markdown: '不能保存', removeAttachmentIds: [id(103), id(102)] } })), 'CONTENT_ATTACHMENT_NOT_FOUND');
  assert.deepEqual(take(content.getDocument({ id: document.id })), unmarked);
  take(content.stage(document, unmarked.revision, candidate(104)));
  const attached = take(content.publish(document, unmarked.revision, id(104)));
  const removed = take(content.updateDocument({ id: document.id, expectedRevision: attached.revision,
    changes: { markdown: '保留文档正文', removeAttachmentIds: [id(103)] } }));
  assert.equal(removed.markdown, '保留文档正文'); assert.equal(removed.revision, attached.revision + 1);
  assert.deepEqual(removed.attachments.map((asset) => asset.id), [id(104)]);
  assert.equal(code(content.deleteDocument({ id: document.id, expectedRevision: 1 })), 'DOCUMENT_CONFLICT');
  const projectBefore = take(store.getProject({ id: project.id })), taskBefore = take(store.get({ id: id(21) }));
  assert.deepEqual(take(content.deleteDocument({ id: document.id, expectedRevision: removed.revision })), { id: document.id, projectId: project.id });
  assert.deepEqual(events.at(-1), { type: 'project-document.changed', documentId: document.id,
    projectId: project.id, revision: removed.revision + 1, reason: 'deleted' });
  assert.deepEqual(take(store.getProject({ id: project.id })), projectBefore); assert.deepEqual(take(store.get({ id: id(21) })), taskBefore);
  assert.equal(code(content.getDocument({ id: document.id })), 'DOCUMENT_NOT_FOUND');
  const db = new Database(databasePath, { readonly: true }); t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(103)), { state: 'deleting' });
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(104)), { state: 'deleting' });
  assert.deepEqual(db.prepare('SELECT * FROM document_attachments').all(), []);
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(101)), { state: 'ready' });
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(102)), { state: 'ready' });
  take(content.saveNote({ projectId: project.id, expectedRevision: 2, markdown: '保留正文', removeAttachmentIds: [id(102)] }));
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(102)), { state: 'deleting' });
  assert.deepEqual(take(content.get(project)).attachments, []);
});

test('project and document publication rechecks revisions and rolls back failed relation writes without events', (t) => {
  const { content, databasePath, events } = setup(t);
  take(content.createDocument({ id: id(11), projectId: id(1), title: '文档' }));
  const owners: ContentOwner[] = [{ kind: 'project', id: id(1) }, { kind: 'document', id: id(11) }];
  for (const [index, owner] of owners.entries()) {
    take(content.stage(owner, 1, candidate(101 + index)));
    if (owner.kind === 'project') take(content.saveNote({ projectId: owner.id, expectedRevision: 1, markdown: '新说明' }));
    else take(content.updateDocument({ id: owner.id, expectedRevision: 1, changes: { markdown: '新文档' } }));
    const count = events.length;
    assert.equal(code(content.publish(owner, 1, id(101 + index))), owner.kind === 'project' ? 'PROJECT_CONFLICT' : 'DOCUMENT_CONFLICT');
    assert.equal(events.length, count); assert.deepEqual(take(content.get(owner)).attachments, []);
  }
  const db = new Database(databasePath); t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT state FROM assets ORDER BY id').all(), [{ state: 'staging' }, { state: 'staging' }]);
  db.exec("CREATE TRIGGER fail_document_attachment BEFORE INSERT ON document_attachments BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
  const count = events.length;
  assert.equal(code(content.publish(owners[1]!, 2, id(102))), 'STORAGE_UNAVAILABLE');
  assert.equal(events.length, count); assert.equal(take(content.get(owners[1]!)).revision, 2);
  assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id = ?').get(id(102)), { state: 'staging' });
});

test('both content kinds enforce 50 attachments and the common 100 MiB candidate limit', (t) => {
  const { content } = setup(t);
  take(content.createDocument({ id: id(11), projectId: id(1), title: '文档' }));
  const owners: ContentOwner[] = [{ kind: 'project', id: id(1) }, { kind: 'document', id: id(11) }];
  for (const [index, owner] of owners.entries()) {
    assert.equal(code(content.stage(owner, 1, { ...candidate(999), byteLength: ATTACHMENT_MAX_BYTES + 1 })), 'VALIDATION_ERROR');
    for (let n = 0; n < 50; n++) {
      const asset = candidate(100 + index * 100 + n);
      take(content.checkImport(owner, n + 1, asset.id)); take(content.stage(owner, n + 1, asset));
      const published = take(content.publish(owner, n + 1, asset.id));
      assert.equal(published.attachments.length, n + 1); assert.equal(published.revision, n + 2);
    }
    assert.equal(code(content.checkImport(owner, 51, id(999))), 'CONTENT_ATTACHMENT_LIMIT');
    assert.equal(code(content.stage(owner, 51, candidate(999))), 'CONTENT_ATTACHMENT_LIMIT');
  }
});

test('content entrypoints validate strict inputs and report missing owners', (t) => {
  const { content } = setup(t); const owner: ContentOwner = { kind: 'project', id: id(1) };
  for (const input of [null, { projectId: 'bad' }, { projectId: id(1), extra: true }]) assert.equal(code(content.getNote(input)), 'VALIDATION_ERROR');
  assert.equal(code(content.saveNote({ projectId: id(1), expectedRevision: 1, markdown: '\0' })), 'VALIDATION_ERROR');
  assert.equal(code(content.createDocument({ id: id(11), projectId: id(1), title: ' ' })), 'VALIDATION_ERROR');
  assert.equal(code(content.createDocument({ id: id(11), projectId: id(1), title: 'x', extra: true })), 'VALIDATION_ERROR');
  assert.equal(code(content.updateDocument({ id: id(11), expectedRevision: 1, changes: {} })), 'VALIDATION_ERROR');
  assert.equal(code(content.getDocument({ id: id(11), extra: true })), 'VALIDATION_ERROR');
  assert.equal(code(content.deleteDocument({ id: id(11), expectedRevision: 0 })), 'VALIDATION_ERROR');
  assert.equal(code(content.listDocuments({ projectId: id(1), limit: 0 })), 'VALIDATION_ERROR');
  assert.equal(code(content.get({ ...owner, extra: true } as never)), 'VALIDATION_ERROR');
  assert.equal(code(content.checkImport(owner, 0, id(101))), 'VALIDATION_ERROR');
  assert.equal(code(content.stage({ kind: 'unknown', id: id(1) } as never, 1, candidate(101))), 'VALIDATION_ERROR');
  assert.equal(code(content.stage(owner, 0, candidate(101))), 'VALIDATION_ERROR');
  assert.equal(code(content.publish(owner, 1, 'bad')), 'VALIDATION_ERROR');
  assert.equal(code(content.resolve({ owner, attachmentId: id(101), extra: true })), 'VALIDATION_ERROR');
  assert.equal(code(content.getNote({ projectId: id(99) })), 'PROJECT_NOT_FOUND');
  assert.equal(code(content.listDocuments({ projectId: id(99) })), 'PROJECT_NOT_FOUND');
  assert.equal(code(content.createDocument({ id: id(11), projectId: id(99), title: 'x' })), 'PROJECT_NOT_FOUND');
  assert.equal(code(content.getDocument({ id: id(99) })), 'DOCUMENT_NOT_FOUND');
  assert.equal(code(content.get({ kind: 'document', id: id(99) })), 'DOCUMENT_NOT_FOUND');
});

test('knowledge documents filter by project, category, module and literal multi-term substrings with stable cursors', t => {
  const { store, content } = setup(t);
  const projectId = id(1), otherProject = id(2);
  take(store.createProject({ id: otherProject, name: '另一个项目' }));
  for (const [n, owner] of [[11, projectId], [12, projectId], [13, otherProject]] as const) {
    take(content.createDocument({ id: id(n), projectId: owner, title: '订单复盘', markdown: 'Pagination 分页时出现重复订单。',
      category: 'bugfix', module: '订单服务' }));
  }
  const search = { projectId, scope: 'content', category: 'bugfix', module: '订单服务', query: 'nation 分页', limit: 1 };
  const first = take(content.listDocuments(search));
  assert.equal(first.items[0]?.id, id(12)); assert.match(first.items[0]!.snippet!, /分页/);
  const next = take(content.listDocuments({ ...search, cursor: first.nextCursor }));
  assert.equal(next.nextCursor, null); assert.equal(next.items[0]?.id, id(11));
  assert.equal(code(content.listDocuments({ ...search, category: 'diagram', cursor: first.nextCursor })), 'VALIDATION_ERROR');
  assert.equal(code(content.getDocument({ id: id(13), projectId })), 'DOCUMENT_NOT_FOUND');
  assert.equal(code(content.updateDocument({ id: id(13), projectId, expectedRevision: 1, changes: { title: '另一个标题' } })), 'DOCUMENT_NOT_FOUND');
  take(content.updateDocument({ id: id(12), projectId, expectedRevision: 1, changes: { markdown: '修复通过', category: 'design' } }));
  assert.deepEqual(take(content.listDocuments({ ...search, limit: 20 })).items.map(item => item.id), [id(11)]);
  assert.equal(take(content.listDocuments({ projectId, scope: 'content', query: '修复通过' })).items[0]?.id, id(12));
  take(content.deleteDocument({ id: id(12), expectedRevision: 2 }));
  assert.deepEqual(take(content.listDocuments({ projectId, scope: 'content', query: '修复通过' })).items, []);
});

test('schema 21 retains the current revision of a pre-versioned document as its first historical snapshot', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 20));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'software',?,?)").run(id(1), '归档项目', now, now);
    db.prepare(`INSERT INTO project_documents(id,project_id,title,title_search,markdown,revision,created_at,updated_at)
      VALUES(?,?,'文档','文档','旧正文',7,?,?)`).run(id(2), id(1), now, now);
    db.prepare(`INSERT INTO assets(id,original_name,byte_length,media_type,sha256,created_at,state)
      VALUES(?,'图例.png',12,'image/png',?,?,'ready')`).run(id(3), 'a'.repeat(64), now);
    db.prepare('INSERT INTO document_attachments(document_id,asset_id) VALUES(?,?)').run(id(2), id(3));
    migrateTaskDatabase(db);
    assert.deepEqual(db.prepare('SELECT revision,source,markdown,updated_at FROM project_document_versions').all(),
      [{ revision: 7, source: 'legacy', markdown: '旧正文', updated_at: now }]);
    assert.deepEqual(db.prepare('SELECT * FROM project_document_version_assets').all(), [{ document_id: id(2), revision: 7, asset_id: id(3) }]);
  } finally { db.close(); }
});
