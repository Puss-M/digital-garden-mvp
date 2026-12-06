/**
 * Cookie sessions backed by the `sessions` table.
 *
 * Design: the client holds an opaque random token; the database stores only its
 * SHA-256. A dump of the sessions table therefore yields no usable cookies — the
 * token cannot be re-derived from the hash. SHA-256 (unkeyed, fast) is the right
 * choice *because* the input is 256 bits of CSPRNG entropy: there is nothing to
 * brute-force, and a slow hash here would only tax every request for no gain.
 *
 * The cookie is HttpOnly (JS cannot read it, so XSS cannot exfiltrate it),
 * SameSite=Lax (not sent on cross-site POSTs) and Secure in production. Lax is
 * necessary but not sufficient for CSRF — see `csrf.ts`.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { SqlClient } from '../domain/ports';
import type { User } from '../domain/types';

export const SESSION_COOKIE = 'dg_session';

/** Raw token lifetime is bounded by config; the DB enforces it on every lookup. */
const TOKEN_BYTES = 32;
/** last_seen_at is a liveness signal, not an audit log; update it sparingly. */
const LAST_SEEN_THROTTLE_MS = 60_000;

export interface CreatedSession {
  token: string;
  expiresAt: Date;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  created_at: string | Date;
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export async function createSession(
  db: SqlClient,
  userId: string,
  ttlHours: number,
): Promise<CreatedSession> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
  await db.query('insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)', [
    userId,
    hashToken(token),
    expiresAt,
  ]);
  return { token, expiresAt };
}

/**
 * Resolve a raw cookie value to a User, or null.
 *
 * One round trip: join the session to the user and filter expiry in SQL, so an
 * expired token never loads user data into the process. last_seen_at is bumped
 * append-style only when stale, in a statement that cannot fail the request.
 */
export async function resolveSession(db: SqlClient, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);

  const result = await db.query<UserRow & { last_seen_at: string | Date }>(
    `select u.id, u.email, u.display_name, u.created_at, s.last_seen_at
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [tokenHash],
  );
  const row = result.rows[0];
  if (!row) return null;

  const lastSeenMs = new Date(row.last_seen_at).getTime();
  if (Date.now() - lastSeenMs > LAST_SEEN_THROTTLE_MS) {
    try {
      await db.query('update sessions set last_seen_at = now() where token_hash = $1', [tokenHash]);
    } catch {
      // Liveness bookkeeping must never break authentication.
    }
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function destroySession(db: SqlClient, token: string | undefined): Promise<void> {
  if (!token) return;
  await db.query('delete from sessions where token_hash = $1', [hashToken(token)]);
}

/** Housekeeping: called by a scheduled job or opportunistically on health. */
export async function pruneExpired(db: SqlClient): Promise<number> {
  const result = await db.query('delete from sessions where expires_at <= now()');
  return result.rowCount;
}

// ---------------------------------------------------------------------------
// Cookie helpers (pure string building; no framework dependency)
// ---------------------------------------------------------------------------

function isProduction(): boolean {
  return typeof process !== 'undefined' && process.env.NODE_ENV === 'production';
}

export function serializeSessionCookie(token: string, maxAgeSec: number): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  // Secure is conditional: over plain http on localhost a Secure cookie is
  // dropped by the browser, which would make local login silently fail.
  if (isProduction()) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(): string {
  const parts = [`${SESSION_COOKIE}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (isProduction()) parts.push('Secure');
  return parts.join('; ');
}

/** Parse a Cookie header without a dependency; tolerant of a malformed pair. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    if (pair.slice(0, eq).trim() === name) {
      return decodeURIComponent(pair.slice(eq + 1).trim());
    }
  }
  return undefined;
}
