import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5ef00000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };

test('repositories register once per root, rename with revisions, survive reopening and unregister without touching disk', (t) => {
  const root = path.resolve('.cache/git-store'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'case-'));
  const databasePath = path.join(directory, 'tasks.sqlite');
  const events: CoreChangeEvent[] = [];
  const open = () => new TaskStore({ databasePath, timeZone: () => 'UTC', onResourceChanged: event => events.push(event) });
  let store = open();
  t.after(() => { store.close(); rmSync(directory, { force: true, recursive: true }); });
  take(store.createProject({ id: id(1), name: 'A' }));
  take(store.createProject({ id: id(2), name: 'B' }));

  const repo = take(store.git.registerRoot({ id: id(10), projectId: id(1), root: '/work/reiPanel' }));
  assert.deepEqual(repo, { id: id(10), projectId: id(1), name: 'reiPanel', root: '/work/reiPanel', revision: 1 });
  const again = error(store.git.registerRoot({ id: id(11), projectId: id(2), root: '/work/reiPanel' }));
  assert.deepEqual([again.code, 'repositoryId' in again && again.repositoryId], ['GIT_REPOSITORY_EXISTS', id(10)], 'one project per repository');
  assert.equal(error(store.git.registerRoot({ id: id(12), projectId: id(9), root: '/work/other' })).code, 'PROJECT_NOT_FOUND');
  assert.equal(error(store.git.registerRoot({ id: id(12), projectId: id(1), root: 'relative' })).code, 'VALIDATION_ERROR');
  take(store.git.registerRoot({ id: id(12), projectId: id(1), root: '/work/api', name: '后端' }));

  const renamed = take(store.git.rename({ id: id(10), expectedRevision: 1, name: '面板' }));
  assert.equal(renamed.revision, 2);
  assert.equal(take(store.git.rename({ id: id(10), expectedRevision: 2, name: '面板' })).revision, 2, 'no change keeps the revision');
  assert.equal(error(store.git.rename({ id: id(10), expectedRevision: 1, name: 'x' })).code, 'GIT_REPOSITORY_CONFLICT');

  store.close(); store = open();
  assert.deepEqual(take(store.git.list({ projectId: id(1) })).map(item => item.name), ['后端', '面板']);
  assert.deepEqual(take(store.git.list({ projectId: id(2) })), []);
  assert.equal(take(store.git.get({ repositoryId: id(12) })).root, '/work/api');
  assert.deepEqual(take(store.git.unregister({ id: id(12), expectedRevision: 1 })), { id: id(12), projectId: id(1) });
  assert.equal(error(store.git.get({ repositoryId: id(12) })).code, 'GIT_REPOSITORY_NOT_FOUND');
  assert.deepEqual(events.map(event => event.type === 'git.changed' && event.reason), ['registered', 'registered', 'renamed', 'unregistered']);
});
