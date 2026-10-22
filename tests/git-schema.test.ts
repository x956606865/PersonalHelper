import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5ee00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-21T01:00:00.000Z';

test('schema 15 adds Git registrations transactionally and keeps earlier data and checksums', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 14));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'other',?,?)").run(id(1), 'Owner', now, now);
    const tables = ['projects', 'release_source', 'schema_migrations'];
    const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const failing = [...taskMigrations]; failing[14] += '\nINVALID SQL;';
    assert.throws(() => migrateTaskDatabase(db, failing));
    assert.equal(db.pragma('user_version', { simple: true }), 14);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='git_repositories'").get(), undefined);
    migrateTaskDatabase(db, taskMigrations.slice(0, 15));
    assert.equal(db.pragma('user_version', { simple: true }), 15);
    assert.deepEqual(tables.slice(0, 2).map(table => db.prepare(`SELECT * FROM ${table}`).all()), before.slice(0, 2));
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=14').all(), before[2]);
  } finally { db.close(); }
});

test('Git SQL ties registrations to projects, requires absolute roots and allows each root once', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); migrateTaskDatabase(db);
  try {
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'other',?,?)").run(id(1), 'Owner', now, now);
    const insert = db.prepare('INSERT INTO git_repositories (id, project_id, name, root, revision) VALUES (?, ?, ?, ?, 1)');
    assert.throws(() => insert.run(id(2), id(9), 'repo', '/work/repo'), /FOREIGN KEY/);
    for (const [name, root] of [[' repo', '/work/repo'], ['', '/work/repo'], ['repo', 'work/repo'], ['repo', '/']])
      assert.throws(() => insert.run(id(2), id(1), name, root), /CHECK/, `${name} ${root}`);
    insert.run(id(2), id(1), 'repo', '/work/repo');
    assert.throws(() => insert.run(id(3), id(1), 'again', '/work/repo'), /UNIQUE/);
    assert.throws(() => db.prepare('DELETE FROM projects WHERE id = ?').run(id(1)), /FOREIGN KEY/);
  } finally { db.close(); }
});
