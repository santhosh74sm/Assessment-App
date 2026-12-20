import '../backend/testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import {
  PASSWORD_MAX_BYTES_ERROR,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_LENGTH_ERROR,
  validatePassword,
} from './passwordPolicy.ts';
import { hashPassword, PasswordPolicyError } from '../backend/services/passwordService.ts';
import { generateSecureTemporaryPassword } from '../backend/routes/support.ts';

test('AUTH-03 rejects passwords shorter than 8 characters with exact message', () => {
  for (const password of ['', 'abc', '1234567', 'abcdefg', '       ', '😀'.repeat(7), null, undefined, 12345678]) {
    const result = validatePassword(password);
    assert.equal(result.valid, false, `Expected invalid for ${String(password)}`);
    assert.equal(result.error, PASSWORD_MIN_LENGTH_ERROR);
  }
});

test('AUTH-03 accepts 8-character passwords without mandatory character-class rules or trimming', () => {
  for (const password of ['abcdefgh', '12345678', 'ABCDEFGH', '!!!!!!!!', 'abc12345', '        ', '  abcd  ']) {
    assert.deepEqual(validatePassword(password), { valid: true }, `Expected valid for "${password}"`);
  }
});

test('AUTH-03 enforces bcrypt 72 UTF-8 byte limit explicitly without silent truncation', () => {
  assert.deepEqual(validatePassword('a'.repeat(72)), { valid: true });
  assert.deepEqual(validatePassword('a'.repeat(73)), { valid: false, error: PASSWORD_MAX_BYTES_ERROR });
  assert.deepEqual(validatePassword('é'.repeat(37)), { valid: false, error: PASSWORD_MAX_BYTES_ERROR });
  assert.deepEqual(validatePassword('😀'.repeat(19)), { valid: false, error: PASSWORD_MAX_BYTES_ERROR });
});

test('hashPassword preserves exact password values and rejects invalid inputs', async () => {
  await assert.rejects(hashPassword('abcdefg'), PasswordPolicyError);
  await assert.rejects(hashPassword('a'.repeat(73)), PasswordPolicyError);

  const exactPassword = '  abcd  ';
  const hash = await hashPassword(exactPassword);
  assert.equal(await bcrypt.compare(exactPassword, hash), true);
  assert.equal(await bcrypt.compare('abcd', hash), false);
});

test('generateSecureTemporaryPassword produces unique cryptographically generated AUTH-03 compliant passwords', () => {
  assert.throws(() => generateSecureTemporaryPassword(7), RangeError);
  assert.throws(() => generateSecureTemporaryPassword(73), RangeError);
  assert.throws(() => generateSecureTemporaryPassword(8.5), RangeError);

  const generated = new Set<string>();
  for (let i = 0; i < 50; i += 1) {
    const tempPassword = generateSecureTemporaryPassword();
    assert.equal(tempPassword.length, PASSWORD_MIN_LENGTH);
    assert.deepEqual(validatePassword(tempPassword), { valid: true });
    generated.add(tempPassword);
  }
  assert.equal(generated.size, 50);
});
