import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-schedule-example-'));
try {
  const outfile = join(directory, 'schedule-example.mjs');
  await build({ entryPoints: ['src/examples/schedule-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runScheduleExample } = await import(pathToFileURL(outfile).href);
  await runScheduleExample();
} finally { await rm(directory, { recursive: true, force: true }); }
