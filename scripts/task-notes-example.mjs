import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/task-notes-client.ts'], outfile: '.cache/contracts/task-notes-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runTaskNotesExample } = await import('../.cache/contracts/task-notes-example.mjs');
await runTaskNotesExample();
