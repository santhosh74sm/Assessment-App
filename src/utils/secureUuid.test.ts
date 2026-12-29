import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSecureUuid, SecureRandomUnavailableError } from './secureUuid.ts';

const fallback = () => ({
  getRandomValues: ((bytes: Uint8Array) => { bytes.set(Array.from({ length: 16 }, (_, index) => index)); return bytes; }) as Crypto['getRandomValues'],
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test('uses native randomUUID when available', () => {
  const native = '7e9b63dd-f95e-4b57-a2e8-a4f273a66b93';
  assert.equal(createSecureUuid({ randomUUID: () => native, getRandomValues: () => { throw new Error('fallback should not run'); } }), native);
});

test('uses secure getRandomValues when randomUUID is absent or throws', () => {
  const expected = '00010203-0405-4607-8809-0a0b0c0d0e0f';
  assert.equal(createSecureUuid(fallback()), expected);
  assert.equal(createSecureUuid({ ...fallback(), randomUUID: () => { throw new Error('unavailable'); } }), expected);
  assert.match(expected, uuid);
});

test('fails safely when no cryptographic random source is usable', () => {
  assert.throws(() => createSecureUuid(null), SecureRandomUnavailableError);
  assert.throws(() => createSecureUuid({ randomUUID: () => { throw new Error('unavailable'); } }), SecureRandomUnavailableError);
  assert.throws(() => createSecureUuid({ getRandomValues: () => { throw new Error('unavailable'); } }), SecureRandomUnavailableError);
});
