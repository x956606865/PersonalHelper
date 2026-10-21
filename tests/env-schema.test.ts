import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `e2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test('schema 11 upgrades transactionally without changing prior rows or checksums', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 11));
    const now = '2026-10-20T01:00:00.000Z';
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), 'Keep', now, now);
    db.prepare('INSERT INTO today_task_orders VALUES(?,?,?,?)').run('2026-10-20', 'UTC', JSON.stringify([id(1)]), 2);
    const tables = ['tasks', 'today_task_orders', 'schema_migrations'];
    const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const failing = [...taskMigrations]; failing[11] += '\nINVALID SQL;';
    assert.throws(() => migrateTaskDatabase(db, failing));
    assert.equal(db.pragma('user_version', { simple: true }), 11);
    assert.deepEqual(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all()), before);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='env_targets'").get(), undefined);
    migrateTaskDatabase(db, taskMigrations.slice(0, 12));
    assert.equal(db.pragma('user_version', { simple: true }), 12);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=11').all(), before[2]);
    assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before[0]);
    assert.deepEqual(db.prepare('SELECT * FROM today_task_orders').all(), before[1]);
    assert.deepEqual(db.prepare('SELECT * FROM env_preferences').get(), { singleton: 1, later_wins: 0, revision: 1 });
  } finally { db.close(); }
});
test('env SQL enforces owner, location, names and immutable originals without null loopholes', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); migrateTaskDatabase(db);
  try {
    const now = '2026-10-20T01:00:00.000Z';
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'other',?,?)").run(id(1), 'Owner', now, now);
    const insert = db.prepare(`INSERT INTO env_targets(id,project_id,canonical_path,location_key,parent_path,parent_identity,
      initialization,revision,observation_revision,observed_json,accepted_json) VALUES(?,?,?,?,'/synthetic','1:2','pending',1,1,'{"state":"missing"}','{"state":"missing"}')`);
    assert.throws(() => insert.run(id(2), id(9), '/synthetic/.env', '1:2:.env'), /FOREIGN KEY/);
    insert.run(id(2), id(1), '/synthetic/.env', '1:2:.env');
    assert.throws(() => insert.run(id(3), id(1), '/synthetic/.env', '1:2:.env'), /UNIQUE/);
    const original = db.prepare('INSERT INTO env_originals VALUES(?,?,?,?)');
    for (const values of [[id(2), 'present', 'a'.repeat(64), null], [id(2), 'present', null, 3],
      [id(2), 'present', 'z'.repeat(64), 3], [id(2), 'absent-at-registration', 'a'.repeat(64), 3]])
      assert.throws(() => original.run(...values), /CHECK/);
    original.run(id(2), 'absent-at-registration', null, null);
    assert.throws(() => db.prepare('DELETE FROM env_originals WHERE target_id=?').run(id(2)), /IMMUTABLE/);
    assert.throws(() => db.prepare("UPDATE env_originals SET state='present',digest=?,bytes=3 WHERE target_id=?").run('a'.repeat(64), id(2)), /IMMUTABLE/);
    db.prepare('INSERT INTO env_configs VALUES(?,?,?,?,1)').run(id(4), id(2), 'one', 'A=1');
    assert.throws(() => db.prepare('INSERT INTO env_configs VALUES(?,?,?,?,1)').run(id(5), id(2), 'one', 'A=2'), /UNIQUE/);
  } finally { db.close(); }
});
