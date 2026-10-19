import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { HolidayStore } from '../src/core/holiday-store';
import { holidayDatasetVersion, parseHolidayDataset } from '../src/core/holiday-data';
import { holidaySeeds } from '../src/core/holiday-seeds';
import { migrateTaskDatabase, taskMigrations } from '../src/core/task-migrations';
import migration from '../src/core/schema/0009-holidays.sql';
import type { CoreChangeEvent, ResourcePorts } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';

const now = '2026-10-20T03:00:00.000Z', later = '2026-10-21T03:00:00.000Z';
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: 'STORAGE_UNAVAILABLE',
  writeOutcome: 'not_committed', message: 'Fixture transaction rolled back.' } });
function connect(databasePath: string) {
  const db = new Database(databasePath); db.pragma('foreign_keys = ON');
  migrateTaskDatabase(db, [...taskMigrations.slice(0, 8), migration]);
  const observer = new Database(databasePath, { readonly: true }), events: CoreChangeEvent[] = [];
  const ports: ResourcePorts = { db, now: () => now, findProject: () => unavailable(), findTask: () => unavailable(),
    read: (work) => { try { return db.transaction(work)(); } catch { return unavailable(); } },
    transaction: (work) => {
      const pending: CoreChangeEvent[] = [];
      try {
        db.exec('BEGIN IMMEDIATE'); const result = work(() => {}, pending);
        db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
        if (result.ok) for (const event of pending) {
          assert.equal(db.inTransaction, false);
          if (event.type === 'holidays.changed') assert.ok(observer.prepare('SELECT year FROM holiday_years WHERE year=?').get(event.year));
          events.push(event);
        }
        return result;
      } catch { if (db.inTransaction) db.exec('ROLLBACK'); return unavailable(); }
    },
  };
  return { store: new HolidayStore(ports), db, events, close() { if (observer.open) observer.close(); if (db.open) db.close(); } };
}
function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-holiday-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, 'workspace.sqlite'), fixture = connect(databasePath);
  t.after(fixture.close); return { ...fixture, databasePath };
}
const revised = () => parseHolidayDataset({ year: 2026, papers: ['https://www.gov.cn/zhengce/content/202511/content_7046381.htm'],
  days: [{ date: '2026-02-14', name: '春节修订', isOffDay: false }] }, 2026);

test('schema nine preserves user data and rejects incoherent annual cache rows', () => {
  const db = new Database(':memory:');
  try {
    migrateTaskDatabase(db, taskMigrations.slice(0, 8));
    db.prepare('INSERT INTO tasks(id,title,created_at,updated_at) VALUES(?,?,?,?)')
      .run('95000000-0000-4000-8000-000000000001', '保留任务', now, now);
    const before = db.prepare('SELECT * FROM tasks').all(), history = db.prepare('SELECT * FROM schema_migrations').all();
    migrateTaskDatabase(db, [...taskMigrations.slice(0, 8), migration]);
    assert.equal(db.pragma('user_version', { simple: true }), 9);
    assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), before);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations WHERE version<=8').all(), history);
    assert.throws(() => db.prepare('INSERT INTO holiday_years(year,origin) VALUES(2027,?)').run('remote'), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO holiday_years(year,last_error) VALUES(2027,?)').run('network'), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO holiday_years(year) VALUES(0)').run(), /CHECK/);
  } finally { db.close(); }
});

test('query is read-only; seeding is explicit, idempotent, persistent and does not overwrite revisions', async (t) => {
  const { store, db, close, databasePath } = setup(t);
  const query = { startDate: '2026-02-14', endDate: '2026-02-16' };
  assert.equal(take(store.query(query)).days[0]!.kind, 'unknown');
  assert.deepEqual(db.prepare('SELECT * FROM holiday_years').all(), []);
  take(store.seed()); const seeded = take(store.query(query));
  assert.equal(seeded.days[0]!.kind, 'makeup-workday'); assert.equal(seeded.days[2]!.kind, 'holiday');
  take(store.seed()); assert.deepEqual(take(store.query(query)), seeded);
  const data = revised(); take(store.replaceYear(data, await holidayDatasetVersion(data), now));
  take(store.seed()); const changed = take(store.query(query));
  assert.equal(changed.days[0]!.name, '春节修订'); assert.equal(changed.days[2]!.kind, 'weekday');
  close(); const reopened = connect(databasePath); t.after(reopened.close); take(reopened.store.seed());
  assert.deepEqual(take(reopened.store.query(query)), changed);
});

test('replacement atomically removes old overrides and no-op checks preserve content time and origin', async (t) => {
  const { store, events, db } = setup(t); take(store.seed());
  const seed = holidaySeeds[1]!, before = take(store.readYears([2026]))[0]!;
  const checked = take(store.replaceYear(seed.data, seed.version, now));
  assert.equal(checked.updatedAt, before.status.updatedAt); assert.equal(checked.origin, 'bundled');
  assert.equal(checked.lastCheckedAt, now); assert.equal(checked.lastError, null);
  assert.deepEqual(events.at(-1), { type: 'holidays.changed', year: 2026, reason: 'checked' });
  const data = revised(), version = await holidayDatasetVersion(data);
  const updated = take(store.replaceYear(data, version, later));
  assert.equal(updated.updatedAt, later); assert.equal(updated.origin, 'remote'); assert.equal(updated.version, version);
  assert.deepEqual(events.at(-1), { type: 'holidays.changed', year: 2026, reason: 'updated' });
  assert.deepEqual(take(store.readYears([2026]))[0]!.data, data);
  const count = events.length;
  db.exec("CREATE TRIGGER fail_holiday_update BEFORE UPDATE ON holiday_years BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const failed = store.replaceYear(seed.data, seed.version, later);
  assert.equal(failed.ok, false); assert.deepEqual(take(store.readYears([2026]))[0]!.data, data); assert.equal(events.length, count);
});

test('failed checks preserve cached data and persist missing metadata; recovery clears the error', (t) => {
  const { store, close, databasePath } = setup(t); take(store.seed());
  const before = take(store.readYears([2026]))[0]!;
  const failed = take(store.recordFailure(2026, 'network', now));
  assert.deepEqual(failed, { ...before.status, lastCheckedAt: now, lastError: 'network' });
  const missing = take(store.recordFailure(2027, 'not-found', now));
  assert.equal(missing.availability, 'missing'); assert.equal(missing.lastError, 'not-found');
  close(); const reopened = connect(databasePath); t.after(reopened.close);
  const records = take(reopened.store.readYears([2026, 2027, 2028]));
  assert.deepEqual(records[0]!.data, before.data); assert.deepEqual(records[0]!.status, failed);
  assert.deepEqual(records[1]!.status, missing); assert.equal(records[2]!.data, null);
  assert.equal(records[2]!.status.lastCheckedAt, null);
  const recovered = take(reopened.store.replaceYear(holidaySeeds[1]!.data, holidaySeeds[1]!.version, later));
  assert.equal(recovered.lastError, null); assert.equal(recovered.updatedAt, before.status.updatedAt);
});
