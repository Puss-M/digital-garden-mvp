/**
 * Graph repository.
 *
 * Edges are computed in JS from `cosineSimilarity` over the projected notes
 * rather than in SQL: the graph is a bounded, in-memory artefact (a few hundred
 * nodes), and doing it here keeps the threshold/neighbour semantics identical
 * across dialects and testable without a database.
 *
 * Layouts are cached in `graph_layouts.payload` keyed by viewer scope so the
 * expensive projection runs once per viewer, not once per request.
 */
import type { GraphRepository, SqlClient, StoredNote } from '../domain/ports';
import type { GraphPayload } from '../domain/types';
import { cosineSimilarity } from '../domain/embedding';

interface Edge {
  sourceId: string;
  targetId: string;
  weight: number;
}

interface LayoutRow {
  payload: unknown;
}

/** Viewer key used by `graph_layouts`; 'all' is the public garden. */
export function layoutViewerKey(viewerId?: string): string {
  return viewerId ? `user:${viewerId}` : 'all';
}

function isGraphPayload(value: unknown): value is GraphPayload {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    Array.isArray(record.notes) &&
    Array.isArray(record.edges) &&
    typeof record.layout === 'object' &&
    record.layout !== null
  );
}

function buildEdges(
  notes: StoredNote[],
  opts: { threshold: number; maxNeighbors: number },
): Edge[] {
  const usable = notes.filter(
    (note): note is StoredNote & { embedding: Float32Array } => note.embedding !== null,
  );

  // Candidate pairs, each undirected pair emitted once with a stable order.
  const candidates: Edge[] = [];
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      const a = usable[i];
      const b = usable[j];
      const weight = cosineSimilarity(a.embedding, b.embedding);
      if (!(weight >= opts.threshold)) continue;
      const [sourceId, targetId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      candidates.push({ sourceId, targetId, weight });
    }
  }

  // Strongest edges win, deterministically. Greedy acceptance under a per-node
  // degree budget is what actually enforces `maxNeighbors`: capping each node's
  // own candidate list independently would still let a node accumulate edges
  // its neighbours selected on its behalf, exceeding the cap.
  candidates.sort(
    (x, y) =>
      y.weight - x.weight ||
      x.sourceId.localeCompare(y.sourceId) ||
      x.targetId.localeCompare(y.targetId),
  );

  const degree = new Map<string, number>();
  const result: Edge[] = [];
  for (const edge of candidates) {
    const sourceDegree = degree.get(edge.sourceId) ?? 0;
    const targetDegree = degree.get(edge.targetId) ?? 0;
    if (sourceDegree >= opts.maxNeighbors || targetDegree >= opts.maxNeighbors) continue;
    degree.set(edge.sourceId, sourceDegree + 1);
    degree.set(edge.targetId, targetDegree + 1);
    result.push(edge);
  }
  return result;
}

/**
 * Layout cache operations. The viewer key is supplied per call so one shared
 * instance can serve anonymous and signed-in requests without cross-writing
 * their cache rows.
 */
export function createGraphRepository(db: SqlClient): GraphRepository {
  async function edges(
    notes: StoredNote[],
    opts: { threshold: number; maxNeighbors: number },
  ): Promise<Edge[]> {
    return buildEdges(notes, opts);
  }

  async function saveLayout(viewerKey: string, payload: GraphPayload): Promise<void> {
    await db.query(
      `insert into graph_layouts (viewer_key, payload, note_count)
       values ($1, $2::jsonb, $3)
       on conflict (viewer_key) do update
          set payload = excluded.payload,
              note_count = excluded.note_count,
              created_at = now()`,
      [viewerKey, JSON.stringify(payload), payload.notes.length],
    );
  }

  async function loadLayout(viewerKey: string): Promise<GraphPayload | null> {
    const res = await db.query<LayoutRow>(
      `select payload from graph_layouts where viewer_key = $1`,
      [viewerKey],
    );
    const row = res.rows[0];
    if (!row) return null;
    return isGraphPayload(row.payload) ? row.payload : null;
  }

  return { edges, saveLayout, loadLayout };
}
