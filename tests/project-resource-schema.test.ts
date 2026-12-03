import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { TaskNotesStore } from '../src/core/task-notes-store';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T01:00:00.000Z';
test('migration six preserves old notes and enforces project resource ownership', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 5));
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), '父任务', now, now);
    db.prepare('INSERT INTO task_notes(task_id,markdown) VALUES(?,?)').run(id(1), '旧备注');
    migrateTaskDatabase(db);
    assert.equal(db.pragma('user_version', { simple: true }), taskMigrations.length);
    assert.deepEqual(db.prepare('SELECT markdown FROM task_notes').get(), { markdown: '旧备注' });
    const project = db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)');
    project.run(id(2), '项目', 'other', now, now); project.run(id(3), '另一项目', 'other', now, now);
    db.prepare('UPDATE tasks SET project_id=? WHERE id=?').run(id(2), id(1));
    db.prepare('INSERT INTO project_documents(id,project_id,title,title_search,markdown,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(id(4), id(2), '文档', '文档', '正文', now, now);
    const milestone = db.prepare('INSERT INTO milestones(id,project_id,title,target_date,created_at,updated_at) VALUES(?,?,?,?,?,?)');
    milestone.run(id(5), id(2), '阶段目标', '2028-02-29', now, now);
    assert.throws(() => milestone.run(id(6), id(2), '非法日期', '2026-02-29', now, now), /CHECK/);
    db.prepare('INSERT INTO milestone_tasks(milestone_id,task_id) VALUES(?,?)').run(id(5), id(1));
    assert.throws(() => db.prepare('UPDATE tasks SET project_id=? WHERE id=?').run(id(3), id(1)), /MILESTONE_PROJECT_MISMATCH/);
    assert.throws(() => db.prepare('UPDATE milestones SET project_id=? WHERE id=?').run(id(3), id(5)), /MILESTONE_PROJECT_IMMUTABLE/);
    const asset = db.prepare('INSERT INTO assets(id,original_name,byte_length,media_type,sha256,created_at,state) VALUES(?,?,?,?,?,?,?)');
    asset.run(id(7), 'a.txt', 1, 'application/octet-stream', 'a'.repeat(64), now, 'ready');
    db.prepare('INSERT INTO project_note_attachments(project_id,asset_id) VALUES(?,?)').run(id(2), id(7));
    assert.throws(() => db.prepare('INSERT INTO task_attachments(task_id,asset_id) VALUES(?,?)').run(id(1), id(7)), /ATTACHMENT_ALREADY_OWNED/);
    assert.throws(() => db.prepare('INSERT INTO document_attachments(document_id,asset_id) VALUES(?,?)').run(id(4), id(7)), /ATTACHMENT_ALREADY_OWNED/);
    assert.throws(() => db.prepare("UPDATE assets SET state='deleting' WHERE id=?").run(id(7)), /ATTACHMENT_REFERENCED/);
    asset.run(id(8), 'b.txt', 1, 'application/octet-stream', 'b'.repeat(64), now, 'staging');
    assert.throws(() => db.prepare('INSERT INTO document_attachments(document_id,asset_id) VALUES(?,?)').run(id(4), id(8)), /ATTACHMENT_NOT_READY/);
    const notes = new TaskNotesStore(db, () => { throw new Error('No task lookup needed for cleanup'); },
      (work) => db.transaction(() => work(() => {}, []))(), (work) => db.transaction(work)(), () => now);
    assert.deepEqual(notes.cleanupCandidates('startup'), { ok: true, value: [id(8)] });
    assert.deepEqual(notes.finishCleanup(id(8)), { ok: true, value: true });
    assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id=?').get(id(7)), { state: 'ready' });
    for (let n = 10; n < 60; n++) {
      asset.run(id(n), '附件.txt', 1, 'application/octet-stream', 'c'.repeat(64), now, 'ready');
      db.prepare('INSERT INTO document_attachments(document_id,asset_id) VALUES(?,?)').run(id(4), id(n));
    }
    asset.run(id(60), '超限.txt', 1, 'application/octet-stream', 'c'.repeat(64), now, 'ready');
    assert.throws(() => db.prepare('INSERT INTO document_attachments(document_id,asset_id) VALUES(?,?)').run(id(4), id(60)), /ATTACHMENT_LIMIT/);
    assert.throws(() => db.prepare('DELETE FROM projects WHERE id=?').run(id(2)), /FOREIGN KEY/);
    db.prepare('DELETE FROM milestones WHERE id=?').run(id(5));
    assert.equal((db.prepare('SELECT count(*) AS n FROM milestone_tasks').get() as {n:number}).n, 0);
    assert.equal((db.prepare('SELECT count(*) AS n FROM tasks').get() as {n:number}).n, 1);
  } finally { db.close(); }
});

test('migration twenty backfills existing document text without revising or reclassifying user content', () => {
  const db = new Database(':memory:');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 19));
    db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)').run(id(1), '试点', 'other', now, now);
    db.prepare('INSERT INTO project_documents(id,project_id,title,title_search,markdown,created_at,updated_at,revision) VALUES(?,?,?,?,?,?,?,?)')
      .run(id(2), id(1), '方案', '方案', '兼容性迁移', now, now, 7);
    migrateTaskDatabase(db);
    assert.deepEqual(db.prepare('SELECT revision, category, module FROM project_documents WHERE id=?').get(id(2)),
      { revision: 7, category: 'general', module: '' });
    assert.equal(db.prepare("SELECT markdown FROM project_document_search WHERE project_document_search MATCH ?").pluck().get('"兼容性"'), '兼容性迁移');
  } finally { db.close(); }
});
