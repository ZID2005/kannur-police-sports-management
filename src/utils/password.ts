import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';

/**
 * Precomputed dummy bcrypt hash (cost 10) used during failed-username lookups
 * to reduce timing-based account enumeration signals.
 */
const DUMMY_PASSWORD_HASH =
  '$2a$10$CwTycUXWue0Thq9StjUM0uJ8uP2z6jL9u6o1dP9cW3Y4Y6hH2vC6K';

/**
 * Enforces the strong password policy:
 * - Minimum 8 characters (max 128)
 * - At least 1 uppercase letter (A-Z)
 * - At least 1 lowercase letter (a-z)
 * - At least 1 numeric digit (0-9)
 */
export const STRONG_PASSWORD_POLICY_MESSAGE =
  'Password must be at least 8 characters and include at least 1 uppercase letter, 1 lowercase letter, and 1 number.';

export function isStrongPassword(password: string): boolean {
  return (
    password.length >= 8 &&
    password.length <= 128 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

/**
 * Hashes a plaintext password using salted bcrypt with cost factor >= 10 (default 12).
 */
export async function hashPassword(plainTextPassword: string): Promise<string> {
  const costRounds = Math.max(10, env.BCRYPT_SALT_ROUNDS);
  const salt = await bcrypt.genSalt(costRounds);
  return bcrypt.hash(plainTextPassword, salt);
}

/**
 * Constant-time comparison of plaintext password against a stored bcrypt hash.
 */
export async function verifyPassword(
  plainTextPassword: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(plainTextPassword, passwordHash);
}

/**
 * Performs a dummy bcrypt compare when a user account is not found during login
 * so response latency remains consistent across valid and unknown accounts.
 */
export async function verifyAgainstDummyHash(plainTextPassword: string): Promise<void> {
  await bcrypt.compare(plainTextPassword, DUMMY_PASSWORD_HASH);
}

/**
 * Generates a cryptographically random one-time temporary password in `KCP-XXXX-XXXX` format
 * guaranteed to satisfy the strong password policy (uppercase, lowercase, and digit) using
 * unambiguous characters (excluding 0/O/1/l/I) for safe verbal/desk handover.
 */
export function generateTemporaryPassword(): string {
  const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const LOWER = 'abcdefghijkmnopqrstuvwxyz';
  const DIGITS = '23456789';
  const ALL = UPPER + LOWER + DIGITS;

  const pick = (alphabet: string) => alphabet[crypto.randomInt(0, alphabet.length)];

  // Guarantee at least 1 uppercase, 1 lowercase, and 1 digit inside the 8 random chars
  const chars = [
    pick(UPPER),
    pick(LOWER),
    pick(DIGITS),
    pick(ALL),
    pick(ALL),
    pick(ALL),
    pick(ALL),
    pick(ALL),
  ];

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return `KCP-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}
