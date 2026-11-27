import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFeed } from '../src/main/rss-feed';
import { decodeArticleBody } from '../src/main/rss-html';
import { discoverFeedUrl, extractReadableArticle } from '../src/main/rss-readability';

test('parseFeed supports JSON Feed 1.1 with HTML content, plain text fallback and attachments', () => {
  const raw = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: '现代前端工程周刊',
    home_page_url: 'https://weekly.example.com/',
    items: [
      {
        id: 'jf-101',
        url: '/issues/101',
        title: '第 101 期：编译器优化实践',
        content_html: '<p>深入剖析 <strong>AST</strong> 与构建流水线。</p><img src="/assets/ast.png" alt="AST 架构"/><script>evil()</script>',
        date_published: '2026-11-27T10:00:00Z',
        attachments: [
          {
            url: '/audio/ep101.mp3',
            mime_type: 'audio/mpeg',
            size_in_bytes: 5242880,
          },
        ],
      },
      {
        id: 'jf-102',
        external_url: 'https://partner.example.org/post',
        title: '纯文本快讯',
        content_text: '第一段摘要。\n\n第二段结论。',
        date_modified: '2026-11-26T08:30:00Z',
      },
    ],
  });

  const parsed = parseFeed(raw, 'https://weekly.example.com/feed.json');
  assert.equal(parsed.title, '现代前端工程周刊');
  assert.equal(parsed.items.length, 2);

  const first = parsed.items[0]!;
  assert.equal(first.key, 'jf-101');
  assert.equal(first.link, 'https://weekly.example.com/issues/101');
  const firstDoc = decodeArticleBody(first.body);
  assert.match(firstDoc.text, /深入剖析 AST 与构建流水线/);
  assert.doesNotMatch(firstDoc.text, /evil/);
  assert.deepEqual(firstDoc.images, ['https://weekly.example.com/assets/ast.png']);
  assert.deepEqual(firstDoc.enclosures, [
    { url: 'https://weekly.example.com/audio/ep101.mp3', type: 'audio/mpeg', length: 5242880 },
  ]);

  const second = parsed.items[1]!;
  assert.equal(second.link, 'https://partner.example.org/post');
  const secondDoc = decodeArticleBody(second.body);
  assert.equal(secondDoc.blocks.length, 2);
});

test('discoverFeedUrl finds RSS, Atom or JSON Feed alternate links in HTML head with base URL resolution', () => {
  const html = `<!doctype html>
  <html>
    <head>
      <base href="https://blog.example.com/sub/" />
      <link rel="stylesheet" href="theme.css" />
      <link rel="alternate icon" type="image/png" href="/favicon.png" />
      <link rel="alternate" type="application/atom+xml; charset=utf-8" title="Blog Atom" href="atom.xml" />
      <link rel="alternate" type="application/feed+json" href="/feed.json" />
    </head>
    <body><h1>Welcome</h1></body>
  </html>`;

  assert.equal(discoverFeedUrl(html, 'https://blog.example.com/'), 'https://blog.example.com/sub/atom.xml');
  assert.equal(discoverFeedUrl('<html><head><title>No Feed</title></head><body>Hello</body></html>', 'https://blog.example.com/'), null);
});

test('extractReadableArticle extracts main article content while stripping nav, sidebar, comments and scripts', () => {
  const pageHtml = `<!doctype html>
  <html>
    <head><title>给订阅源加上稳定标识 - 开发札记</title></head>
    <body>
      <header><nav><a href="/">首页</a><a href="/about">关于</a></nav></header>
      <div class="layout">
        <article class="post-content">
          <h1>给订阅源加上稳定标识</h1>
          <p>这是摘要之后展开的完整技术背景段落，详细解释 GUID 与规范化链接如何协同工作。</p>
          <pre><code class="language-ts">export const pickKey = (guid?: string, link?: string) => guid || link;</code></pre>
          <figure>
            <img src="images/full-arch.png" alt="全文架构图" />
            <figcaption>图 2：完整去重架构</figcaption>
          </figure>
          <div class="share-buttons"><a href="https://example.com/share">分享本文</a></div>
        </article>
        <aside class="sidebar"><p>热门文章推荐与广告栏</p></aside>
      </div>
      <section id="comments"><p>读者评论区噪音内容</p></section>
      <footer>版权所有 2026</footer>
      <script>window.track()</script>
    </body>
  </html>`;

  const extracted = extractReadableArticle(pageHtml, 'https://dev.example.com/posts/stable-id', '给订阅源加上稳定标识');
  assert.match(extracted.doc.text, /完整技术背景段落/);
  assert.match(extracted.doc.text, /pickKey/);
  assert.doesNotMatch(extracted.doc.text, /热门文章推荐/);
  assert.doesNotMatch(extracted.doc.text, /读者评论区噪音内容/);
  assert.doesNotMatch(extracted.doc.text, /版权所有/);
  assert.doesNotMatch(extracted.doc.text, /track\(\)/);
  // Leading duplicate h1 matching articleTitle is stripped so Reader doesn't render the title twice
  assert.equal(extracted.doc.blocks.some((b) => b.t === 'h' && b.level === 1), false);
  assert.deepEqual(extracted.doc.images, ['https://dev.example.com/posts/images/full-arch.png']);
});
