import { buildWinShelf } from './build-win-shelf.mjs';
import { prepareMacPty } from './prepare-mac-pty.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/renderer/vditor', { recursive: true });
await mkdir('dist/web', { recursive: true });
await mkdir('dist/third-party', { recursive: true });
await Promise.all([
  build({
    entryPoints: {
      'portable/launcher': 'src/main/portable-launcher.ts',
      'main/index': 'src/main/index.ts',
      'preload/shelf': 'src/preload/shelf.ts',
      'preload/index': 'src/preload/index.ts',
      'preload/spike': 'src/preload/spike.ts',
      'core/worker': 'src/core/worker.ts',
      'core/tasks-worker': 'src/core/tasks-worker.ts',
    },
    outdir: 'dist', outExtension: { '.js': '.cjs' },
    bundle: true, platform: 'node', format: 'cjs', target: 'node24',
    external: ['electron', 'better-sqlite3', 'better-sqlite3/package.json', 'node-pty'],
    sourcemap: true, loader: { '.sql': 'text' },
  }),
  build({
    entryPoints: ['src/renderer/index.tsx', 'src/renderer/spike.tsx', 'src/renderer/shelf.ts'], outdir: 'dist/renderer',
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
  mkdir('dist/main',{recursive:true}).then(()=>copyFile('src/main/mcp-repository-bridge.cjs','dist/main/mcp-repository-bridge.cjs')),
  copyFile('src/web/index.html', 'dist/web/index.html'),
  // These packages are embedded in the MCP and SQL bundles, including in dist-only updates.
  ...['@xmldom/xmldom/LICENSE','parse5/LICENSE','entities/LICENSE','@hono/node-server/LICENSE','ajv/LICENSE','ajv-formats/LICENSE','content-type/LICENSE',
    'fast-deep-equal/LICENSE','fast-uri/LICENSE','hono/LICENSE','json-schema-traverse/LICENSE',
    'moo/LICENSE','nearley/LICENSE.txt','zod/LICENSE','zod-to-json-schema/LICENSE'].map(file=>
    copyFile('node_modules/'+file,'dist/third-party/'+path.dirname(file).replace(/^@/,'').replace('/','-')+'-LICENSE')),
  copyFile('node_modules/@modelcontextprotocol/sdk/LICENSE', 'dist/third-party/mcp-sdk-LICENSE'),
  copyFile('node_modules/smol-toml/LICENSE', 'dist/third-party/smol-toml-LICENSE'),
  copyFile('node_modules/jsonc-parser/LICENSE.md', 'dist/third-party/jsonc-parser-LICENSE'),
  copyFile('node_modules/diff/LICENSE', 'dist/third-party/diff-LICENSE'),
  copyFile('build/licenses/pg-gateway-LICENSE', 'dist/third-party/pg-gateway-LICENSE'),
  copyFile('build/licenses/pgsql-ast-parser-LICENSE', 'dist/third-party/pgsql-ast-parser-LICENSE'),
  copyFile('node_modules/cron-parser/LICENSE', 'dist/third-party/cron-parser-LICENSE'),
  copyFile('node_modules/luxon/LICENSE.md', 'dist/third-party/luxon-LICENSE'),
  // A classic script lets Lute and Vditor share their browser globals under the desktop CSP.
  Promise.all(['js/lute/lute.min.js', 'js/i18n/zh_CN.js', 'index.min.js'].map(file =>
    readFile('node_modules/vditor/dist/' + file, 'utf8')
  )).then(parts => writeFile('dist/renderer/vditor/runtime.js', parts.join('\n;\n'))),
  copyFile('node_modules/vditor/dist/index.css', 'dist/renderer/vditor/index.css'),
  copyFile('node_modules/react-markdown/license', 'dist/third-party/react-markdown-LICENSE'),
  copyFile('node_modules/remark-gfm/license', 'dist/third-party/remark-gfm-LICENSE'),
  copyFile('node_modules/vditor/LICENSE', 'dist/third-party/vditor-LICENSE'),
  copyFile('node_modules/diff-match-patch/LICENSE', 'dist/third-party/diff-match-patch-LICENSE'),
  copyFile('LICENSE', 'dist/LICENSE'),
  copyFile('src/core/holiday-seeds/LICENSE', 'dist/third-party/holiday-cn-LICENSE'),
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  copyFile('src/renderer/logo.png', 'dist/renderer/logo.png'),
  copyFile('src/renderer/shelf.html', 'dist/renderer/shelf.html'),
  copyFile('src/renderer/spike.html', 'dist/renderer/spike.html'),
]);
if (process.platform === 'win32') buildWinShelf();
if (process.platform === 'darwin') {
  await prepareMacPty();
  await mkdir('dist/native', { recursive: true });
  const { rgPath } = await import('@vscode/ripgrep');
  await copyFile(rgPath, 'dist/native/rg');
  await copyFile(path.resolve(path.dirname(rgPath), '../LICENSE'), 'dist/third-party/ripgrep-LICENSE');
  const nativeFlags = ['-arch', process.arch === 'x64' ? 'x86_64' : 'arm64', '-mmacosx-version-min=12.0',
    '-O2', '-bundle', '-undefined', 'dynamic_lookup', '-I', path.resolve(path.dirname(process.execPath), '../include/node')];
  execFileSync('xcrun', ['clang', ...nativeFlags, 'src/native/terminal-cwd.c', '-o', 'dist/native/terminal-cwd.node']);
  execFileSync('xcrun', ['clang', ...nativeFlags, '-fobjc-arc', '-framework', 'AppKit',
    '-framework', 'UniformTypeIdentifiers', 'src/native/shelf-drag.m', '-o', 'dist/native/shelf-drag.node']);
}
console.log('Built task core, sandboxed desktop client and separate storage diagnostics.');
