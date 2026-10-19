import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

// Use the pinned Electron's Node runtime and a real worker; no production database is opened.
if (isMainThread) {
  assert.ok(process.versions.electron, 'Run through npm run test:task-schema.');
  const worker = new Worker(__filename, { workerData: { schemaPath: path.resolve('src/core/schema/0001-tasks.sql') } });
  worker.once('message', (report: unknown) => console.log(JSON.stringify(report, null, 2)));
  worker.once('error', (error) => { console.error(error); process.exitCode = 1; });
  worker.once('exit', (code) => { if (code !== 0) process.exitCode = code; });
} else {
  const sql = readFileSync((workerData as { schemaPath: string }).schemaPath, 'utf8');
  const id = (n = 1) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const timestamp = '2026-10-19T01:00:00.000Z';
  const checks: string[] = [];
  let sqliteVersion = '';
  const check = (name: string, run: (db: Database.Database) => void) => {
    const db = new Database(':memory:');
    try {
      sqliteVersion = (db.prepare('SELECT sqlite_version() AS version').get() as { version: string }).version;
      db.transaction(() => db.exec(sql))();
      run(db); checks.push(name);
    } finally { db.close(); }
  };
  const insert = (db: Database.Database, overrides: Record<string, string | number | null> = {}) => {
    const row = { id: id(), title: '任务', created_at: timestamp, updated_at: timestamp, ...overrides };
    const columns = Object.keys(row);
    // Keys are fixed by these tests, never supplied by an application caller.
    return db.prepare(`INSERT INTO tasks (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
  };
  check('valid date variants, late planning and Unicode titles persist', (db) => {
    insert(db, { title: '🙂'.repeat(500), planned_kind: 'date', planned_date: '2026-10-21', due_kind: 'date', due_date: '2026-10-19' });
    insert(db, { id: id(2), planned_kind: 'datetime', planned_instant: timestamp, planned_time_zone: 'Asia/Taipei' });
    insert(db, { id: id(3) });
    assert.equal((db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n, 3);
  });
  check('both date unions reject null traps and contradictory columns', (db) => {
    for (const prefix of ['planned', 'due']) {
      const invalid = [
        { kind: 'date' }, { kind: 'date', date: '2026-02-29' }, { kind: 'date', date: '2026-02-30' },
        { kind: 'date', date: '0000-01-01' }, { kind: 'date', date: 'not-a-date' },
        { kind: 'date', date: '2026-10-19', time_zone: 'UTC' },
        { kind: 'none', date: '2026-10-19' }, { kind: 'datetime', instant: timestamp },
        { kind: 'datetime', instant: '2026-02-30T01:00:00.000Z', time_zone: 'UTC' },
        { kind: 'datetime', instant: timestamp, time_zone: '' },
        { kind: 'datetime', instant: timestamp, time_zone: 'UTC', date: '2026-10-19' },
      ];
      for (const fields of invalid) {
        const values = Object.fromEntries(Object.entries(fields).map(([key, value]) => [`${prefix}_${key}`, value]));
        assert.throws(() => insert(db, values), /CHECK constraint failed/, JSON.stringify(values));
      }
    }
  });
  check('timestamps reject malformed values, impossible dates and alternate encodings', (db) => {
    for (const column of ['created_at', 'updated_at', 'completed_at']) {
      for (const value of ['bad', '2026-02-30T01:00:00.000Z', '2026-10-19T24:00:00.000Z',
        '2026-10-19T01:00:00Z', '2026-10-19T09:00:00.000+08:00', '0000-01-01T00:00:00.000Z']) {
        assert.throws(() => insert(db, { [column]: value }), /CHECK constraint failed/);
      }
    }
  });
  check('identity, title, revision and STRICT constraints reject invalid writes', (db) => {
    const invalid: Record<string, string | number | null>[] = [{ id: 'bad' }, { title: '' }, { title: ' padded ' }, { title: 'x\0y' },
      { title: '🙂'.repeat(501) }, { revision: 0 }, { revision: 1.5 }, { revision: 9007199254740992 }];
    for (const values of invalid) {
      assert.throws(() => insert(db, values));
    }
    insert(db);
    assert.throws(() => insert(db), /UNIQUE constraint failed/);
    assert.equal((db.prepare('SELECT revision FROM tasks').get() as { revision: number }).revision, 1);
  });
  check('failed multi-write transactions leave no partial tasks', (db) => {
    assert.throws(() => db.transaction(() => { insert(db); insert(db, { id: id(2), title: '' }); })());
    assert.equal((db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n, 0);
  });
  check('revision-guarded completion changes once and preserves dates', (db) => {
    insert(db, { planned_kind: 'date', planned_date: '2026-10-19' });
    const save = db.prepare('UPDATE tasks SET completed_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
    assert.equal(save.run(timestamp, id(), 1).changes, 1);
    assert.equal(save.run(null, id(), 1).changes, 0);
    assert.equal((db.prepare('SELECT planned_date FROM tasks').get() as { planned_date: string }).planned_date, '2026-10-19');
    assert.equal(save.run(null, id(), 2).changes, 1);
  });
  check('SQLite keyset ordering matches the contract across tied creation times', (db) => {
    for (let n = 1; n <= 5; n++) insert(db, { id: id(n), completed_at: n === 3 ? timestamp : null });
    const first = db.prepare('SELECT id FROM tasks WHERE completed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 2').all() as { id: string }[];
    const next = db.prepare('SELECT id FROM tasks WHERE completed_at IS NULL AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 2')
      .all(timestamp, first.at(-1)!.id) as { id: string }[];
    assert.deepEqual([...first, ...next].map((row) => row.id), [id(5), id(4), id(2), id(1)]);
  });
  parentPort!.postMessage({ ok: true, runtime: { electron: process.versions.electron, node: process.versions.node, sqlite: sqliteVersion }, worker: true, checks });
}
