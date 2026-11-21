import { verify } from 'node:crypto';
import { open, mkdir, rm, writeFile } from 'node:fs/promises';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { isVersion, newer, portableLayout, type ActiveUpdate } from './portable-layout';

const unpack = promisify(gunzip);
const limit = 128 * 1024 * 1024;

export async function preparePortableUpdate(appRoot: string, file: string) {
  const { base, baseVersion, active, version, directory, pointer } = portableLayout(appRoot);
  const handle = await open(file, 'r');
  let bytes: Buffer;
  try {
    const size = (await handle.stat()).size;
    if (size <= 64 || size > limit) throw new Error('升级包大小无效。');
    bytes = await handle.readFile();
  } finally { await handle.close(); }
  const payload = bytes.subarray(64);
  if (!verify(null, payload, base.publicKey, bytes.subarray(0, 64))) throw new Error('签名不符或文件损坏，请向发布者重新获取升级包。');
  const pkg = JSON.parse((await unpack(payload, { maxOutputLength: limit })).toString('utf8'));
  if (pkg.format !== 'rei-portable-v1' || pkg.runtime !== base.runtime) throw new Error('此包的运行环境与当前便携版不兼容，请使用对应的 Win64 完整包。');
  if (!isVersion(pkg.version) || !newer(pkg.version, version)) throw new Error(`当前为 ${version}，请选择更高版本的升级包。`);
  const files: Record<string, unknown> = pkg.files;
  const required = ['main/index.cjs', 'core/tasks-worker.cjs', 'preload/index.cjs', 'renderer/index.html', 'renderer/index.js', 'web/index.html'];
  if (!files || !required.every(name => typeof files[name] === 'string' && files[name])) throw new Error('升级包缺少应用文件。');
  const next: ActiveUpdate = { slot: active?.slot === 'a' ? 'b' : 'a', version: pkg.version, baseVersion, runtime: base.runtime };
  const slot = path.join(directory, next.slot);
  await rm(slot, { recursive: true, force: true });
  for (const [name, content] of Object.entries(files)) {
    if (!/^(main|core|preload|renderer|web|third-party)\//.test(name) ||
        !name.split('/').every(part => /^[\w.-]+$/.test(part) && !part.endsWith('.')) || typeof content !== 'string') throw new Error('升级包文件名或内容无效。');
    const target = path.join(slot, 'dist', name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(content, 'base64'));
  }
  return {
    version: next.version,
    activate() {
      // Both files are on the portable drive. Rename commits the selection only after a clean shutdown.
      writeFileSync(pointer + '.tmp', JSON.stringify(next));
      renameSync(pointer + '.tmp', pointer);
    },
  };
}
