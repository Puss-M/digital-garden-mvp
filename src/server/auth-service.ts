/**
 * Authentication service: register, login, logout, current user.
 *
 * This module owns the identity rules so routes stay thin and the same logic is
 * reachable from a future CLI or test without an HTTP request. Two behaviours
 * here are security decisions, not conveniences:
 *
 *  - Email is normalised (trim + lowercase) before storage and lookup, matching
 *    the `users_email_lower_key` index. Without it "A@x.com" and "a@x.com"
 *    register as two accounts and users cannot log in from a mobile keyboard.
 *  - A failed login for an unknown email still runs a full scrypt verification
 *    against a dummy hash. Otherwise "unknown email" returns in 1 ms and "wrong
 *    password" in 80 ms, and the timing difference enumerates accounts.
 */
import { randomBytes } from 'node:crypto';
import type { SqlClient } from '../domain/ports';
import type { User } from '../domain/types';
import { conflict, unauthorized } from '../lib/errors';
import { hashPassword, verifyPassword } from './password';
import { createSession, destroySession, hashToken, type CreatedSession } from './session';
import { readCookie } from './session';
import { SESSION_COOKIE, resolveSession } from './session';

export interface AuthResult {
  user: User;
  session: CreatedSession;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
}

export interface AuthServiceDeps {
  db: SqlClient;
  sessionTtlHours: number;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  created_at: string | Date;
  password_hash: string;
}

function toUser(row: Pick<UserRow, 'id' | 'email' | 'display_name' | 'created_at'>): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * A real scrypt hash of a random secret, computed once per process and never
 * matched. Used only to equalise login timing for unknown emails.
 */
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(24).toString('base64url'));
  return dummyHashPromise;
}

export function createAuthService(deps: AuthServiceDeps) {
  const { db } = deps;

  async function findUserByEmail(email: string): Promise<UserRow | null> {
    const result = await db.query<UserRow>(
      'select id, email, display_name, created_at, password_hash from users where lower(email) = $1',
      [email],
    );
    return result.rows[0] ?? null;
  }

  return {
    async register(input: RegisterInput): Promise<AuthResult> {
      const email = normalizeEmail(input.email);
      const displayName = input.displayName.trim();

      if (await findUserByEmail(email)) {
        // Same message whether the email exists or the insert later races: the
        // client gets "conflict", never "this address is already registered".
        throw conflict('An account with this email already exists.');
      }

      const passwordHash = await hashPassword(input.password);
      let row: UserRow;
      try {
        const inserted = await db.query<UserRow>(
          `insert into users (email, display_name, password_hash)
           values ($1, $2, $3)
           returning id, email, display_name, created_at, password_hash`,
          [email, displayName, passwordHash],
        );
        row = inserted.rows[0];
      } catch (err) {
        // 23505 = unique_violation on users_email_lower_key: two concurrent
        // registrations slipped past the pre-check. Report the same conflict.
        if (isUniqueViolation(err)) throw conflict('An account with this email already exists.');
        throw err;
      }

      const session = await createSession(db, row.id, deps.sessionTtlHours);
      return { user: toUser(row), session };
    },

    async login(emailInput: string, password: string): Promise<AuthResult> {
      const email = normalizeEmail(emailInput);
      const row = await findUserByEmail(email);

      if (!row) {
        await verifyPassword(password, await dummyHash());
        throw unauthorized('Invalid email or password.');
      }

      const valid = await verifyPassword(password, row.password_hash);
      if (!valid) throw unauthorized('Invalid email or password.');

      const session = await createSession(db, row.id, deps.sessionTtlHours);
      return { user: toUser(row), session };
    },

    async logout(token: string | undefined): Promise<void> {
      await destroySession(db, token);
    },

    async currentUser(req: Request): Promise<User | null> {
      const token = readCookie(req.headers.get('cookie'), SESSION_COOKIE);
      return resolveSession(db, token);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}

/** Re-exported so tests can assert the stored column is never the raw token. */
export { hashToken };
