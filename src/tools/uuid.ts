import { bytesToHex, fail, ok } from './result';
import type { ToolResult } from './result';

export const UUID_BATCH_LIMIT = 1000;
export interface UuidOptions { version: 4 | 7; count?: number; uppercase?: boolean; hyphens?: boolean }
/** Injected for tests; defaults are the platform CSPRNG and clock. */
export interface UuidSources { random?: (length: number) => Uint8Array; now?: () => number }

const platformRandom = (length: number) => crypto.getRandomValues(new Uint8Array(length));

function format(bytes: Uint8Array, options: UuidOptions): string {
  const hex = bytesToHex(bytes);
  const text = options.hyphens === false ? hex
    : `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return options.uppercase ? text.toUpperCase() : text;
}

function stamp(bytes: Uint8Array, version: 4 | 7): Uint8Array {
  bytes[6] = (bytes[6]! & 0x0f) | (version << 4);
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes;
}

export const randomUuidV4 = () => format(stamp(platformRandom(16), 4), { version: 4 });

/**
 * RFC 9562 v7: 48-bit Unix milliseconds, then 74 random bits. Within one batch, ids sharing a millisecond
 * take the previous random field plus one (method 2), so the batch sorts in generation order; an overflow
 * moves on to the next millisecond.
 */
function v7Batch(count: number, random: (length: number) => Uint8Array, now: () => number): Uint8Array[] {
  const ids: Uint8Array[] = [];
  let lastMs = -1, counter = 0n;
  const RANDOM_BITS = 74n, MAX = (1n << RANDOM_BITS) - 1n;
  for (let i = 0; i < count; i++) {
    let ms = Math.max(now(), lastMs);
    if (ms === lastMs && counter < MAX) counter += 1n;
    else {
      if (ms === lastMs) ms += 1;
      const seed = random(10);
      counter = BigInt(`0x${bytesToHex(seed)}`) & MAX;
      // Leave headroom so the batch rarely needs to borrow the next millisecond.
      counter &= ~(1n << (RANDOM_BITS - 1n));
    }
    lastMs = ms;
    const bytes = new Uint8Array(16);
    for (let b = 0; b < 6; b++) bytes[b] = Number((BigInt(ms) >> BigInt(8 * (5 - b))) & 0xffn);
    // rand_a: 12 bits into bytes 6–7 (below the version nibble); rand_b: 62 bits into bytes 8–15 (below the variant).
    const randA = counter >> 62n, randB = counter & ((1n << 62n) - 1n);
    bytes[6] = Number((randA >> 8n) & 0x0fn); bytes[7] = Number(randA & 0xffn);
    for (let b = 0; b < 8; b++) bytes[8 + b] = Number((randB >> BigInt(8 * (7 - b))) & 0xffn);
    ids.push(stamp(bytes, 7));
  }
  return ids;
}

export function generateUuids(options: UuidOptions, sources: UuidSources = {}): ToolResult<string[]> {
  const count = options.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > UUID_BATCH_LIMIT) return fail('invalid-count', `数量需在 1 至 ${UUID_BATCH_LIMIT} 之间。`);
  if (options.version !== 4 && options.version !== 7) return fail('invalid-option', '只支持 v4 与 v7。');
  const random = sources.random ?? platformRandom;
  const bytes = options.version === 7 ? v7Batch(count, random, sources.now ?? Date.now)
    : Array.from({ length: count }, () => stamp(random(16), 4));
  return ok(bytes.map(item => format(item, options)));
}

export interface ParsedUuid {
  canonical: string; version: number;
  variant: 'ncs' | 'rfc9562' | 'microsoft' | 'future';
  /** v7 only: the embedded Unix milliseconds as an ISO instant. */
  timestamp: string | null;
}

/** Accepts upper or lower case, with or without hyphens or braces / `urn:uuid:` prefix. */
export function parseUuid(text: string): ToolResult<ParsedUuid> {
  const compact = text.trim().replace(/^urn:uuid:/i, '').replace(/^\{(.*)\}$/, '$1').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(compact)) return fail('invalid-input', '不是有效的 UUID。');
  const canonical = `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
  const version = parseInt(compact[12]!, 16), variantNibble = parseInt(compact[16]!, 16);
  const variant = variantNibble < 8 ? 'ncs' : variantNibble < 12 ? 'rfc9562' : variantNibble < 14 ? 'microsoft' : 'future';
  const timestamp = version === 7 && variant === 'rfc9562' ? new Date(parseInt(compact.slice(0, 12), 16)).toISOString() : null;
  return ok({ canonical, version, variant, timestamp });
}
