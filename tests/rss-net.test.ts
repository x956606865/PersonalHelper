import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSafe, isLocalOrPrivateIp, normalizeFeedUrl, webUrl } from '../src/main/rss-net';

test('webUrl and normalizeFeedUrl validate http/https without credentials and strip hash', () => {
  assert.equal(webUrl('https://example.com/feed.xml#top'), 'https://example.com/feed.xml#top');
  assert.equal(normalizeFeedUrl('  https://example.com/feed.xml#section  '), 'https://example.com/feed.xml');
  assert.equal(webUrl('/posts/1', 'https://example.com/blog/index.xml'), 'https://example.com/posts/1');
  assert.equal(webUrl('ftp://example.com/feed.xml'), null);
  assert.equal(webUrl('javascript:alert(1)'), null);
  assert.equal(webUrl('https://user:pass@example.com/feed.xml'), null);
});

test('isLocalOrPrivateIp identifies loopback, private, link-local and IPv4-mapped IPv6 ranges', () => {
  for (const blocked of ['127.0.0.1', '10.0.0.8', '172.16.5.4', '172.31.255.1', '192.168.1.20', '169.254.169.254', '0.0.0.0', '::1', '::', 'fe80::1', 'fd12:3456::1', '::ffff:127.0.0.1']) {
    assert.equal(isLocalOrPrivateIp(blocked), true, `expected ${blocked} to be private/local`);
  }
  for (const allowed of ['93.184.216.34', '172.15.0.1', '172.32.0.1', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isLocalOrPrivateIp(allowed), false, `expected ${allowed} to be public`);
  }
});

test('fetchSafe blocks public feed redirecting to loopback or private network (RSS-R37)', async () => {
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === 'https://feeds.example.com/rss.xml') {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:6379/secret' } });
    }
    return new Response('<rss version="2.0"><channel><title>Should not reach</title></channel></rss>', { status: 200 });
  };
  await assert.rejects(
    () => fetchSafe('https://feeds.example.com/rss.xml', {
      fetchImpl: fakeFetch,
      lookup: async (host) => host === 'feeds.example.com' ? ['93.184.216.34'] : ['127.0.0.1'],
    }),
    /本机或内网/,
  );
  assert.deepEqual(calls, ['https://feeds.example.com/rss.xml']);
});

test('fetchSafe blocks public domain resolving directly to private IP via DNS', async () => {
  await assert.rejects(
    () => fetchSafe('https://rebind.example.com/rss.xml', {
      fetchImpl: async () => new Response('<rss/>', { status: 200 }),
      lookup: async () => ['192.168.1.1'],
    }),
    /本机或内网/,
  );
});

test('fetchSafe blocks direct localhost feed by default unless allowLocal is explicitly true (R-06)', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'http://127.0.0.1:18080/old') {
      return new Response(null, { status: 301, headers: { location: '/new.xml' } });
    }
    return new Response('<rss version="2.0"><channel><title>Local</title></channel></rss>', {
      status: 200,
      headers: { 'content-type': 'application/rss+xml; charset=utf-8' },
    });
  };
  await assert.rejects(
    () => fetchSafe('http://127.0.0.1:18080/old', { fetchImpl: fakeFetch }),
    /本机或内网/,
  );
  const result = await fetchSafe('http://127.0.0.1:18080/old', { fetchImpl: fakeFetch, allowLocal: true });
  assert.equal(result.finalUrl, 'http://127.0.0.1:18080/new.xml');
  assert.equal((result as { permanentUrl?: string }).permanentUrl, 'http://127.0.0.1:18080/new.xml');
  assert.match(result.bytes.toString('utf8'), /Local/);
});

test('R-12: fetchSafe advances permanentUrl only across 301/308 redirects, not 302/307 temporary redirects', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://example.com/rss') {
      return new Response(null, { status: 301, headers: { location: 'https://example.com/feed.xml' } });
    }
    if (url === 'https://example.com/feed.xml') {
      return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/temp.xml?sig=1' } });
    }
    if (url === 'https://cdn.example.com/temp.xml?sig=1') {
      return new Response(null, { status: 301, headers: { location: 'https://cdn2.example.com/temp.xml?sig=1' } });
    }
    return new Response('<rss version="2.0"><channel><title>CDN</title></channel></rss>', { status: 200 });
  };
  const result = await fetchSafe('https://example.com/rss', {
    fetchImpl: fakeFetch,
    lookup: async () => ['93.184.216.34'],
  });
  assert.equal(result.finalUrl, 'https://cdn2.example.com/temp.xml?sig=1');
  assert.equal((result as { permanentUrl?: string }).permanentUrl, 'https://example.com/feed.xml');
});

test('fetchSafe enforces maximum redirect count and size limit', async () => {
  await assert.rejects(
    () => fetchSafe('https://feeds.example.com/loop', {
      maxRedirects: 3,
      lookup: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://feeds.example.com/loop' } }),
    }),
    /重定向次数过多/,
  );

  await assert.rejects(
    () => fetchSafe('https://feeds.example.com/huge', {
      maxBytes: 16,
      lookup: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response('0123456789abcdef_extra', { status: 200 }),
    }),
    /超过/,
  );
});

test('fetchSafe sends If-None-Match / If-Modified-Since and returns notModified on HTTP 304 (RSS-R48)', async () => {
  let receivedHeaders: Record<string, string> = {};
  const fakeFetch: typeof fetch = async (_input, init) => {
    receivedHeaders = (init?.headers ?? {}) as Record<string, string>;
    if (receivedHeaders['If-None-Match'] === '"v1"') {
      return new Response(null, { status: 304, headers: { etag: '"v1"' } });
    }
    return new Response('<rss version="2.0"><channel><title>Fresh</title></channel></rss>', {
      status: 200,
      headers: { etag: '"v1"', 'last-modified': 'Wed, 27 Nov 2026 10:00:00 GMT' },
    });
  };

  const first = await fetchSafe('http://127.0.0.1:19090/feed.xml', { fetchImpl: fakeFetch, allowLocal: true });
  assert.equal(first.notModified, false);
  assert.equal(first.etag, '"v1"');
  assert.equal(first.lastModified, 'Wed, 27 Nov 2026 10:00:00 GMT');

  const second = await fetchSafe('http://127.0.0.1:19090/feed.xml', {
    fetchImpl: fakeFetch,
    allowLocal: true,
    conditional: { etag: first.etag, lastModified: first.lastModified },
  });
  assert.equal(second.notModified, true);
  assert.equal(second.status, 304);
  assert.equal(receivedHeaders['If-None-Match'], '"v1"');
  assert.equal(receivedHeaders['If-Modified-Since'], 'Wed, 27 Nov 2026 10:00:00 GMT');
});
