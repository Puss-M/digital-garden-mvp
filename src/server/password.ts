/**
 * Password hashing with scrypt from node:crypto.
 *
 * Why scrypt and not bcrypt/argon2: scrypt ships in Node's standard library, so
 * there is no native addon to rebuild on deploy (the single most common cause of
 * a failed production build), and it is memory-hard — memory-hardness is what
 * makes GPU/ASIC cracking expensive, which is the only thing standing between a
 * leaked `users` table and a credential-stuffing campaign.
 *
 * Parameter choice, with the arithmetic stated so it can be defended:
 *   N = 2^15 = 32768, r = 8, p = 1, keyLen = 64
 *   memory  = 128 * N * r = 33.5 MiB per hash
 *   The Node default maxmem (32 MiB) is *just* below that, so maxmem must be
 *   raised explicitly or scrypt throws ERR_CRYPTO_INVALID_SCRYPT_PARAMS.
 *   A 33.5 MiB working set is a deliberate cost: ~50-100 ms on a server core,
 *   and 33.5 MiB per parallel guess for an attacker.
 *
 * Stored format: `scrypt$N$r$p$salt$hash`, salt and hash base64. The parameters
 * travel with the hash so they can be raised later without a migration — old
 * hashes keep verifying under their own parameters.
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
const MAXMEM = 64 * 1024 * 1024;

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * Verification bounds. A `stored` hash is attacker-influenceable data once a
 * database is compromised, and scrypt's memory cost is quadratic in N — a row
 * claiming N = 2^30 would allocate ~1 TiB and kill the process. Refuse anything
 * outside the range we would ever generate.
 */
const PARAM_BOUNDS = { maxN: 2 ** 20, maxR: 32, maxP: 16 };

export class PasswordPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordPolicyError';
  }
}

function assertPolicy(password: string): void {
  if (typeof password !== 'string') {
    throw new PasswordPolicyError('Password must be a string.');
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new PasswordPolicyError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new PasswordPolicyError(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
}

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, KEY_LEN, { N: n, r, p, maxmem: MAXMEM }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  assertPolicy(password);
  const salt = randomBytes(SALT_LEN);
  const derived = await scrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/**
 * Constant-time verification.
 *
 * Returns false rather than throwing on a malformed hash: a caller that is
 * deciding "did login succeed" must not have to distinguish "wrong password"
 * from "corrupt row" — and the difference must never reach the client, which
 * would reveal which accounts have damaged records.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseStored(stored);
  if (!parsed) return false;
  // A password outside policy can never match a hash this system produced.
  if (typeof password !== 'string' || password.length > PASSWORD_MAX_LENGTH) return false;

  let derived: Buffer;
  try {
    derived = await scrypt(password, parsed.salt, parsed.n, parsed.r, parsed.p);
  } catch {
    return false;
  }
  if (derived.length !== parsed.hash.length) return false;
  return timingSafeEqual(derived, parsed.hash);
}

interface ParsedHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function parseStored(stored: string): ParsedHash | null {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return null;
  // N must be a power of two and within bounds; r/p within bounds.
  if (n < 2 || (n & (n - 1)) !== 0 || n > PARAM_BOUNDS.maxN) return null;
  if (r < 1 || r > PARAM_BOUNDS.maxR || p < 1 || p > PARAM_BOUNDS.maxP) return null;

  try {
    const salt = Buffer.from(parts[4], 'base64');
    const hash = Buffer.from(parts[5], 'base64');
    if (salt.length < 8 || hash.length < 32) return null;
    return { n, r, p, salt, hash };
  } catch {
    return null;
  }
}
