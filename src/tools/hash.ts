import { bytesToBase64, hexToBytes } from './encoding';
import { bytesToHex, fail, ok, utf8Bytes } from './result';
import type { ToolResult } from './result';

export type HashAlgorithm = 'MD5' | 'SHA-1' | 'SHA-256' | 'SHA-512';
export const HASH_ALGORITHMS: readonly HashAlgorithm[] = ['MD5', 'SHA-1', 'SHA-256', 'SHA-512'];
export interface Digest { hex: string; base64: string }
/** HMAC keys are text (UTF-8) by default, or hex bytes for keys that are not printable. */
export interface HmacKey { value: string; encoding?: 'utf8' | 'hex' }

// MD5 (RFC 1321). WebCrypto has no MD5, and TOOLS-R1 forbids adding a dependency for it.
const SHIFTS = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const CONSTANTS = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(bytes: Uint8Array): Uint8Array {
  const length = bytes.length, padded = new Uint8Array(((length + 8) >> 6 << 6) + 64);
  padded.set(bytes); padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, (length * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(length / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let offset = 0; offset < padded.length; offset += 64) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const sum = (a + f + CONSTANTS[i]! + view.getUint32(offset + g * 4, true)) >>> 0;
      a = d; d = c; c = b;
      b = (b + ((sum << SHIFTS[i]!) | (sum >>> (32 - SHIFTS[i]!)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((word, index) => out.setUint32(index * 4, word, true));
  return new Uint8Array(out.buffer);
}

function hmacMd5(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? md5(key) : key);
  const inner = new Uint8Array(64 + message.length), outer = new Uint8Array(64 + 16);
  for (let i = 0; i < 64; i++) { inner[i] = block[i]! ^ 0x36; outer[i] = block[i]! ^ 0x5c; }
  inner.set(message, 64);
  outer.set(md5(inner), 64);
  return md5(outer);
}

const digest = (bytes: Uint8Array): Digest => ({ hex: bytesToHex(bytes), base64: bytesToBase64(bytes) });

async function webDigest(algorithm: Exclude<HashAlgorithm, 'MD5'>, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
}

export async function hash(text: string, algorithm: HashAlgorithm): Promise<ToolResult<Digest>> {
  if (!HASH_ALGORITHMS.includes(algorithm)) return fail('invalid-option', '不支持的哈希算法。');
  const bytes = utf8Bytes(text); if (!bytes.ok) return bytes;
  return ok(digest(algorithm === 'MD5' ? md5(bytes.value) : await webDigest(algorithm, bytes.value)));
}

export async function hmac(text: string, key: HmacKey, algorithm: HashAlgorithm): Promise<ToolResult<Digest>> {
  if (!HASH_ALGORITHMS.includes(algorithm)) return fail('invalid-option', '不支持的哈希算法。');
  const message = utf8Bytes(text); if (!message.ok) return message;
  const keyBytes = key.encoding === 'hex' ? hexToBytes(key.value) : utf8Bytes(key.value);
  if (!keyBytes.ok) return keyBytes;
  if (algorithm === 'MD5') return ok(digest(hmacMd5(keyBytes.value, message.value)));
  // WebCrypto rejects an empty HMAC key; RFC 2104 treats it as a zero-filled block, which is what padding gives.
  const material: Uint8Array<ArrayBuffer> = keyBytes.value.length ? keyBytes.value : new Uint8Array(1);
  const imported = await crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: algorithm }, false, ['sign']);
  return ok(digest(new Uint8Array(await crypto.subtle.sign('HMAC', imported, message.value))));
}
