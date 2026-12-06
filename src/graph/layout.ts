/**
 * Graph projection: raw embeddings -> 2-D layout + cluster labels + edges.
 *
 * Layout runs on the server for three reasons: the projection is deterministic
 * for a given seed (so a client can trust a cached layout), the worker cost is
 * paid once per cache miss instead of once per browser tab, and a failure
 * degrades the graph endpoint rather than the whole page.
 */
import { UMAP } from 'umap-js';
import { cosineSimilarity } from '@/src/domain/embedding';
import type { NoteEdge, ProjectedNote } from '@/src/domain/types';
import type { StoredNote } from '@/src/domain/ports';

export interface LayoutOptions {
  seed?: number;
  nNeighbors?: number;
  minDist?: number;
  /** Above this many notes the layout is downsampled and flagged. */
  maxPoints?: number;
  /**
   * Optimisation epochs. This is the *only* honest way to bound UMAP's runtime:
   * the algorithm is synchronous and cannot be preempted, so we cap the work
   * rather than pretend a timer can interrupt it. 200 is the library default
   * for small data; larger inputs get fewer epochs, which is the standard
   * accuracy/latency trade-off.
   */
  nEpochs?: number;
}

export interface LayoutResult {
  points: ProjectedNote[];
  edges: NoteEdge[];
  nNeighbors: number;
  minDist: number;
  seed: number;
  /** True when UMAP timed out and the PCA fallback was used. */
  usedFallback: boolean;
  /** True when the input exceeded maxPoints and was truncated. */
  truncated: boolean;
}

/** Deterministic PRNG so the same notes always produce the same picture. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic random projection to 2-D.
 *
 * This is the fallback when UMAP is unavailable or too slow. It is not as
 * faithful as UMAP, but it is O(n·d), allocation-light, and — crucially —
 * always returns *something*, so a slow layout can never hang the page.
 */
export function randomProjection(vectors: Float32Array[], seed: number): [number, number][] {
  const rand = mulberry32(seed);
  const dim = vectors[0]?.length ?? 0;
  // Two random unit axes, shared across all points: the projection is linear
  // and therefore stable, unlike per-point random jitter.
  const axes = [new Float32Array(dim), new Float32Array(dim)];
  for (const axis of axes) {
    let norm = 0;
    for (let i = 0; i < dim; i++) {
      axis[i] = rand() * 2 - 1;
      norm += axis[i] * axis[i];
    }
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dim; i++) axis[i] /= norm;
  }
  return vectors.map((v) => {
    let x = 0;
    let y = 0;
    for (let i = 0; i < dim; i++) {
      x += v[i] * axes[0][i];
      y += v[i] * axes[1][i];
    }
    return [x, y];
  });
}

/** Normalises coordinates into [0,1]², guarding against a degenerate range. */
function normalise(raw: [number, number][]): [number, number][] {
  if (raw.length === 0) return raw;
  const xs = raw.map((p) => p[0]);
  const ys = raw.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  return raw.map(([x, y]) => [(x - minX) / spanX, (y - minY) / spanY]);
}

/**
 * k-means++ over the embedding space, used only for colouring clusters.
 *
 * Chosen over hierarchical clustering because k is easy to bound
 * (sqrt(n), clamped), it is deterministic under a seeded init, and it gives
 * visually coherent groups for the density patterns UMAP already produces.
 */
export function clusterLabels(vectors: Float32Array[], k: number, seed: number): number[] {
  const n = vectors.length;
  if (n === 0) return [];
  const clusters = Math.max(1, Math.min(k, n));
  const rand = mulberry32(seed);
  const dim = vectors[0].length;

  const centroids: Float32Array[] = [Float32Array.from(vectors[Math.floor(rand() * n)])];
  // k-means++ seeding: each next centroid favours points far from all chosen.
  const minDist = new Float64Array(n).fill(Infinity);
  while (centroids.length < clusters) {
    const last = centroids[centroids.length - 1];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const d = 1 - cosineSimilarity(vectors[i], last);
      if (d < minDist[i]) minDist[i] = d;
      total += minDist[i] * minDist[i];
    }
    if (total === 0) break;
    let target = rand() * total;
    let chosen = 0;
    for (let i = 0; i < n; i++) {
      target -= minDist[i] * minDist[i];
      if (target <= 0) {
        chosen = i;
        break;
      }
    }
    centroids.push(Float32Array.from(vectors[chosen]));
  }

  const labels = new Array<number>(n).fill(0);
  for (let iter = 0; iter < 10; iter++) {
    // Assignment step
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const sim = cosineSimilarity(vectors[i], centroids[c]);
        if (sim > bestSim) {
          bestSim = sim;
          best = c;
        }
      }
      if (labels[i] !== best) moved++;
      labels[i] = best;
    }
    if (moved === 0) break;

    // Update step
    const sums = centroids.map(() => new Float32Array(dim));
    const counts = new Array<number>(centroids.length).fill(0);
    for (let i = 0; i < n; i++) {
      const c = labels[i];
      counts[c]++;
      for (let j = 0; j < dim; j++) sums[c][j] += vectors[i][j];
    }
    for (let c = 0; c < centroids.length; c++) {
      if (counts[c] === 0) continue;
      for (let j = 0; j < dim; j++) sums[c][j] /= counts[c];
      centroids[c] = sums[c];
    }
  }
  return labels;
}

/**
 * Similarity edges, bounded per node.
 *
 * Only the top-`maxNeighbors` strongest edges per node are kept: an unbounded
 * graph is O(n²) edges, which makes both the payload and the renderer blow up
 * at exactly the moment the garden becomes interesting.
 */
export function buildEdges(
  notes: StoredNote[],
  opts: { threshold: number; maxNeighbors: number },
): NoteEdge[] {
  const withVectors = notes
    .map((note, index) => ({ note, index, vector: note.embedding }))
    .filter((e): e is { note: StoredNote; index: number; vector: Float32Array } =>
      e.vector instanceof Float32Array,
    );

  // Score every pair once, then admit edges greedily by descending weight.
  // Capping *total* degree (not just out-degree) is what bounds the renderer's
  // work: a node can otherwise be the target of unbounded incoming edges and
  // end up with a degree far above maxNeighbors.
  const candidates: { a: number; b: number; weight: number }[] = [];
  for (let i = 0; i < withVectors.length; i++) {
    for (let j = i + 1; j < withVectors.length; j++) {
      const weight = cosineSimilarity(withVectors[i].vector, withVectors[j].vector);
      if (weight >= opts.threshold) candidates.push({ a: i, b: j, weight });
    }
  }
  candidates.sort((x, y) => y.weight - x.weight || x.a - y.a || x.b - y.b);

  const degree = new Array<number>(withVectors.length).fill(0);
  const edges: NoteEdge[] = [];
  for (const { a, b, weight } of candidates) {
    if (degree[a] >= opts.maxNeighbors || degree[b] >= opts.maxNeighbors) continue;
    degree[a]++;
    degree[b]++;
    edges.push({
      sourceId: withVectors[a].note.id,
      targetId: withVectors[b].note.id,
      weight: Number(weight.toFixed(4)),
    });
  }
  return edges;
}

export function projectGraph(notes: StoredNote[], options: LayoutOptions = {}): LayoutResult {
  const seed = options.seed ?? 42;
  const maxPoints = options.maxPoints ?? 5000;
  const minDist = options.minDist ?? 0.1;
  const truncated = notes.length > maxPoints;
  const usable = (truncated ? notes.slice(0, maxPoints) : notes).filter(
    (n) => n.embedding instanceof Float32Array,
  );

  if (usable.length === 0) {
    return {
      points: [],
      edges: [],
      nNeighbors: 0,
      minDist,
      seed,
      usedFallback: false,
      truncated,
    };
  }

  const nNeighbors = Math.max(2, Math.min(options.nNeighbors ?? 15, usable.length - 1));
  const vectors = usable.map((n) => n.embedding as Float32Array);

  let coords: [number, number][];
  let usedFallback = false;
  if (usable.length < 4) {
    // UMAP needs neighbours; below four points a linear projection is honest.
    coords = randomProjection(vectors, seed);
    usedFallback = true;
  } else {
    try {
      const nEpochs = options.nEpochs ?? (usable.length > 2000 ? 80 : 200);
      const umap = new UMAP({
        nComponents: 2,
        nNeighbors,
        minDist,
        nEpochs,
        random: mulberry32(seed),
      });
      coords = umap.fit(vectors.map((v) => Array.from(v))) as [number, number][];
      if (!coords.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) {
        throw new Error('non-finite layout');
      }
    } catch {
      // A failed projection must still produce a usable graph: colour and
      // search keep working, only the quality of the spacing degrades.
      coords = randomProjection(vectors, seed);
      usedFallback = true;
    }
  }

  const normalised = normalise(coords);
  const k = Math.max(1, Math.min(Math.round(Math.sqrt(usable.length)), 12));
  const labels = clusterLabels(vectors, k, seed);

  const points: ProjectedNote[] = usable.map((note, i) => ({
    id: note.id,
    authorId: note.authorId,
    authorName: note.authorName,
    title: note.title,
    body: note.body,
    tags: note.tags,
    visibility: note.visibility,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    x: Number(normalised[i][0].toFixed(5)),
    y: Number(normalised[i][1].toFixed(5)),
    cluster: labels[i],
  }));

  return {
    points,
    edges: buildEdges(usable, { threshold: 0.35, maxNeighbors: 6 }),
    nNeighbors,
    minDist,
    seed,
    usedFallback,
    truncated,
  };
}
