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
  let imageOffline = false;
  let newsNotModified = false;
  let seenConditionalEtag: string | null | undefined;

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
    openExternal: async () => {},
    fetchPageHtml: async (url) => {
      if (url === 'https://tech.example.com/1') {
        return {
          html: `<!doctype html><html><body><article><h1>深入理解 SQLite WAL 模式</h1><p>全文深入解析检查点机制与共享内存索引。</p><img src="https://img.example.com/full-wal.png" alt="全文配图"/></article></body></html>`,
          finalUrl: url,
        };
      }
      throw new Error('HTTP 404');
    },
    download: async (url, options) => {
      if (url === 'https://blog-home.example.com/' && options?.allowDiscovery) {
        return {
          ...feedsData['https://news.example.com/atom.xml']!,
          feedUrl: 'https://news.example.com/atom.xml',
          etag: '"news-v1"',
        };
      }
      if (url === 'https://news.example.com/atom.xml') {
        seenConditionalEtag = options?.conditional?.etag;
        if (newsNotModified && options?.conditional?.etag === '"news-v1"') {
          return { notModified: true as const, etag: '"news-v1"' };
        }
        return { ...feedsData[url]!, etag: '"news-v1"' };
      }
      const found = feedsData[url];
      if (!found) throw new Error('HTTP 503');
      return found;
    },
    fetchImage: async (url) => {
      if (imageOffline) throw new Error('Network offline');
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

  // 3. Search by title/body (case-insensitive + Chinese) & verify M1 clean plain-text snippet + link
  const searchSqlite = await service.list(null, false, 60, { query: 'sqlite wal' });
  assert.equal(searchSqlite.items.length, 1);
  assert.equal(searchSqlite.items[0]?.title, '深入理解 SQLite WAL 模式');
  assert.equal(searchSqlite.items[0]?.link, 'https://tech.example.com/1');
  assert.match(searchSqlite.items[0]?.snippet ?? '', /^介绍并发读取与写事务优化。/);
  assert.doesNotMatch(searchSqlite.items[0]?.snippet ?? '', /<figure>|img\.example\.com/);

  // 3b. Folder rename & ungroup roundtrip
  const renamedFeeds = await service.renameFolder('工程研发', '平台工程');
  assert.equal(renamedFeeds, 2);
  assert.equal((await service.list(null, false, 60, { folder: '平台工程' })).items.length, 3);
  await service.renameFolder('平台工程', '工程研发');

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

  // 3c. M2: autodiscovery deduplicates against canonical feedUrl & fetchFullArticle caches fullDoc + allowlists full-text images
  const discoveredId = await service.add('https://blog-home.example.com/', { fetchFullText: true });
  const newsFeed = (await service.list(null, false, 60, null)).feeds.find((f) => f.url === 'https://news.example.com/atom.xml')!;
  assert.equal(discoveredId, newsFeed.id);
  assert.equal(newsFeed.fetchFullText, true);

  const fullFetched = await service.fetchFullArticle(richArticle.id, 7);
  assert.ok(fullFetched.fullDoc, 'expected extracted fullDoc');
  assert.match(fullFetched.fullDoc!.text, /全文深入解析检查点机制/);
  const fullImgProxy = fullFetched.imageProxyUrls['https://img.example.com/full-wal.png'];
  assert.ok(fullImgProxy, 'expected imageProxyUrl for full-text image');
  const fullImgRes = await service.imageResponse(new Request(fullImgProxy));
  assert.equal(fullImgRes.status, 200);

  // 3d. M3: cached raster images remain readable even when network goes offline, and cache stats/clear work
  imageOffline = true;
  const offlineImgRes = await service.imageResponse(new Request(pngProxy));
  assert.equal(offlineImgRes.status, 200);
  const cacheStats = await service.getImageCacheStats();
  assert.equal(cacheStats.count, 2);
  const clearedStats = await service.clearImageCache();
  assert.equal(clearedStats.count, 0);
  imageOffline = false;

  // 3e. M3: HTTP 304 conditional refresh sends stored ETag and succeeds without error; muteKeywords auto-reads new items
  newsNotModified = true;
  await service.refresh(newsFeed.id);
  assert.equal(seenConditionalEtag, '"news-v1"');
  newsNotModified = false;

  await service.setSettings({ muteKeywords: ['赞助特辑'] });
  feedsData['https://news.example.com/atom.xml']!.items.push(
    { key: 'n-muted', title: '本周赞助特辑：云服务促销', link: 'https://news.example.com/ad', body: '推广内容', published: now },
    { key: 'n-fresh', title: '内核调度器延迟修复报告', link: 'https://news.example.com/2', body: '技术报告', published: now - 10 },
  );
  await service.refresh(newsFeed.id);
  const newsAfterMute = await service.list(newsFeed.id, false, 60, null);
  assert.equal(newsAfterMute.items.find((i) => i.title.includes('赞助特辑'))?.read, true);
  assert.equal(newsAfterMute.items.find((i) => i.title.includes('内核调度器'))?.read, false);
  // Existing unread item n1 remains unread
  assert.equal(newsAfterMute.items.find((i) => i.title === '今日早报')?.read, false);
  // Clean up the 2 extra items from news feed read state before subsequent unread assertions
  await service.markRead(newsAfterMute.items.find((i) => i.title.includes('内核调度器'))!.id, true);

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

  // R-13: Refreshing the same feed after retention cleanup must NOT re-insert pruned article t3 as unread!
  await service.refresh(techFeed.id);
  const afterPruneRefresh = await service.list(techFeed.id, false, 60, null);
  assert.deepEqual(
    afterPruneRefresh.items.map((i) => i.title),
    ['深入理解 SQLite WAL 模式', '过期但将被收藏的文章'],
    'pruned article t3 must not resurrect on subsequent refresh',
  );
  const unreadTechAfterRefresh = await service.list(techFeed.id, true, 60, null);
  assert.equal(unreadTechAfterRefresh.items.length, 0, 'pruned article t3 must not come back as unread');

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

test('R-06: public feed article image proxy blocks loopback/LAN image URLs instead of trusting image URL hostname', async (t) => {
  const root = path.resolve('.cache/rss-service-tests');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, 'r06-'));
  let receivedAllowLocal: boolean | undefined;

  const service = createRssService(dir, {
    notify: () => {},
    autoStartTimers: false,
    download: async () => ({
      title: 'Public Blog',
      items: [
        {
          key: 'p1',
          title: 'Public Post With Local Probe Images',
          link: 'https://public.example.com/post-1',
          body: encodeArticleBody(
            parseRichHtml(
              '<p>Hello</p><img src="http://127.0.0.1:19999/internal-probe.png" alt="probe"/><img src="https://cdn.example.com/pic.png" alt="pub"/>',
              'https://public.example.com/',
            ),
          ),
          published: Date.now(),
        },
      ],
    }),
    fetchImage: async (url, options) => {
      receivedAllowLocal = options?.allowLocal;
      return { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), contentType: 'image/png', finalUrl: url, status: 200 };
    },
  });
  t.after(() => {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const feedId = await service.add('https://public.example.com/rss.xml', null);
  const listed = await service.list(feedId, false, 60, null);
  const art = await service.article(listed.items[0]!.id, 1);

  // 1) Literal loopback image inside public feed is immediately blocked with 403 before even calling fetchImage!
  const loopbackProxy = art.imageProxyUrls['http://127.0.0.1:19999/internal-probe.png']!;
  const loopbackRes = await service.imageResponse(new Request(loopbackProxy));
  assert.equal(loopbackRes.status, 403, 'public feed must reject loopback image with 403');
  assert.equal(receivedAllowLocal, undefined, 'fetchImage must not even be invoked for literal loopback URL on public feed');

  // 2) Public image URL passes allowLocal: false down to fetchImage so DNS/redirect checks block LAN targets!
  const publicProxy = art.imageProxyUrls['https://cdn.example.com/pic.png']!;
  const publicRes = await service.imageResponse(new Request(publicProxy));
  assert.equal(publicRes.status, 200);
  assert.equal(receivedAllowLocal, false);
});
