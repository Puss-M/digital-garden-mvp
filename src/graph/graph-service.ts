/**
 * Graph application service.
 *
 * The projection is expensive relative to a page load, so it is cached in
 * `graph_layouts` and only recomputed when the visible note set changes. The
 * cache key includes the viewer so that a private note never leaks into the
 * public graph through a shared cache entry — that is the security-relevant
 * part of this file, not the caching itself.
 */
import type { GraphPayload, LayoutInfo } from '@/src/domain/types';
import type { GraphRepository, NoteRepository } from '@/src/domain/ports';
import { projectGraph } from './layout';

export interface GraphServiceDeps {
  notes: NoteRepository;
  graph: GraphRepository;
  /** Bypass the cache (e.g. after a bulk import). */
  forceRefresh?: boolean;
}

export function viewerCacheKey(viewerId?: string): string {
  return viewerId ? `user:${viewerId}` : 'all';
}

export function createGraphService(deps: GraphServiceDeps) {
  return {
    async get(viewerId?: string): Promise<GraphPayload> {
      const key = viewerCacheKey(viewerId);
      const count = await deps.notes.countVisible(viewerId);

      if (!deps.forceRefresh) {
        const cached = await deps.graph.loadLayout(key);
        if (cached && cached.layout.count === count) return cached;
      }

      const notes = await deps.notes.listForGraph(viewerId);
      return buildAndCache(notes, key);
    },
  };

  async function buildAndCache(
    notes: Awaited<ReturnType<NoteRepository['listForGraph']>>,
    key: string,
  ): Promise<GraphPayload> {
    const result = projectGraph(notes);
    const layout: LayoutInfo = {
      count: result.points.length,
      nNeighbors: result.nNeighbors,
      minDist: result.minDist,
      seed: result.seed,
      generatedAt: new Date().toISOString(),
      degraded: result.usedFallback,
      truncated: result.truncated,
    };
    const payload: GraphPayload = { notes: result.points, edges: result.edges, layout };
    // Persisting is best-effort: a full cache is an optimisation, not a
    // correctness requirement, and failing the request over it would be wrong.
    await deps.graph.saveLayout(key, payload).catch(() => undefined);
    return payload;
  }
}
