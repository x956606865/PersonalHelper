import assert from 'node:assert/strict';
import test from 'node:test';
import { runDevToolsExample } from '../src/examples/dev-tools';

test('the tools example runs every tool through the single import entry and reports errors as values', async () => {
  const report = await runDevToolsExample(() => {});
  assert.deepEqual(report, {
    uuidTime: '2026-10-21T08:00:00.000Z', base64RoundTrip: '你好，reiPanel 🐈', badBase64: null, url: 'a%20b%26c%3D%E4%B8%AD',
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    hmac: '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    jwtIat: '2018-01-18T01:30:22.000Z', timestamp: '2023-11-15 07:13:20.000', gap: 'gap',
    world: ['Asia/Shanghai 2026-10-21 16:00:00 +08:00', 'Asia/Tokyo 2026-10-21 17:00:00 +09:00',
      'Europe/London 2026-10-21 09:00:00 +01:00 夏令时', 'America/Los_Angeles 2026-10-21 01:00:00 -07:00 夏令时'],
    meeting: ['Asia/Shanghai 2026-10-22 09:00:00', 'America/New_York 2026-10-21 21:00:00'],
  });
});
