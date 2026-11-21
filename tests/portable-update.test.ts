import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { portableLayout } from '../src/main/portable-layout';
import { preparePortableUpdate } from '../src/main/portable-update';

test('portable updates authenticate the publisher and switch complete, compatible releases on confirmation', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rei-offline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'app'), file = path.join(dir, '朋友发来的.reiupdate');
  await mkdir(root);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const runtime = 'win32-x64-v1/test-runtime';
  await writeFile(path.join(root, 'portable-base.json'), JSON.stringify({ runtime, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  const files = Object.fromEntries(['main/index.cjs', 'core/tasks-worker.cjs', 'preload/index.cjs', 'renderer/index.html', 'renderer/index.js', 'web/index.html']
    .map(name => [name, Buffer.from(name).toString('base64')]));
  const send = async (version: string, changes = {}, key = privateKey) => {
    const payload = gzipSync(JSON.stringify({ format: 'rei-portable-v1', runtime, version, files, ...changes }));
    await writeFile(file, Buffer.concat([sign(null, payload, key), payload]));
    return preparePortableUpdate(root, file);
  };
  await assert.rejects(send('1.2.0', {}, generateKeyPairSync('ed25519').privateKey), /签名/);
  await assert.rejects(send('1.2.0', { runtime: 'other' }), /不兼容/);
  await assert.rejects(send('1.0.0'), /更高版本/);
  await assert.rejects(send('1.2.0', { files: {} }), /缺少/);
  await assert.rejects(send('1.2.0', { files: { ...files, 'main/../../escape': '' } }), /文件名/);
  const staged = await send('1.2.0');
  assert.equal(portableLayout(root).version, '1.0.0');
  staged.activate();
  const current = portableLayout(root);
  assert.equal(current.version, '1.2.0');
  const main = path.join(current.directory, current.active!.slot, 'dist/main/index.cjs');
  assert.equal(await readFile(main, 'utf8'), 'main/index.cjs');
  await assert.rejects(send('1.1.0'), /更高版本/);
  (await send('1.10.0')).activate();
  assert.notEqual(portableLayout(root).active!.slot, current.active!.slot);
  assert.equal(await readFile(main, 'utf8'), 'main/index.cjs');
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }));
  assert.equal(portableLayout(root).version, '2.0.0');
});
