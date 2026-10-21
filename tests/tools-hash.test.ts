import assert from 'node:assert/strict';
import test from 'node:test';
import { hash, hmac } from '../src/tools/hash';
import type { HashAlgorithm } from '../src/tools/hash';
import type { ToolResult } from '../src/tools/result';

const hex = async (result: Promise<ToolResult<{ hex: string; base64: string }>>) => {
  const value = await result; if (!value.ok) assert.fail(JSON.stringify(value.error)); return value.value.hex;
};

test('MD5 matches the RFC 1321 test suite', async () => {
  const vectors: [string, string][] = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'], ['a', '0cc175b9c0f1b6a831c399e269772661'], ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'], ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
    ['1234567890'.repeat(8), '57edf4a22be3c955ac49da2e2107b67a'],
  ];
  for (const [input, expected] of vectors) assert.equal(await hex(hash(input, 'MD5')), expected, input);
  // Block-boundary lengths around the 56-byte padding threshold.
  assert.equal(await hex(hash('a'.repeat(55), 'MD5')), 'ef1772b6dff9a122358552954ad0df65');
  assert.equal(await hex(hash('a'.repeat(56), 'MD5')), '3b0c8ac703f828b04c6c197006d17218');
  assert.equal(await hex(hash('a'.repeat(64), 'MD5')), '014842d480b571495a4a0363793f7367');
});

test('SHA digests match the FIPS 180 "abc" vectors and report both hex and Base64 (AE3)', async () => {
  const vectors: [HashAlgorithm, string][] = [
    ['SHA-1', 'a9993e364706816aba3e25717850c26c9cd0d89d'],
    ['SHA-256', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['SHA-512', 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'],
  ];
  for (const [algorithm, expected] of vectors) assert.equal(await hex(hash('abc', algorithm)), expected, algorithm);
  const both = await hash('abc', 'SHA-256');
  assert.ok(both.ok && both.value.base64 === 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
  const bad = await hash('abc', 'SHA-3' as HashAlgorithm);
  assert.ok(!bad.ok && bad.error.code === 'invalid-option');
});

test('HMAC matches RFC 2202 (MD5, SHA-1) and RFC 4231 (SHA-256, SHA-512), including long and empty keys', async () => {
  const jefe = { value: 'Jefe' }, data = 'what do ya want for nothing?';
  assert.equal(await hex(hmac('Hi There', { value: '0b'.repeat(16), encoding: 'hex' }, 'MD5')), '9294727a3638bb1c13f48ef8158bfc9d');
  assert.equal(await hex(hmac(data, jefe, 'MD5')), '750c783e6ab0b503eaa86e310a5db738');
  assert.equal(await hex(hmac('Test Using Larger Than Block-Size Key - Hash Key First', { value: 'aa'.repeat(80), encoding: 'hex' }, 'MD5')),
    '6b1ab7fe4bd7bf8f0b62e6ce61b9d0cd');
  assert.equal(await hex(hmac(data, jefe, 'SHA-1')), 'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79');
  assert.equal(await hex(hmac('Hi There', { value: '0b'.repeat(20), encoding: 'hex' }, 'SHA-256')),
    'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  assert.equal(await hex(hmac(data, jefe, 'SHA-256')), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  assert.equal(await hex(hmac(data, jefe, 'SHA-512')),
    '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737');
  assert.equal(await hex(hmac('', { value: '' }, 'SHA-256')), 'b613679a0814d9ec772f95d778c35fc5ff1697c493715653c6c712144292c5ad');
  assert.equal(await hex(hmac('', { value: '' }, 'MD5')), '74e6f7298a9c2d168935f58c001bad88');
  const badKey = await hmac('x', { value: 'zz', encoding: 'hex' }, 'SHA-256');
  assert.ok(!badKey.ok && badKey.error.code === 'invalid-input');
});
