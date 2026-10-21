import assert from 'node:assert/strict';
import test from 'node:test';
import { base64Decode, base64Encode, hexDecode, hexEncode, urlDecode, urlEncode } from '../src/tools/encoding';
import { generateUuids, parseUuid } from '../src/tools/uuid';
import { TOOL_INPUT_LIMIT_BYTES } from '../src/tools/result';
import type { ToolResult } from '../src/tools/result';

const take = <T>(result: ToolResult<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: ToolResult<unknown>) => result.ok ? 'ok' : result.error.code;

test('Base64 and Hex match the RFC 4648 vectors (AE2)', () => {
  const vectors: [string, string][] = [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy']];
  for (const [plain, encoded] of vectors) {
    assert.equal(take(base64Encode(plain)), encoded);
    assert.equal(take(base64Decode(encoded)), plain);
    assert.equal(take(base64Decode(encoded.replace(/=+$/, ''))), plain, 'missing padding is accepted');
  }
  assert.equal(take(hexEncode('foobar')), '666f6f626172');
  assert.equal(take(hexDecode('0x66 6F 6f 62 61 72')), 'foobar');
});

test('UTF-8 text with Chinese and emoji round-trips through every encoder, including URL-safe Base64 (AE2)', () => {
  const text = '时区 Asia/Tokyo 🐈 a+b=c&d?e/f';
  for (const [encode, decode] of [[base64Encode, base64Decode], [hexEncode, hexDecode], [urlEncode, urlDecode]] as const)
    assert.equal(take(decode(take(encode(text)))), text);
  const urlSafe = take(base64Encode('>>>???', { urlSafe: true, padding: false }));
  assert.equal(urlSafe, 'Pj4-Pz8_');
  assert.equal(take(base64Decode(urlSafe)), '>>>???');
  assert.equal(take(urlDecode('a+b%20c', { plusAsSpace: true })), 'a b c');
  assert.equal(take(urlDecode('a+b')), 'a+b');
});

test('bad input is reported with its position, never decoded into garbage', () => {
  const base64 = base64Decode('Zm9v!mFy');
  assert.deepEqual(!base64.ok && [base64.error.code, base64.error.position], ['invalid-input', 4]);
  assert.equal(code(base64Decode('Zm9vY')), 'invalid-input', 'one leftover character is incomplete');
  assert.equal(code(base64Decode('Zg==Zg==')), 'invalid-input', 'padding only at the end');
  assert.equal(code(base64Decode('/w==')), 'not-utf8');
  const url = urlDecode('ok%2');
  assert.deepEqual(!url.ok && [url.error.code, url.error.position], ['invalid-input', 2]);
  assert.equal(code(urlEncode('\uD800')), 'invalid-input');
  assert.equal(code(hexDecode('abc')), 'invalid-input');
  const hex = hexDecode('ab zz');
  assert.deepEqual(!hex.ok && [hex.error.code, hex.error.position], ['invalid-input', 3]);
  assert.equal(code(base64Encode('x'.repeat(TOOL_INPUT_LIMIT_BYTES))), 'ok');
  assert.equal(code(base64Encode('x'.repeat(TOOL_INPUT_LIMIT_BYTES + 1))), 'too-large');
  assert.equal(code(base64Encode('中'.repeat(TOOL_INPUT_LIMIT_BYTES / 3 + 1))), 'too-large', 'the limit counts UTF-8 bytes');
});

test('UUID v4 and v7 carry the right version and variant; v7 batches sort by generation and expose their time (AE1)', () => {
  const v4 = take(generateUuids({ version: 4, count: 50 }));
  assert.ok(v4.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
  assert.equal(new Set(v4).size, 50);
  assert.match(take(generateUuids({ version: 4, uppercase: true, hyphens: false }))[0]!, /^[0-9A-F]{12}4[0-9A-F]{3}[89AB][0-9A-F]{15}$/);

  const ms = Date.parse('2026-10-21T08:00:00.000Z');
  // Same millisecond for the whole batch and a random source that would otherwise repeat itself.
  const batch = take(generateUuids({ version: 7, count: 100 }, { now: () => ms, random: n => new Uint8Array(n).fill(0x5a) }));
  assert.ok(batch.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
  assert.deepEqual([...batch].sort(), batch, 'v7 ids generated in one millisecond must sort in generation order');
  assert.equal(new Set(batch).size, 100);
  assert.deepEqual(take(parseUuid(batch[0]!)), { canonical: batch[0], version: 7, variant: 'rfc9562', timestamp: '2026-10-21T08:00:00.000Z' });
  // A clock that steps backwards never produces an earlier id inside the batch.
  let clock = ms + 5;
  const backwards = take(generateUuids({ version: 7, count: 3 }, { now: () => clock-- }));
  assert.deepEqual([...backwards].sort(), backwards);

  assert.deepEqual(take(parseUuid(`{${v4[0]!.toUpperCase()}}`)).version, 4);
  assert.equal(take(parseUuid(`urn:uuid:${v4[0]!.replace(/-/g, '')}`)).canonical, v4[0]);
  assert.equal(code(parseUuid('not-a-uuid')), 'invalid-input');
  for (const count of [0, 1001, 1.5]) assert.equal(code(generateUuids({ version: 4, count })), 'invalid-count');
});
