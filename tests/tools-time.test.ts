import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeJwt } from '../src/tools/jwt';
import { base64Encode } from '../src/tools/encoding';
import { detectTimestampUnit, fromTimestamp, toTimestamp } from '../src/tools/time';
import { convertLocalTime, listTimeZones, zonesAt } from '../src/tools/timezone';
import type { ToolResult } from '../src/tools/result';

const take = <T>(result: ToolResult<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const code = (result: ToolResult<unknown>) => result.ok ? 'ok' : result.error.code;
// Expected values below were computed independently with macOS `date` (TZ=… date -r / date -j -f).
const JULY = 1782907200_000, JANUARY = 1768478400_000;
const segment = (value: object) => { const encoded = base64Encode(JSON.stringify(value), { urlSafe: true, padding: false }); return encoded.ok ? encoded.value : ''; };

test('JWT decoding reads header, payload and claim times, never verifies, and explains malformed tokens (AE4)', () => {
  const jwtIo = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const decoded = take(decodeJwt(`Bearer ${jwtIo}`));
  assert.deepEqual(decoded.header, { alg: 'HS256', typ: 'JWT' });
  assert.deepEqual(decoded.payload, { sub: '1234567890', name: 'John Doe', iat: 1516239022 });
  assert.deepEqual(decoded.times.iat, { seconds: 1516239022, instant: '2018-01-18T01:30:22.000Z' });
  assert.deepEqual([decoded.signatureVerified, decoded.expired, decoded.notYetValid], [false, null, null]);

  const now = Date.parse('2026-10-21T00:00:00Z');
  const token = `${segment({ alg: 'none' })}.${segment({ name: '夏天', exp: now / 1000 - 1, nbf: now / 1000 + 60 })}.`;
  const timed = take(decodeJwt(token, () => now));
  assert.deepEqual([timed.payload.name, timed.expired, timed.notYetValid, timed.signature], ['夏天', true, true, '']);

  for (const bad of ['abc', 'a.b', 'a.b.c.d', `${segment({ a: 1 })}.@@@.x`, `${segment({ a: 1 })}.${segment([1])}.x`, `e30.bm90IGpzb24.x`])
    assert.equal(code(decodeJwt(bad)), 'invalid-input', bad);
});

test('timestamps auto-detect seconds and milliseconds and convert to UTC and zone-local time (AE5)', () => {
  assert.deepEqual([detectTimestampUnit(1700000000), detectTimestampUnit(1700000000000), detectTimestampUnit(-1)], ['s', 'ms', 's']);
  const seconds = take(fromTimestamp('1700000000', { timeZone: 'Asia/Tokyo' }));
  assert.deepEqual(seconds, { unit: 's', epochMilliseconds: 1700000000000, epochSeconds: 1700000000, iso: '2023-11-14T22:13:20.000Z',
    timeZone: 'Asia/Tokyo', offsetIso: '2023-11-15T07:13:20.000+09:00', local: '2023-11-15 07:13:20.000' });
  assert.equal(take(fromTimestamp('1700000000000', { timeZone: 'UTC' })).unit, 'ms');
  assert.equal(take(fromTimestamp('1700000000', { unit: 'ms', timeZone: 'UTC' })).iso, '1970-01-20T16:13:20.000Z');
  assert.equal(take(fromTimestamp('1700000000.25', { timeZone: 'UTC' })).iso, '2023-11-14T22:13:20.250Z');
  assert.equal(code(fromTimestamp('17e8', { timeZone: 'UTC' })), 'invalid-input');
  assert.equal(code(fromTimestamp('1', { timeZone: 'Mars/Olympus' })), 'invalid-option');
  assert.equal(code(fromTimestamp('9'.repeat(20), { timeZone: 'UTC' })), 'invalid-input');

  assert.equal(take(toTimestamp('2023-11-14T22:13:20Z', { timeZone: 'Asia/Tokyo' })).epochSeconds, 1700000000);
  assert.equal(take(toTimestamp('2023-11-15 07:13:20+09:00', { timeZone: 'UTC' })).epochSeconds, 1700000000);
  assert.equal(take(toTimestamp('2023-11-15 07:13:20', { timeZone: 'Asia/Tokyo' })).epochSeconds, 1700000000);
  assert.equal(take(toTimestamp('2023-11-15', { timeZone: 'Asia/Tokyo' })).iso, '2023-11-14T15:00:00.000Z');
  for (const bad of ['2023-02-30 10:00', 'yesterday', '2023-11-15T25:00']) assert.equal(code(toTimestamp(bad, { timeZone: 'UTC' })), 'invalid-input', bad);
});

test('local times in DST gaps move forward and overlaps take the earlier instant, and say so', () => {
  const gap = take(toTimestamp('2026-03-08 02:30', { timeZone: 'America/New_York' }));
  assert.deepEqual([gap.adjusted, gap.epochSeconds, gap.local], ['gap', 1772955000, '2026-03-08 03:30:00.000']);
  const overlap = take(toTimestamp('2026-11-01 01:30', { timeZone: 'America/New_York' }));
  assert.deepEqual([overlap.adjusted, overlap.epochSeconds, overlap.offsetIso.slice(-6)], ['overlap', 1793511000, '-04:00']);
  assert.equal(take(toTimestamp('2026-07-01 12:00', { timeZone: 'America/New_York' })).adjusted, null);
});

test('zones report local time, offset and DST for both hemispheres and half-hour rules (AE5)', () => {
  const zones = ['America/New_York', 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney', 'Australia/Lord_Howe', 'UTC'];
  const view = (ms: number) => take(zonesAt(ms, zones)).map(zone => [zone.timeZone, zone.local, zone.offset, zone.dst]);
  assert.deepEqual(view(JULY), [
    ['America/New_York', '2026-07-01 08:00:00', '-04:00', true], ['Asia/Tokyo', '2026-07-01 21:00:00', '+09:00', false],
    ['Asia/Kolkata', '2026-07-01 17:30:00', '+05:30', false], ['Australia/Sydney', '2026-07-01 22:00:00', '+10:00', false],
    ['Australia/Lord_Howe', '2026-07-01 22:30:00', '+10:30', false], ['UTC', '2026-07-01 12:00:00', '+00:00', false]]);
  assert.deepEqual(view(JANUARY), [
    ['America/New_York', '2026-01-15 07:00:00', '-05:00', false], ['Asia/Tokyo', '2026-01-15 21:00:00', '+09:00', false],
    ['Asia/Kolkata', '2026-01-15 17:30:00', '+05:30', false], ['Australia/Sydney', '2026-01-15 23:00:00', '+11:00', true],
    ['Australia/Lord_Howe', '2026-01-15 23:00:00', '+11:00', true], ['UTC', '2026-01-15 12:00:00', '+00:00', false]]);
  assert.equal(take(zonesAt(JULY, ['America/New_York']))[0]!.abbreviation, 'EDT');
  assert.equal(take(zonesAt(JULY, ['America/New_York']))[0]!.offsetMinutes, -240);
  assert.equal(code(zonesAt(JULY, ['Asia/Tokyo', 'Nowhere/City'])), 'invalid-option');

  const converted = take(convertLocalTime('2026-07-01 21:00', 'Asia/Tokyo', ['America/New_York', 'Asia/Kolkata']));
  assert.deepEqual(converted.targets.map(zone => zone.local), ['2026-07-01 08:00:00', '2026-07-01 17:30:00']);
  assert.equal(converted.source.offset, '+09:00');
  const list = listTimeZones();
  assert.ok(list.includes('Asia/Tokyo') && list.includes('UTC') && list.length > 300);
  assert.deepEqual([...list].sort(), list);
});
