import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-today-ordering-example-'));
try {
  const outfile = join(directory, 'today-ordering-example.mjs');
  await build({ entryPoints: ['src/examples/today-ordering-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runTodayOrderingExample } = await import(pathToFileURL(outfile).href);
  await runTodayOrderingExample();
} finally { await rm(directory, { recursive: true, force: true }); }
