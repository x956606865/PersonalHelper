import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RssImageCacheStats } from '../contracts/rss';

export const DEFAULT_RSS_IMAGE_CACHE_MAX_BYTES = 200 * 1024 * 1024;
const MAGIC = Buffer.from('RIMG\x01', 'ascii');

export interface CachedRasterImage {
  mime: string;
  bytes: Buffer;
}

export interface RssImageCache {
  entryPath(url: string): string;
  get(url: string): Promise<CachedRasterImage | null>;
  put(url: string, mime: string, bytes: Buffer): Promise<void>;
  stats(): Promise<RssImageCacheStats>;
  clear(): Promise<RssImageCacheStats>;
}

// RSS-R47: single-file atomic raster image cache on disk with monotonic LRU mtime eviction.
export function createRssImageCache(
  cacheDir: string,
  options?: { maxBytes?: number },
): RssImageCache {
  const maxBytes = options?.maxBytes ?? DEFAULT_RSS_IMAGE_CACHE_MAX_BYTES;
  let lastTouchMs = 0;

  function nextTouchDate(): Date {
    const now = Math.max(Date.now(), lastTouchMs + 1);
    lastTouchMs = now;
    return new Date(now);
  }

  function entryPath(url: string): string {
    const hash = createHash('sha256').update(url).digest('hex');
    return path.join(cacheDir, hash + '.img');
  }

  async function listEntries(): Promise<Array<{ fullPath: string; size: number; mtimeMs: number }>> {
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return [];
    }
    const items: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.img')) continue;
      const fullPath = path.join(cacheDir, name);
      try {
        const info = await stat(fullPath);
        if (info.isFile()) {
          items.push({ fullPath, size: info.size, mtimeMs: info.mtimeMs });
        }
      } catch {
        // Ignore concurrently removed entries.
      }
    }
    return items;
  }

  async function enforceLimit(): Promise<void> {
    const entries = await listEntries();
    let total = entries.reduce((sum, item) => sum + item.size, 0);
    if (total <= maxBytes) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= maxBytes) break;
      await rm(entry.fullPath, { force: true }).catch(() => undefined);
      total -= entry.size;
    }
  }

  return {
    entryPath,

    async get(url: string): Promise<CachedRasterImage | null> {
      const target = entryPath(url);
      let raw: Buffer;
      try {
        raw = await readFile(target);
      } catch {
        return null;
      }
      if (raw.byteLength < MAGIC.byteLength + 2 || !raw.subarray(0, MAGIC.byteLength).equals(MAGIC)) {
        return null;
      }
      const mimeLen = raw[MAGIC.byteLength] ?? 0;
      const payloadOffset = MAGIC.byteLength + 1 + mimeLen;
      if (mimeLen <= 0 || mimeLen > 64 || raw.byteLength <= payloadOffset) {
        return null;
      }
      const mime = raw.subarray(MAGIC.byteLength + 1, payloadOffset).toString('utf8');
      const bytes = raw.subarray(payloadOffset);
      const touch = nextTouchDate();
      await utimes(target, touch, touch).catch(() => undefined);
      return { mime, bytes };
    },

    async put(url: string, mime: string, bytes: Buffer): Promise<void> {
      const mimeBytes = Buffer.from(mime, 'utf8');
      if (!bytes.byteLength || mimeBytes.byteLength === 0 || mimeBytes.byteLength > 64) return;
      const envelopeSize = MAGIC.byteLength + 1 + mimeBytes.byteLength + bytes.byteLength;
      if (envelopeSize > maxBytes) return;

      await mkdir(cacheDir, { recursive: true });
      const target = entryPath(url);
      const temp = `${target}.${randomUUID()}.tmp`;
      const header = Buffer.allocUnsafe(MAGIC.byteLength + 1 + mimeBytes.byteLength);
      MAGIC.copy(header, 0);
      header[MAGIC.byteLength] = mimeBytes.byteLength;
      mimeBytes.copy(header, MAGIC.byteLength + 1);

      try {
        await writeFile(temp, Buffer.concat([header, bytes]));
        const touch = nextTouchDate();
        await utimes(temp, touch, touch).catch(() => undefined);
        await rename(temp, target);
      } catch {
        await rm(temp, { force: true }).catch(() => undefined);
        return;
      }
      await enforceLimit();
    },

    async stats(): Promise<RssImageCacheStats> {
      const entries = await listEntries();
      return {
        count: entries.length,
        totalBytes: entries.reduce((sum, item) => sum + item.size, 0),
        maxBytes,
      };
    },

    async clear(): Promise<RssImageCacheStats> {
      await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
      return { count: 0, totalBytes: 0, maxBytes };
    },
  };
}
