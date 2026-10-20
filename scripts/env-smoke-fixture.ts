import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import { EnvFiles } from '../src/core/env-files';
import { EnvCoordinator } from '../src/core/env-coordinator';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `98400000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => {
  assert.ok(result.ok, result.ok ? '' : result.error.code);
  return result.value;
};

async function seed(): Promise<void> {
  const userData = process.argv[2]!;
  assert.ok(path.isAbsolute(userData));
  await writeFile(userData + '-env-target', '\uFEFF# First env\r\nX=original\r\nY=old\r\n', { mode: 0o640 });
  const sourcePath = userData + '-env-unknown-target';
  await writeFile(sourcePath, 'FIRST=seed\n', { mode: 0o600 });
  const store = new TaskStore({ databasePath: path.join(userData, 'data', 'reipanel.sqlite') });
  const coordinator = new EnvCoordinator(store.env, new EnvFiles(userData, {
    fault: point => { if (point === 'after-target-rename') throw new Error('Synthetic publication interruption'); },
  }));
  try {
    await coordinator.initialize();
    take(store.createProject({ id: id(90), name: 'Env recovery fixture' }));
    take(store.setProjectArchived({ id: id(90), expectedRevision: 1, archived: true }));
    take(await coordinator.registerFile({ id: id(91), projectId: id(90), sourcePath }));
    const initial = take(await coordinator.listConfigs({ targetId: id(91) }))[0]!;
    const config = take(await coordinator.updateConfig({ id: initial.id, expectedRevision: initial.revision,
      changes: { text: 'INTENDED=seed\n' } }));
    const preferences = take(await coordinator.getPreferences());
    const prepared = take(await coordinator.prepareApply({ targetId: id(91),
      configs: [{ id: config.id, revision: config.revision }], preferenceRevision: preferences.revision, choices: [] }));
    const result = await coordinator.commit({ operationId: id(92), preparationId: prepared.id });
    assert.equal(!result.ok && result.error.writeOutcome, 'unknown');
    await writeFile(sourcePath, 'THIRD=external\n');
    const receipt = take(await coordinator.getOperation({ operationId: id(92) }));
    assert.equal(receipt.outcome, 'unknown');
    assert.equal(receipt.current, 'different');
  } finally { await coordinator.close(); store.close(); }
}
void seed().catch(error => { console.error(error); process.exitCode = 1; });
