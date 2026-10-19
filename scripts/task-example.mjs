import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outfile = path.resolve('.cache/contracts/task-example.mjs');
await build({ entryPoints: ['src/examples/task-client.ts'], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22' });
await (await import(pathToFileURL(outfile).href)).runTaskClientExample();
