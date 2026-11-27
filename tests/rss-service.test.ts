import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRssService } from '../src/main/rss';
import { encodeArticleBody, parseRichHtml } from '../src/main/rss-html';

test('createRssService handles OPML import/export, customTitle/folder, search, starring, batch read and retention cleanup', async (t) => {
  const root = path.resolve('.cache/rss-service-tests');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, 'case-'));
  let notifications = 0;

  const now = Date.now();
  const oldDate = now - 120 * 86_400_000; // 120 days ago

  const feedsData: Record<string, { title: string; items: Array<{ key: string; title: string; link: string | null; body: string; published: number | null }> }> = {
    'https://tech.example.com/rss.xml': {
      title: 'Upstream Tech',
      items: [
        { key: 't1', title: '深入理解 SQLite WAL 模式', link: 'https://tech.example.com/1', body: encodeArticleBody(parseRichHtml('<p>介绍并发读取与写事务优化。</p><figure><img src="https://img.example.com/wal.png" alt="WAL 图"/><img src="https://img.example.com/diagram.svg" alt="SVG 图"/></figure>', 'https://tech.example.com/')), published: now - 1000 },
        { key: 't2', title: '过期但将被收藏的文章', link: 'https://tech.example.com/2', body: '需要永久保留的关键架构笔记。', published: oldDate },
        { key: 't3', title: '过期且已读的普通文章', link: 'https://tech.example.com/3', body: '将在保留期清理时移除。', published: oldDate - 1000 },
      ],
    },
    'https://news.example.com/atom.xml': {
      title: 'Daily News',
      items: [
        { key: 'n1', title: '今日早报', link: 'https://news.example.com/1', body: '晨间简讯汇总。', published: now - 500 },
      ],
    },
  };

  const service = createRssService(dir, {
    notify: () => { notifications++; },
    autoStartTimers: false,
    download: async (url) => {
      const found = feedsData[url];
      if (!found) throw new Error('HTTP 503');
      return found;
    },
    fetchImage: async (url) => {
      if (url.endsWith('.svg')) {
        return { bytes: Buffer.from('<svg onload="evil()"/>'), contentType: 'image/svg+xml', finalUrl: url, status: 200 };
      }
      return { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), contentType: 'image/png', finalUrl: url, status: 200 };
    },
  });
  t.after(() => {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. OPML import with folder, custom title, and one failing feed
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
  <opml version="2.0"><body>
    <outline text="工程研发" title="工程研发">
      <outline type="rss" title="自定义技术博客" xmlUrl="https://tech.example.com/rss.xml"/>
      <outline type="rss" title="暂不可用源" xmlUrl="https://down.example.com/rss.xml"/>
    </outline>
    <outline type="rss" title="Daily News" xmlUrl="https://news.example.com/atom.xml"/>
  </body></opml>`;

  const summary = await service.importOpmlXml(opml);
  assert.equal(summary.added, 3);
  assert.equal(summary.existing, 0);
  assert.equal(summary.failed.length, 1);
  assert.ok(notifications > 0);

  // 2. Verify customTitle survives upstream refresh & folder filtering works
  const techFeed = (await service.list(null, false, 60, null)).feeds.find((f) => f.url === 'https://tech.example.com/rss.xml')!;
  assert.equal(techFeed.title, '自定义技术博客');
  assert.equal(techFeed.sourceTitle, 'Upstream Tech');
  assert.equal(techFeed.folder, '工程研发');
  await service.refresh(techFeed.id);
  const afterRefresh = (await service.list(null, false, 60, null)).feeds.find((f) => f.id === techFeed.id)!;
  assert.equal(afterRefresh.title, '自定义技术博客');

  // 3. Search by title/body (case-insensitive + Chinese)
  const searchSqlite = await service.list(null, false, 60, { query: 'sqlite wal' });
  assert.equal(searchSqlite.items.length, 1);
  assert.equal(searchSqlite.items[0]?.title, '深入理解 SQLite WAL 模式');

  // Search does not match HTML tag names or image URLs
  const searchTagNoise = await service.list(null, false, 60, { query: 'img.example.com' });
  assert.equal(searchTagNoise.items.length, 0);

  // Verify M2 image proxy serves raster PNG with sandbox CSP and rejects SVG / invalid token
  const richArticle = await service.article(searchSqlite.items[0]!.id, 7);
  const pngProxy = richArticle.imageProxyUrls['https://img.example.com/wal.png']!;
  const svgProxy = richArticle.imageProxyUrls['https://img.example.com/diagram.svg']!;
  assert.match(pngProxy, /^reipanel-asset:\/\/rss-image\//);
  const pngRes = await service.imageResponse(new Request(pngProxy));
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get('content-type'), 'image/png');
  assert.match(pngRes.headers.get('content-security-policy') ?? '', /sandbox/);
  const svgRes = await service.imageResponse(new Request(svgProxy));
  assert.equal(svgRes.status, 415);
  const badTokenRes = await service.imageResponse(new Request(pngProxy.replace(/token=.+$/, 'token=wrong')));
  assert.equal(badTokenRes.status, 403);

  const searchBody = await service.list(null, false, 60, { query: '晨间简讯' });
  assert.equal(searchBody.items.length, 1);

  // 4. Star old article t2, mark folder read, then trigger retention cleanup (default 90 days)
  const folderView = await service.list(null, false, 60, { folder: '工程研发' });
  assert.equal(folderView.items.length, 3);
  const starTarget = folderView.items.find((i) => i.title === '过期但将被收藏的文章')!;
  await service.setStarred(starTarget.id, true);

  const marked = await service.markAllRead({ folder: '工程研发' });
  assert.equal(marked, 3);

  // News feed outside folder remains unread
  const unreadGlobal = await service.list(null, true, 60, null);
  assert.equal(unreadGlobal.items.length, 1);
  assert.equal(unreadGlobal.items[0]?.title, '今日早报');

  // Trigger retention cleanup via setSettings (90 days): t3 (read, unstarred, 120d old) pruned; t2 (read, starred, 120d old) kept!
  await service.setSettings({ retentionDays: 90 });
  const afterPrune = await service.list(techFeed.id, false, 60, null);
  assert.deepEqual(
    afterPrune.items.map((i) => i.title),
    ['深入理解 SQLite WAL 模式', '过期但将被收藏的文章'],
  );

  // Starred filter returns only t2
  const starredList = await service.list(null, false, 60, { starred: true });
  assert.equal(starredList.items.length, 1);
  assert.equal(starredList.starredCount, 1);

  // 5. Export OPML preserves custom title and folder
  const exported = await service.buildExportOpml();
  assert.equal(exported.count, 3);
  assert.match(exported.xml, /自定义技术博客/);
  assert.match(exported.xml, /工程研发/);

  // 6. Removing feed cleans up starred count
  await service.remove(techFeed.id);
  const afterRemove = await service.list(null, false, 60, null);
  assert.equal(afterRemove.starredCount, 0);
});
