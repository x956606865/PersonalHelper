import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/subtasks-client.ts'], outfile: '.cache/contracts/subtasks-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runSubtasksExample } = await import('../.cache/contracts/subtasks-example.mjs');
await runSubtasksExample();
