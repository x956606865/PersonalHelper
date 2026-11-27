export const RSS_AUTO_REFRESH_MINUTES = [0, 15, 30, 60, 180, 360] as const;
export type RssAutoRefreshMinutes = typeof RSS_AUTO_REFRESH_MINUTES[number];

export const RSS_RETENTION_DAYS = [0, 30, 90, 180] as const;
export type RssRetentionDays = typeof RSS_RETENTION_DAYS[number];

export interface RssSettings {
  autoRefreshMinutes: RssAutoRefreshMinutes;
  retentionDays: RssRetentionDays;
  showImages: boolean;
  muteKeywords: string[];
}

export interface RssImageCacheStats {
  count: number;
  totalBytes: number;
  maxBytes: number;
}

export interface RssFeed {
  id: string;
  title: string;
  sourceTitle: string;
  customTitle: string | null;
  folder: string | null;
  fetchFullText: boolean;
  url: string;
  refreshed: number;
  error: string | null;
  unread: number;
}

export interface RssItem {
  id: string;
  feedId: string;
  title: string;
  snippet: string;
  link: string | null;
  published: number | null;
  received: number;
  read: boolean;
  starred: boolean;
}

export type RssInline =
  | string
  | { t: 'strong' | 'em' | 'code' | 'del' | 'mark' | 'sub' | 'sup' | 'kbd'; c: RssInline[] }
  | { t: 'a'; href: string; c: RssInline[] }
  | { t: 'br' };

export type RssBlock =
  | { t: 'p'; c: RssInline[] }
  | { t: 'h'; level: 1 | 2 | 3 | 4 | 5 | 6; c: RssInline[] }
  | { t: 'blockquote'; blocks: RssBlock[] }
  | { t: 'code'; code: string; lang?: string }
  | { t: 'list'; ordered: boolean; items: RssBlock[][] }
  | { t: 'table'; head: RssInline[][]; rows: RssInline[][][] }
  | { t: 'image'; src: string; alt?: string; caption?: string }
  | { t: 'hr' };

export interface RssEnclosure {
  url: string;
  type?: string;
  length?: number;
}

export interface RssDoc {
  text: string;
  blocks: RssBlock[];
  images: string[];
  enclosures?: RssEnclosure[];
}

export interface RssArticle extends RssItem {
  body: string;
  link: string | null;
  doc: RssDoc;
  fullDoc: RssDoc | null;
  imageProxyUrls: Record<string, string>;
}

export interface RssListOptions {
  folder?: string | null;
  starred?: boolean;
  query?: string;
}

export interface RssScope {
  feedId?: string | null;
  folder?: string | null;
}

export interface RssFeedMetaInput {
  customTitle?: string | null;
  folder?: string | null;
  fetchFullText?: boolean;
}

export interface RssOpmlImportSummary {
  canceled: boolean;
  added: number;
  existing: number;
  failed: Array<{ url: string; error: string }>;
}

export interface RssClient {
  list(feedId: string | null, unread: boolean, limit: number, options?: RssListOptions): Promise<{
    feeds: RssFeed[];
    items: RssItem[];
    more: boolean;
    starredCount: number;
    settings: RssSettings;
  }>;
  add(url: string, meta?: RssFeedMetaInput): Promise<string>;
  updateFeed(feedId: string, meta: RssFeedMetaInput): Promise<void>;
  renameFolder(folder: string, nextFolder: string | null): Promise<number>;
  refresh(feedId: string): Promise<void>;
  refreshScope(scope?: RssScope): Promise<{ refreshed: number; failures: Array<{ title: string; error: string }> }>;
  remove(feedId: string): Promise<void>;
  article(id: string): Promise<RssArticle>;
  fetchFullArticle(id: string): Promise<RssArticle>;
  markRead(id: string, read: boolean): Promise<void>;
  markAllRead(scope?: RssScope): Promise<number>;
  setStarred(id: string, starred: boolean): Promise<void>;
  getSettings(): Promise<RssSettings>;
  setSettings(patch: Partial<RssSettings>): Promise<RssSettings>;
  getImageCacheStats(): Promise<RssImageCacheStats>;
  clearImageCache(): Promise<RssImageCacheStats>;
  importOpml(): Promise<RssOpmlImportSummary>;
  exportOpml(): Promise<{ canceled: boolean; count: number }>;
  openOriginal(id: string): Promise<void>;
  openLink(url: string): Promise<void>;
  subscribe(listener: () => void): () => void;
}
