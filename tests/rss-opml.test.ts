import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOpml, parseOpml } from '../src/main/rss-opml';

test('parseOpml extracts flat and grouped feeds, normalizes URLs, deduplicates, and ignores non-http URLs', () => {
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Subscriptions</title></head>
  <body>
    <outline text="技术博客" title="技术博客">
      <outline type="rss" text="Overreacted" xmlUrl="https://overreacted.io/rss.xml#top" />
      <outline text="子分类">
        <outline type="atom" title="Node Weekly" xmlurl="https://nodeweekly.com/rss/" />
      </outline>
    </outline>
    <outline type="rss" text="独立源" xmlUrl="https://example.com/atom.xml" />
    <outline type="rss" text="重复源" xmlUrl="https://overreacted.io/rss.xml" />
    <outline type="rss" text="非法协议" xmlUrl="file:///etc/passwd" />
  </body>
</opml>`;

  const entries = parseOpml(opml);
  assert.deepEqual(entries, [
    { url: 'https://overreacted.io/rss.xml', title: 'Overreacted', folder: '技术博客' },
    { url: 'https://nodeweekly.com/rss/', title: 'Node Weekly', folder: '技术博客' },
    { url: 'https://example.com/atom.xml', title: '独立源', folder: undefined },
  ]);
});

test('buildOpml round-trips grouped and ungrouped feeds with XML escaping', () => {
  const xml = buildOpml([
    { url: 'https://a.example.com/feed.xml?x=1&y=2', title: 'A & B <Tech>', folder: '研发 & 架构' },
    { url: 'https://b.example.com/rss', title: 'Daily "News"', folder: null },
  ]);
  const parsed = parseOpml(xml);
  assert.deepEqual(parsed, [
    { url: 'https://a.example.com/feed.xml?x=1&y=2', title: 'A & B <Tech>', folder: '研发 & 架构' },
    { url: 'https://b.example.com/rss', title: 'Daily "News"', folder: undefined },
  ]);
});

test('parseOpml rejects non-OPML XML documents', () => {
  assert.throws(() => parseOpml('<rss version="2.0"><channel/></rss>'), /OPML/);
  assert.throws(() => parseOpml('<opml><broken></opml>'), /OPML|XML/);
});
