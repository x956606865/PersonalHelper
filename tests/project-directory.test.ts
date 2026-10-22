import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { ProjectDirectoryHost } from '../src/main/project-directory-host';
import type { ProjectDirectory } from '../src/contracts/organization';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5ef20000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };

test('a chosen directory is stored once per window token, reported missing when gone, and used as the starting point', async (t) => {
  const root = path.resolve('.cache/project-directory'); mkdirSync(root, { recursive: true });
  const work = mkdtempSync(path.join(root, 'case-'));
  const home = path.join(work, 'panel'); mkdirSync(home);
  const store = new TaskStore({ databasePath: path.join(work, 'tasks.sqlite'), timeZone: () => 'UTC' });
  t.after(() => { store.close(); rmSync(work, { force: true, recursive: true }); });
  take(store.createProject({ id: id(1), name: 'Panel', category: 'software' }));
  const answers: (string | null)[] = [home, home];
  const host = new ProjectDirectoryHost({
    request: async (operation, input) => operation === 'projects.readDirectory' ? store.readProjectDirectory(input) : store.storeProjectDirectory(input),
    chooseDirectory: async () => answers.shift() ?? null, isWindowAlive: () => true });

  assert.deepEqual(take(await host.request(1, 'projects.getDirectory', { id: id(1) })), { projectId: id(1), directory: null, state: 'none' });
  const first = take(await host.request(1, 'projects.chooseDirectory', {})) as { selectionId: string };
  // PROJECT-R31: tokens are bound to the window that opened the dialog and used once.
  assert.equal((await host.request(2, 'projects.setDirectory', { id: id(1), expectedRevision: 1, selectionId: first.selectionId })).ok, false);
  assert.equal(take(await host.request(1, 'projects.setDirectory', { id: id(1), expectedRevision: 1, selectionId: first.selectionId }) as Result<{ revision: number }>).revision, 2);
  const reused = await host.request(1, 'projects.setDirectory', { id: id(1), expectedRevision: 2, selectionId: first.selectionId });
  assert.equal(!reused.ok && reused.error.code, 'SELECTION_EXPIRED');
  assert.equal((take(await host.request(1, 'projects.getDirectory', { id: id(1) })) as ProjectDirectory).state, 'ok');
  assert.equal(await host.startingPoint(id(1)), home);

  // PROJECT-R34: a removed directory keeps the setting and stops being a starting point.
  rmSync(home, { recursive: true });
  assert.deepEqual(take(await host.request(1, 'projects.getDirectory', { id: id(1) })), { projectId: id(1), directory: home, state: 'missing' });
  assert.equal(await host.startingPoint(id(1)), undefined);
  assert.equal(take(await host.request(1, 'projects.setDirectory', { id: id(1), expectedRevision: 2, selectionId: null }) as Result<{ revision: number }>).revision, 3);
  assert.equal(take(store.readProjectDirectory({ id: id(1) })).directory, null);
});
