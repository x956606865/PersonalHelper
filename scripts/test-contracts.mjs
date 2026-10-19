import { build } from 'esbuild';
import { spawn } from 'node:child_process';

// This build fails if the UI-facing contracts or Mock accidentally depend on Node/Electron.
await build({ entryPoints: ['src/client/schedule-client.ts', 'src/mocks/schedule-fixtures.ts', 'src/examples/schedule-client.ts', 'src/contracts/schedule.ts', 'src/contracts/schedule-wire.ts', 'src/core/schedule-projection.ts', 'src/client/calendar-events-client.ts', 'src/mocks/calendar-event-fixtures.ts', 'src/examples/calendar-events-client.ts', 'src/client/project-content-client.ts', 'src/client/milestones-client.ts', 'src/mocks/project-resource-fixtures.ts', 'src/examples/project-resources-client.ts', 'src/client/task-notes-client.ts', 'src/mocks/task-notes-fixtures.ts', 'src/examples/task-notes-client.ts', 'src/mocks/tasks.ts', 'src/mocks/workspace.ts', 'src/mocks/organization-fixtures.ts',
  'src/mocks/recurrence-fixtures.ts', 'src/examples/recurrence-client.ts', 'src/client/organization-client.ts', 'src/client/tasks-client.ts', 'src/mocks/subtask-fixtures.ts', 'src/examples/subtasks-client.ts', 'src/examples/task-client.ts', 'src/examples/organization-client.ts'], outdir: '.cache/contracts/browser',
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022' });
console.log('Browser bundle check passed (contracts, Mock and example).');
await build({ entryPoints: ['tests/schedule-client.test.ts', 'tests/schedule-mock.test.ts', 'tests/schedule-contract.test.ts', 'tests/schedule-projection.test.ts', 'tests/calendar-events-mock.test.ts', 'tests/calendar-event-contract.test.ts', 'tests/task-contract.test.ts', 'tests/project-resource-contract.test.ts'], outdir: '.cache/contracts', outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
const child = spawn(process.execPath, ['--test', '.cache/contracts/schedule-client.test.cjs', '.cache/contracts/schedule-mock.test.cjs', '.cache/contracts/schedule-contract.test.cjs', '.cache/contracts/schedule-projection.test.cjs', '.cache/contracts/calendar-events-mock.test.cjs', '.cache/contracts/calendar-event-contract.test.cjs', '.cache/contracts/task-contract.test.cjs', '.cache/contracts/project-resource-contract.test.cjs'], { stdio: 'inherit' });
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
