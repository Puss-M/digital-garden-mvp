/**
 * Graph page payload: projected notes, edges and layout metadata.
 *
 * The projection and its cache live in `createGraphService`; this route only
 * decides visibility scope and cache policy. Crucially the viewer id is passed
 * through so the service keys the cached layout per viewer — a shared cache
 * entry would otherwise leak one user's private notes into another's graph.
 */
import { getContainer } from '@/src/server/container';
import { json, optionalUser, withApi } from '@/src/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withApi('graph', async (req) => {
  const container = await getContainer();
  const viewer = await optionalUser(req, container.db);

  const payload = await container.graph.get(viewer?.id);

  // Anonymous graph is identical for every visitor, so it is cacheable. A
  // viewer-scoped graph is personal data and must never be cached by a shared
  // proxy.
  const cacheControl = viewer
    ? 'private, no-store'
    : 'public, max-age=60, stale-while-revalidate=300';

  return json(payload, { headers: { 'cache-control': cacheControl } });
});
