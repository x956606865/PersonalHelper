import { promises as dns } from 'node:dns';
import net from 'node:net';

export function webUrl(raw: string, base?: string): string | null {
  if (!raw.trim()) return null;
  const url = URL.parse(raw, base);
  return url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null;
}

export function normalizeFeedUrl(raw: string): string | null {
  const parsed = webUrl(raw.trim());
  if (!parsed) return null;
  const url = new URL(parsed);
  url.hash = '';
  return url.href;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a = 0, b = 0] = parts;
  return a === 0
    || a === 10
    || (a === 100 && b >= 64 && b <= 127)
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || a >= 224;
}

export function isLocalOrPrivateIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').split('%')[0]?.trim() ?? '';
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family !== 6) return false;
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice(7);
    if (net.isIP(tail) === 4) return isPrivateIpv4(tail);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
  }
  const first = parseInt(lower.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

export function isLiteralLocalHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local')) return true;
  return net.isIP(clean) !== 0 && isLocalOrPrivateIp(clean);
}

async function defaultLookup(host: string): Promise<string[]> {
  const records = await dns.lookup(host, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

async function assertSafeTarget(url: URL, allowLocal: boolean, lookup: (host: string) => Promise<string[]>): Promise<void> {
  if (allowLocal) return;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isLiteralLocalHost(host)) {
    throw new Error('已拦截指向本机或内网地址的订阅请求。');
  }
  if (net.isIP(host) !== 0) return;
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new Error('无法解析订阅源域名：' + host);
  }
  if (!addresses.length || addresses.some(isLocalOrPrivateIp)) {
    throw new Error('已拦截指向本机或内网地址的订阅请求。');
  }
}

export interface FetchSafeConditional {
  etag?: string | null;
  lastModified?: string | null;
}

export interface FetchSafeOptions {
  headers?: Record<string, string>;
  conditional?: FetchSafeConditional;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  allowLocal?: boolean;
  fetchImpl?: typeof fetch;
  lookup?: (host: string) => Promise<string[]>;
}

export interface FetchSafeResult {
  bytes: Buffer;
  contentType: string;
  finalUrl: string;
  permanentUrl?: string;
  status: number;
  notModified?: boolean;
  etag?: string | null;
  lastModified?: string | null;
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const PERMANENT_REDIRECT_CODES = new Set([301, 308]);

// RSS-R37: manually validate each redirect hop so public feeds cannot probe loopback or private LAN services.
export async function fetchSafe(rawUrl: string, options: FetchSafeOptions = {}): Promise<FetchSafeResult> {
  const initial = webUrl(rawUrl);
  if (!initial) throw new Error('请输入 HTTP 或 HTTPS 订阅地址。');
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const allowLocal = options.allowLocal ?? false;

  let current = initial;
  let permanentUrl = initial;
  let allPermanentSoFar = true;
  for (let hop = 0; ; hop++) {
    await assertSafeTarget(new URL(current), allowLocal, lookup);
    const reqHeaders: Record<string, string> = { ...(options.headers ?? {}) };
    if (hop === 0 && options.conditional) {
      if (options.conditional.etag) reqHeaders['If-None-Match'] = options.conditional.etag;
      if (options.conditional.lastModified) reqHeaders['If-Modified-Since'] = options.conditional.lastModified;
    }
    const response = await fetchImpl(current, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
      headers: Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
    });
    if (REDIRECT_CODES.has(response.status)) {
      await response.body?.cancel();
      if (hop >= maxRedirects) throw new Error('订阅源重定向次数过多。');
      const next = webUrl(response.headers.get('location') ?? '', current);
      if (!next) throw new Error('订阅源重定向地址无效。');
      if (allPermanentSoFar && PERMANENT_REDIRECT_CODES.has(response.status)) {
        permanentUrl = next;
      } else {
        allPermanentSoFar = false;
      }
      current = next;
      continue;
    }
    if (response.status === 304 && options.conditional) {
      await response.body?.cancel();
      return {
        bytes: Buffer.alloc(0),
        contentType: '',
        finalUrl: current,
        permanentUrl,
        status: 304,
        notModified: true,
        etag: response.headers.get('etag') ?? options.conditional.etag ?? null,
        lastModified: response.headers.get('last-modified') ?? options.conditional.lastModified ?? null,
      };
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('订阅源返回 HTTP ' + response.status + '。');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        const limitLabel = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${maxBytes} B`;
        throw new Error(`订阅源超过 ${limitLabel}。`);
      }
      chunks.push(value);
    }
    return {
      bytes: Buffer.concat(chunks),
      contentType: response.headers.get('content-type') ?? '',
      finalUrl: current,
      permanentUrl,
      status: response.status,
      notModified: false,
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
    };
  }
}
