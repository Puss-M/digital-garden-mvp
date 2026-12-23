/**
 * Log out: destroy the server-side session and clear both cookies.
 *
 * Idempotent by design — a client with an already-expired session still gets a
 * 204 and cleared cookies, so a stale tab can always reach a logged-out state.
 * CSRF is still enforced: an attacker forcing a logout is a nuisance, and the
 * check costs nothing.
 */
import { getContainer } from '@/src/server/container';
import { assertCsrf, clearCsrfCookie } from '@/src/server/csrf';
import { json, withApi } from '@/src/server/http';
import { SESSION_COOKIE, clearSessionCookie, readCookie } from '@/src/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withApi('auth.logout', async (req) => {
  assertCsrf(req);
  const container = await getContainer();

  const token = readCookie(req.headers.get('cookie'), SESSION_COOKIE);
  await container.auth.logout(token);

  const headers = new Headers({ 'cache-control': 'no-store' });
  headers.append('set-cookie', clearSessionCookie());
  headers.append('set-cookie', clearCsrfCookie());

  return json({ ok: true }, { headers });
});
