import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-env-example-'));
try {
  const outfile = join(directory, 'env-example.mjs');
  await build({ entryPoints: ['src/examples/env-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runEnvExample } = await import(pathToFileURL(outfile).href);
  await runEnvExample();
} finally { await rm(directory, { recursive: true, force: true }); }
