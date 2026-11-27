import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeArticleBody, encodeArticleBody, extractArticleSearchText, parseRichHtml } from '../src/main/rss-html';

test('parseRichHtml strips scripts, styles, iframes, SVGs, inline events and javascript URLs while preserving rich structure', () => {
  const html = `
    <h2 onclick="evil()" style="color:red">架构升级说明</h2>
    <p>支持 <strong>粗体</strong>、<code>行内代码</code>、<a href="/docs/guide">指南链接</a> 与 <a href="javascript:alert(1)">恶意链接</a>。</p>
    <blockquote><p>引用段落内容</p></blockquote>
    <pre><code class="language-ts">const ok: boolean = true;\nconsole.log(ok);</code></pre>
    <ul><li>第一项</li><li>第二项</li></ul>
    <table><thead><tr><th>模块</th><th>状态</th></tr></thead><tbody><tr><td>RSS</td><td>就绪</td></tr></tbody></table>
    <figure><img src="images/arch.png" onerror="evil()" alt="架构图"/><figcaption>图 1：数据流</figcaption></figure>
    <script>window.pwned = true;</script>
    <style>body { display: none; }</style>
    <svg onload="evil()"><circle r="5"/></svg>
    <iframe src="https://evil.example.com"></iframe>
  `;

  const doc = parseRichHtml(html, 'https://blog.example.com/posts/2026/');
  assert.ok(!doc.text.includes('pwned'));
  assert.ok(!doc.text.includes('display: none'));
  assert.deepEqual(doc.images, ['https://blog.example.com/posts/2026/images/arch.png']);

  const types = doc.blocks.map((b) => b.t);
  assert.deepEqual(types, ['h', 'p', 'blockquote', 'code', 'list', 'table', 'image']);

  const para = doc.blocks[1];
  assert.equal(para?.t, 'p');
  if (para?.t === 'p') {
    const links = para.c.filter((item): item is Extract<typeof item, { t: 'a' }> => typeof item === 'object' && item.t === 'a');
    assert.equal(links.length, 1);
    assert.equal(links[0]?.href, 'https://blog.example.com/docs/guide');
    assert.ok(JSON.stringify(para.c).includes('恶意链接'));
  }

  const encoded = encodeArticleBody(doc);
  assert.equal(extractArticleSearchText(encoded), doc.text);
  assert.ok(!extractArticleSearchText(encoded).includes('<blockquote'));
  assert.deepEqual(decodeArticleBody(encoded), doc);
});

test('decodeArticleBody gracefully upgrades legacy plain-text cached articles into paragraphs', () => {
  const legacy = '第一段缓存内容。\n同段第二行。\n\n第二段缓存内容。';
  const decoded = decodeArticleBody(legacy);
  assert.equal(decoded.text, legacy);
  assert.equal(decoded.blocks.length, 2);
  assert.equal(decoded.blocks[0]?.t, 'p');
  assert.equal(extractArticleSearchText(legacy), legacy);
});
