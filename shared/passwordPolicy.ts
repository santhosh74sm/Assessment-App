export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt processes at most 72 UTF-8 bytes; longer inputs must be rejected rather than truncated. */
export const PASSWORD_MAX_BYTES = 72;

export const PASSWORD_MIN_LENGTH_ERROR = 'Password must be at least 8 characters long.';
export const PASSWORD_MAX_BYTES_ERROR = 'Password must not exceed 72 bytes in UTF-8 encoding.';

const utf8Encoder = new TextEncoder();

export function getPasswordCharacterLength(password: string): number {
  return Array.from(password).length;
}

export function getPasswordByteLength(password: string): number {
  return utf8Encoder.encode(password).byteLength;
}

export function exceedsPasswordByteLimit(password: string): boolean {
  return getPasswordByteLength(password) > PASSWORD_MAX_BYTES;
}

export interface PasswordValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Common password policy (AUTH-03).
 * Exact password values are preserved (never trimmed, truncated, or modified).
 * Requires at least 8 characters with no mandatory character-class complexity rules,
 * and rejects values exceeding bcrypt's 72 UTF-8 byte limit.
 */
export function validatePassword(password: unknown): PasswordValidationResult {
  if (typeof password !== 'string') {
    return { valid: false, error: PASSWORD_MIN_LENGTH_ERROR };
  }
  if (getPasswordCharacterLength(password) < PASSWORD_MIN_LENGTH) {
    return { valid: false, error: PASSWORD_MIN_LENGTH_ERROR };
  }
  if (exceedsPasswordByteLimit(password)) {
    return { valid: false, error: PASSWORD_MAX_BYTES_ERROR };
  }
  return { valid: true };
}
