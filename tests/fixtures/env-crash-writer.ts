import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TaskStore } from '../../src/core/task-store';
import { EnvFiles } from '../../src/core/env-files';
import { EnvCoordinator } from '../../src/core/env-coordinator';
import type { Result } from '../../src/contracts/result';

const id = (n: number) => `e4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function take<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
async function main() {
  const [directory, point] = process.argv.slice(2) as [string, string];
  const sourcePath = path.join(directory, '.env'), data = path.join(directory, 'data');
  await writeFile(sourcePath, 'FIRST=1');
  const store = new TaskStore({ databasePath: path.join(data, 'tasks.sqlite') });
  const core = new EnvCoordinator(store.env, new EnvFiles(data, {
    fault: actual => { if (actual === point) process.exit(86); },
  }));
  await core.initialize();
  take(store.createProject({ id: id(1), name: 'Crash proof' }));
  take(await core.registerFile({ id: id(2), projectId: id(1), sourcePath }));
  const config = take(await core.updateConfig({ id: id(2), expectedRevision: 1, changes: { text: 'INTENDED=2' } }));
  const prepared = take(await core.prepareApply({ targetId: id(2), configs: [{ id: config.id, revision: config.revision }],
    preferenceRevision: 1, choices: [] }));
  await writeFile(path.join(directory, 'preparation-id'), prepared.id);
  take(await core.commit({ operationId: id(10), preparationId: prepared.id }));
  await core.close(); store.close();
}
void main().catch(error => { console.error(error instanceof Error ? error.message : 'failed'); process.exitCode = 1; });
