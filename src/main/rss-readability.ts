import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { RssBlock, RssDoc, RssInline } from '../contracts/rss';
import { blocksToText, parseRichNodes } from './rss-html';
import { normalizeFeedUrl, webUrl } from './rss-net';

type ParseNode = DefaultTreeAdapterTypes.ChildNode;
type ElementNode = DefaultTreeAdapterTypes.Element;

const PRIMARY_FEED_TYPES = new Set([
  'application/rss+xml',
  'application/atom+xml',
  'application/feed+json',
]);

const FALLBACK_FEED_TYPES = new Set([
  'application/json',
  'application/xml',
  'text/xml',
]);

const NOISE_TAGS = new Set([
  'nav', 'header', 'footer', 'aside', 'form', 'script', 'style', 'noscript', 'template',
  'iframe', 'frame', 'frameset', 'svg', 'math', 'canvas', 'dialog', 'menu', 'button',
  'input', 'select', 'textarea',
]);

const NOISE_ROLES = new Set([
  'navigation', 'banner', 'contentinfo', 'complementary', 'search', 'dialog', 'menubar',
]);

const NOISE_CLASS_ID_RE = /(?:^|[\s_-])(comments?|comment-list|sidebar|widget|footer|navbar|nav-bar|breadcrumb|share|social|related|newsletter|cookie|popup|modal|advert|promo)(?:$|[\s_-])/i;

function isElement(node: ParseNode): node is ElementNode {
  return 'tagName' in node;
}

function tagName(el: ElementNode): string {
  return (el.tagName.split(':').at(-1) ?? el.tagName).toLowerCase();
}

function getAttr(el: ElementNode, name: string): string {
  return el.attrs.find((a) => a.name.toLowerCase() === name)?.value.trim() ?? '';
}

function walkElements(nodes: ReadonlyArray<ParseNode>, visit: (el: ElementNode) => void): void {
  for (const node of nodes) {
    if (isElement(node)) {
      visit(node);
      walkElements(node.childNodes, visit);
    }
  }
}

function resolveDocumentBase(docNodes: ReadonlyArray<ParseNode>, fallbackUrl: string): string {
  let base = fallbackUrl;
  walkElements(docNodes, (el) => {
    if (tagName(el) === 'base') {
      const href = getAttr(el, 'href');
      const resolved = href ? webUrl(href, fallbackUrl) : null;
      if (resolved) base = resolved;
    }
  });
  return base;
}

// RSS-R45: discover RSS, Atom or JSON Feed URLs from <link rel="alternate"> in website HTML pages.
export function discoverFeedUrl(html: string, pageUrl: string): string | null {
  if (!html.trim()) return null;
  const doc = parse(html);
  const effectiveBase = resolveDocumentBase(doc.childNodes, pageUrl);
  const primary: string[] = [];
  const fallback: string[] = [];

  walkElements(doc.childNodes, (el) => {
    if (tagName(el) !== 'link') return;
    const relTokens = getAttr(el, 'rel').toLowerCase().split(/\s+/).filter(Boolean);
    if (!relTokens.includes('alternate') || relTokens.includes('icon') || relTokens.includes('stylesheet')) return;
    const mime = getAttr(el, 'type').split(';')[0]?.trim().toLowerCase() ?? '';
    const href = getAttr(el, 'href');
    if (!href) return;
    const resolved = webUrl(href, effectiveBase);
    const normalized = resolved ? normalizeFeedUrl(resolved) : null;
    if (!normalized) return;
    if (PRIMARY_FEED_TYPES.has(mime)) {
      primary.push(normalized);
    } else if (FALLBACK_FEED_TYPES.has(mime)) {
      fallback.push(normalized);
    }
  });

  return primary[0] ?? fallback[0] ?? null;
}

function isNoiseElement(el: ElementNode): boolean {
  const tag = tagName(el);
  if (NOISE_TAGS.has(tag)) return true;
  if (getAttr(el, 'hidden') !== '' || getAttr(el, 'aria-hidden').toLowerCase() === 'true') return true;
  const role = getAttr(el, 'role').toLowerCase();
  if (role && NOISE_ROLES.has(role)) return true;
  if (tag !== 'body' && tag !== 'main' && tag !== 'article') {
    const classAndId = `${getAttr(el, 'id')} ${getAttr(el, 'class')}`;
    if (NOISE_CLASS_ID_RE.test(classAndId)) return true;
  }
  return false;
}

function pruneNoise(node: ElementNode): ElementNode {
  const cleanedChildren: ParseNode[] = [];
  for (const child of node.childNodes) {
    if (isElement(child)) {
      if (isNoiseElement(child)) continue;
      cleanedChildren.push(pruneNoise(child));
    } else {
      cleanedChildren.push(child);
    }
  }
  return { ...node, childNodes: cleanedChildren };
}

function plainLength(node: ParseNode): number {
  if (node.nodeName === '#text' && 'value' in node) return node.value.replace(/\s+/g, ' ').trim().length;
  if (!isElement(node)) return 0;
  let sum = 0;
  for (const child of node.childNodes) sum += plainLength(child);
  return sum;
}

function paragraphScore(el: ElementNode): number {
  let score = 0;
  walkElements(el.childNodes, (child) => {
    const t = tagName(child);
    if (t === 'p' || t === 'pre' || t === 'blockquote') {
      score += plainLength(child) * 2;
    } else if (t === 'li') {
      score += plainLength(child);
    }
  });
  return score || plainLength(el);
}

function inlineText(inlines: ReadonlyArray<RssInline>): string {
  return inlines.map((item) => (typeof item === 'string' ? item : item.t === 'br' ? ' ' : inlineText(item.c))).join('');
}

function normalizeHeadingCompare(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

// RSS-R46: extract main readable article content from full HTML documents without Webview or unsafe DOM injection.
export function extractReadableArticle(
  html: string,
  pageUrl: string,
  articleTitle?: string,
): { doc: RssDoc } {
  if (!html.trim()) {
    return { doc: { text: '', blocks: [], images: [] } };
  }
  const parsed = parse(html);
  const effectiveBase = resolveDocumentBase(parsed.childNodes, pageUrl);

  let bodyEl: ElementNode | undefined;
  walkElements(parsed.childNodes, (el) => {
    if (!bodyEl && tagName(el) === 'body') bodyEl = el;
  });
  if (!bodyEl) {
    return { doc: parseRichNodes(parsed.childNodes, effectiveBase) };
  }

  const cleanBody = pruneNoise(bodyEl);
  const semanticCandidates: ElementNode[] = [];
  const blockCandidates: ElementNode[] = [];

  walkElements([cleanBody], (el) => {
    const t = tagName(el);
    const role = getAttr(el, 'role').toLowerCase();
    if (t === 'article' || t === 'main' || role === 'main') {
      semanticCandidates.push(el);
    } else if (t === 'section' || t === 'div') {
      blockCandidates.push(el);
    }
  });

  let target: ElementNode = cleanBody;
  if (semanticCandidates.length > 0) {
    const sorted = [...semanticCandidates].sort((a, b) => paragraphScore(b) - paragraphScore(a));
    if (sorted[0] && plainLength(sorted[0]) >= 30) {
      target = sorted[0];
    }
  } else if (blockCandidates.length > 0) {
    const sorted = [...blockCandidates].sort((a, b) => paragraphScore(b) - paragraphScore(a));
    if (sorted[0] && paragraphScore(sorted[0]) >= 60) {
      target = sorted[0];
    }
  }

  const doc = parseRichNodes(target.childNodes, effectiveBase);
  if (articleTitle && doc.blocks.length > 0) {
    const first: RssBlock | undefined = doc.blocks[0];
    if (
      first?.t === 'h'
      && first.level <= 2
      && normalizeHeadingCompare(inlineText(first.c)) === normalizeHeadingCompare(articleTitle)
    ) {
      const remaining = doc.blocks.slice(1);
      return {
        doc: {
          ...doc,
          blocks: remaining,
          text: blocksToText(remaining),
        },
      };
    }
  }
  return { doc };
}
