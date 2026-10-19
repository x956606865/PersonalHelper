import { packager } from '@electron/packager';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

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
const paths = await packager({
  dir: '.', out: 'out', overwrite: true,
  name: pkg.productName, executableName: pkg.productName,
  appBundleId: 'dev.reipanel.desktop',
  appVersion: pkg.version, electronVersion: pkg.devDependencies.electron,
  platform: 'darwin', arch: process.arch,
  // Keep the complete native package on disk, including its Node-API prebuild.
  asar: { unpackDir: 'node_modules/better-sqlite3' },
  ignore: [/^\/(?:src|scripts|tests|docs|out|\.cache|\.spike-data|\.local-data|\.git)(?:\/|$)/,
    /^\/(?:README\.md|tsconfig\.json|\.npmrc|\.gitignore|package-lock\.json)$/],
  electronZipDir,
  download: { cacheRoot },
  osxSign: false,
});
console.log(paths.join('\n'));
