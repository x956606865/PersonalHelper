import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRssSettingsStore, runWithConcurrency } from '../src/main/rss-settings';

test('RssSettingsStore persists settings, feed metadata and starred articles, and cleans up removed feeds', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rei-rss-settings-'));
  try {
    const store = createRssSettingsStore(dir);
    const defaults = await store.getSettings();
    assert.deepEqual(defaults, { autoRefreshMinutes: 60, retentionDays: 90, showImages: true, muteKeywords: [] });

    await store.updateSettings({ autoRefreshMinutes: 30, retentionDays: 180, muteKeywords: ['  赞助 ', '招聘', '赞助', ''] });
    await store.setFeedMeta('f1', { customTitle: '  我的技术周刊 ', folder: ' 研发 ' });
    await store.setStarred('a1', true);
    await store.setStarred('a2', true);

    const reloaded = createRssSettingsStore(dir);
    assert.deepEqual(await reloaded.getSettings(), { autoRefreshMinutes: 30, retentionDays: 180, showImages: true, muteKeywords: ['赞助', '招聘'] });
    assert.deepEqual(await reloaded.getFeedMeta('f1'), { customTitle: '我的技术周刊', folder: '研发', fetchFullText: false });
    assert.equal(await reloaded.isStarred('a1'), true);

    await reloaded.removeFeed('f1', ['a1']);
    assert.deepEqual(await reloaded.getFeedMeta('f1'), { customTitle: null, folder: null, fetchFullText: false });
    assert.equal(await reloaded.isStarred('a1'), false);
    assert.equal(await reloaded.isStarred('a2'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('RssSettingsStore renameFolder renames, merges and ungroups matching feeds cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rei-rss-folders-'));
  try {
    const store = createRssSettingsStore(dir);
    await store.setFeedMeta('f1', { customTitle: '周刊 A', folder: '后端' });
    await store.setFeedMeta('f2', { folder: '后端' });
    await store.setFeedMeta('f3', { folder: '前端' });

    const renamed = await store.renameFolder('后端', '  服务端架构  ');
    assert.equal(renamed, 2);
    assert.deepEqual(await store.getFeedMeta('f1'), { customTitle: '周刊 A', folder: '服务端架构', fetchFullText: false });
    assert.deepEqual(await store.getFeedMeta('f2'), { customTitle: null, folder: '服务端架构', fetchFullText: false });
    assert.deepEqual(await store.getFeedMeta('f3'), { customTitle: null, folder: '前端', fetchFullText: false });

    // Ungrouping preserves customTitle on f1 while removing empty entry f2
    const ungrouped = await store.renameFolder('服务端架构', null);
    assert.equal(ungrouped, 2);
    assert.deepEqual(await store.getFeedMeta('f1'), { customTitle: '周刊 A', folder: null, fetchFullText: false });
    assert.deepEqual(await store.getFeedMeta('f2'), { customTitle: null, folder: null, fetchFullText: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('RssSettingsStore falls back cleanly when settings file is corrupted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rei-rss-corrupt-'));
  try {
    await writeFile(path.join(dir, 'rss-settings.json'), '{broken json', 'utf8');
    const store = createRssSettingsStore(dir);
    const settings = await store.getSettings();
    assert.equal(settings.autoRefreshMinutes, 60);
    assert.equal(settings.retentionDays, 90);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('runWithConcurrency caps parallel workers while preserving result order', async () => {
  let active = 0;
  let peak = 0;
  const inputs = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const results = await runWithConcurrency(inputs, 4, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active--;
    return n * 10;
  });
  assert.ok(peak <= 4 && peak >= 2, `expected peak concurrency between 2 and 4, got ${peak}`);
  assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70, 80, 90]);
});
