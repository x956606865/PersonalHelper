import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type {
  RssArticle,
  RssDoc,
  RssFeed,
  RssFeedMetaInput,
  RssImageCacheStats,
  RssItem,
  RssListOptions,
  RssOpmlImportSummary,
  RssScope,
  RssSettings,
} from '../contracts/rss';
import { readJsonFile, writeJsonFile } from './json-file';
import { downloadFeed, fetchPageHtml, webUrl, type ParsedFeedResult } from './rss-feed';
import { decodeArticleBody, encodeArticleBody, extractArticleSearchText } from './rss-html';
import { createRssImageCache } from './rss-image-cache';
import { fetchSafe, isLiteralLocalHost, normalizeFeedUrl, type FetchSafeResult } from './rss-net';
import { buildOpml, parseOpml } from './rss-opml';
import { extractReadableArticle } from './rss-readability';
import {
  createRssHttpCacheStore,
  createRssPrunedStore,
  createRssSettingsStore,
  rssAutoRefreshSchema,
  rssRetentionSchema,
  runWithConcurrency,
} from './rss-settings';
import { ATTACHMENT_SCHEME } from './task-notes-host';

interface RawFeedRow {
  id: string;
  url: string;
  title: string;
  refreshed: number;
  error: string | null;
  unread: number;
}

interface RawArticleRow {
  id: string;
  feedId: string;
  title: string;
  published: number | null;
  received: number;
  read: number;
}

interface RawArticleListRow extends RawArticleRow {
  body: string;
  link: string | null;
}

function buildArticleSnippet(storedBody: string, maxChars = 140): string {
  const plain = extractArticleSearchText(storedBody).replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  return plain.length > maxChars ? plain.slice(0, maxChars).trimEnd() + '…' : plain;
}

function matchesMuteKeywords(title: string, storedBody: string, keywords: ReadonlyArray<string>): boolean {
  if (!keywords.length) return false;
  const lowerTitle = title.toLowerCase();
  const lowerBody = extractArticleSearchText(storedBody).toLowerCase();
  return keywords.some((kw) => {
    const needle = kw.toLowerCase();
    return Boolean(needle) && (lowerTitle.includes(needle) || lowerBody.includes(needle));
  });
}

const fulltextCacheSchema = z.object({
  version: z.literal(1),
  fetchedAt: z.number().finite(),
  body: z.string(),
});

const RASTER_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

function detectRasterMime(contentType: string, bytes: Buffer): string | null {
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalized === 'image/svg+xml') return null;
  if (RASTER_IMAGE_TYPES.has(normalized)) return normalized === 'image/jpg' ? 'image/jpeg' : normalized;
  if (!normalized || normalized === 'application/octet-stream' || normalized === 'binary/octet-stream') {
    if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.byteLength >= 6 && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif';
    if (bytes.byteLength >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  }
  return null;
}

function rasterResponse(mime: string, bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
}

function mergeAllowlistedImages(doc: RssDoc, fullDoc: RssDoc | null): string[] {
  if (!fullDoc?.images.length) return doc.images;
  const seen = new Set(doc.images);
  const merged = [...doc.images];
  for (const src of fullDoc.images) {
    if (!seen.has(src)) {
      seen.add(src);
      merged.push(src);
    }
  }
  return merged;
}

const feedIdSchema = z.uuid();
const feedMetaInputSchema = z.object({
  customTitle: z.string().max(200).nullable().optional(),
  folder: z.string().max(80).nullable().optional(),
  fetchFullText: z.boolean().optional(),
}).nullable();
const scopeSchema = z.object({
  feedId: feedIdSchema.nullable().optional(),
  folder: z.string().trim().max(80).nullable().optional(),
}).nullable();
const listOptionsSchema = z.object({
  folder: z.string().trim().max(80).nullable().optional(),
  starred: z.boolean().optional(),
  query: z.string().max(200).optional(),
}).nullable();
const settingsPatchSchema = z.object({
  autoRefreshMinutes: rssAutoRefreshSchema.optional(),
  retentionDays: rssRetentionSchema.optional(),
  showImages: z.boolean().optional(),
  muteKeywords: z.array(z.string().max(120)).max(200).optional(),
});

function errText(error: unknown): string {
  return error instanceof Error ? error.message : '刷新失败';
}

export interface RssServicePorts {
  notify: () => void;
  download?: typeof downloadFeed;
  fetchPageHtml?: typeof fetchPageHtml;
  fetchImage?: (url: string, options?: { allowLocal?: boolean }) => Promise<FetchSafeResult>;
  openExternal?: (url: string) => Promise<void>;
  isWindowAlive?: (windowId: number) => boolean;
  autoStartTimers?: boolean;
  imageCacheMaxBytes?: number;
}

export function createRssService(directory: string, ports: RssServicePorts) {
  let store: Database.Database | undefined;
  let disposed = false;
  const fetchFeed = ports.download ?? downloadFeed;
  const fetchPage = ports.fetchPageHtml ?? fetchPageHtml;
  const fetchImage = ports.fetchImage ?? ((url, options) =>
    fetchSafe(url, {
      maxBytes: 10 * 1024 * 1024,
      timeoutMs: 15_000,
      allowLocal: Boolean(options?.allowLocal),
      headers: { Accept: 'image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,*/*;q=0.5' },
    }));
  const openUrl = ports.openExternal ?? ((url) => shell.openExternal(url));
  const isWindowAlive = ports.isWindowAlive ?? (() => true);
  const settingsStore = createRssSettingsStore(directory);
  const httpCache = createRssHttpCacheStore(directory);
  const prunedStore = createRssPrunedStore(directory);
  const imageCache = createRssImageCache(path.join(directory, 'rss-images'), { maxBytes: ports.imageCacheMaxBytes });
  const fulltextDir = path.join(directory, 'rss-fulltext');
  const refreshing = new Map<string, Promise<void>>();
  const lastAttempt = new Map<string, number>();
  const imageTokens = new Map<number, string>();
  const columns = 'id,feedId,title,published,received,read';

  function fulltextFile(articleId: string): string {
    return path.join(fulltextDir, articleId + '.json');
  }

  async function readFullDoc(articleId: string): Promise<RssDoc | null> {
    const cached = await readJsonFile(fulltextFile(articleId), fulltextCacheSchema);
    if (!cached) return null;
    const doc = decodeArticleBody(cached.body);
    return doc.blocks.length > 0 || doc.text.length > 0 ? doc : null;
  }

  function removeFullDocs(articleIds: ReadonlyArray<string>): void {
    for (const id of articleIds) {
      void rm(fulltextFile(id), { force: true }).catch(() => undefined);
    }
  }

  async function ensureStoresLoaded(): Promise<void> {
    await Promise.all([settingsStore.ensureLoaded(), httpCache.ensureLoaded(), prunedStore.ensureLoaded()]);
  }

  function db(): Database.Database {
    if (store) return store;
    const connection = new Database(path.join(directory, 'rss.sqlite'));
    connection.pragma('foreign_keys = ON');
    connection.exec(`CREATE TABLE IF NOT EXISTS feeds(id TEXT PRIMARY KEY,url TEXT UNIQUE NOT NULL,title TEXT NOT NULL,refreshed INTEGER NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS articles(id TEXT PRIMARY KEY,feedId TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        sourceKey TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,link TEXT,published INTEGER,received INTEGER NOT NULL,read INTEGER NOT NULL DEFAULT 0,
        UNIQUE(feedId,sourceKey));
      CREATE INDEX IF NOT EXISTS rss_article_date ON articles(coalesce(published,received) DESC);`);
    connection.function('rss_match', (title: unknown, body: unknown, needle: unknown) => {
      const q = String(needle ?? '');
      if (!q) return 1;
      const plainBody = extractArticleSearchText(String(body ?? ''));
      return String(title ?? '').toLowerCase().includes(q) || plainBody.toLowerCase().includes(q) ? 1 : 0;
    });
    store = connection;
    return connection;
  }

  function tokenForWindow(windowId: number): string {
    let token = imageTokens.get(windowId);
    if (!token) {
      token = randomUUID();
      imageTokens.set(windowId, token);
    }
    return token;
  }

  function listEnrichedFeeds(): RssFeed[] {
    const rows = db().prepare(`SELECT f.*,COUNT(a.id) AS unread FROM feeds f LEFT JOIN articles a ON a.feedId=f.id AND a.read=0
      GROUP BY f.id`).all() as RawFeedRow[];
    return rows.map((row) => {
      const meta = settingsStore.getFeedMetaSync(row.id);
      return {
        id: row.id,
        title: meta.customTitle ?? row.title,
        sourceTitle: row.title,
        customTitle: meta.customTitle,
        folder: meta.folder,
        fetchFullText: meta.fetchFullText,
        url: row.url,
        refreshed: row.refreshed,
        error: row.error,
        unread: row.unread,
      };
    }).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  function feedIdsForScope(feeds: ReadonlyArray<RssFeed>, scope: RssScope | null | undefined): string[] | null {
    if (scope?.feedId) return [scope.feedId];
    const folder = scope?.folder?.trim();
    if (folder) return feeds.filter((f) => f.folder === folder).map((f) => f.id);
    return null;
  }

  function pruneExpiredArticles(): void {
    const { retentionDays } = settingsStore.getSettingsSync();
    if (retentionDays <= 0) return;
    const cutoff = Date.now() - retentionDays * 86_400_000;
    const conn = db();
    const candidates = conn.prepare(
      'SELECT id, feedId, sourceKey FROM articles WHERE read=1 AND coalesce(published,received)<?',
    ).all(cutoff) as Array<{ id: string; feedId: string; sourceKey: string }>;
    const toDelete = candidates.filter((row) => !settingsStore.isStarredSync(row.id));
    if (!toDelete.length) return;
    const del = conn.prepare('DELETE FROM articles WHERE id=?');
    conn.transaction(() => {
      for (const row of toDelete) del.run(row.id);
    })();
    prunedStore.recordPruned(toDelete);
    removeFullDocs(toDelete.map((row) => row.id));
  }

  // RSS-R49: apply muteKeywords only on initial INSERT so refreshes never overwrite user read/unread state.
  function save(id: string, url: string, feed: ParsedFeedResult, isNew: boolean): string {
    const conn = db();
    const now = Date.now();
    const muteKeywords = settingsStore.getSettingsSync().muteKeywords;
    return conn.transaction(() => {
      let targetId = id;
      if (isNew) {
        const existing = conn.prepare('SELECT id FROM feeds WHERE url=?').get(url) as { id: string } | undefined;
        if (existing) targetId = existing.id;
        else conn.prepare('INSERT INTO feeds(id,url,title,refreshed) VALUES(?,?,?,?)').run(id, url, feed.title, now);
      } else if (!conn.prepare('UPDATE feeds SET title=?,refreshed=?,error=NULL WHERE id=?').run(feed.title, now, id).changes) {
        return id;
      }
      const upsert = conn.prepare(`INSERT INTO articles(id,feedId,sourceKey,title,body,link,published,received,read) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(feedId,sourceKey) DO UPDATE SET title=excluded.title,body=excluded.body,link=excluded.link,published=excluded.published`);
      for (const entry of feed.items) {
        if (prunedStore.hasSync(targetId, entry.key)) continue;
        const initialRead = matchesMuteKeywords(entry.title, entry.body, muteKeywords) ? 1 : 0;
        upsert.run(randomUUID(), targetId, entry.key, entry.title, entry.body, entry.link, entry.published, now, initialRead);
      }
      return targetId;
    })();
  }

  function refreshOne(id: string): Promise<void> {
    const pending = refreshing.get(id);
    if (pending) return pending;
    const feed = db().prepare('SELECT url FROM feeds WHERE id=?').get(id) as { url: string } | undefined;
    if (!feed) throw new Error('订阅源已移除。');
    lastAttempt.set(id, Date.now());
    const conditional = httpCache.getSync(id);
    const job = fetchFeed(feed.url, { conditional }).then(
      async (data) => {
        if (disposed) return;
        if (data.notModified) {
          db().prepare('UPDATE feeds SET refreshed=?,error=NULL WHERE id=?').run(Date.now(), id);
        } else {
          save(id, feed.url, data, false);
          pruneExpiredArticles();
        }
        if (data.etag || data.lastModified) {
          await httpCache.set(id, { etag: data.etag, lastModified: data.lastModified });
        }
      },
      (error) => {
        if (!disposed) {
          db().prepare('UPDATE feeds SET error=? WHERE id=?').run(errText(error), id);
        }
        throw error;
      },
    ).finally(() => {
      refreshing.delete(id);
      if (!disposed) ports.notify();
    });
    refreshing.set(id, job);
    return job;
  }

  let autoRefreshBusy = false;
  async function checkAutoRefresh(): Promise<void> {
    if (disposed || autoRefreshBusy) return;
    await ensureStoresLoaded();
    if (disposed) return;
    const { autoRefreshMinutes } = settingsStore.getSettingsSync();
    if (autoRefreshMinutes <= 0) return;
    const intervalMs = autoRefreshMinutes * 60_000;
    const now = Date.now();
    const feeds = listEnrichedFeeds();
    const due = feeds.filter((feed) => now - Math.max(feed.refreshed, lastAttempt.get(feed.id) ?? 0) >= intervalMs);
    if (!due.length) return;
    autoRefreshBusy = true;
    try {
      await runWithConcurrency(due, 4, (feed) => refreshOne(feed.id).catch(() => undefined));
    } finally {
      autoRefreshBusy = false;
    }
  }

  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let periodicTimer: ReturnType<typeof setInterval> | undefined;
  if (ports.autoStartTimers !== false) {
    startupTimer = setTimeout(() => { void checkAutoRefresh(); }, 1_500);
    startupTimer.unref?.();
    periodicTimer = setInterval(() => { void checkAutoRefresh(); }, 60_000);
    periodicTimer.unref?.();
  }

  async function buildArticleResult(id: string, windowId: number): Promise<RssArticle> {
    const row = db().prepare('SELECT ' + columns + ',body,link FROM articles WHERE id=?').get(id) as (RawArticleRow & { body: string; link: string | null }) | undefined;
    if (!row) throw new Error('文章已移除。');
    const doc = decodeArticleBody(row.body);
    const fullDoc = await readFullDoc(row.id);
    const allImages = mergeAllowlistedImages(doc, fullDoc);
    const token = tokenForWindow(windowId);
    const imageProxyUrls: Record<string, string> = {};
    allImages.forEach((src, index) => {
      imageProxyUrls[src] = `${ATTACHMENT_SCHEME}://rss-image/${row.id}/${index}?token=${token}`;
    });
    return {
      ...row,
      snippet: buildArticleSnippet(row.body),
      body: doc.text,
      read: Boolean(row.read),
      starred: settingsStore.isStarredSync(row.id),
      doc,
      fullDoc,
      imageProxyUrls,
    };
  }

  return {
    async list(rawFeed: unknown, rawUnread: unknown, rawCount: unknown, rawOptions: unknown) {
      await ensureStoresLoaded();
      const id = feedIdSchema.nullable().parse(rawFeed);
      const onlyUnread = z.boolean().parse(rawUnread);
      const limit = z.number().int().positive().max(2_000).parse(rawCount);
      const options: RssListOptions | null = listOptionsSchema.parse(rawOptions);
      const feeds = listEnrichedFeeds();
      const starredIds = settingsStore.starredIdsSync();
      let starredCount = 0;
      if (starredIds.length > 0) {
        const placeholders = starredIds.map(() => '?').join(',');
        const row = db().prepare(`SELECT COUNT(*) AS n FROM articles WHERE id IN (${placeholders})`).get(...starredIds) as { n: number };
        starredCount = row.n;
      }

      const clauses: string[] = [];
      const params: unknown[] = [];
      const targetFeedIds = feedIdsForScope(feeds, { feedId: id, folder: id ? null : options?.folder });
      if (targetFeedIds !== null) {
        if (!targetFeedIds.length) {
          return { feeds, items: [], more: false, starredCount, settings: settingsStore.getSettingsSync() };
        }
        clauses.push(`feedId IN (${targetFeedIds.map(() => '?').join(',')})`);
        params.push(...targetFeedIds);
      }
      if (onlyUnread) clauses.push('read=0');
      if (options?.starred) {
        if (!starredIds.length) {
          return { feeds, items: [], more: false, starredCount, settings: settingsStore.getSettingsSync() };
        }
        clauses.push(`id IN (${starredIds.map(() => '?').join(',')})`);
        params.push(...starredIds);
      }
      const query = options?.query?.trim().toLowerCase() ?? '';
      if (query) {
        clauses.push('rss_match(title,body,?)=1');
        params.push(query);
      }

      const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
      const rows = db().prepare(`SELECT ${columns},body,link FROM articles ${where}
        ORDER BY coalesce(published,received) DESC,rowid ASC LIMIT ?`).all(...params, limit + 1) as RawArticleListRow[];
      const items: RssItem[] = rows.slice(0, limit).map((row) => ({
        id: row.id,
        feedId: row.feedId,
        title: row.title,
        snippet: buildArticleSnippet(row.body),
        link: row.link ? webUrl(row.link) : null,
        published: row.published,
        received: row.received,
        read: Boolean(row.read),
        starred: settingsStore.isStarredSync(row.id),
      }));
      return {
        feeds,
        items,
        more: rows.length > limit,
        starredCount,
        settings: settingsStore.getSettingsSync(),
      };
    },

    async add(rawUrl: unknown, rawMeta: unknown): Promise<string> {
      await ensureStoresLoaded();
      const url = normalizeFeedUrl(z.string().trim().max(4096).parse(rawUrl));
      if (!url) throw new Error('请输入 HTTP 或 HTTPS 订阅地址。');
      const meta: RssFeedMetaInput | null = feedMetaInputSchema.parse(rawMeta);
      const existing = db().prepare('SELECT id FROM feeds WHERE url=?').get(url) as { id: string } | undefined;
      if (existing) {
        if (meta) {
          await settingsStore.setFeedMeta(existing.id, meta, true);
          ports.notify();
        }
        return existing.id;
      }
      const fetched = await fetchFeed(url, { allowDiscovery: true });
      if (fetched.notModified) throw new Error('订阅源为空。');
      const canonicalUrl = (fetched.feedUrl && normalizeFeedUrl(fetched.feedUrl)) || url;
      const id = save(randomUUID(), canonicalUrl, fetched, true);
      if (fetched.etag || fetched.lastModified) {
        await httpCache.set(id, { etag: fetched.etag, lastModified: fetched.lastModified });
      }
      if (meta) await settingsStore.setFeedMeta(id, meta, canonicalUrl !== url);
      lastAttempt.set(id, Date.now());
      pruneExpiredArticles();
      ports.notify();
      return id;
    },

    async updateFeed(rawId: unknown, rawMeta: unknown): Promise<void> {
      await ensureStoresLoaded();
      const id = feedIdSchema.parse(rawId);
      const meta = feedMetaInputSchema.parse(rawMeta);
      const exists = db().prepare('SELECT id FROM feeds WHERE id=?').get(id) as { id: string } | undefined;
      if (!exists) throw new Error('订阅源已移除。');
      await settingsStore.setFeedMeta(id, meta ?? {});
      ports.notify();
    },

    async renameFolder(rawFolder: unknown, rawNextFolder: unknown): Promise<number> {
      await ensureStoresLoaded();
      const folder = z.string().trim().min(1).max(80).parse(rawFolder);
      const nextFolder = z.string().max(80).nullable().parse(rawNextFolder);
      const updated = await settingsStore.renameFolder(folder, nextFolder);
      if (updated > 0) ports.notify();
      return updated;
    },

    async refresh(rawId: unknown): Promise<void> {
      await ensureStoresLoaded();
      return refreshOne(feedIdSchema.parse(rawId));
    },

    async refreshScope(rawScope: unknown) {
      await ensureStoresLoaded();
      const scope = scopeSchema.parse(rawScope);
      const feeds = listEnrichedFeeds();
      const targetIds = feedIdsForScope(feeds, scope);
      const targets = targetIds === null ? feeds : feeds.filter((f) => targetIds.includes(f.id));
      const failures: Array<{ title: string; error: string }> = [];
      await runWithConcurrency(targets, 4, async (feed) => {
        try {
          await refreshOne(feed.id);
        } catch (error) {
          failures.push({ title: feed.title, error: errText(error) });
        }
      });
      return { refreshed: targets.length - failures.length, failures };
    },

    async remove(rawId: unknown): Promise<void> {
      await ensureStoresLoaded();
      const id = feedIdSchema.parse(rawId);
      const articleRows = db().prepare('SELECT id FROM articles WHERE feedId=?').all(id) as Array<{ id: string }>;
      db().prepare('DELETE FROM feeds WHERE id=?').run(id);
      lastAttempt.delete(id);
      const removedIds = articleRows.map((row) => row.id);
      removeFullDocs(removedIds);
      await Promise.all([
        settingsStore.removeFeed(id, removedIds),
        httpCache.remove(id),
        prunedStore.remove(id),
      ]);
      ports.notify();
    },

    async article(rawId: unknown, windowId = 0): Promise<RssArticle> {
      await ensureStoresLoaded();
      return buildArticleResult(feedIdSchema.parse(rawId), windowId);
    },

    async fetchFullArticle(rawId: unknown, windowId = 0): Promise<RssArticle> {
      await ensureStoresLoaded();
      const id = feedIdSchema.parse(rawId);
      const row = db().prepare(
        'SELECT a.title,a.link,f.url AS feedUrl FROM articles a JOIN feeds f ON f.id=a.feedId WHERE a.id=?',
      ).get(id) as { title: string; link: string | null; feedUrl: string } | undefined;
      if (!row) throw new Error('文章已移除。');
      const link = row.link && webUrl(row.link);
      if (!link) throw new Error('文章没有可提取的原文链接。');

      const allowLocal = isLiteralLocalHost(new URL(row.feedUrl).hostname);
      const { html, finalUrl } = await fetchPage(link, { allowLocal });
      const { doc } = extractReadableArticle(html, finalUrl, row.title);
      if (!doc.blocks.length && !doc.text.trim()) {
        throw new Error('未能从原网页提取到有效正文，请直接打开原文查看。');
      }
      await mkdir(fulltextDir, { recursive: true });
      await writeJsonFile(fulltextFile(id), {
        version: 1 as const,
        fetchedAt: Date.now(),
        body: encodeArticleBody(doc),
      });
      ports.notify();
      return buildArticleResult(id, windowId);
    },

    markRead(rawId: unknown, rawRead: unknown): void {
      db().prepare('UPDATE articles SET read=? WHERE id=?').run(Number(z.boolean().parse(rawRead)), feedIdSchema.parse(rawId));
      ports.notify();
    },

    async markAllRead(rawScope: unknown): Promise<number> {
      await ensureStoresLoaded();
      const scope = scopeSchema.parse(rawScope);
      const feeds = listEnrichedFeeds();
      const targetIds = feedIdsForScope(feeds, scope);
      let changes = 0;
      if (targetIds === null) {
        changes = db().prepare('UPDATE articles SET read=1 WHERE read=0').run().changes;
      } else if (targetIds.length > 0) {
        const placeholders = targetIds.map(() => '?').join(',');
        changes = db().prepare(`UPDATE articles SET read=1 WHERE read=0 AND feedId IN (${placeholders})`).run(...targetIds).changes;
      }
      if (changes > 0) ports.notify();
      return changes;
    },

    async setStarred(rawId: unknown, rawStarred: unknown): Promise<void> {
      await ensureStoresLoaded();
      const id = feedIdSchema.parse(rawId);
      const starred = z.boolean().parse(rawStarred);
      const exists = db().prepare('SELECT id FROM articles WHERE id=?').get(id) as { id: string } | undefined;
      if (!exists) throw new Error('文章已移除。');
      await settingsStore.setStarred(id, starred);
      ports.notify();
    },

    getSettings(): Promise<RssSettings> {
      return settingsStore.getSettings();
    },

    async setSettings(rawPatch: unknown): Promise<RssSettings> {
      await ensureStoresLoaded();
      const patch = settingsPatchSchema.parse(rawPatch);
      const updated = await settingsStore.updateSettings(patch);
      pruneExpiredArticles();
      ports.notify();
      if (patch.autoRefreshMinutes && patch.autoRefreshMinutes > 0) {
        void checkAutoRefresh();
      }
      return updated;
    },

    getImageCacheStats(): Promise<RssImageCacheStats> {
      return imageCache.stats();
    },

    clearImageCache(): Promise<RssImageCacheStats> {
      return imageCache.clear();
    },

    async importOpmlXml(xml: string): Promise<Omit<RssOpmlImportSummary, 'canceled'>> {
      await ensureStoresLoaded();
      const entries = parseOpml(xml);
      if (!entries.length) throw new Error('OPML 文件中没有找到可导入的 HTTP/HTTPS 订阅地址。');
      if (entries.length > 500) throw new Error('单次最多导入 500 个订阅源。');

      let added = 0;
      let existingCount = 0;
      const failed: Array<{ url: string; error: string }> = [];
      const toFetch: typeof entries = [];

      for (const entry of entries) {
        const existing = db().prepare('SELECT id FROM feeds WHERE url=?').get(entry.url) as { id: string } | undefined;
        if (existing) {
          existingCount++;
          await settingsStore.setFeedMeta(existing.id, { customTitle: entry.title ?? null, folder: entry.folder ?? null }, true);
        } else {
          toFetch.push(entry);
        }
      }

      await runWithConcurrency(toFetch, 4, async (entry) => {
        try {
          const feed = await fetchFeed(entry.url);
          if (feed.notModified) return;
          const id = save(randomUUID(), entry.url, feed, true);
          lastAttempt.set(id, Date.now());
          if (feed.etag || feed.lastModified) {
            await httpCache.set(id, { etag: feed.etag, lastModified: feed.lastModified });
          }
          await settingsStore.setFeedMeta(
            id,
            {
              customTitle: entry.title && entry.title !== feed.title ? entry.title : null,
              folder: entry.folder ?? null,
            },
            true,
          );
          added++;
        } catch (error) {
          const message = errText(error);
          failed.push({ url: entry.url, error: message });
          if (!message.includes('本机或内网')) {
            const fallbackTitle = entry.title || new URL(entry.url).hostname;
            const id = randomUUID();
            const inserted = db().prepare(
              'INSERT INTO feeds(id,url,title,refreshed,error) VALUES(?,?,?,0,?) ON CONFLICT(url) DO NOTHING',
            ).run(id, entry.url, fallbackTitle, message);
            if (inserted.changes > 0) {
              lastAttempt.set(id, Date.now());
              await settingsStore.setFeedMeta(id, { customTitle: entry.title ?? null, folder: entry.folder ?? null }, true);
              added++;
            }
          }
        }
      });

      pruneExpiredArticles();
      ports.notify();
      return { added, existing: existingCount, failed };
    },

    async buildExportOpml(): Promise<{ xml: string; count: number }> {
      await ensureStoresLoaded();
      const feeds = listEnrichedFeeds();
      if (!feeds.length) throw new Error('当前没有可导出的订阅源。');
      const xml = buildOpml(feeds.map((feed) => ({ url: feed.url, title: feed.title, folder: feed.folder })));
      return { xml, count: feeds.length };
    },

    openOriginal(rawId: unknown): Promise<void> {
      const row = db().prepare('SELECT link FROM articles WHERE id=?').get(feedIdSchema.parse(rawId)) as { link: string | null } | undefined;
      const url = row?.link && webUrl(row.link);
      if (!url) throw new Error('文章没有可打开的原文链接。');
      return openUrl(url);
    },

    openLink(rawUrl: unknown): Promise<void> {
      const url = webUrl(z.string().trim().max(4096).parse(rawUrl));
      if (!url) throw new Error('仅支持打开 HTTP 或 HTTPS 链接。');
      return openUrl(url);
    },

    // RSS-R40, RSS-R46, RSS-R47: serve allowlisted images from local disk cache first, then safe network proxy.
    async imageResponse(request: Request & { initiatorOrigin?: string }): Promise<Response> {
      try {
        if (
          disposed
          || request.method !== 'GET'
          || (request.initiatorOrigin && !['null', 'file://'].includes(request.initiatorOrigin))
        ) {
          return new Response(null, { status: 403 });
        }
        const url = new URL(request.url);
        const pieces = url.pathname.split('/');
        const token = url.searchParams.get('token');
        if (
          url.protocol !== ATTACHMENT_SCHEME + ':'
          || url.hostname !== 'rss-image'
          || url.port
          || url.username
          || url.password
          || url.hash
          || pieces.length !== 3
          || [...url.searchParams.keys()].join(',') !== 'token'
          || !token
        ) {
          return new Response(null, { status: 400 });
        }
        const ownerWindow = [...imageTokens.entries()].find(([wid, value]) => value === token && isWindowAlive(wid))?.[0];
        const articleId = pieces[1] ?? '';
        const index = Number(pieces[2]);
        if (
          ownerWindow === undefined
          || !feedIdSchema.safeParse(articleId).success
          || !Number.isInteger(index)
          || index < 0
          || index >= 500
        ) {
          return new Response(null, { status: 403 });
        }
        const row = db().prepare(
          'SELECT a.body, f.url AS feedUrl FROM articles a JOIN feeds f ON f.id=a.feedId WHERE a.id=?',
        ).get(articleId) as { body: string; feedUrl: string } | undefined;
        if (!row) return new Response(null, { status: 404 });
        const allowLocal = isLiteralLocalHost(new URL(row.feedUrl).hostname);
        const doc = decodeArticleBody(row.body);
        const fullDoc = await readFullDoc(articleId);
        const allImages = mergeAllowlistedImages(doc, fullDoc);
        const target = allImages[index];
        const safeTarget = target ? webUrl(target) : null;
        if (!safeTarget) return new Response(null, { status: 404 });
        if (!allowLocal && isLiteralLocalHost(new URL(safeTarget).hostname)) {
          return new Response(null, { status: 403 });
        }

        const cached = await imageCache.get(safeTarget);
        if (cached) {
          if (disposed || imageTokens.get(ownerWindow) !== token || !isWindowAlive(ownerWindow)) {
            return new Response(null, { status: 403 });
          }
          return rasterResponse(cached.mime, cached.bytes);
        }

        const fetched = await fetchImage(safeTarget, { allowLocal });
        if (disposed || imageTokens.get(ownerWindow) !== token || !isWindowAlive(ownerWindow)) {
          return new Response(null, { status: 403 });
        }
        const mime = detectRasterMime(fetched.contentType, fetched.bytes);
        if (!mime) return new Response(null, { status: 415 });

        await imageCache.put(safeTarget, mime, fetched.bytes);
        return rasterResponse(mime, fetched.bytes);
      } catch {
        return new Response(null, { status: 404 });
      }
    },

    releaseWindow(windowId: number): void {
      imageTokens.delete(windowId);
    },

    checkAutoRefresh,

    close(): void {
      disposed = true;
      imageTokens.clear();
      if (startupTimer) clearTimeout(startupTimer);
      if (periodicTimer) clearInterval(periodicTimer);
      store?.close();
    },
  };
}

export interface RssHost {
  close: () => void;
  releaseWindow: (windowId: number) => void;
  imageResponse: (request: Request & { initiatorOrigin?: string }) => Promise<Response>;
}

export function registerRss(
  directory: string,
  verify: (event: IpcMainInvokeEvent, args: unknown[], count: number) => BrowserWindow,
  notify: () => void,
  isWindowAlive?: (windowId: number) => boolean,
): RssHost {
  const service = createRssService(directory, { notify, isWindowAlive });

  function handle(name: string, count: number, run: (window: BrowserWindow, ...args: unknown[]) => unknown) {
    ipcMain.handle('rss:' + name, (event, ...args) => {
      const window = verify(event, args, count);
      return run(window, ...args);
    });
  }

  handle('list', 4, (_win, feed, unread, count, options) => service.list(feed, unread, count, options));
  handle('add', 2, (_win, url, meta) => service.add(url, meta));
  handle('update-feed', 2, (_win, id, meta) => service.updateFeed(id, meta));
  handle('rename-folder', 2, (_win, folder, nextFolder) => service.renameFolder(folder, nextFolder));
  handle('refresh', 1, (_win, id) => service.refresh(id));
  handle('refresh-scope', 1, (_win, scope) => service.refreshScope(scope));
  handle('remove', 1, (_win, id) => service.remove(id));
  handle('article', 1, (win, id) => service.article(id, win.id));
  handle('fetch-full', 1, (win, id) => service.fetchFullArticle(id, win.id));
  handle('read', 2, (_win, id, read) => service.markRead(id, read));
  handle('read-all', 1, (_win, scope) => service.markAllRead(scope));
  handle('star', 2, (_win, id, starred) => service.setStarred(id, starred));
  handle('get-settings', 0, () => service.getSettings());
  handle('set-settings', 1, (_win, patch) => service.setSettings(patch));
  handle('image-cache-stats', 0, () => service.getImageCacheStats());
  handle('clear-image-cache', 0, () => service.clearImageCache());
  handle('open', 1, (_win, id) => service.openOriginal(id));
  handle('open-link', 1, (_win, url) => service.openLink(url));

  handle('import-opml', 0, async (window): Promise<RssOpmlImportSummary> => {
    const picked = await dialog.showOpenDialog(window, {
      title: '导入 OPML 订阅列表',
      properties: ['openFile'],
      filters: [{ name: 'OPML 订阅文件', extensions: ['opml', 'xml'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { canceled: true, added: 0, existing: 0, failed: [] };
    }
    const filePath = picked.filePaths[0];
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('请选择有效的 OPML 普通文件。');
    if (info.size > 5 * 1024 * 1024) throw new Error('OPML 文件超过 5 MB。');
    const summary = await service.importOpmlXml(await readFile(filePath, 'utf8'));
    return { canceled: false, ...summary };
  });

  handle('export-opml', 0, async (window) => {
    const { xml, count } = await service.buildExportOpml();
    const picked = await dialog.showSaveDialog(window, {
      title: '导出 OPML 订阅列表',
      defaultPath: 'reipanel-subscriptions.opml',
      filters: [{ name: 'OPML 订阅文件', extensions: ['opml', 'xml'] }],
    });
    if (picked.canceled || !picked.filePath) {
      return { canceled: true, count: 0 };
    }
    await writeFile(picked.filePath, xml, 'utf8');
    return { canceled: false, count };
  });

  return {
    close: () => service.close(),
    releaseWindow: (windowId) => service.releaseWindow(windowId),
    imageResponse: (request) => service.imageResponse(request),
  };
}
