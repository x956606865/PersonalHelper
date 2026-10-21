import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';

const id = (n: number) => `5ea00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-10-21T01:00:00.000Z';

test('schema 14 adds task sources and release tables transactionally, leaving existing task values intact', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 13));
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)').run(id(1), 'Keep', now, now);
    const before = db.prepare('SELECT * FROM tasks').all() as Record<string, unknown>[];
    const history = db.prepare('SELECT * FROM schema_migrations').all();
    const failing = [...taskMigrations]; failing[13] += '\nINVALID SQL;';
    assert.throws(() => migrateTaskDatabase(db, failing));
    assert.equal(db.pragma('user_version', { simple: true }), 13);
    assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before, 'the added column must roll back too');
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='release_volumes'").get(), undefined);
    migrateTaskDatabase(db, taskMigrations.slice(0, 14));
    assert.equal(db.pragma('user_version', { simple: true }), 14);
    assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before.map(row => ({ ...row, source_json: null })));
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=13').all(), history);
    assert.deepEqual(db.prepare('SELECT singleton, url, first_access_date, list_created, revision FROM release_source').all(),
      [{ singleton: 1, url: null, first_access_date: null, list_created: 0, revision: 1 }]);
  } finally { db.close(); }
});

test('release SQL keeps addresses to Google, ties tasks to volumes, and survives task removal without regeneration', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); migrateTaskDatabase(db);
  try {
    for (const url of ['https://example.com/a.ics', 'https://calendar.google.com/calendar/ical/x/public/basic.ics'])
      assert.throws(() => db.prepare('UPDATE release_source SET url = ?').run(url), /CHECK/);
    db.prepare('UPDATE release_source SET url = ?').run('https://calendar.google.com/calendar/ical/x%40group.calendar.google.com/private-abc/basic.ics');
    assert.throws(() => db.prepare("INSERT INTO release_source (singleton, revision) VALUES (2, 1)").run(), /CHECK|UNIQUE/);
    assert.throws(() => db.prepare("UPDATE release_source SET first_access_date = '2026-02-30'").run(), /CHECK/);
    assert.throws(() => db.prepare("INSERT INTO tasks(id,title,created_at,updated_at,source_json) VALUES(?,?,?,?,'[]')").run(id(1), 't', now, now), /CHECK/);
    db.prepare(`INSERT INTO tasks(id,title,created_at,updated_at,source_json) VALUES(?,?,?,?,?)`)
      .run(id(1), '某作品 14', now, now, JSON.stringify({ kind: 'release', volumeId: id(2), canceled: false }));
    const volume = db.prepare(`INSERT INTO release_volumes (id, volume_key, title, volume, release_date, state, edition_confirmed, excluded,
      task_id, task_generated, revision) VALUES (?, ?, '某作品', '14', '2026-11-06', ?, 0, 0, ?, ?, 1)`);
    assert.throws(() => volume.run(id(2), 'k', 'scheduled', id(1), 0), /CHECK/);
    assert.throws(() => volume.run(id(2), 'k', 'pending', null, 0), /CHECK/);
    assert.throws(() => volume.run(id(2), 'k', 'scheduled', id(9), 1), /FOREIGN KEY/);
    volume.run(id(2), 'k', 'scheduled', id(1), 1);
    assert.throws(() => volume.run(id(3), 'k', 'scheduled', null, 0), /UNIQUE/);
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id(1));
    assert.deepEqual(db.prepare('SELECT task_id, task_generated FROM release_volumes').get(), { task_id: null, task_generated: 1 });
  } finally { db.close(); }
});
