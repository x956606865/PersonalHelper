import path from 'node:path';
import { build } from 'esbuild';
import { mkdir, copyFile, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/renderer', { recursive: true });
await mkdir('dist/web', { recursive: true });
await mkdir('dist/third-party', { recursive: true });
await Promise.all([
  build({
    entryPoints: {
      'portable/launcher': 'src/main/portable-launcher.ts',
      'main/index': 'src/main/index.ts',
      'preload/index': 'src/preload/index.ts',
      'preload/spike': 'src/preload/spike.ts',
      'core/worker': 'src/core/worker.ts',
      'core/tasks-worker': 'src/core/tasks-worker.ts',
    },
    outdir: 'dist', outExtension: { '.js': '.cjs' },
    bundle: true, platform: 'node', format: 'cjs', target: 'node24',
    external: ['electron', 'better-sqlite3', 'better-sqlite3/package.json'],
    sourcemap: true, loader: { '.sql': 'text' },
  }),
  build({
    entryPoints: ['src/renderer/index.tsx', 'src/renderer/spike.tsx'], outdir: 'dist/renderer',
    bundle: true, platform: 'browser', format: 'esm', target: 'chrome140', loader: { '.jpg': 'file', '.png': 'dataurl', '.svg': 'dataurl' },
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    sourcemap: true,
  }),
  build({
    entryPoints: ['src/web/web.tsx'], outdir: 'dist/web', bundle: true, platform: 'browser', format: 'esm',
    target: 'es2022', jsx: 'automatic', minify: true,
    plugins: [{name: 'wall-browser-bridge', setup(build) {
      build.onResolve({filter: /\/bridge$/}, args => {
        if (path.resolve(args.resolveDir,args.path) === path.resolve('src/renderer/lib/bridge')) {
          return {path: path.resolve('src/web/board-client.ts')};
        }
      });
    }}],
    loader: { '.jpg': 'file', '.png': 'dataurl', '.svg': 'dataurl' }, assetNames: 'felt',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  copyFile('src/web/index.html', 'dist/web/index.html'),
  copyFile('src/core/holiday-seeds/LICENSE', 'dist/third-party/holiday-cn-LICENSE'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  copyFile('src/renderer/logo.png', 'dist/renderer/logo.png'),
  copyFile('src/renderer/spike.html', 'dist/renderer/spike.html'),
]);
console.log('Built task core, sandboxed desktop client and separate storage diagnostics.');
