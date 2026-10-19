import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-holidays-example-'));
try {
  const outfile = join(directory, 'holidays-example.mjs');
  await build({ entryPoints: ['src/examples/holidays-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runHolidaysExample } = await import(pathToFileURL(outfile).href);
  await runHolidaysExample();
} finally { await rm(directory, { recursive: true, force: true }); }
