/**
 * CSRF bootstrap endpoint.
 *
 * Why this exists: `POST /api/auth/login` and `/register` call `assertCsrf`,
 * which requires a `dg_csrf` cookie *and* a matching header. But the cookie was
 * only minted on a *successful* login response, so a first-time visitor had no
 * cookie, the header could not match, and every login attempt was a 403 with no
 * way out — a self-locking door. The UI could never obtain a token.
 *
 * A GET that mints an anonymous token fixes the order of operations: the client
 * fetches this once before its first mutating request. The token is not tied to
 * a session (that is the whole point of double-submit), so an anonymous token
 * is fine; it is rotated to a fresh one on successful login.
 */
import { NextResponse } from 'next/server';
import { issueCsrfToken, serializeCsrfCookie } from '@/src/server/csrf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One hour is long enough for a visitor to fill in a form and short enough that
// a stale token is not reused for a whole session.
const BOOTSTRAP_MAX_AGE_SEC = 60 * 60;

export async function GET(): Promise<Response> {
  const token = issueCsrfToken();
  const response = NextResponse.json({ csrfToken: token });
  response.headers.append('set-cookie', serializeCsrfCookie(token, BOOTSTRAP_MAX_AGE_SEC));
  response.headers.set('cache-control', 'no-store');
  return response;
}
