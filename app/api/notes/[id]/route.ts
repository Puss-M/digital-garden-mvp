/**
 * Single note: read (visibility enforced) and delete (author only).
 *
 * `params` is a Next promise in v16; awaiting it is required, and doing it
 * inside the handler keeps the id untrusted until the schema validates it.
 */
import { getContainer } from '@/src/server/container';
import { assertCsrf } from '@/src/server/csrf';
import { badRequest } from '@/src/lib/errors';
import { json, optionalUser, requireUser, withApi } from '@/src/server/http';
import { noteIdSchema } from '@/src/server/schemas';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function readId(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  const raw = (await ctx.params).id;
  const parsed = noteIdSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('Note id must be a UUID.');
  return parsed.data;
}

export const GET = withApi<RouteParams>('notes.get', async (req, ctx) => {
  const container = await getContainer();
  const viewer = await optionalUser(req, container.db);
  const id = await readId(ctx);

  const note = await container.notes.getForViewer(id, viewer);
  const cacheControl =
    note.visibility === 'public' && !viewer
      ? 'public, max-age=60, stale-while-revalidate=120'
      : 'no-store';
  return json({ note }, { headers: { 'cache-control': cacheControl } });
});

export const DELETE = withApi<RouteParams>('notes.delete', async (req, ctx) => {
  assertCsrf(req);
  const container = await getContainer();
  const user = await requireUser(req, container.db);
  const id = await readId(ctx);

  // Authorisation is checked in the service (it must load the row to know the
  // author), which answers 403 for a non-author and 404 for a missing id.
  await container.notes.remove(id, user);
  return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
});
