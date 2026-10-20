import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';

test('new and existing database directories and SQLite sidecars are private before env persistence', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-env-permissions-')), databasePath = path.join(dir, 'tasks.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let store = new TaskStore({ databasePath });
  const check = () => {
    assert.equal(lstatSync(dir).mode & 0o777, 0o700);
    for (const filename of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`])
      if (existsSync(filename)) assert.equal(lstatSync(filename).mode & 0o777, 0o600);
  };
  check(); store.close();
  chmodSync(dir, 0o755); chmodSync(databasePath, 0o644);
  store = new TaskStore({ databasePath }); check(); store.close();
});
test('a symlink data directory or database is rejected without following it for chmod or persistence', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reipanel-env-permission-links-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, 'real.sqlite'), alias = path.join(dir, 'alias.sqlite');
  const store = new TaskStore({ databasePath: real }); store.close();
  chmodSync(real, 0o644);
  symlinkSync(real, alias);
  assert.throws(() => new TaskStore({ databasePath: alias }));
  assert.equal(lstatSync(real).mode & 0o777, 0o644);
  const linkedDir = path.join(dir, 'linked');
  symlinkSync(dir, linkedDir);
  assert.throws(() => new TaskStore({ databasePath: path.join(linkedDir, 'new.sqlite') }));
  assert.equal(existsSync(path.join(dir, 'new.sqlite')), false);
});
