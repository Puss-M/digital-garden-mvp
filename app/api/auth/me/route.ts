/**
 * Current user, or 401.
 *
 * 401 rather than `null` for an absent session: this endpoint is the client's
 * auth probe, and "not logged in" is a state the client must be able to tell
 * apart from "the request failed". Returning 200 with null would force every
 * caller to inspect the body for a semantic status that belongs in the status
 * line.
 */
import { getContainer } from '@/src/server/container';
import { json, requireUser, withApi } from '@/src/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withApi('auth.me', async (req) => {
  const container = await getContainer();
  const user = await requireUser(req, container.db);
  return json({ user }, { headers: { 'cache-control': 'no-store' } });
});
