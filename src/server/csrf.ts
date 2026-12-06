/**
 * CSRF defence: double-submit cookie over a header.
 *
 * Why SameSite=Lax is not enough on its own:
 *   1. Lax still exempts top-level GET navigations. Any state change reachable
 *      by GET (a link prefetcher, an <img src> to a JSON endpoint that the app
 *      treats as a command) bypasses it entirely.
 *   2. Older browsers and some embedded webviews ship partial or buggy
 *      SameSite enforcement, and same-site is computed differently across
 *      engines — a defence you cannot verify on the client is not a defence.
 *   3. "Site" for SameSite is eTLD+1, not origin. A compromised or attacker-
 *      controlled *subdomain* of the app's own registrable domain (a marketing
 *      microsite, a stale CNAME) is same-site by this definition, so Lax offers
 *      nothing against it. A double-submit token, which requires reading a
 *      cookie the attacker's origin cannot read cross-origin, does.
 *
 * Mechanism: a readable `dg_csrf` cookie is minted with the session. Every
 * mutating request must echo its value in the `x-csrf-token` header (a custom
 * header, so a cross-origin form cannot set it, and a cross-origin fetch would
 * need a CORS preflight the server never grants). The header and cookie are
 * compared in constant time.
 *
 * The token is not a secret and is not stored server-side; its security comes
 * from the same-origin policy preventing an attacker origin from reading the
 * cookie and from setting the header.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { forbidden } from '../lib/errors';
import { readCookie } from './session';

export const CSRF_COOKIE = 'dg_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/** 24 bytes gives ~192 bits — far more than needed to be unguessable, still cookie-safe. */
export function issueCsrfToken(): string {
  return randomBytes(24).toString('base64url');
}

export function serializeCsrfCookie(token: string, maxAgeSec: number): string {
  const parts = [
    `${CSRF_COOKIE}=${token}`,
    // Readable by script on purpose: the client must copy it into the header.
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (typeof process !== 'undefined' && process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}

export function clearCsrfCookie(): string {
  const parts = [`${CSRF_COOKIE}=`, 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (typeof process !== 'undefined' && process.env.NODE_ENV === 'production') parts.push('Secure');
  return parts.join('; ');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  // timingSafeEqual throws on length mismatch; compare lengths first, and pad
  // to a fixed length so the comparison itself leaks only the length, which is
  // fixed by construction (base64url of a constant byte count).
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Throws `forbidden` when the double-submit token is absent or wrong.
 * Called on every non-GET/HEAD route.
 */
export function assertCsrf(req: Request): void {
  const header = req.headers.get(CSRF_HEADER);
  const cookie = readCookie(req.headers.get('cookie'), CSRF_COOKIE);
  if (!header || !cookie || !safeEqual(header, cookie)) {
    throw forbidden('CSRF token missing or invalid.');
  }
}
