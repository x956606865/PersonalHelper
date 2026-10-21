import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-services-example-'));
try {
  const outfile = join(directory, 'services-example.mjs');
  await build({ entryPoints: ['src/examples/services-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runServicesExample } = await import(pathToFileURL(outfile).href);
  await runServicesExample();
} finally { await rm(directory, { recursive: true, force: true }); }
