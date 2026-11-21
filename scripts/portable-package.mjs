import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const keyFile = process.env.REIPANEL_UPDATE_KEY || path.resolve('.local-data/release/portable-ed25519.pem');

async function signingKey(bootstrap) {
  try { return createPrivateKey(await readFile(keyFile)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!bootstrap || process.env.REIPANEL_UPDATE_KEY) throw new Error('缺少离线更新签名私钥。请恢复原私钥，或先运行 npm run package:win64 创建首发包。');
  }
  const { privateKey } = generateKeyPairSync('ed25519');
  await mkdir(path.dirname(keyFile), { recursive: true });
  await writeFile(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  console.log('已创建发布私钥，请单独备份：', keyFile);
  return privateKey;
}

async function releaseInfo(bootstrap) {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version)) throw new Error('便携版版本号须为 major.minor.patch。');
  const sqlite = JSON.parse(await readFile('node_modules/better-sqlite3/package.json', 'utf8'));
  const native = await readFile('node_modules/better-sqlite3/prebuilds/win32-x64.node');
  const runtime = ['win32-x64-v1', pkg.devDependencies.electron, sqlite.version, createHash('sha256').update(native).digest('hex')].join('/');
  const key = await signingKey(bootstrap);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('离线升级需要 Ed25519 签名私钥。');
  return { key, runtime, version: pkg.version };
}

export async function configurePortableBase({ buildPath }) {
  const { key, runtime } = await releaseInfo(true);
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' });
  await writeFile(path.join(buildPath, 'portable-base.json'), JSON.stringify({ runtime, publicKey }));
  const file = path.join(buildPath, 'package.json');
  const pkg = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...pkg, main: 'dist/portable/launcher.cjs' }));
}

export async function packagePortableUpdate() {
  const { key, runtime, version } = await releaseInfo(false);
  const files = {};
  for (const directory of ['main', 'core', 'preload', 'renderer', 'web', 'third-party']) {
    const root = path.join('dist', directory);
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name.endsWith('.map')) continue;
      const file = path.join(entry.parentPath, entry.name);
      files[path.relative('dist', file).split(path.sep).join('/')] = (await readFile(file)).toString('base64');
    }
  }
  const payload = gzipSync(JSON.stringify({ format: 'rei-portable-v1', runtime, version, files }), { level: 9 });
  const target = path.resolve('out', `reiPanel-${version}-win64.reiupdate`);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = target + '.' + process.pid + '.tmp';
  await writeFile(temp, Buffer.concat([sign(null, payload, key), payload]));
  await rename(temp, target);
  console.log(target);
}
