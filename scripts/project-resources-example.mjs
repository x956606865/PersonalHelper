import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/project-resources-client.ts'], outfile: '.cache/contracts/project-resources-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runProjectResourcesExample } = await import('../.cache/contracts/project-resources-example.mjs');
await runProjectResourcesExample();
