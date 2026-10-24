import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import electron from 'electron';

await build({ entryPoints: ['tests/task-schema.ts', 'tests/env-schema.test.ts', 'tests/service-schema.test.ts', 'tests/release-schema.test.ts', 'tests/git-schema.test.ts', 'tests/project-directory-schema.test.ts', 'tests/service-background-schema.test.ts', 'tests/project-links-schema.test.ts'], outdir: '.cache/contracts', outExtension: { '.js': '.cjs' }, loader: { '.sql': 'text' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['better-sqlite3'] });
const child = spawn(electron, ['--test', '.cache/contracts/task-schema.cjs', '.cache/contracts/env-schema.test.cjs', '.cache/contracts/service-schema.test.cjs', '.cache/contracts/release-schema.test.cjs', '.cache/contracts/git-schema.test.cjs', '.cache/contracts/project-directory-schema.test.cjs', '.cache/contracts/service-background-schema.test.cjs', '.cache/contracts/project-links-schema.test.cjs'], {
  stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
