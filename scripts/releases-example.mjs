import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-releases-example-'));
try {
  const outfile = join(directory, 'releases-example.mjs');
  await build({ entryPoints: ['src/examples/releases-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runReleasesExample } = await import(pathToFileURL(outfile).href);
  await runReleasesExample();
} finally { await rm(directory, { recursive: true, force: true }); }
