import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import electron from 'electron';

await build({ entryPoints: {
  'project-resource-schema.test': 'tests/project-resource-schema.test.ts',
  'core.test': 'tests/core.test.ts', 'tasks-worker': 'src/core/tasks-worker.ts', 'fault-worker': 'tests/fixtures/fault-worker.ts',
  'task-notes.test': 'tests/task-notes.test.ts', 'task-notes-host.test': 'tests/task-notes-host.test.ts',
  'organization.test': 'tests/organization.test.ts', 'subtasks.test': 'tests/subtasks.test.ts', 'recurrence.test': 'tests/recurrence.test.ts',
}, outdir: '.cache/core-tests', outExtension: { '.js': '.cjs' }, loader: { '.sql': 'text' },
bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['better-sqlite3'] });
const child = spawn(electron, ['--test', '.cache/core-tests/project-resource-schema.test.cjs', '.cache/core-tests/core.test.cjs', '.cache/core-tests/organization.test.cjs', '.cache/core-tests/subtasks.test.cjs', '.cache/core-tests/recurrence.test.cjs', '.cache/core-tests/task-notes.test.cjs', '.cache/core-tests/task-notes-host.test.cjs'], {
  stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
