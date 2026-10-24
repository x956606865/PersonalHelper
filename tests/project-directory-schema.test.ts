import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5ef10000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-22T01:00:00.000Z';

test('schema 16 adds an optional absolute project directory and keeps existing projects', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 15));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'software',?,?)").run(id(1), 'Panel', now, now);
    const before = db.prepare('SELECT * FROM projects').all();
    const history = db.prepare('SELECT * FROM schema_migrations').all();
    migrateTaskDatabase(db, taskMigrations.slice(0, 16));
    assert.equal(db.pragma('user_version', { simple: true }), 16);
    assert.deepEqual(db.prepare('SELECT * FROM projects').all(), before.map(row => ({ ...(row as object), directory: null })));
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version <= 15').all(), history);
    const set = db.prepare('UPDATE projects SET directory = ? WHERE id = ?');
    for (const bad of ['relative/path', '/', '/a\0b']) assert.throws(() => set.run(bad, id(1)), /CHECK/, bad);
    set.run('/Users/me/work/panel', id(1));
    set.run(null, id(1));
  } finally { db.close(); }
});
