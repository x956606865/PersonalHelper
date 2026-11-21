import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ClipboardStore } from '../src/main/clipboard-store';

test('clipboard cursor pages retain more than 100 recent items, and clearing stays local across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rei-clipboard-store-'));
  const file = join(dir, 'history.sqlite');
  let store = new ClipboardStore(file);
  try {
    assert.equal(store.auto, false);
    const deviceId = store.deviceId;
    store.setAuto(true);
    for (let i = 1; i <= 101; i++) {
      const text = String(i);
      store.add({ kind: 'text', bytes: Buffer.from(text) }, text, 'Laptop', false, text);
    }
    const page = store.list(20);
    assert.equal(page.more, true);
    assert.equal(page.entries.length, 20);
    const latest = page.entries[0];
    assert.ok(latest);
    assert.equal(latest.preview, '101');
    assert.equal(latest.local, false);
    assert.equal(store.list(100).entries.at(-1)?.preview, '2');
    assert.equal(store.list(100).more, true);
    assert.equal(store.list({limit: 20, before: 2}).entries[0]?.preview, '1');
    assert.equal(store.get(latest.id).bytes.toString(), '101');
    store.clear();
    store.close();
    store = new ClipboardStore(file);
    assert.equal(store.digest, '101');
    assert.equal(store.deviceId, deviceId);
    assert.equal(store.auto, true);
    assert.deepEqual(store.list(20), {entries: [], more: false});
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('rolling 30-day history searches full text and device names with literal keywords', () => {
  const day = 86400000;
  let now = 100 * day;
  const store = new ClipboardStore(':memory:', () => now);
  try {
    const body = Buffer.from('x'.repeat(2200) + ' 工作室_%');
    store.add({kind:'text', bytes:body}, 'preview only', 'Studio', true, 'text');
    now += day;
    store.add({kind:'png',bytes:Buffer.from([1])}, 'thumbnail', 'Laptop', false, 'png');
    now += 29 * day;
    assert.equal(store.list({limit:10,search:'工作室_%'}).entries.length,1);
    assert.equal(store.list({limit:10,kind:'png',search:'laptop'}).entries.length,1);
    assert.equal(store.list({limit:10,kind:'png',search:'Studio'}).entries.length,0);
    now++;
    assert.equal(store.list(20).entries.length,1);
    assert.throws(() => store.get(1),/过期/);
    assert.equal(store.prune(),1);
    assert.equal(store.prune(),0);
    assert.deepEqual(store.get(2).bytes,Buffer.from([1]));
  } finally { store.close(); }
});
