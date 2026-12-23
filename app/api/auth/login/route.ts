/**
 * Log in and open a session.
 *
 * Failures are a flat 401 with one message for both unknown email and wrong
 * password; the distinction is an account-enumeration oracle. The rate limit is
 * keyed by IP and is the only defence against stuffing a leaked password list.
 */
import { getContainer } from '@/src/server/container';
import { assertCsrf, issueCsrfToken, serializeCsrfCookie } from '@/src/server/csrf';
import { rateLimited } from '@/src/lib/errors';
import { json, readJson, withApi } from '@/src/server/http';
import { loginSchema } from '@/src/server/schemas';
import { serializeSessionCookie } from '@/src/server/session';
import { clientKey } from '@/src/server/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withApi('auth.login', async (req) => {
  assertCsrf(req);
  const container = await getContainer();

  const limit = await container.limiters.auth.take(`login:${clientKey(req)}`);
  if (!limit.allowed) throw rateLimited(limit.retryAfterMs);

  const body = await readJson(req, loginSchema);
  const { user, session } = await container.auth.login(body.email, body.password);

  const maxAgeSec = container.env.SESSION_TTL_HOURS * 3600;
  const csrfToken = issueCsrfToken();
  const headers = new Headers({ 'cache-control': 'no-store' });
  headers.append('set-cookie', serializeSessionCookie(session.token, maxAgeSec));
  headers.append('set-cookie', serializeCsrfCookie(csrfToken, maxAgeSec));

  return json({ user, csrfToken }, { headers });
});
