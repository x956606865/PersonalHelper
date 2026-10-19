import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import electron from 'electron';

await build({ entryPoints: ['tests/task-schema.ts'], outfile: '.cache/contracts/task-schema.cjs',
  bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['better-sqlite3'] });
const child = spawn(electron, ['.cache/contracts/task-schema.cjs'], {
  stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
