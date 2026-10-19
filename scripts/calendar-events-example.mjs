import { build } from 'esbuild';
await build({ entryPoints: ['src/examples/calendar-events-client.ts'], outfile: '.cache/calendar-events-example.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const { runCalendarEventsExample } = await import('../.cache/calendar-events-example.mjs');
await runCalendarEventsExample();
