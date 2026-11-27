import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import type { RssBlock, RssDoc, RssEnclosure, RssInline } from '../contracts/rss';
import { webUrl } from './rss-net';

export const RSS_DOC_PREFIX = '\u0000rss1:';

const IGNORED_TAGS = new Set([
  'script', 'style', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'svg', 'math', 'canvas', 'form', 'input', 'button', 'select', 'textarea', 'noscript',
  'head', 'meta', 'link', 'base', 'audio', 'video', 'source', 'track',
]);

const CONTAINER_TAGS = new Set([
  'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'details', 'summary', 'dl', 'dt', 'dd',
]);

const INLINE_MARKS: Record<string, 'strong' | 'em' | 'code' | 'del' | 'mark' | 'sub' | 'sup' | 'kbd'> = {
  b: 'strong',
  strong: 'strong',
  i: 'em',
  em: 'em',
  code: 'code',
  tt: 'code',
  samp: 'code',
  s: 'del',
  strike: 'del',
  del: 'del',
  mark: 'mark',
  sub: 'sub',
  sup: 'sup',
  kbd: 'kbd',
};

type ParseNode = DefaultTreeAdapterTypes.ChildNode;
type ElementNode = DefaultTreeAdapterTypes.Element;

function isElement(node: ParseNode): node is ElementNode {
  return 'tagName' in node;
}

function tagName(node: ElementNode): string {
  return (node.tagName.split(':').at(-1) ?? node.tagName).toLowerCase();
}

function getAttr(el: ElementNode, name: string): string {
  const found = el.attrs.find((attr) => attr.name.toLowerCase() === name);
  return found?.value.trim() ?? '';
}

function rawTextContent(node: ParseNode): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value;
  if (!('childNodes' in node)) return '';
  if (isElement(node) && IGNORED_TAGS.has(tagName(node))) return '';
  return node.childNodes.map(rawTextContent).join('');
}

function pushInlineText(target: RssInline[], text: string): void {
  if (!text) return;
  const last = target[target.length - 1];
  if (typeof last === 'string') {
    target[target.length - 1] = last + text;
  } else {
    target.push(text);
  }
}

function trimInlines(inlines: RssInline[]): RssInline[] {
  const out = [...inlines];
  while (out.length > 0) {
    const first = out[0];
    if (typeof first === 'string') {
      const trimmed = first.replace(/^[ \t\r\n]+/, '');
      if (!trimmed) { out.shift(); continue; }
      out[0] = trimmed;
    } else if (first?.t === 'br') {
      out.shift();
      continue;
    }
    break;
  }
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (typeof last === 'string') {
      const trimmed = last.replace(/[ \t\r\n]+$/, '');
      if (!trimmed) { out.pop(); continue; }
      out[out.length - 1] = trimmed;
    } else if (last?.t === 'br') {
      out.pop();
      continue;
    }
    break;
  }
  return out;
}

interface WalkContext {
  base: string;
  images: string[];
  imageSet: Set<string>;
}

function registerImage(ctx: WalkContext, rawSrc: string): string | null {
  const resolved = webUrl(rawSrc, ctx.base);
  if (!resolved) return null;
  if (!ctx.imageSet.has(resolved)) {
    ctx.imageSet.add(resolved);
    ctx.images.push(resolved);
  }
  return resolved;
}

function extractInlines(nodes: ReadonlyArray<ParseNode>, ctx: WalkContext, outBlocks?: RssBlock[]): RssInline[] {
  const result: RssInline[] = [];
  for (const node of nodes) {
    if (node.nodeName === '#text' && 'value' in node) {
      const collapsed = node.value.replace(/\s+/g, ' ');
      pushInlineText(result, collapsed);
      continue;
    }
    if (!isElement(node)) continue;
    const tag = tagName(node);
    if (IGNORED_TAGS.has(tag)) continue;
    if (tag === 'br') {
      result.push({ t: 'br' });
      continue;
    }
    if (tag === 'img') {
      const src = registerImage(ctx, getAttr(node, 'src'));
      const alt = getAttr(node, 'alt') || undefined;
      if (src && outBlocks) {
        outBlocks.push({ t: 'image', src, ...(alt ? { alt } : {}) });
      } else if (alt) {
        pushInlineText(result, `[图片：${alt}]`);
      }
      continue;
    }
    if (tag === 'a') {
      const href = webUrl(getAttr(node, 'href'), ctx.base);
      const children = trimInlines(extractInlines(node.childNodes, ctx, outBlocks));
      if (!children.length) continue;
      if (href) {
        result.push({ t: 'a', href, c: children });
      } else {
        for (const child of children) {
          if (typeof child === 'string') pushInlineText(result, child);
          else result.push(child);
        }
      }
      continue;
    }
    const mark = INLINE_MARKS[tag];
    if (mark) {
      const children = extractInlines(node.childNodes, ctx, outBlocks);
      if (children.length > 0) result.push({ t: mark, c: children });
      continue;
    }
    for (const child of extractInlines(node.childNodes, ctx, outBlocks)) {
      if (typeof child === 'string') pushInlineText(result, child);
      else result.push(child);
    }
  }
  return result;
}

function parsePreBlock(el: ElementNode): RssBlock | null {
  let lang: string | undefined;
  const firstElement = el.childNodes.find(isElement);
  if (firstElement && tagName(firstElement) === 'code') {
    const cls = getAttr(firstElement, 'class');
    const match = /(?:language-|lang-)([\w+-]+)/i.exec(cls);
    if (match?.[1]) lang = match[1].toLowerCase();
  }
  const code = rawTextContent(el).replace(/^\n+|\n+$/g, '');
  if (!code.trim()) return null;
  return { t: 'code', code, ...(lang ? { lang } : {}) };
}

function parseFigureBlock(el: ElementNode, ctx: WalkContext): RssBlock[] {
  const blocks: RssBlock[] = [];
  let caption = '';
  const imgNodes: ElementNode[] = [];

  function scan(nodes: ReadonlyArray<ParseNode>): void {
    for (const child of nodes) {
      if (!isElement(child)) continue;
      const t = tagName(child);
      if (IGNORED_TAGS.has(t)) continue;
      if (t === 'figcaption') {
        caption = rawTextContent(child).replace(/\s+/g, ' ').trim();
      } else if (t === 'img') {
        imgNodes.push(child);
      } else {
        scan(child.childNodes);
      }
    }
  }
  scan(el.childNodes);

  for (const img of imgNodes) {
    const src = registerImage(ctx, getAttr(img, 'src'));
    if (!src) continue;
    const alt = getAttr(img, 'alt') || undefined;
    blocks.push({
      t: 'image',
      src,
      ...(alt ? { alt } : {}),
      ...(caption ? { caption } : {}),
    });
  }
  return blocks;
}

function parseTableBlock(el: ElementNode, ctx: WalkContext): RssBlock | null {
  const head: RssInline[][] = [];
  const rows: RssInline[][][] = [];

  function collectRow(tr: ElementNode, inHead: boolean): void {
    const cells = tr.childNodes.filter((n): n is ElementNode => isElement(n) && (tagName(n) === 'th' || tagName(n) === 'td'));
    if (!cells.length) return;
    const allTh = cells.every((c) => tagName(c) === 'th');
    const parsedCells = cells.map((cell) => trimInlines(extractInlines(cell.childNodes, ctx)));
    if ((inHead || (rows.length === 0 && head.length === 0 && allTh)) && head.length === 0) {
      head.push(...parsedCells);
    } else {
      rows.push(parsedCells);
    }
  }

  for (const child of el.childNodes) {
    if (!isElement(child)) continue;
    const t = tagName(child);
    if (t === 'tr') {
      collectRow(child, false);
    } else if (t === 'thead' || t === 'tbody' || t === 'tfoot') {
      for (const row of child.childNodes) {
        if (isElement(row) && tagName(row) === 'tr') collectRow(row, t === 'thead');
      }
    }
  }
  if (!head.length && !rows.length) return null;
  return { t: 'table', head, rows };
}

function extractBlocks(nodes: ReadonlyArray<ParseNode>, ctx: WalkContext): RssBlock[] {
  const blocks: RssBlock[] = [];
  let inlineBuffer: ParseNode[] = [];

  function flushInlineBuffer(): void {
    if (!inlineBuffer.length) return;
    const pendingImages: RssBlock[] = [];
    const inlines = trimInlines(extractInlines(inlineBuffer, ctx, pendingImages));
    inlineBuffer = [];
    if (inlines.length > 0) blocks.push({ t: 'p', c: inlines });
    blocks.push(...pendingImages);
  }

  for (const node of nodes) {
    if (!isElement(node)) {
      inlineBuffer.push(node);
      continue;
    }
    const tag = tagName(node);
    if (IGNORED_TAGS.has(tag)) continue;

    if (/^h[1-6]$/.test(tag)) {
      flushInlineBuffer();
      const pendingImages: RssBlock[] = [];
      const inlines = trimInlines(extractInlines(node.childNodes, ctx, pendingImages));
      if (inlines.length > 0) {
        blocks.push({ t: 'h', level: Number(tag[1]) as 1 | 2 | 3 | 4 | 5 | 6, c: inlines });
      }
      blocks.push(...pendingImages);
      continue;
    }

    if (tag === 'p') {
      flushInlineBuffer();
      const pendingImages: RssBlock[] = [];
      const inlines = trimInlines(extractInlines(node.childNodes, ctx, pendingImages));
      if (inlines.length > 0) blocks.push({ t: 'p', c: inlines });
      blocks.push(...pendingImages);
      continue;
    }

    if (tag === 'pre') {
      flushInlineBuffer();
      const codeBlock = parsePreBlock(node);
      if (codeBlock) blocks.push(codeBlock);
      continue;
    }

    if (tag === 'blockquote') {
      flushInlineBuffer();
      const inner = extractBlocks(node.childNodes, ctx);
      if (inner.length > 0) blocks.push({ t: 'blockquote', blocks: inner });
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      flushInlineBuffer();
      const items: RssBlock[][] = [];
      for (const child of node.childNodes) {
        if (isElement(child) && tagName(child) === 'li') {
          const itemBlocks = extractBlocks(child.childNodes, ctx);
          if (itemBlocks.length > 0) items.push(itemBlocks);
        }
      }
      if (items.length > 0) blocks.push({ t: 'list', ordered: tag === 'ol', items });
      continue;
    }

    if (tag === 'figure') {
      flushInlineBuffer();
      blocks.push(...parseFigureBlock(node, ctx));
      continue;
    }

    if (tag === 'img') {
      flushInlineBuffer();
      const src = registerImage(ctx, getAttr(node, 'src'));
      if (src) {
        const alt = getAttr(node, 'alt') || undefined;
        blocks.push({ t: 'image', src, ...(alt ? { alt } : {}) });
      }
      continue;
    }

    if (tag === 'table') {
      flushInlineBuffer();
      const table = parseTableBlock(node, ctx);
      if (table) blocks.push(table);
      continue;
    }

    if (tag === 'hr') {
      flushInlineBuffer();
      blocks.push({ t: 'hr' });
      continue;
    }

    if (CONTAINER_TAGS.has(tag)) {
      flushInlineBuffer();
      blocks.push(...extractBlocks(node.childNodes, ctx));
      continue;
    }

    inlineBuffer.push(node);
  }

  flushInlineBuffer();
  return blocks;
}

function inlinesToText(inlines: ReadonlyArray<RssInline>): string {
  return inlines.map((item) => {
    if (typeof item === 'string') return item;
    if (item.t === 'br') return '\n';
    return inlinesToText(item.c);
  }).join('');
}

export function blocksToText(blocks: ReadonlyArray<RssBlock>): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.t === 'p' || block.t === 'h') {
      const line = inlinesToText(block.c).trim();
      if (line) parts.push(line);
    } else if (block.t === 'code') {
      parts.push(block.code);
    } else if (block.t === 'blockquote') {
      const inner = blocksToText(block.blocks);
      if (inner) parts.push(inner);
    } else if (block.t === 'list') {
      const lines = block.items.map((itemBlocks) => blocksToText(itemBlocks)).filter(Boolean);
      if (lines.length) parts.push(lines.join('\n'));
    } else if (block.t === 'table') {
      const tableLines: string[] = [];
      if (block.head.length) tableLines.push(block.head.map(inlinesToText).join(' | '));
      for (const row of block.rows) tableLines.push(row.map(inlinesToText).join(' | '));
      if (tableLines.length) parts.push(tableLines.join('\n'));
    } else if (block.t === 'image' && (block.caption || block.alt)) {
      parts.push((block.caption || block.alt)!);
    }
  }
  return parts.join('\n\n').trim();
}

export function parseRichNodes(
  nodes: ReadonlyArray<ParseNode>,
  base: string,
  enclosures?: RssEnclosure[],
): RssDoc {
  const ctx: WalkContext = { base, images: [], imageSet: new Set() };
  const blocks = extractBlocks(nodes, ctx);
  const text = blocksToText(blocks);
  return {
    text,
    blocks,
    images: ctx.images,
    ...(enclosures?.length ? { enclosures } : {}),
  };
}

// RSS-R38: parse feed HTML into a sanitized typed AST, resolving relative URLs and stripping scripts/styles/events.
export function parseRichHtml(html: string, base: string, enclosures?: RssEnclosure[]): RssDoc {
  if (!html.trim()) {
    return {
      text: '',
      blocks: [],
      images: [],
      ...(enclosures?.length ? { enclosures } : {}),
    };
  }
  const fragment = parseFragment(html);
  return parseRichNodes(fragment.childNodes, base, enclosures);
}

export function plainTextToDoc(raw: string, enclosures?: RssEnclosure[]): RssDoc {
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    return {
      text: '',
      blocks: [],
      images: [],
      ...(enclosures?.length ? { enclosures } : {}),
    };
  }
  const paragraphs = normalized.split(/\n{2,}/).map((chunk) => {
    const lines = chunk.split('\n');
    const inlines: RssInline[] = [];
    lines.forEach((line, idx) => {
      if (idx > 0) inlines.push({ t: 'br' });
      if (line) inlines.push(line);
    });
    return { t: 'p' as const, c: inlines };
  });
  return {
    text: normalized,
    blocks: paragraphs,
    images: [],
    ...(enclosures?.length ? { enclosures } : {}),
  };
}

export function encodeArticleBody(doc: RssDoc): string {
  return RSS_DOC_PREFIX + JSON.stringify(doc);
}

export function decodeArticleBody(stored: string): RssDoc {
  if (stored.startsWith(RSS_DOC_PREFIX)) {
    try {
      const parsed = JSON.parse(stored.slice(RSS_DOC_PREFIX.length)) as Partial<RssDoc>;
      if (parsed && Array.isArray(parsed.blocks) && typeof parsed.text === 'string') {
        return {
          text: parsed.text,
          blocks: parsed.blocks,
          images: Array.isArray(parsed.images) ? parsed.images : [],
          ...(Array.isArray(parsed.enclosures) && parsed.enclosures.length ? { enclosures: parsed.enclosures } : {}),
        };
      }
    } catch {
      // Fall back to plain text rendering if corrupted.
    }
  }
  return plainTextToDoc(stored);
}

export function extractArticleSearchText(stored: string): string {
  if (!stored.startsWith(RSS_DOC_PREFIX)) return stored;
  try {
    const parsed = JSON.parse(stored.slice(RSS_DOC_PREFIX.length)) as { text?: unknown };
    return typeof parsed.text === 'string' ? parsed.text : '';
  } catch {
    return '';
  }
}
