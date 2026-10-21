import { bytesToHex, decodeUtf8, fail, ok, utf8Bytes } from './result';
import type { ToolResult } from './result';

// Text is always UTF-8 (TOOLS-R1). Decoders report the first offending character instead of guessing.

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VALUES = new Map<string, number>([...STANDARD].map((char, index) => [char, index]));
VALUES.set('-', 62); VALUES.set('_', 63);

export function bytesToBase64(bytes: Uint8Array, options: { urlSafe?: boolean; padding?: boolean } = {}): string {
  const alphabet = options.urlSafe ? URL_SAFE : STANDARD;
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    out += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? '=' : alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? '=' : alphabet[c & 63]!;
  }
  return options.padding === false ? out.replace(/=+$/, '') : out;
}

export function base64Encode(text: string, options: { urlSafe?: boolean; padding?: boolean } = {}): ToolResult<string> {
  const bytes = utf8Bytes(text); if (!bytes.ok) return bytes;
  return ok(bytesToBase64(bytes.value, options));
}

/** Accepts both alphabets, optional padding and embedded whitespace. */
export function base64ToBytes(text: string): ToolResult<Uint8Array<ArrayBuffer>> {
  const size = utf8Bytes(text); if (!size.ok) return size;
  const values: number[] = [];
  let padding = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (/\s/.test(char)) continue;
    if (char === '=') { padding++; continue; }
    const value = VALUES.get(char);
    if (value === undefined || padding) return fail('invalid-input', `第 ${i + 1} 个字符不是 Base64 字符。`, i);
    values.push(value);
  }
  if (values.length % 4 === 1 || padding > 2 || (padding && (values.length + padding) % 4 !== 0))
    return fail('invalid-input', 'Base64 长度不完整。');
  const bytes = new Uint8Array(Math.floor(values.length * 3 / 4));
  let byte = 0;
  for (let i = 0; i < values.length; i += 4) {
    const [a, b, c, d] = [values[i]!, values[i + 1]!, values[i + 2], values[i + 3]];
    bytes[byte++] = (a << 2) | (b >> 4);
    if (c !== undefined) bytes[byte++] = ((b & 15) << 4) | (c >> 2);
    if (d !== undefined) bytes[byte++] = ((c! & 3) << 6) | d;
  }
  return ok(bytes);
}

export function base64Decode(text: string): ToolResult<string> {
  const bytes = base64ToBytes(text); if (!bytes.ok) return bytes;
  return decodeUtf8(bytes.value);
}

/** encodeURIComponent semantics; lone surrogates are rejected rather than silently replaced. */
export function urlEncode(text: string): ToolResult<string> {
  const size = utf8Bytes(text); if (!size.ok) return size;
  try { return ok(encodeURIComponent(text)); }
  catch { return fail('invalid-input', '文本包含无法编码的孤立代理字符。'); }
}

/** `plusAsSpace` treats `+` as a space, as in form-encoded query strings. */
export function urlDecode(text: string, options: { plusAsSpace?: boolean } = {}): ToolResult<string> {
  const size = utf8Bytes(text); if (!size.ok) return size;
  const source = options.plusAsSpace ? text.replace(/\+/g, ' ') : text;
  try { return ok(decodeURIComponent(source)); }
  catch {
    const position = source.search(/%(?![0-9a-fA-F]{2})/);
    return fail('invalid-input', '包含无效的百分号编码。', position >= 0 ? position : undefined);
  }
}

export function hexEncode(text: string): ToolResult<string> {
  const bytes = utf8Bytes(text); if (!bytes.ok) return bytes;
  return ok(bytesToHex(bytes.value));
}

/** A2: ignores whitespace and an optional `0x` prefix; accepts either case. */
export function hexToBytes(text: string): ToolResult<Uint8Array<ArrayBuffer>> {
  const size = utf8Bytes(text); if (!size.ok) return size;
  const body = text.trim().replace(/^0x/i, '');
  const digits: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const char = body[i]!;
    if (/\s/.test(char)) continue;
    if (!/[0-9a-fA-F]/.test(char)) return fail('invalid-input', `第 ${i + 1} 个字符不是十六进制数字。`, text.indexOf(body) + i);
    digits.push(char);
  }
  if (digits.length % 2) return fail('invalid-input', '十六进制位数必须为偶数。');
  const bytes = new Uint8Array(digits.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(digits[2 * i]! + digits[2 * i + 1]!, 16);
  return ok(bytes);
}

export function hexDecode(text: string): ToolResult<string> {
  const bytes = hexToBytes(text); if (!bytes.ok) return bytes;
  return decodeUtf8(bytes.value);
}
