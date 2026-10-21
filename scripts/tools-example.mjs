import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-tools-example-'));
try {
  const outfile = join(directory, 'tools-example.mjs');
  await build({ entryPoints: ['src/examples/dev-tools.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runDevToolsExample } = await import(pathToFileURL(outfile).href);
  await runDevToolsExample();
} finally { await rm(directory, { recursive: true, force: true }); }
