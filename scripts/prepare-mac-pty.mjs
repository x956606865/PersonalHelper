import { access, chmod } from 'node:fs/promises';
import path from 'node:path';

export async function prepareMacPty() {
  const nativeDir = path.resolve('node_modules/node-pty/prebuilds', `darwin-${process.arch}`);
  await access(path.join(nativeDir, 'pty.node'));
  // The npm tarball ships this executable as 0644. posix_spawn needs it on disk with execute permission.
  await chmod(path.join(nativeDir, 'spawn-helper'), 0o755);
}
