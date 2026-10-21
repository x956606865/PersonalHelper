import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5e200000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-21T01:00:00.000Z';

test('schema 13 upgrades transactionally without changing tasks, env rows or prior checksums', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 12));
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), 'Keep', now, now);
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'other',?,?)").run(id(2), 'Owner', now, now);
    db.prepare('UPDATE env_preferences SET later_wins=1, revision=2').run();
    const tables = ['tasks', 'projects', 'env_preferences', 'schema_migrations'];
    const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const failing = [...taskMigrations]; failing[12] += '\nINVALID SQL;';
    assert.throws(() => migrateTaskDatabase(db, failing));
    assert.equal(db.pragma('user_version', { simple: true }), 12);
    assert.deepEqual(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all()), before);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='services'").get(), undefined);
    migrateTaskDatabase(db, taskMigrations.slice(0, 13));
    assert.equal(db.pragma('user_version', { simple: true }), 13);
    assert.deepEqual(tables.slice(0, 3).map(table => db.prepare(`SELECT * FROM ${table}`).all()), before.slice(0, 3));
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=12').all(), before[3]);
  } finally { db.close(); }
});

test('service SQL enforces owners, command shape, group leaders and restricts deleting referenced rows', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); migrateTaskDatabase(db);
  try {
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'other',?,?)").run(id(1), 'Owner', now, now);
    const service = db.prepare(`INSERT INTO services(id,project_id,name,start_command,stop_command,directory,ports_json,position,revision)
      VALUES(?,?,?,?,?,?,?,0,1)`);
    assert.throws(() => service.run(id(2), id(9), 'API', 'npm run dev', null, '/tmp', '[]'), /FOREIGN KEY/);
    for (const values of [[' API', 'npm run dev', null, '/tmp', '[]'], ['API', '   ', null, '/tmp', '[]'], ['API', 'npm', '', '/tmp', '[]'],
      ['API', 'npm', null, 'relative', '[]'], ['API', 'npm', null, '/tmp', '{}'], ['API', 'npm', null, '/tmp', 'not json']])
      assert.throws(() => service.run(id(2), id(1), ...values), /CHECK|JSON/);
    service.run(id(2), id(1), 'API', 'npm run dev', null, '/tmp', '[3000]');
    db.prepare('INSERT INTO service_actions(id,service_id,name,command,position) VALUES(?,?,?,?,0)').run(id(3), id(2), 'Build', 'npm run build');
    const record = db.prepare(`INSERT INTO service_runs(run_id,service_id,action_id,session_id,pid,pgid,start_marker,stop_command,started_at)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    assert.throws(() => record.run(id(4), id(2), null, id(5), 10, 11, 'Tue', null, now), /CHECK/);
    assert.throws(() => record.run(id(4), id(2), id(3), id(5), 10, 10, 'Tue', 'stop', now), /CHECK/);
    assert.throws(() => record.run(id(4), id(2), id(9), id(5), 10, 10, 'Tue', null, now), /FOREIGN KEY/);
    record.run(id(4), id(2), id(3), id(5), 10, 10, 'Tue', null, now);
    assert.throws(() => db.prepare('DELETE FROM service_actions WHERE id=?').run(id(3)), /FOREIGN KEY/);
    assert.throws(() => db.prepare('DELETE FROM services WHERE id=?').run(id(2)), /FOREIGN KEY/);
  } finally { db.close(); }
});
