import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import { TaskNotesStore } from '../src/core/task-notes-store';

const id = (n: number) => `82000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-19T01:00:00.000Z';
test('migration seven preserves version six content, rolls back failures and protects all four image owners', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 6));
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), '任务', now, now);
    db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)').run(id(2), '项目', 'other', now, now);
    db.prepare('INSERT INTO project_notes(project_id,markdown) VALUES(?,?)').run(id(2), '保留项目内容');
    db.prepare('INSERT INTO project_documents(id,project_id,title,title_search,markdown,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(id(3), id(2), '文档', '文档', '保留文档', now, now);
    const history = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    assert.throws(() => migrateTaskDatabase(db, [...taskMigrations.slice(0, 6), 'CREATE TABLE temporary_probe(id); SELECT * FROM missing_probe;']));
    assert.equal(db.pragma('user_version', { simple: true }), 6);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='temporary_probe'").get(), undefined);
    migrateTaskDatabase(db, taskMigrations.slice(0, 7));
    assert.equal(db.pragma('user_version', { simple: true }), 7);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=6 ORDER BY version').all(), history);
    assert.deepEqual(db.prepare('SELECT markdown FROM project_notes').get(), { markdown: '保留项目内容' });
    assert.deepEqual(db.prepare('SELECT markdown FROM project_documents').get(), { markdown: '保留文档' });
    const insertEvent = db.prepare(`INSERT INTO calendar_events(id,project_id,title,markdown,time_kind,start_date,end_date,created_at,updated_at)
      VALUES(?,?,?,'','all-day',?,?,?,?)`);
    insertEvent.run(id(4), id(2), '跨日', '2026-10-19', '2026-10-21', now, now);
    insertEvent.run(id(5), null, '单日', '2026-10-19', '2026-10-19', now, now);
    assert.throws(() => insertEvent.run(id(6), null, '倒序', '2026-10-19', '2026-10-18', now, now), /CHECK/);
    assert.throws(() => insertEvent.run(id(6), null, '无效日期', '2026-02-29', '2026-03-01', now, now), /CHECK/);
    assert.throws(() => db.prepare("UPDATE calendar_events SET time_kind='timed' WHERE id=?").run(id(4)), /CHECK/);
    const insertTimed = db.prepare(`INSERT INTO calendar_events(id,title,markdown,time_kind,start_instant,end_instant,time_zone,created_at,updated_at)
      VALUES(?,'定时','','timed',?,?,'Asia/Taipei',?,?)`);
    assert.throws(() => insertTimed.run(id(6), now, now, now, now), /CHECK/);
    assert.throws(() => insertTimed.run(id(6), now, '2026-02-29T01:00:00.000Z', now, now), /CHECK/);
    insertTimed.run(id(6), now, '2026-10-20T01:00:00.000Z', now, now);
    const asset = db.prepare('INSERT INTO assets(id,original_name,byte_length,media_type,sha256,created_at,state) VALUES(?,?,?,?,?,?,?)');
    const addAsset = (n: number, media = 'image/png', state = 'ready') => asset.run(id(n), '图.png', 70, media, 'a'.repeat(64), now, state);
    const own = db.prepare('INSERT INTO calendar_event_images(event_id,asset_id) VALUES(?,?)');
    addAsset(10); own.run(id(4), id(10));
    for (const [table, column, owner] of [['task_attachments', 'task_id', id(1)], ['project_note_attachments', 'project_id', id(2)],
      ['document_attachments', 'document_id', id(3)]] as const) {
      assert.throws(() => db.prepare(`INSERT INTO ${table}(${column},asset_id) VALUES(?,?)`).run(owner, id(10)), /ATTACHMENT_ALREADY_OWNED/);
    }
    addAsset(11); db.prepare('INSERT INTO task_attachments(task_id,asset_id) VALUES(?,?)').run(id(1), id(11));
    assert.throws(() => own.run(id(4), id(11)), /ATTACHMENT_ALREADY_OWNED/);
    addAsset(12, 'application/octet-stream'); assert.throws(() => own.run(id(4), id(12)), /CALENDAR_IMAGE_TYPE/);
    addAsset(13, 'image/png', 'staging'); assert.throws(() => own.run(id(4), id(13)), /ATTACHMENT_NOT_READY/);
    assert.throws(() => db.prepare("UPDATE assets SET state='deleting' WHERE id=?").run(id(10)), /ATTACHMENT_REFERENCED/);
    assert.throws(() => db.prepare("UPDATE assets SET media_type='application/octet-stream' WHERE id=?").run(id(10)), /ASSET_METADATA_IMMUTABLE|CALENDAR_IMAGE_TYPE/);
    assert.throws(() => db.prepare('UPDATE calendar_event_images SET event_id=? WHERE asset_id=?').run(id(5), id(10)), /ATTACHMENT_OWNER_IMMUTABLE/);
    for (let n = 20; n < 69; n++) { addAsset(n); own.run(id(4), id(n)); }
    addAsset(69); assert.throws(() => own.run(id(4), id(69)), /ATTACHMENT_LIMIT/);
    assert.throws(() => db.prepare('DELETE FROM calendar_events WHERE id=?').run(id(4)), /FOREIGN KEY/);
    assert.throws(() => db.prepare('DELETE FROM projects WHERE id=?').run(id(2)), /FOREIGN KEY/);
    db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id(70), '仅有关联日程的项目', 'other', now, now);
    insertEvent.run(id(71), id(70), '日程独立外键保护', '2026-10-19', '2026-10-19', now, now);
    assert.throws(() => db.prepare('DELETE FROM projects WHERE id=?').run(id(70)), /FOREIGN KEY/);
    assert.equal(db.prepare('DELETE FROM calendar_events WHERE id=?').run(id(71)).changes, 1);
    assert.equal(db.prepare('DELETE FROM projects WHERE id=?').run(id(70)).changes, 1);
    // Production opens the store only after all migrations have completed.
    migrateTaskDatabase(db);
    const notes = new TaskNotesStore(db, () => { throw new Error('No task lookup needed'); },
      (work) => db.transaction(() => work(() => {}, []))(), (work) => db.transaction(work)(), () => now);
    assert.deepEqual(notes.cleanupCandidates('startup'), { ok: true, value: [id(12), id(13), id(69)] });
    assert.deepEqual(notes.finishCleanup(id(10)), { ok: true, value: true });
    assert.deepEqual(db.prepare('SELECT state FROM assets WHERE id=?').get(id(10)), { state: 'ready' });
  } finally { db.close(); }
});

test('schema ten upgrades version nine without rewriting data or checksums and enforces aggregate project references', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 9));
    db.prepare(`INSERT INTO calendar_events(id,title,markdown,time_kind,start_date,end_date,created_at,updated_at)
      VALUES(?,'Original','Markdown','all-day','2026-10-19','2026-10-21',?,?)`).run(id(1), now, now);
    const before = db.prepare('SELECT * FROM calendar_events').all();
    const history = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrateTaskDatabase(db); migrateTaskDatabase(db);
    assert.equal(db.pragma('user_version', { simple: true }), 21);
    assert.deepEqual(db.prepare('SELECT * FROM calendar_events').all(), before);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=9 ORDER BY version').all(), history);
    assert.throws(() => migrateTaskDatabase(db, taskMigrations.map((sql, i) => i === 8 ? sql + '\n-- changed' : sql)), /CHECKSUM/);
    assert.throws(() => db.prepare('INSERT INTO calendar_event_recurrences VALUES(?,?)').run(id(99), '{}'), /FOREIGN KEY/);
    assert.throws(() => db.prepare('INSERT INTO calendar_event_recurrences VALUES(?,?)').run(id(1), 'invalid'), /CHECK/);
    db.prepare('INSERT INTO calendar_event_recurrences VALUES(?,?)').run(id(1), '{}');
    assert.throws(() => db.prepare('INSERT INTO calendar_event_recurrence_projects VALUES(?,?)').run(id(1), id(99)), /FOREIGN KEY/);
    db.prepare('INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,?,?,?)').run(id(2), 'Referenced', 'other', now, now);
    db.prepare('INSERT INTO calendar_event_recurrence_projects VALUES(?,?)').run(id(1), id(2));
    assert.throws(() => db.prepare('DELETE FROM projects WHERE id=?').run(id(2)), /FOREIGN KEY/);
    db.prepare('DELETE FROM calendar_events WHERE id=?').run(id(1));
    assert.deepEqual(db.prepare('SELECT * FROM calendar_event_recurrences').all(), []);
    assert.deepEqual(db.prepare('SELECT * FROM calendar_event_recurrence_projects').all(), []);
    assert.equal(db.prepare('DELETE FROM projects WHERE id=?').run(id(2)).changes, 1);
  } finally { db.close(); }
});
