import bcrypt from 'bcryptjs';
import { PASSWORD_MIN_LENGTH_ERROR, validatePassword } from '../../shared/passwordPolicy.ts';

export const BCRYPT_SALT_ROUNDS = 10;

export class PasswordPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordPolicyError';
  }
}

/**
 * Validate a newly assigned password against AUTH-03 and hash the exact value
 * asynchronously using the existing bcrypt cost factor.
 */
export async function hashPassword(password: string): Promise<string> {
  const validation = validatePassword(password);
  if (!validation.valid) {
    throw new PasswordPolicyError(validation.error || PASSWORD_MIN_LENGTH_ERROR);
  }
  const salt = await bcrypt.genSalt(BCRYPT_SALT_ROUNDS);
  return bcrypt.hash(password, salt);
}
