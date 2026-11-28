import { DOMParser, XMLSerializer, type Element as XmlElement } from '@xmldom/xmldom';
import { createHash } from 'node:crypto';
import type { RssDoc, RssEnclosure } from '../contracts/rss';
import { encodeArticleBody, parseRichHtml, plainTextToDoc } from './rss-html';
import { fetchSafe, isLiteralLocalHost, normalizeFeedUrl, webUrl, type FetchSafeConditional } from './rss-net';
import { discoverFeedUrl } from './rss-readability';

export { webUrl };

export interface ParsedFeedItem {
  key: string;
  title: string;
  link: string | null;
  body: string;
  published: number | null;
}

export interface ParsedFeedResult {
  title: string;
  items: ParsedFeedItem[];
  feedUrl?: string;
}

function children(el: XmlElement, tag: string) {
  return Array.from(el.children).filter((child) => child.localName === tag);
}

function value(el: XmlElement | undefined) {
  return el?.textContent?.trim() ?? '';
}

function elementBase(el: XmlElement, fallback: string): string {
  const parent = el.parentNode;
  const base = parent?.nodeType === 1 ? elementBase(parent as XmlElement, fallback) : fallback;
  return webUrl(el.getAttribute('xml:base') ?? '', base) ?? base;
}

function hasXmlBase(el: XmlElement): boolean {
  let cur: XmlElement | null = el;
  while (cur && cur.nodeType === 1) {
    if (cur.getAttribute('xml:base')) return true;
    cur = cur.parentNode as XmlElement | null;
  }
  return false;
}

function atomPlainTitle(el: XmlElement | undefined, fallbackBase: string): string {
  if (!el) return '';
  const type = el.getAttribute('type')?.toLowerCase();
  if (type === 'xhtml' || type === 'application/xhtml+xml') {
    const serializer = new XMLSerializer();
    const html = Array.from(el.childNodes, (node) => serializer.serializeToString(node)).join('');
    return parseRichHtml(html, elementBase(el, fallbackBase)).text;
  }
  if (type === 'html' || type === 'text/html') {
    return parseRichHtml(value(el), elementBase(el, fallbackBase)).text;
  }
  return value(el);
}

function atomRichDoc(el: XmlElement | undefined, fallbackBase: string, enclosures: RssEnclosure[]): RssDoc | null {
  if (!el) return null;
  const base = elementBase(el, fallbackBase);
  const type = el.getAttribute('type')?.toLowerCase();
  let doc: RssDoc;
  if (type === 'xhtml' || type === 'application/xhtml+xml') {
    const serializer = new XMLSerializer();
    const html = Array.from(el.childNodes, (node) => serializer.serializeToString(node)).join('');
    doc = parseRichHtml(html, base, enclosures);
  } else if (type === 'html' || type === 'text/html') {
    doc = parseRichHtml(value(el), base, enclosures);
  } else {
    doc = plainTextToDoc(value(el), enclosures);
  }
  return doc.blocks.length > 0 || doc.text.length > 0 ? doc : null;
}

function extractEnclosures(entry: XmlElement, atom: boolean, base: string): RssEnclosure[] {
  const out: RssEnclosure[] = [];
  const seen = new Set<string>();
  const nodes = atom
    ? children(entry, 'link').filter((l) => l.getAttribute('rel') === 'enclosure')
    : children(entry, 'enclosure');

  for (const node of nodes) {
    const rawUrl = atom ? node.getAttribute('href') : node.getAttribute('url');
    const resolved = webUrl(rawUrl ?? '', elementBase(node, base));
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    const mime = node.getAttribute('type')?.trim() || undefined;
    const rawLength = Number(node.getAttribute('length'));
    out.push({
      url: resolved,
      ...(mime ? { type: mime } : {}),
      ...(Number.isFinite(rawLength) && rawLength > 0 ? { length: rawLength } : {}),
    });
  }
  return out;
}

// RSS-R44: parse JSON Feed 1.0 / 1.1 documents alongside XML feeds.
function parseJsonFeed(raw: string, base: string): ParsedFeedResult {
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON');
    }
    data = parsed as Record<string, unknown>;
  } catch {
    throw new Error('请输入 RSS 或 Atom 订阅地址。');
  }
  const version = typeof data.version === 'string' ? data.version.trim() : '';
  if (!version.startsWith('https://jsonfeed.org/version/') || !Array.isArray(data.items)) {
    throw new Error('请输入 RSS 或 Atom 订阅地址。');
  }

  const feedTitle = (typeof data.title === 'string' ? data.title.trim() : '') || new URL(base).hostname;
  const items: ParsedFeedItem[] = [];

  for (const rawItem of data.items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const entry = rawItem as Record<string, unknown>;
    const rawId = typeof entry.id === 'string' || typeof entry.id === 'number' ? String(entry.id).trim() : '';
    const link = (typeof entry.url === 'string' ? webUrl(entry.url, base) : null)
      ?? (typeof entry.external_url === 'string' ? webUrl(entry.external_url, base) : null);
    const richBase = link ?? base;

    const enclosures: RssEnclosure[] = [];
    const seenAttach = new Set<string>();
    if (Array.isArray(entry.attachments)) {
      for (const att of entry.attachments) {
        if (!att || typeof att !== 'object') continue;
        const a = att as Record<string, unknown>;
        const resolved = typeof a.url === 'string' ? webUrl(a.url, richBase) : null;
        if (!resolved || seenAttach.has(resolved)) continue;
        seenAttach.add(resolved);
        const mime = typeof a.mime_type === 'string' && a.mime_type.trim() ? a.mime_type.trim() : undefined;
        const length = Number(a.size_in_bytes);
        enclosures.push({
          url: resolved,
          ...(mime ? { type: mime } : {}),
          ...(Number.isFinite(length) && length > 0 ? { length } : {}),
        });
      }
    }

    const htmlContent = typeof entry.content_html === 'string' ? entry.content_html.trim() : '';
    const textContent = typeof entry.content_text === 'string' ? entry.content_text.trim() : '';
    const summaryText = typeof entry.summary === 'string' ? entry.summary.trim() : '';
    const doc = htmlContent
      ? parseRichHtml(htmlContent, richBase, enclosures)
      : textContent
        ? plainTextToDoc(textContent, enclosures)
        : summaryText
          ? plainTextToDoc(summaryText, enclosures)
          : plainTextToDoc('', enclosures);

    const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
    const dateStr = (typeof entry.date_published === 'string' && entry.date_published.trim())
      || (typeof entry.date_modified === 'string' ? entry.date_modified.trim() : '');
    const timestamp = dateStr ? Date.parse(dateStr) : NaN;
    const key = rawId || link || createHash('sha256').update(JSON.stringify([rawTitle || doc.text, dateStr])).digest('hex');

    items.push({
      key,
      title: rawTitle || doc.text.slice(0, 90) || '无标题',
      link,
      body: encodeArticleBody(doc),
      published: Number.isFinite(timestamp) ? timestamp : null,
    });
  }

  return { title: feedTitle, items };
}

export function parseFeed(xmlOrJson: string, base: string): ParsedFeedResult {
  const trimmed = xmlOrJson.trimStart();
  if (trimmed.startsWith('{')) {
    return parseJsonFeed(trimmed, base);
  }
  let root: XmlElement | null;
  try {
    root = new DOMParser({
      onError(level) {
        if (level !== 'warning') throw new Error('XML');
      },
    }).parseFromString(xmlOrJson, 'application/xml').documentElement;
  } catch {
    throw new Error('订阅源 XML 格式无效。');
  }
  if (!root) throw new Error('订阅源为空。');
  const atom = root.localName === 'feed';
  const channel = atom ? root : root.localName === 'rss' || root.localName === 'RDF' ? children(root, 'channel')[0] : undefined;
  if (!channel) throw new Error('请输入 RSS 或 Atom 订阅地址。');
  const entries = children(root.localName === 'RDF' ? root : channel, atom ? 'entry' : 'item');
  const feedTitle = (atom ? atomPlainTitle(children(channel, 'title')[0], base) : value(children(channel, 'title')[0])) || new URL(base).hostname;

  return {
    title: feedTitle,
    items: entries.map((entry) => {
      const entryBase = elementBase(entry, base);
      const links = children(entry, 'link');
      const alternate = links.find((l) => l.getAttribute('href') && (!l.getAttribute('rel') || l.getAttribute('rel') === 'alternate'));
      const rssLink = atom ? undefined : links.find((l) => l.namespaceURI === entry.namespaceURI && value(l));
      const linkElement = rssLink ?? alternate;
      const guid = children(entry, atom ? 'id' : 'guid')[0];
      const linkText = rssLink ? value(rssLink) : alternate?.getAttribute('href');
      const permalink = !atom && guid?.getAttribute('isPermaLink') !== 'false' ? webUrl(value(guid)) : null;
      const link = linkText ? webUrl(linkText, elementBase(linkElement ?? entry, base)) : permalink;
      const titleElement = children(entry, 'title')[0];
      const title = atom ? atomPlainTitle(titleElement, base) : value(titleElement);
      const enclosures = extractEnclosures(entry, atom, base);

      let doc: RssDoc;
      if (atom) {
        doc = atomRichDoc(children(entry, 'content')[0], base, enclosures)
          ?? atomRichDoc(children(entry, 'summary')[0], base, enclosures)
          ?? plainTextToDoc('', enclosures);
      } else {
        const rssHtmlBase = (el: XmlElement) => (hasXmlBase(el) ? elementBase(el, base) : (link ?? entryBase));
        const encodedEl = children(entry, 'encoded')[0];
        const descEl = children(entry, 'description')[0];
        const encodedDoc = encodedEl ? parseRichHtml(value(encodedEl), rssHtmlBase(encodedEl), enclosures) : null;
        doc = (encodedDoc && (encodedDoc.blocks.length > 0 || encodedDoc.text.length > 0))
          ? encodedDoc
          : descEl
            ? parseRichHtml(value(descEl), rssHtmlBase(descEl), enclosures)
            : plainTextToDoc('', enclosures);
      }

      const date = value(children(entry, atom ? 'published' : 'pubDate')[0]) || value(children(entry, atom ? 'updated' : 'date')[0]);
      const timestamp = Date.parse(date);
      const key = value(guid) || link || createHash('sha256').update(JSON.stringify([title || doc.text, date])).digest('hex');
      return {
        key,
        title: title || doc.text.slice(0, 90) || '无标题',
        link,
        body: encodeArticleBody(doc),
        published: Number.isFinite(timestamp) ? timestamp : null,
      };
    }),
  };
}

function decodeFetchedBytes(bytes: Buffer, contentType: string, inspectHtmlMeta = false): string {
  const headAscii = bytes.subarray(0, 1024).toString('ascii');
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
    ?? /<\?xml[^>]+encoding=["']([^"']+)/i.exec(headAscii)?.[1]
    ?? (inspectHtmlMeta ? /<meta[^>]+charset=["']?([\w-]+)/i.exec(headAscii)?.[1] : undefined)
    ?? 'utf-8';
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    throw new Error('订阅源使用了不支持的字符编码：' + charset);
  }
  return decoder.decode(bytes);
}

export interface DownloadFeedOptions {
  allowDiscovery?: boolean;
  conditional?: FetchSafeConditional;
}

export type DownloadFeedResult =
  | { notModified: true; etag?: string | null; lastModified?: string | null }
  | (ParsedFeedResult & { notModified?: false; etag?: string | null; lastModified?: string | null });

export async function downloadFeed(url: string, options?: DownloadFeedOptions): Promise<DownloadFeedResult> {
  const allowLocal = isLiteralLocalHost(new URL(url).hostname);
  const fetched = await fetchSafe(url, {
    maxBytes: 8 * 1024 * 1024,
    timeoutMs: 20_000,
    allowLocal,
    conditional: options?.conditional,
    headers: {
      Accept: 'application/feed+json, application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
    },
  });
  if (fetched.notModified) {
    return { notModified: true, etag: fetched.etag, lastModified: fetched.lastModified };
  }
  const { bytes, contentType, finalUrl } = fetched;
  const text = decodeFetchedBytes(bytes, contentType, Boolean(options?.allowDiscovery));
  try {
    const parsed = parseFeed(text, finalUrl);
    return {
      ...parsed,
      feedUrl: normalizeFeedUrl(fetched.permanentUrl ?? url) ?? url,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
    };
  } catch (parseErr) {
    if (options?.allowDiscovery && (contentType.toLowerCase().includes('html') || /<(?:!doctype\s+html|html|head|link)\b/i.test(text))) {
      const discovered = discoverFeedUrl(text, finalUrl);
      if (discovered) {
        const sub = await fetchSafe(discovered, {
          maxBytes: 8 * 1024 * 1024,
          timeoutMs: 20_000,
          allowLocal,
          headers: { Accept: 'application/feed+json, application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
        });
        const subText = decodeFetchedBytes(sub.bytes, sub.contentType, false);
        const parsed = parseFeed(subText, sub.finalUrl);
        return {
          ...parsed,
          feedUrl: normalizeFeedUrl(sub.permanentUrl ?? discovered) ?? discovered,
          etag: sub.etag,
          lastModified: sub.lastModified,
        };
      }
      throw new Error('请输入 RSS 或 Atom 订阅地址。');
    }
    throw parseErr;
  }
}

export async function fetchPageHtml(url: string, options?: { allowLocal?: boolean }): Promise<{ html: string; finalUrl: string }> {
  const { bytes, contentType, finalUrl } = await fetchSafe(url, {
    maxBytes: 5 * 1024 * 1024,
    timeoutMs: 15_000,
    allowLocal: options?.allowLocal,
    headers: { Accept: 'text/html, application/xhtml+xml, */*;q=0.8' },
  });
  return {
    html: decodeFetchedBytes(bytes, contentType, true),
    finalUrl,
  };
}
