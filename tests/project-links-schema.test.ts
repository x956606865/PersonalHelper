import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5ef40000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-24T01:00:00.000Z';

test('schema 18 gives existing projects an empty link list and only stores JSON arrays', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 17));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'software',?,?)").run(id(1), 'Panel', now, now);
    const before = db.prepare('SELECT * FROM projects').all();
    migrateTaskDatabase(db);
    assert.equal(db.pragma('user_version', { simple: true }), 22);
    assert.deepEqual(db.prepare('SELECT * FROM projects').all(), before.map(row => ({ ...(row as object), links_json: '[]' })));
    const update = db.prepare('UPDATE projects SET links_json = ? WHERE id = ?');
    assert.throws(() => update.run('{}', id(1)), /CHECK/);
    assert.throws(() => update.run('not json', id(1)), /CHECK/);
  } finally { db.close(); }
});
