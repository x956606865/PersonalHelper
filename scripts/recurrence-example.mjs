import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/recurrence-client.ts'], outfile: '.cache/contracts/recurrence-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runRecurrenceExample } = await import('../.cache/contracts/recurrence-example.mjs');
await runRecurrenceExample();
