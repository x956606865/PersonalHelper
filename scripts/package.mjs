import { packager } from '@electron/packager';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

if (process.platform !== 'darwin') throw new Error('This app currently targets macOS only.');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const cacheRoot = path.resolve('.cache/electron');
// Setup may have downloaded through a mirror. @electron/get keys cache folders by URL,
// so packaging via the default URL can miss an already downloaded identical release.
async function cachedZipDirectory() {
  const filename = `electron-v${pkg.devDependencies.electron}-darwin-${process.arch}.zip`;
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
  dir: '.', out: '.cache/package-staging', overwrite: true,
  // The bundle and its menus carry the product name; the binary inside keeps the ASCII `reiPanel`, like the bundle id.
  name: pkg.productName, executableName: 'reiPanel',
  appBundleId: 'dev.reipanel.desktop',
  icon: 'build/icon.icns',
  appVersion: pkg.version, electronVersion: pkg.devDependencies.electron,
  platform: 'darwin', arch: process.arch,
  // Keep the complete native package on disk, including its Node-API prebuild.
  asar: { unpackDir: 'node_modules/better-sqlite3' },
  ignore: [/^\/(?:src|scripts|tests|docs|out|build|\.cache|\.spike-data|\.local-data|\.git)(?:\/|$)/,
    /^\/(?:README\.md|tsconfig\.json|\.npmrc|\.gitignore|package-lock\.json)$/],
  electronZipDir,
  download: { cacheRoot },
  osxSign: false,
});
const run = promisify(execFile);
const targets = [];
for (const directory of paths) {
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
