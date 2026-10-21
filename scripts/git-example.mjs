import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'reipanel-git-example-'));
try {
  const outfile = join(directory, 'git-example.mjs');
  await build({ entryPoints: ['src/examples/git-client.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', target: 'node22' });
  const { runGitExample } = await import(pathToFileURL(outfile).href);
  await runGitExample();
} finally { await rm(directory, { recursive: true, force: true }); }
