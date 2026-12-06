/**
 * Payload → graphology graph.
 *
 * Deliberately synchronous and O(n + e): every edge is looked up and inserted
 * once, with a `Set` guarding duplicate/self edges. Nothing here is quadratic, and
 * nothing here computes layout — coordinates arrive from the API, already
 * projected, because the browser is the wrong place to run UMAP.
 */
import Graph from 'graphology';
import type { GraphPayload, ProjectedNote } from '@/src/domain/types';
import { clusterColor, type GraphPalette } from './palette';

export interface NodeAttributes {
  label: string;
  x: number;
  y: number;
  size: number;
  color: string;
  cluster: number;
  noteId: string;
}

export interface EdgeAttributes {
  weight: number;
  size: number;
  color: string;
}

export type GardenGraph = Graph<NodeAttributes, EdgeAttributes>;

export interface BuildResult {
  graph: GardenGraph;
  /** Notes the payload described but could not place (bad coordinates). */
  skipped: number;
  /** Edges whose endpoints were missing from the payload. */
  danglingEdges: number;
}

function labelFor(note: ProjectedNote): string {
  const title = note.title?.trim();
  if (title) return title.length > 40 ? `${title.slice(0, 40)}…` : title;
  const body = note.body.replace(/\s+/g, ' ').trim();
  return body.length > 40 ? `${body.slice(0, 40)}…` : body || '未命名';
}

/**
 * Size reflects how connected a note is. Degrees are computed once after edges
 * are added, so nodes with many semantic neighbours read as the hub of their
 * cluster without any per-frame work.
 */
export function buildGraph(payload: GraphPayload, palette: GraphPalette): BuildResult {
  const graph: GardenGraph = new Graph({ multi: false, type: 'undirected' });

  let skipped = 0;
  for (const note of payload.notes) {
    if (!Number.isFinite(note.x) || !Number.isFinite(note.y)) {
      skipped += 1;
      continue;
    }
    if (graph.hasNode(note.id)) continue;
    graph.addNode(note.id, {
      label: labelFor(note),
      x: note.x,
      y: note.y,
      size: 4,
      color: clusterColor(note.cluster, palette),
      cluster: note.cluster,
      noteId: note.id,
    });
  }

  const seen = new Set<string>();
  let danglingEdges = 0;
  for (const edge of payload.edges) {
    const { sourceId, targetId } = edge;
    if (sourceId === targetId) continue;
    if (!graph.hasNode(sourceId) || !graph.hasNode(targetId)) {
      danglingEdges += 1;
      continue;
    }
    const key = sourceId < targetId ? `${sourceId}\u0000${targetId}` : `${targetId}\u0000${sourceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    graph.addEdge(sourceId, targetId, {
      weight: edge.weight,
      size: 0.5 + Math.max(0, Math.min(1, edge.weight)) * 1.5,
      color: palette.edge,
    });
  }

  graph.forEachNode((key) => {
    const degree = graph.degree(key);
    // sqrt keeps a hub from dwarfing its neighbours at 5k nodes.
    graph.setNodeAttribute(key, 'size', 4 + Math.sqrt(degree) * 1.6);
  });

  return { graph, skipped, danglingEdges };
}
