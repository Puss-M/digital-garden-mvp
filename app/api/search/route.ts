/**
 * Search: public notes for everyone, plus the viewer's private notes when a
 * session is present.
 *
 * Auth is optional here because the garden is public; the session only widens
 * the visible set. The retriever enforces the private-note scoping via
 * `viewerId` — we pass it, we never widen the query ourselves.
 */
import { getContainer } from '@/src/server/container';
import { json, optionalUser, readQuery, withApi } from '@/src/server/http';
import { searchQuerySchema } from '@/src/server/schemas';
import { rateLimited } from '@/src/lib/errors';
import { clientKey } from '@/src/server/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withApi('search', async (req) => {
  const container = await getContainer();

  // Search is the most expensive read (embedding + two index scans), so it gets
  // its own read budget keyed by IP for anonymous callers.
  const limit = await container.limiters.read.take(`search:${clientKey(req)}`, 2);
  if (!limit.allowed) throw rateLimited(limit.retryAfterMs);

  const viewer = await optionalUser(req, container.db);
  const params = readQuery(req, searchQuerySchema);

  const hits = await container.notes.search({
    query: params.q,
    limit: params.limit,
    mode: params.mode,
    diversify: params.diversify,
    viewerId: viewer?.id,
  });

  return json({ hits }, { headers: { 'cache-control': 'no-store' } });
});
