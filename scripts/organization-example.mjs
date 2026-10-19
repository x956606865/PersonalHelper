import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/organization-client.ts'], outfile: '.cache/contracts/organization-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runOrganizationExample } = await import('../.cache/contracts/organization-example.mjs');
await runOrganizationExample();
