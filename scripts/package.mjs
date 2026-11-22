import { buildWinShelf } from './build-win-shelf.mjs';
import { packager } from '@electron/packager';
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { configurePortableBase, packagePortableUpdate } from './portable-package.mjs';

if (process.platform !== 'win32' && process.argv.some(arg => arg === '--win64' || arg === '--win64-update')) buildWinShelf();

if (process.argv.includes('--win64-update')) {
  await packagePortableUpdate();
  process.exit(0);
}

const win64 = process.argv.includes('--win64');
const platform = win64 ? 'win32' : 'darwin';
const arch = win64 ? 'x64' : process.arch;
if (!win64 && process.platform !== 'darwin') throw new Error('Use npm run package:win64 to build the Windows x64 release.');
if (win64) await access('node_modules/better-sqlite3/prebuilds/win32-x64.node');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const cacheRoot = path.resolve('.cache/electron');
// Setup may have downloaded through a mirror. @electron/get keys cache folders by URL,
// so packaging via the default URL can miss an already downloaded identical release.
async function cachedZipDirectory() {
  const filename = `electron-v${pkg.devDependencies.electron}-${platform}-${arch}.zip`;
  let entries;
  try { entries = await readdir(cacheRoot, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  for (const entry of entries.filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const directory = path.join(cacheRoot, entry.name);
    try { if ((await stat(path.join(directory, filename))).isFile()) return directory; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return undefined;
}
const electronZipDir = await cachedZipDirectory();
if (electronZipDir) console.log('Packaging with the cached pinned Electron distribution.');
// Package into a staging folder: `overwrite` deletes and recreates its output, which leaves an open Finder
// window pointing at the deleted bundle so double-clicking it silently does nothing.
const paths = await packager({
  dir: '.', out: win64 ? 'out' : '.cache/package-staging', overwrite: true,
  // The bundle and its menus carry the product name; the binary inside keeps the ASCII `reiPanel`, like the bundle id.
  name: pkg.productName, executableName: 'reiPanel',
  extraResource: win64 ? [] : ['src/main/terminal-zsh'],
  appBundleId: 'dev.reipanel.desktop',
  extendInfo: win64 ? undefined : { NSLocalNetworkUsageDescription: '用于发现局域网中的 Rei 工作台并共享剪贴板。' },
  icon: win64 ? 'build/icon.ico' : 'build/icon.icns',
  win32metadata: win64 ? { CompanyName: pkg.productName } : undefined,
  appVersion: pkg.version, electronVersion: pkg.devDependencies.electron,
  platform, arch,
  afterCopy: win64 ? [configurePortableBase] : undefined,
  asar: {
    unpackDir: win64 ? 'node_modules/better-sqlite3' : `node_modules/{better-sqlite3,node-pty/prebuilds/darwin-${arch}}`,
    unpack: win64 ? '**/shelf-fullscreen.exe' : '**/{shelf-drag.node,terminal-cwd.node,rg}',
  },
  ignore: win64 ? [/^\/node_modules\/node-pty(?:\/|$)/, /^\/dist\/native(?:\/|$)/, /^\/(?!dist(?:\/|$)|package\.json$|node_modules(?:\/|$))/] : [
    /^\/node_modules\/node-pty\/(?!package\.json$|LICENSE$|lib(?:\/|$)|prebuilds(?:\/|$))/,
    new RegExp(`^/node_modules/node-pty/prebuilds/(?!darwin-${arch}(?:/|$))`),
    /^\/(?:src|scripts|tests|docs|out|build|\.cache|\.spike-data|\.local-data|\.git)(?:\/|$)/,
    /^\/(?:README\.md|tsconfig\.json|\.npmrc|\.gitignore|package-lock\.json)$/],
  electronZipDir,
  download: { cacheRoot },
  osxSign: false,
});
const run = promisify(execFile);
const targets = [];
for (const directory of paths) {
  if (win64) {
    const archive = path.resolve('out', `reiPanel-${pkg.version}-win32-x64.zip`);
    // bsdtar ships with both Windows and macOS and infers ZIP from the extension.
    const tar = process.platform === 'linux' ? 'bsdtar' : 'tar';
    await run(tar, ['-a', '-cf', archive, '-C', path.dirname(directory), path.basename(directory)]);
    targets.push(directory, archive);
    continue;
  }
  // Sync into the existing out/ folder so the app bundle's directory, and Finder's reference to it, survive.
  const target = path.join('out', path.basename(directory));
  await mkdir(target, { recursive: true });
  await run('rsync', ['-a', '--delete', `${directory}/`, `${target}/`]);
  // The packager renames Electron.app without re-signing, which leaves a broken bundle signature that
  // LaunchServices may refuse. Ad-hoc sign the whole bundle (no hardened runtime) and fail if it does not verify.
  const bundle = path.join(target, `${pkg.productName}.app`);
  await run('codesign', ['--force', '--deep', '--sign', '-', bundle]);
  await run('codesign', ['--verify', '--deep', '--strict', bundle]);
  targets.push(target);
}
console.log(targets.join('\n'));
