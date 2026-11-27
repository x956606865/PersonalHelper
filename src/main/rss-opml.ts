import { DOMParser, XMLSerializer, type Element as XmlElement } from '@xmldom/xmldom';
import { normalizeFeedUrl } from './rss-net';

export interface OpmlEntry {
  url: string;
  title?: string;
  folder?: string;
}

function getAttr(el: XmlElement, lowerName: string): string {
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes.item(i);
    if (attr && attr.name.toLowerCase() === lowerName) return attr.value.trim();
  }
  return '';
}

function childOutlines(el: XmlElement): XmlElement[] {
  return Array.from(el.children).filter((child) => child.localName?.toLowerCase() === 'outline');
}

// RSS-R33: parse OPML 1.0/2.0 outline trees, flattening nested groups into a top-level folder name.
export function parseOpml(xml: string): OpmlEntry[] {
  let root: XmlElement | null;
  try {
    root = new DOMParser({
      onError(level) {
        if (level !== 'warning') throw new Error('XML');
      },
    }).parseFromString(xml, 'application/xml').documentElement;
  } catch {
    throw new Error('请选择有效的 OPML XML 文件。');
  }
  if (!root || root.localName?.toLowerCase() !== 'opml') {
    throw new Error('请选择有效的 OPML 订阅文件。');
  }
  const body = Array.from(root.children).find((child) => child.localName?.toLowerCase() === 'body');
  if (!body) throw new Error('OPML 文件缺少 body 节点。');

  const seen = new Map<string, OpmlEntry>();
  function walk(parent: XmlElement, folder?: string): void {
    for (const outline of childOutlines(parent)) {
      const rawUrl = getAttr(outline, 'xmlurl');
      const label = (getAttr(outline, 'title') || getAttr(outline, 'text')).slice(0, 200);
      if (rawUrl) {
        const url = normalizeFeedUrl(rawUrl);
        if (!url) continue;
        const existing = seen.get(url);
        const title = label && label !== rawUrl ? label : undefined;
        if (!existing) {
          seen.set(url, { url, title, folder });
        } else {
          if (!existing.title && title) existing.title = title;
          if (!existing.folder && folder) existing.folder = folder;
        }
        continue;
      }
      const children = childOutlines(outline);
      if (children.length > 0) {
        walk(outline, folder || label || undefined);
      }
    }
  }
  walk(body, undefined);
  return [...seen.values()];
}

export function buildOpml(feeds: ReadonlyArray<{ url: string; title: string; folder?: string | null }>): string {
  const doc = new DOMParser().parseFromString(
    '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Rei 工作台 RSS 订阅</title></head><body/></opml>',
    'application/xml',
  );
  const body = doc.getElementsByTagName('body')[0]!;
  const grouped = new Map<string, Array<{ url: string; title: string }>>();
  const ungrouped: Array<{ url: string; title: string }> = [];

  for (const feed of feeds) {
    const folder = feed.folder?.trim();
    if (folder) {
      const list = grouped.get(folder) ?? [];
      list.push({ url: feed.url, title: feed.title });
      grouped.set(folder, list);
    } else {
      ungrouped.push({ url: feed.url, title: feed.title });
    }
  }

  function makeFeedOutline(item: { url: string; title: string }): XmlElement {
    const node = doc.createElement('outline');
    node.setAttribute('type', 'rss');
    node.setAttribute('text', item.title);
    node.setAttribute('title', item.title);
    node.setAttribute('xmlUrl', item.url);
    return node;
  }

  for (const [folder, items] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))) {
    const groupNode = doc.createElement('outline');
    groupNode.setAttribute('text', folder);
    groupNode.setAttribute('title', folder);
    for (const item of items) groupNode.appendChild(makeFeedOutline(item));
    body.appendChild(groupNode);
  }
  for (const item of ungrouped) {
    body.appendChild(makeFeedOutline(item));
  }
  return new XMLSerializer().serializeToString(doc) + '\n';
}
