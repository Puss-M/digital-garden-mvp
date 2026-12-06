/**
 * Notes collection: list (public, optionally widened to the viewer's private
 * notes) and create (authenticated, rate limited).
 *
 * The GET is anonymous-friendly on purpose — a digital garden is meant to be
 * read. `includePrivate` only takes effect when a session is present; the
 * repository further scopes private rows to `viewerId`, so the flag cannot be
 * used to read someone else's private note.
 */
import { getContainer } from '@/src/server/container';
import { assertCsrf } from '@/src/server/csrf';
import { rateLimited } from '@/src/lib/errors';
import { json, optionalUser, readJson, readQuery, requireUser, withApi } from '@/src/server/http';
import { createNoteSchema, listNotesQuerySchema } from '@/src/server/schemas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withApi('notes.list', async (req) => {
  const container = await getContainer();
  const viewer = await optionalUser(req, container.db);
  const query = readQuery(req, listNotesQuerySchema);

  const page = await container.notes.list(
    {
      limit: query.limit,
      cursor: query.cursor,
      q: query.q,
      tag: query.tag,
      includePrivate: query.includePrivate,
    },
    viewer,
  );

  // Anonymous listing is safe to cache briefly; an authenticated listing is not,
  // because the body may contain private notes keyed to this viewer.
  const cacheControl = viewer ? 'no-store' : 'public, max-age=30, stale-while-revalidate=60';
  return json(page, { headers: { 'cache-control': cacheControl } });
});

export const POST = withApi('notes.create', async (req) => {
  assertCsrf(req);
  const container = await getContainer();
  const user = await requireUser(req, container.db);

  // Per-user budget: 10 burst, 10/min sustained. Keyed by user id (not IP) so a
  // shared office NAT does not make colleagues throttle each other.
  const limit = await container.limiters.write.take(`notes.create:${user.id}`);
  if (!limit.allowed) throw rateLimited(limit.retryAfterMs);

  const body = await readJson(req, createNoteSchema);
  const result = await container.notes.create(body, user);

  return json(result, { status: 201, headers: { 'cache-control': 'no-store' } });
});
