/**
 * Password hashing behaviour.
 *
 * These assertions are about the properties the auth system depends on:
 * round-trip success, rejection of wrong input, and — the one that is easy to
 * get wrong — that a corrupt stored hash fails closed instead of throwing into
 * a 500 that tells an attacker the row is damaged.
 */
import { describe, expect, it } from 'vitest';
import {
  PASSWORD_MAX_LENGTH,
  PasswordPolicyError,
  hashPassword,
  verifyPassword,
} from '../../src/server/password';

const VALID = 'correct horse battery staple';

describe('hashPassword / verifyPassword', () => {
  it('round-trips a valid password', async () => {
    const stored = await hashPassword(VALID);
    await expect(verifyPassword(VALID, stored)).resolves.toBe(true);
  });

  it('produces the documented scrypt$N$r$p$salt$hash format with base64 parts', async () => {
    const stored = await hashPassword(VALID);
    const parts = stored.split('$');
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe('scrypt');
    expect(Number(parts[1])).toBe(2 ** 15);
    expect(Number(parts[2])).toBe(8);
    expect(Number(parts[3])).toBe(1);
    // base64 of a 16-byte salt and 64-byte key, not hex.
    expect(Buffer.from(parts[4], 'base64').length).toBe(16);
    expect(Buffer.from(parts[5], 'base64').length).toBe(64);
  });

  it('salts: the same password hashes differently every time', async () => {
    const a = await hashPassword(VALID);
    const b = await hashPassword(VALID);
    expect(a).not.toBe(b);
    await expect(verifyPassword(VALID, a)).resolves.toBe(true);
    await expect(verifyPassword(VALID, b)).resolves.toBe(true);
  });

  it('rejects the wrong password without throwing', async () => {
    const stored = await hashPassword(VALID);
    await expect(verifyPassword('not the password', stored)).resolves.toBe(false);
  });

  it('rejects a one-character mutation (no prefix/truncation acceptance)', async () => {
    const stored = await hashPassword(VALID);
    await expect(verifyPassword(VALID.slice(0, -1) + 'X', stored)).resolves.toBe(false);
    await expect(verifyPassword(VALID + ' ', stored)).resolves.toBe(false);
  });

  it.each([
    ['empty', ''],
    ['no prefix', '1234$32768$8$1$AAAA$BBBB'],
    ['wrong algorithm', 'bcrypt$32768$8$1$AAAA$BBBB'],
    ['too few parts', 'scrypt$32768$8$1$AAAA'],
    ['non-numeric N', 'scrypt$N$8$1$AAAA$BBBB'],
    ['N not a power of two', 'scrypt$30000$8$1$AAAA$BBBB'],
    ['N out of bounds', 'scrypt$1073741824$8$1$AAAA$BBBB'],
    ['r out of bounds', 'scrypt$32768$999999$1$AAAA$BBBB'],
    ['salt too short', 'scrypt$32768$8$1$AA$' + 'A'.repeat(86)],
    ['garbage base64', 'scrypt$32768$8$1$@@@@$BBBB'],
  ])('fails closed on a malformed stored hash: %s', async (_label, stored) => {
    await expect(verifyPassword(VALID, stored)).resolves.toBe(false);
  });

  it('treats a non-string stored hash as a failed verification', async () => {
    // Simulates a caller that somehow received `null` from a bad row mapping.
    await expect(verifyPassword(VALID, null as unknown as string)).resolves.toBe(false);
  });

  it('rejects passwords outside policy at hash time', async () => {
    await expect(hashPassword('short')).rejects.toBeInstanceOf(PasswordPolicyError);
    await expect(hashPassword('a'.repeat(PASSWORD_MAX_LENGTH + 1))).rejects.toBeInstanceOf(
      PasswordPolicyError,
    );
  });

  it('tolerates an over-long candidate at verify time without hashing it', async () => {
    const stored = await hashPassword(VALID);
    await expect(verifyPassword('a'.repeat(PASSWORD_MAX_LENGTH + 1), stored)).resolves.toBe(false);
  });
});
