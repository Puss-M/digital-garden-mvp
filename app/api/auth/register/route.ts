/**
 * Register a new account and open a session in the same round trip.
 *
 * Order is auth(none) → csrf → rate limit → validate → service → response. The
 * rate limit key is the client IP rather than the email, because register is
 * the endpoint an attacker hammers with *many different* emails.
 */
import { getContainer } from '@/src/server/container';
import { assertCsrf, issueCsrfToken, serializeCsrfCookie } from '@/src/server/csrf';
import { rateLimited } from '@/src/lib/errors';
import { json, readJson, withApi } from '@/src/server/http';
import { registerSchema } from '@/src/server/schemas';
import { serializeSessionCookie } from '@/src/server/session';
import { clientKey } from '@/src/server/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withApi('auth.register', async (req) => {
  assertCsrf(req);
  const container = await getContainer();

  const limit = await container.limiters.auth.take(`register:${clientKey(req)}`);
  if (!limit.allowed) throw rateLimited(limit.retryAfterMs);

  const body = await readJson(req, registerSchema);
  const { user, session } = await container.auth.register(body);

  const maxAgeSec = container.env.SESSION_TTL_HOURS * 3600;
  const csrfToken = issueCsrfToken();
  const headers = new Headers({ 'cache-control': 'no-store' });
  headers.append('set-cookie', serializeSessionCookie(session.token, maxAgeSec));
  // The CSRF cookie is minted with the session so a fresh client has a token
  // to echo; it is not derived from the session token (different lifecycle).
  headers.append('set-cookie', serializeCsrfCookie(csrfToken, maxAgeSec));

  return json({ user, csrfToken }, { status: 201, headers });
});
