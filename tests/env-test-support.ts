import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { EnvFiles } from '../src/core/env-files';
import type { EnvFilePoint } from '../src/core/env-files';
import { EnvCoordinator } from '../src/core/env-coordinator';
import type { Result } from '../src/contracts/result';
import type { EnvChanged } from '../src/contracts/env';

export const id = (n: number) => `e4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const take = <T>(r: Result<T>): T => { assert.ok(r.ok, JSON.stringify(r)); return r.value; };
export async function envFixture(t: TestContext, options: {
  text?: string | null; fault?: (point: EnvFilePoint) => void | Promise<void>;
  watch?: (directory: string, changed: () => void, failed: () => void) => { close(): void };
  events?: EnvChanged[];
} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'reipanel-env-write-')), data = path.join(dir, 'data');
  const databasePath = path.join(data, 'tasks.sqlite'), sourcePath = path.join(dir, '.env');
  if (options.text !== null) await writeFile(sourcePath, options.text ?? '\uFEFF# First\r\nX=original\r\nY=old\r\n', { mode: 0o640 });
  const openStore = () => new TaskStore({ databasePath, onResourceChanged: event => {
    if (event.type === 'env.changed') options.events?.push(event);
  } });
  let store = openStore();
  let core = new EnvCoordinator(store.env, new EnvFiles(data, options));
  await core.initialize();
  take(store.createProject({ id: id(1), name: 'Project' }));
  take(await core.registerFile({ id: id(2), projectId: id(1), sourcePath }));
  t.after(async () => { await core.close(); store.close(); await rm(dir, { recursive: true, force: true }); });
  return {
    dir, data, databasePath, sourcePath,
    get core() { return core; }, get store() { return store; },
    async restart() {
      await core.close(); store.close();
      store = openStore();
      core = new EnvCoordinator(store.env, new EnvFiles(data)); await core.initialize();
    },
    async prepare(text = 'X=chosen\n') {
      const current = take(await core.listConfigs({ targetId: id(2) }))[0]!;
      const config = take(await core.updateConfig({ id: current.id, expectedRevision: current.revision, changes: { text } }));
      const preferences = take(await core.getPreferences());
      return take(await core.prepareApply({ targetId: id(2), configs: [{ id: config.id, revision: config.revision }],
        preferenceRevision: preferences.revision, choices: [] }));
    },
  };
}
