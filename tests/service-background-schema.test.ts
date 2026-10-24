import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5ef30000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-24T01:00:00.000Z';

test('schema 17 keeps existing services as foreground and enforces the background rules', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 16));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'software',?,?)").run(id(1), 'Panel', now, now);
    db.prepare(`INSERT INTO services(id,project_id,name,start_command,stop_command,directory,ports_json,position,revision)
      VALUES(?,?,'API','npm run dev',NULL,'/work/api','[3000]',0,1)`).run(id(2), id(1));
    const before = db.prepare('SELECT * FROM services').all();
    migrateTaskDatabase(db, taskMigrations.slice(0, 17));
    assert.equal(db.pragma('user_version', { simple: true }), 17);
    assert.deepEqual(db.prepare('SELECT * FROM services').all(),
      before.map(row => ({ ...(row as object), kind: 'foreground', status_command: null, env_json: '{"variables":[],"path":[]}' })));

    const insert = db.prepare(`INSERT INTO services(id,project_id,name,kind,start_command,stop_command,status_command,directory,ports_json,position,revision)
      VALUES(?,?,'T',?,'./t.sh start',?,?,'/work','[]',1,1)`);
    // SERVICE-R39: a background service needs a stop command and either ports or a status command.
    assert.throws(() => insert.run(id(3), id(1), 'background', null, './t.sh status'), /service kind/);
    assert.throws(() => insert.run(id(3), id(1), 'background', './t.sh stop', null), /service kind/);
    assert.throws(() => insert.run(id(3), id(1), 'foreground', null, './t.sh status'), /service kind/);
    insert.run(id(3), id(1), 'background', './t.sh stop', './t.sh status');
    assert.throws(() => db.prepare('UPDATE services SET stop_command = NULL WHERE id = ?').run(id(3)), /service kind/);
    assert.throws(() => db.prepare("UPDATE services SET env_json = '[]' WHERE id = ?").run(id(2)), /CHECK/);
  } finally { db.close(); }
});
