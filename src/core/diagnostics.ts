import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isMainThread, threadId } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { migrate, spikeMigrations } from './migrations';
import type { CoreReport, DiagnosticCheck } from '../contracts/diagnostics';

function openDatabase(filename: string): Database.Database {
  const db = new Database(filename, { timeout: 2000 });
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function runDiagnostics(databasePath: string): { report: CoreReport; close: () => void } {
  mkdirSync(dirname(databasePath), { recursive: true });
  let db = openDatabase(databasePath);
  try {
    const checks: DiagnosticCheck[] = [];
    const check = (name: string, detail: string, test: () => void) => {
      try {
        test();
        checks.push({ name, passed: true, detail });
      } catch (error) {
        checks.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) });
      }
    };

    check('核心线程', `SQLite 在工作线程 ${threadId} 中运行`, () => {
      assert.equal(isMainThread, false);
      assert.ok(threadId > 0);
    });
    check('数据库配置', 'WAL / foreign_keys=ON / synchronous=FULL / busy_timeout=2000ms', () => {
      assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
      assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
      assert.equal(db.pragma('synchronous', { simple: true }), 2);
      assert.equal(db.pragma('busy_timeout', { simple: true }), 2000);
    });

    // An incompatible/corrupt database fails initialization; never delete/recreate it.
    migrate(db);
    check('顺序迁移与重复启动', '两个迁移执行后再次运行无变化', () => {
      migrate(db);
      assert.equal(db.pragma('user_version', { simple: true }), spikeMigrations.length);
      assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'spike_children'").pluck().get(), 1);
    });
    check('迁移失败回滚', '故意失败的第三次迁移不留下新表或版本变化', () => {
      assert.throws(() => migrate(db, [...spikeMigrations,
        'CREATE TABLE spike_failed (id INTEGER); INSERT INTO spike_missing VALUES (1);']),
      /no such table/);
      assert.equal(db.pragma('user_version', { simple: true }), spikeMigrations.length);
      assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'spike_failed'").pluck().get(), 0);
    });
    check('较新数据库保护', '拒绝旧代码打开较新的 schema，不执行降级', () => {
      const rollback = new Error('probe rollback');
      assert.throws(() => db.transaction(() => {
        db.pragma('user_version = 999');
        assert.throws(() => migrate(db), /DATABASE_VERSION_TOO_NEW/);
        throw rollback;
      })(), (error) => error === rollback);
      assert.equal(db.pragma('user_version', { simple: true }), spikeMigrations.length);
    });

    const id = randomUUID();
    check('读写与约束', '插入/读取/更新/删除；外键、唯一、CHECK 约束均拒绝非法写入', () => {
      db.transaction(() => {
        db.prepare('INSERT INTO spike_parents (id, label) VALUES (?, ?)').run(id, id);
        assert.throws(() => db.prepare('INSERT INTO spike_parents VALUES (?, ?)').run(`${id}-duplicate`, id),
          { code: 'SQLITE_CONSTRAINT_UNIQUE' });
        assert.throws(() => db.prepare('INSERT INTO spike_children (id, parent_id) VALUES (?, ?)').run(id, 'missing'),
          { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
        assert.throws(() => db.prepare('INSERT INTO spike_children VALUES (?, ?, 2)').run(id, id),
          { code: 'SQLITE_CONSTRAINT_CHECK' });
        db.prepare('INSERT INTO spike_children (id, parent_id) VALUES (?, ?)').run(id, id);
        db.prepare('UPDATE spike_children SET completed = 1 WHERE id = ?').run(id);
        assert.equal(db.prepare('SELECT completed FROM spike_children WHERE id = ?').pluck().get(id), 1);
        db.prepare('DELETE FROM spike_children WHERE id = ?').run(id);
        db.prepare('DELETE FROM spike_parents WHERE id = ?').run(id);
        assert.equal(db.prepare('SELECT count(*) FROM spike_parents WHERE id = ?').pluck().get(id), 0);
      })();
    });
    check('事务回滚', '同一事务中后续失败，前面的写入也撤销', () => {
      const rollbackId = randomUUID();
      assert.throws(() => db.transaction(() => {
        db.prepare('INSERT INTO spike_parents VALUES (?, ?)').run(rollbackId, rollbackId);
        db.prepare('INSERT INTO spike_children (id, parent_id) VALUES (?, ?)').run(rollbackId, 'missing');
      })(), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
      assert.equal(db.prepare('SELECT count(*) FROM spike_parents WHERE id = ?').pluck().get(rollbackId), 0);
    });

    type State = { token: string; launches: number };
    const state = db.transaction(() => {
      db.prepare(`INSERT INTO spike_state (id, token, launches) VALUES (1, ?, 1)
        ON CONFLICT(id) DO UPDATE SET launches = launches + 1`).run(randomUUID());
      return db.prepare('SELECT token, launches FROM spike_state WHERE id = 1').get() as State;
    })();
    db.close();
    db = openDatabase(databasePath);
    check('关闭后重开持久化', `已保存验证计数 ${state.launches}；跨应用重启另由 smoke 脚本核对`, () => {
      assert.deepEqual(db.prepare('SELECT token, launches FROM spike_state WHERE id = 1').get(), state);
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    });

    return {
      report: {
        checks,
        sqliteVersion: String(db.prepare('SELECT sqlite_version()').pluck().get()),
        driverVersion: require('better-sqlite3/package.json').version as string,
        threadId, databasePath,
        schemaVersion: Number(db.pragma('user_version', { simple: true })),
        journalMode: String(db.pragma('journal_mode', { simple: true })),
        launchNumber: state.launches,
        persistenceToken: state.token,
        nativeModules: Object.keys(require.cache).filter((name) => name.endsWith('.node')),
      },
      close: () => { if (db.open) db.close(); },
    };
  } catch (error) {
    if (db.open) db.close();
    throw error;
  }
}
