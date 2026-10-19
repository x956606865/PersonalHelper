import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-calendar-recurrence-example-'));
try {
  const outfile = join(directory, 'calendar-recurrence-example.mjs');
  await build({ entryPoints: ['src/examples/calendar-recurrence-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runCalendarRecurrenceExample } = await import(pathToFileURL(outfile).href);
  await runCalendarRecurrenceExample();
} finally { await rm(directory, { recursive: true, force: true }); }
