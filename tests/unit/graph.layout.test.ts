import { describe, expect, it } from 'vitest';
import {
  buildEdges,
  clusterLabels,
  mulberry32,
  projectGraph,
  randomProjection,
} from '@/src/graph/layout';
import { deterministicEmbedding } from '@/src/domain/embedding';
import type { StoredNote } from '@/src/domain/ports';

function note(id: string, body: string): StoredNote {
  return {
    id,
    authorId: 'u1',
    authorName: 'u',
    title: null,
    body,
    tags: [],
    visibility: 'public',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    embedding: deterministicEmbedding(body),
  };
}

const CORPUS = [
  'vector database pgvector cosine similarity index',
  'pgvector approximate nearest neighbour HNSW recall',
  'embedding model transforms text into vectors',
  'sourdough starter feeding schedule hydration',
  'bread baking oven spring crumb',
  'rust ownership borrow checker lifetime rules',
  'kubernetes pod scheduling node affinity',
  'transformer self attention positional encoding',
];

describe('mulberry32', () => {
  it('is deterministic for a given seed and stays in [0,1)', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    for (let i = 0; i < 100; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('produces different streams for different seeds', () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });
});

describe('randomProjection', () => {
  it('returns one finite 2-D point per vector', () => {
    const vectors = CORPUS.map((t) => deterministicEmbedding(t));
    const points = randomProjection(vectors, 42);
    expect(points).toHaveLength(CORPUS.length);
    for (const [x, y] of points) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }
  });

  it('is deterministic', () => {
    const vectors = CORPUS.map((t) => deterministicEmbedding(t));
    expect(randomProjection(vectors, 9)).toEqual(randomProjection(vectors, 9));
  });
});

describe('clusterLabels', () => {
  it('groups identical texts into the same cluster', () => {
    const vectors = [
      deterministicEmbedding('pgvector cosine index'),
      deterministicEmbedding('pgvector cosine index'),
      deterministicEmbedding('sourdough bread hydration'),
      deterministicEmbedding('sourdough bread hydration'),
    ];
    const labels = clusterLabels(vectors, 2, 42);
    expect(labels[0]).toBe(labels[1]);
    expect(labels[2]).toBe(labels[3]);
    expect(labels[0]).not.toBe(labels[2]);
  });

  it('returns at most k clusters and labels every point', () => {
    const vectors = CORPUS.map((t) => deterministicEmbedding(t));
    const labels = clusterLabels(vectors, 3, 42);
    expect(labels).toHaveLength(vectors.length);
    expect(new Set(labels).size).toBeLessThanOrEqual(3);
  });
});

describe('buildEdges', () => {
  it('only emits edges at or above the threshold', () => {
    const notes = CORPUS.map((t, i) => note(`n${i}`, t));
    const edges = buildEdges(notes, { threshold: 0.5, maxNeighbors: 6 });
    for (const edge of edges) {
      expect(edge.weight).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('caps neighbours per node', () => {
    const body = 'pgvector cosine similarity';
    const notes = Array.from({ length: 10 }, (_, i) => note(`n${i}`, body));
    const edges = buildEdges(notes, { threshold: 0, maxNeighbors: 2 });
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.sourceId, (degree.get(e.sourceId) ?? 0) + 1);
      degree.set(e.targetId, (degree.get(e.targetId) ?? 0) + 1);
    }
    for (const count of degree.values()) {
      expect(count).toBeLessThanOrEqual(2);
    }
  });

  it('never emits duplicate undirected edges', () => {
    const notes = Array.from({ length: 6 }, (_, i) => note(`n${i}`, 'shared tokens here'));
    const edges = buildEdges(notes, { threshold: 0, maxNeighbors: 5 });
    const keys = edges.map((e) => [e.sourceId, e.targetId].sort().join('|'));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('projectGraph', () => {
  it('projects a realistic corpus into the unit square', () => {
    const notes = CORPUS.map((t, i) => note(`n${i}`, t));
    const result = projectGraph(notes, { seed: 42 });
    expect(result.points).toHaveLength(notes.length);
    for (const p of result.points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
      expect(Number.isInteger(p.cluster)).toBe(true);
    }
    expect(result.usedFallback).toBe(false);
  });

  it('is stable across calls (cacheable)', () => {
    const notes = CORPUS.map((t, i) => note(`n${i}`, t));
    expect(projectGraph(notes, { seed: 7 })).toEqual(projectGraph(notes, { seed: 7 }));
  });

  it('falls back to a linear projection below four points', () => {
    const notes = CORPUS.slice(0, 3).map((t, i) => note(`n${i}`, t));
    const result = projectGraph(notes);
    expect(result.usedFallback).toBe(true);
    expect(result.points).toHaveLength(3);
  });

  it('handles notes without embeddings by dropping them', () => {
    const notes = [note('a', CORPUS[0]), { ...note('b', CORPUS[1]), embedding: null }];
    const result = projectGraph(notes);
    expect(result.points.map((p) => p.id)).toEqual(['a']);
  });

  it('returns an empty projection for an empty garden', () => {
    expect(projectGraph([])).toMatchObject({ points: [], edges: [], usedFallback: false });
  });

  it('flags truncation instead of silently dropping data', () => {
    const notes = CORPUS.map((t, i) => note(`n${i}`, t));
    const result = projectGraph(notes, { maxPoints: 4 });
    expect(result.truncated).toBe(true);
    expect(result.points).toHaveLength(4);
  });

  it('never leaks the raw embedding into the payload', () => {
    const notes = CORPUS.map((t, i) => note(`n${i}`, t));
    const result = projectGraph(notes);
    for (const p of result.points) {
      expect(p).not.toHaveProperty('embedding');
    }
  });
});
