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

test('schema 23 keeps existing project services and their actions separate from independent services', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 22));
    db.prepare("INSERT INTO projects(id,name,category,created_at,updated_at) VALUES(?,?,'software',?,?)").run(id(1), 'Panel', now, now);
    db.prepare(`INSERT INTO services(id,project_id,name,start_command,directory,ports_json,position,revision,auto_start)
      VALUES(?,?,'Existing','npm start','/work','[3000]',2,3,1)`).run(id(2), id(1));
    db.prepare("INSERT INTO service_actions(id,service_id,name,command,position) VALUES(?,?,'Check','pwd',0)").run(id(3), id(2));
    const before = db.prepare('SELECT * FROM services WHERE id=?').get(id(2)) as object;

    migrateTaskDatabase(db, taskMigrations.slice(0, 23));
    assert.deepEqual(db.prepare('SELECT * FROM services WHERE id=?').get(id(2)), { ...before, linked_project_id: null });
    assert.deepEqual(db.prepare('SELECT id FROM service_actions WHERE service_id=?').all(id(2)), [{ id: id(3) }]);
    const add = db.prepare(`INSERT INTO services(id,project_id,linked_project_id,name,start_command,directory,ports_json,position,revision)
      VALUES(?,?,?,'Tunnel','ssh -N host','/work','[]',0,1)`);
    add.run(id(4), null, id(1));
    add.run(id(5), null, null);
    assert.throws(() => add.run(id(6), id(1), id(1)), /CHECK/);
    const list = db.prepare('SELECT id FROM services WHERE project_id IS ? ORDER BY id');
    assert.deepEqual(list.all(id(1)), [{ id: id(2) }]);
    assert.deepEqual(list.all(null), [{ id: id(4) }, { id: id(5) }]);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally { db.close(); }
});
