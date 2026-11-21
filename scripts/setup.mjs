import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { prepareMacPty } from './prepare-mac-pty.mjs';

// npm/cli#9837: lockfile installs can synthesize node-gyp rebuild despite
// better-sqlite3@13.0.3 declaring gypfile:false. Use its bundled prebuild,
// then explicitly run the two setup scripts this locked dependency set needs.
if (!process.env.npm_execpath) throw new Error('Run this installer with npm run setup.');
if (process.platform !== 'darwin' && !(process.platform === 'win32' && process.arch === 'x64'))
  throw new Error('Setup supports macOS and Windows x64.');
const env = { ...process.env, electron_config_cache: path.resolve('.cache/electron') };

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Setup failed (${code ?? signal}): ${args[0]}`));
    });
  });
}

await run([process.env.npm_execpath, 'ci', '--ignore-scripts']);
await access(`node_modules/better-sqlite3/prebuilds/${process.platform}-${process.arch}.node`);
if (process.platform === 'darwin') await prepareMacPty();
await run(['node_modules/esbuild/install.js']);
await run(['node_modules/electron/install.js']);
console.log('Clean installation complete. SQLite uses its bundled native prebuild; run test:smoke to verify Electron.');
