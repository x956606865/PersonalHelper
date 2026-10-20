import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-calendar-rescheduling-example-'));
try {
  const outfile = join(directory, 'calendar-rescheduling-example.mjs');
  await build({ entryPoints: ['src/examples/calendar-rescheduling-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runCalendarReschedulingExample } = await import(pathToFileURL(outfile).href);
  await runCalendarReschedulingExample();
} finally { await rm(directory, { recursive: true, force: true }); }
