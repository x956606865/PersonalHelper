import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `d2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-20T01:00:00.000Z', date = '2026-10-20';

test('schema 10 upgrades without changing task, recurrence, attachment or migration history', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 10));
    db.prepare('INSERT INTO tasks(id,title,planned_kind,planned_date,created_at,updated_at) VALUES(?,?,?, ?,?,?)')
      .run(id(1), 'Existing', 'date', date, now, now);
    const state = { rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'never' } },
      anchorDate: date, anchorTime: null, companion: null, scheduledDate: date, completedCount: 0, ended: false };
    db.prepare('INSERT INTO task_recurrences(task_id,state_json,undo_json) VALUES(?,?,NULL)').run(id(1), JSON.stringify(state));
    db.prepare("INSERT INTO assets(id,original_name,byte_length,media_type,sha256,created_at,state) VALUES(?,?,?,'image/png',?,?,'ready')")
      .run(id(2), 'keep.png', 12, 'a'.repeat(64), now);
    db.prepare('INSERT INTO task_attachments(task_id,asset_id) VALUES(?,?)').run(id(1), id(2));
    const tables = ['tasks', 'task_recurrences', 'assets', 'task_attachments'];
    const original = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const history = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrateTaskDatabase(db);
    assert.equal(db.pragma('user_version', { simple: true }), 21);
    // Schema 14 adds tasks.source_json, NULL for existing rows.
    assert.deepEqual(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all()),
      original.map((rows, n) => n === 0 ? rows.map(row => ({ ...(row as object), source_json: null })) : rows));
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version <= 10 ORDER BY version').all(), history);
    assert.deepEqual(db.prepare('SELECT * FROM today_task_orders').all(), []);
    const allHistory = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrateTaskDatabase(db);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(), allHistory);
    assert.throws(() => migrateTaskDatabase(db, taskMigrations.slice(0, 10)), /VERSION_TOO_NEW/);
    const changed = [...taskMigrations]; changed[9] += '\n-- changed';
    assert.throws(() => migrateTaskDatabase(db, changed), /CHECKSUM/);
  } finally { db.close(); }
});

test('ordering records require valid date, array JSON, safe persisted revision and unique literal context', () => {
  const db = new Database(':memory:'); migrateTaskDatabase(db);
  try {
    const insert = db.prepare('INSERT INTO today_task_orders(date,time_zone,task_ids_json,revision) VALUES(?,?,?,?)');
    for (const args of [[date, 'UTC', '{}', 1], [date, 'UTC', 'broken', 1], [date, 'UTC', '[]', 0],
      [date, 'UTC', '[]', Number.MAX_SAFE_INTEGER + 1], ['2026-02-30', 'UTC', '[]', 1], [date, '', '[]', 1]])
      assert.throws(() => insert.run(...args), /constraint|malformed JSON/i);
    insert.run(date, 'UTC', JSON.stringify([id(1)]), 1);
    assert.throws(() => insert.run(date, 'UTC', '[]', 2), /UNIQUE/);
    insert.run(date, 'utc', '[]', 1);
    assert.equal((db.prepare('SELECT count(*) AS count FROM today_task_orders').get() as { count: number }).count, 2);
  } finally { db.close(); }
});
