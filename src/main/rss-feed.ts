import { DOMParser, XMLSerializer, type Element as XmlElement } from '@xmldom/xmldom';
import { createHash } from 'node:crypto';
import type { RssDoc, RssEnclosure } from '../contracts/rss';
import { encodeArticleBody, parseRichHtml, plainTextToDoc } from './rss-html';
import { fetchSafe, webUrl } from './rss-net';

export { webUrl };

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

export function parseFeed(xml: string, base: string) {
  let root: XmlElement | null;
  try {
    root = new DOMParser({
      onError(level) {
        if (level !== 'warning') throw new Error('XML');
      },
    }).parseFromString(xml, 'application/xml').documentElement;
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
      const title = atom ? atomPlainTitle(titleElement, entryBase) : value(titleElement);
      const enclosures = extractEnclosures(entry, atom, entryBase);
      const richBase = link ?? entryBase;

      let doc: RssDoc;
      if (atom) {
        doc = atomRichDoc(children(entry, 'content')[0], entryBase, enclosures)
          ?? atomRichDoc(children(entry, 'summary')[0], entryBase, enclosures)
          ?? plainTextToDoc('', enclosures);
      } else {
        const encodedEl = children(entry, 'encoded')[0];
        const descEl = children(entry, 'description')[0];
        const encodedDoc = encodedEl ? parseRichHtml(value(encodedEl), elementBase(encodedEl, richBase), enclosures) : null;
        doc = (encodedDoc && (encodedDoc.blocks.length > 0 || encodedDoc.text.length > 0))
          ? encodedDoc
          : descEl
            ? parseRichHtml(value(descEl), elementBase(descEl, richBase), enclosures)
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

export async function downloadFeed(url: string) {
  const { bytes, contentType, finalUrl } = await fetchSafe(url, {
    maxBytes: 8 * 1024 * 1024,
    timeoutMs: 20000,
    headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
  });
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
    ?? /<\?xml[^>]+encoding=["']([^"']+)/i.exec(bytes.subarray(0, 180).toString('ascii'))?.[1]
    ?? 'utf-8';
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    throw new Error('订阅源使用了不支持的字符编码：' + charset);
  }
  return parseFeed(decoder.decode(bytes), finalUrl);
}
