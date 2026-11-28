import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFeed } from '../src/main/rss-feed';
import { decodeArticleBody } from '../src/main/rss-html';

test('parseFeed handles RSS 2.0 with atom:link, relative link, CDATA HTML, enclosure and script stripping', () => {
  const xml = `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
    <channel>
      <title>运维周报</title>
      <item>
        <guid isPermaLink="false">ops-1</guid>
        <title>发布记录</title>
        <atom:link rel="self" href="/ops"/>
        <link>/posts/ops-1</link>
        <enclosure url="/audio/ep1.mp3" type="audio/mpeg" length="102400" />
        <pubDate>Fri, 27 Nov 2026 09:00:00 GMT</pubDate>
        <description><![CDATA[<p>第一段</p><p>第二段</p><script>evil()</script>]]></description>
      </item>
    </channel>
  </rss>`;
  const feed = parseFeed(xml, 'https://status.example.com/rss.xml');
  assert.equal(feed.title, '运维周报');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0]?.key, 'ops-1');
  assert.equal(feed.items[0]?.link, 'https://status.example.com/posts/ops-1');
  const doc = decodeArticleBody(feed.items[0]!.body);
  assert.equal(doc.text, '第一段\n\n第二段');
  assert.deepEqual(doc.enclosures, [{ url: 'https://status.example.com/audio/ep1.mp3', type: 'audio/mpeg', length: 102400 }]);
});

test('parseFeed handles Atom 1.0 xml:base and falls back from empty content to xhtml summary', () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/notes/">
    <title>开发札记</title>
    <entry>
      <id>a1</id>
      <title>稳定标识</title>
      <updated>2026-11-25T09:00:00Z</updated>
      <link rel="alternate" href="feed-ids"/>
      <content src="full"/>
      <summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>保留已读。</p><style>.x{}</style></div></summary>
    </entry>
  </feed>`;
  const feed = parseFeed(xml, 'https://blog.example.com/atom.xml');
  assert.equal(feed.title, '开发札记');
  assert.equal(feed.items[0]?.link, 'https://blog.example.com/notes/feed-ids');
  const doc = decodeArticleBody(feed.items[0]!.body);
  assert.equal(doc.text, '保留已读。');
});

test('R-11: parseFeed applies relative root xml:base="posts/" only once for Atom images and enclosures', () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="posts/">
    <title type="html">开发&lt;b&gt;周刊&lt;/b&gt;</title>
    <entry>
      <id>rel-1</id>
      <title type="html">封面文章</title>
      <updated>2026-11-28T09:00:00Z</updated>
      <link rel="alternate" href="entry-1"/>
      <link rel="enclosure" href="slides.pdf" type="application/pdf" length="1024"/>
      <content type="html">&lt;p&gt;正文&lt;/p&gt;&lt;img src="cover.png" alt="封面"/&gt;</content>
    </entry>
  </feed>`;
  const feed = parseFeed(xml, 'https://blog.example.com/atom.xml');
  assert.equal(feed.items[0]?.link, 'https://blog.example.com/posts/entry-1');
  const doc = decodeArticleBody(feed.items[0]!.body);
  assert.deepEqual(doc.images, ['https://blog.example.com/posts/cover.png']);
  assert.deepEqual(doc.enclosures, [{ url: 'https://blog.example.com/posts/slides.pdf', type: 'application/pdf', length: 1024 }]);
});
