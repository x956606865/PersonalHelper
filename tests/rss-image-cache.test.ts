import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRssImageCache } from '../src/main/rss-image-cache';

test('createRssImageCache stores raster images on disk, serves offline hits, evicts oldest LRU entries and clears cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rei-rss-imgcache-'));
  try {
    const cacheDir = path.join(dir, 'rss-images');
    // Small 260-byte cap so three 100-byte entries trigger deterministic LRU eviction
    const cache = createRssImageCache(cacheDir, { maxBytes: 260 });

    const imgA = Buffer.alloc(90, 0xaa);
    const imgB = Buffer.alloc(90, 0xbb);
    const imgC = Buffer.alloc(90, 0xcc);

    await cache.put('https://img.example.com/a.png', 'image/png', imgA);
    const pathA = cache.entryPath('https://img.example.com/a.png');
    await utimes(pathA, new Date(1_000_000), new Date(1_000_000));

    await cache.put('https://img.example.com/b.jpg', 'image/jpeg', imgB);
    const pathB = cache.entryPath('https://img.example.com/b.jpg');
    await utimes(pathB, new Date(2_000_000), new Date(2_000_000));

    // Reading A refreshes its access/mtime so B becomes the least-recently-used entry
    const hitA = await cache.get('https://img.example.com/a.png');
    assert.ok(hitA);
    assert.equal(hitA.mime, 'image/png');
    assert.deepEqual(hitA.bytes, imgA);

    // Putting C pushes total > 260 bytes, evicting B while retaining A and C
    await cache.put('https://img.example.com/c.webp', 'image/webp', imgC);

    assert.equal(await cache.get('https://img.example.com/b.jpg'), null);
    assert.ok(await cache.get('https://img.example.com/a.png'));
    const hitC = await cache.get('https://img.example.com/c.webp');
    assert.equal(hitC?.mime, 'image/webp');
    assert.deepEqual(hitC?.bytes, imgC);

    const stats = await cache.stats();
    assert.equal(stats.count, 2);
    assert.ok(stats.totalBytes > 180 && stats.totalBytes <= 260);
    assert.equal(stats.maxBytes, 260);

    const cleared = await cache.clear();
    assert.equal(cleared.count, 0);
    assert.equal(cleared.totalBytes, 0);
    assert.equal(await cache.get('https://img.example.com/a.png'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
