import path from 'node:path';
import { z } from 'zod';
import type { RssAutoRefreshMinutes, RssFeedMetaInput, RssRetentionDays, RssSettings } from '../contracts/rss';
import { readJsonFile, writeJsonFile } from './json-file';
import type { FetchSafeConditional } from './rss-net';

export const rssAutoRefreshSchema = z.union([
  z.literal(0),
  z.literal(15),
  z.literal(30),
  z.literal(60),
  z.literal(180),
  z.literal(360),
]);

export const rssRetentionSchema = z.union([
  z.literal(0),
  z.literal(30),
  z.literal(90),
  z.literal(180),
]);

const feedMetaSchema = z.object({
  customTitle: z.string().trim().max(200).optional(),
  folder: z.string().trim().max(80).optional(),
  fetchFullText: z.boolean().optional(),
});

const rssSettingsFileSchema = z.object({
  version: z.literal(1).default(1),
  autoRefreshMinutes: rssAutoRefreshSchema.default(60),
  retentionDays: rssRetentionSchema.default(90),
  showImages: z.boolean().default(true),
  muteKeywords: z.array(z.string()).default([]),
  feeds: z.record(z.string(), feedMetaSchema).default({}),
  starred: z.record(z.string(), z.number().finite()).default({}),
});

type RssSettingsData = z.infer<typeof rssSettingsFileSchema>;

export interface RssFeedMeta {
  customTitle: string | null;
  folder: string | null;
  fetchFullText: boolean;
}

export function normalizeMuteKeywords(raw: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const cleaned = item.trim().slice(0, 80);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 100) break;
  }
  return out;
}

function emptyData(): RssSettingsData {
  return {
    version: 1,
    autoRefreshMinutes: 60,
    retentionDays: 90,
    showImages: true,
    muteKeywords: [],
    feeds: {},
    starred: {},
  };
}

function cleanText(value: string | null | undefined, maxLength: number): string | undefined {
  const trimmed = value?.trim().slice(0, maxLength) ?? '';
  return trimmed || undefined;
}

export interface RssSettingsStore {
  ensureLoaded(): Promise<void>;
  getSettings(): Promise<RssSettings>;
  getSettingsSync(): RssSettings;
  updateSettings(patch: {
    autoRefreshMinutes?: RssAutoRefreshMinutes;
    retentionDays?: RssRetentionDays;
    showImages?: boolean;
    muteKeywords?: string[];
  }): Promise<RssSettings>;
  getFeedMeta(feedId: string): Promise<RssFeedMeta>;
  getFeedMetaSync(feedId: string): RssFeedMeta;
  setFeedMeta(feedId: string, meta: RssFeedMetaInput, onlyIfMissing?: boolean): Promise<void>;
  renameFolder(folder: string, nextFolder: string | null): Promise<number>;
  isStarred(articleId: string): Promise<boolean>;
  isStarredSync(articleId: string): boolean;
  starredIdsSync(): string[];
  setStarred(articleId: string, starred: boolean): Promise<void>;
  removeFeed(feedId: string, articleIds: ReadonlyArray<string>): Promise<void>;
}

// Stores user preferences, custom titles/folders, mute rules and starred article IDs in userData/rss-settings.json.
export function createRssSettingsStore(directory: string): RssSettingsStore {
  const file = path.join(directory, 'rss-settings.json');
  let cache: RssSettingsData | undefined;
  let loading: Promise<RssSettingsData> | undefined;
  let writeChain: Promise<void> = Promise.resolve();

  async function load(): Promise<RssSettingsData> {
    if (cache) return cache;
    if (!loading) {
      loading = readJsonFile(file, rssSettingsFileSchema).then((parsed) => {
        cache = parsed
          ? { ...parsed, muteKeywords: normalizeMuteKeywords(parsed.muteKeywords) }
          : emptyData();
        return cache;
      });
    }
    return loading;
  }

  function persist(data: RssSettingsData): Promise<void> {
    const snapshot: RssSettingsData = {
      ...data,
      muteKeywords: [...data.muteKeywords],
      feeds: { ...data.feeds },
      starred: { ...data.starred },
    };
    writeChain = writeChain.catch(() => undefined).then(() => writeJsonFile(file, snapshot));
    return writeChain;
  }

  function pickSettings(data: RssSettingsData): RssSettings {
    return {
      autoRefreshMinutes: data.autoRefreshMinutes,
      retentionDays: data.retentionDays,
      showImages: data.showImages,
      muteKeywords: [...data.muteKeywords],
    };
  }

  function readMeta(data: RssSettingsData, feedId: string): RssFeedMeta {
    const entry = data.feeds[feedId];
    return {
      customTitle: entry?.customTitle ?? null,
      folder: entry?.folder ?? null,
      fetchFullText: Boolean(entry?.fetchFullText),
    };
  }

  function writeMetaEntry(data: RssSettingsData, feedId: string, nextTitle?: string, nextFolder?: string, nextFullText?: boolean): boolean {
    if (!nextTitle && !nextFolder && !nextFullText) {
      if (!(feedId in data.feeds)) return false;
      delete data.feeds[feedId];
      return true;
    }
    data.feeds[feedId] = {
      ...(nextTitle ? { customTitle: nextTitle } : {}),
      ...(nextFolder ? { folder: nextFolder } : {}),
      ...(nextFullText ? { fetchFullText: true } : {}),
    };
    return true;
  }

  return {
    async ensureLoaded() {
      await load();
    },
    async getSettings() {
      return pickSettings(await load());
    },
    getSettingsSync() {
      return pickSettings(cache ?? emptyData());
    },
    async updateSettings(patch) {
      const data = await load();
      if (patch.autoRefreshMinutes !== undefined) data.autoRefreshMinutes = patch.autoRefreshMinutes;
      if (patch.retentionDays !== undefined) data.retentionDays = patch.retentionDays;
      if (patch.showImages !== undefined) data.showImages = patch.showImages;
      if (patch.muteKeywords !== undefined) data.muteKeywords = normalizeMuteKeywords(patch.muteKeywords);
      await persist(data);
      return pickSettings(data);
    },
    async getFeedMeta(feedId) {
      return readMeta(await load(), feedId);
    },
    getFeedMetaSync(feedId) {
      return readMeta(cache ?? emptyData(), feedId);
    },
    async setFeedMeta(feedId, meta, onlyIfMissing = false) {
      const data = await load();
      const prev = data.feeds[feedId] ?? {};
      const nextTitle = meta.customTitle === undefined
        ? prev.customTitle
        : onlyIfMissing && prev.customTitle
          ? prev.customTitle
          : cleanText(meta.customTitle, 200);
      const nextFolder = meta.folder === undefined
        ? prev.folder
        : onlyIfMissing && prev.folder
          ? prev.folder
          : cleanText(meta.folder, 80);
      const nextFullText = meta.fetchFullText === undefined
        ? prev.fetchFullText
        : onlyIfMissing && prev.fetchFullText !== undefined
          ? prev.fetchFullText
          : meta.fetchFullText;
      if (writeMetaEntry(data, feedId, nextTitle, nextFolder, nextFullText)) {
        await persist(data);
      }
    },
    async renameFolder(folder, nextFolder) {
      const source = folder.trim();
      if (!source) return 0;
      const target = cleanText(nextFolder, 80);
      if (target === source) return 0;
      const data = await load();
      let updated = 0;
      for (const [feedId, entry] of Object.entries(data.feeds)) {
        if (entry?.folder !== source) continue;
        updated++;
        writeMetaEntry(data, feedId, entry.customTitle, target, entry.fetchFullText);
      }
      if (updated > 0) await persist(data);
      return updated;
    },
    async isStarred(articleId) {
      const data = await load();
      return Boolean(data.starred[articleId]);
    },
    isStarredSync(articleId) {
      return Boolean((cache ?? emptyData()).starred[articleId]);
    },
    starredIdsSync() {
      return Object.keys((cache ?? emptyData()).starred);
    },
    async setStarred(articleId, starred) {
      const data = await load();
      if (starred) {
        data.starred[articleId] = Date.now();
      } else if (articleId in data.starred) {
        delete data.starred[articleId];
      } else {
        return;
      }
      await persist(data);
    },
    async removeFeed(feedId, articleIds) {
      const data = await load();
      let changed = false;
      if (feedId in data.feeds) {
        delete data.feeds[feedId];
        changed = true;
      }
      for (const id of articleIds) {
        if (id in data.starred) {
          delete data.starred[id];
          changed = true;
        }
      }
      if (changed) await persist(data);
    },
  };
}

const httpConditionalEntrySchema = z.object({
  etag: z.string().max(512).optional(),
  lastModified: z.string().max(128).optional(),
});

const rssHttpCacheFileSchema = z.object({
  version: z.literal(1).default(1),
  feeds: z.record(z.string(), httpConditionalEntrySchema).default({}),
});

type RssHttpCacheData = z.infer<typeof rssHttpCacheFileSchema>;

// RSS-R48: separate HTTP conditional validator cache so background refreshes do not churn user settings.
export function createRssHttpCacheStore(directory: string) {
  const file = path.join(directory, 'rss-http-cache.json');
  let cache: RssHttpCacheData | undefined;
  let loading: Promise<RssHttpCacheData> | undefined;
  let writeChain: Promise<void> = Promise.resolve();

  async function load(): Promise<RssHttpCacheData> {
    if (cache) return cache;
    if (!loading) {
      loading = readJsonFile(file, rssHttpCacheFileSchema).then((parsed) => {
        cache = parsed ?? { version: 1, feeds: {} };
        return cache;
      });
    }
    return loading;
  }

  function persist(data: RssHttpCacheData): Promise<void> {
    const snapshot: RssHttpCacheData = { version: 1, feeds: { ...data.feeds } };
    writeChain = writeChain.catch(() => undefined).then(() => writeJsonFile(file, snapshot));
    return writeChain;
  }

  return {
    async ensureLoaded(): Promise<void> {
      await load();
    },
    getSync(feedId: string): FetchSafeConditional | undefined {
      return cache?.feeds[feedId];
    },
    async set(feedId: string, validators: FetchSafeConditional): Promise<void> {
      const etag = validators.etag?.trim().slice(0, 512) || undefined;
      const lastModified = validators.lastModified?.trim().slice(0, 128) || undefined;
      if (!etag && !lastModified) return;
      const data = await load();
      const prev = data.feeds[feedId];
      if (prev?.etag === etag && prev?.lastModified === lastModified) return;
      data.feeds[feedId] = {
        ...(etag ? { etag } : {}),
        ...(lastModified ? { lastModified } : {}),
      };
      await persist(data);
    },
    async remove(feedId: string): Promise<void> {
      const data = await load();
      if (!(feedId in data.feeds)) return;
      delete data.feeds[feedId];
      await persist(data);
    },
  };
}

const rssPrunedFileSchema = z.object({
  version: z.literal(1).default(1),
  feeds: z.record(z.string(), z.array(z.string().max(1024)).max(2500)).default({}),
});

type RssPrunedData = z.infer<typeof rssPrunedFileSchema>;

const MAX_PRUNED_KEYS_PER_FEED = 2000;

// Remembers sourceKeys of expired articles pruned by retention policy so refreshes do not resurrect them as unread.
export function createRssPrunedStore(directory: string) {
  const file = path.join(directory, 'rss-pruned.json');
  let cache: RssPrunedData | undefined;
  let setsByFeed = new Map<string, Set<string>>();
  let loading: Promise<RssPrunedData> | undefined;
  let writeChain: Promise<void> = Promise.resolve();

  function syncSets(data: RssPrunedData): void {
    setsByFeed = new Map();
    for (const [feedId, keys] of Object.entries(data.feeds)) {
      if (keys.length > 0) setsByFeed.set(feedId, new Set(keys));
    }
  }

  async function load(): Promise<RssPrunedData> {
    if (cache) return cache;
    if (!loading) {
      loading = readJsonFile(file, rssPrunedFileSchema).then((parsed) => {
        cache = parsed ?? { version: 1, feeds: {} };
        syncSets(cache);
        return cache;
      });
    }
    return loading;
  }

  function persist(data: RssPrunedData): Promise<void> {
    const feedsCopy: Record<string, string[]> = {};
    for (const [feedId, keys] of Object.entries(data.feeds)) {
      if (keys.length > 0) feedsCopy[feedId] = [...keys];
    }
    const snapshot: RssPrunedData = { version: 1, feeds: feedsCopy };
    writeChain = writeChain.catch(() => undefined).then(() => writeJsonFile(file, snapshot));
    return writeChain;
  }

  return {
    async ensureLoaded(): Promise<void> {
      await load();
    },
    hasSync(feedId: string, sourceKey: string): boolean {
      return setsByFeed.get(feedId)?.has(sourceKey) ?? false;
    },
    recordPruned(items: ReadonlyArray<{ feedId: string; sourceKey: string }>): void {
      if (!items.length) return;
      if (!cache) cache = { version: 1, feeds: {} };
      let changed = false;
      for (const { feedId, sourceKey } of items) {
        if (!sourceKey) continue;
        let set = setsByFeed.get(feedId);
        if (!set) {
          set = new Set();
          setsByFeed.set(feedId, set);
        }
        if (set.has(sourceKey)) continue;
        set.add(sourceKey);
        const list = cache.feeds[feedId] ?? (cache.feeds[feedId] = []);
        list.push(sourceKey);
        if (list.length > MAX_PRUNED_KEYS_PER_FEED) {
          const evicted = list.splice(0, list.length - MAX_PRUNED_KEYS_PER_FEED);
          for (const oldKey of evicted) set.delete(oldKey);
        }
        changed = true;
      }
      if (changed) void persist(cache);
    },
    async remove(feedId: string): Promise<void> {
      const data = await load();
      setsByFeed.delete(feedId);
      if (!(feedId in data.feeds)) return;
      delete data.feeds[feedId];
      await persist(data);
    },
  };
}

// RSS-R35: bounded worker pool so refreshing many feeds never floods the network or blocks behind a single slow source.
export async function runWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next(): Promise<void> {
    while (cursor < items.length) {
      const current = cursor++;
      results[current] = await worker(items[current]!, current);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}
