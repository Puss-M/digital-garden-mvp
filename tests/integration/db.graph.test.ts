/**
 * Graph repository integration tests.
 *
 * Edges are computed in JS, but the tests still run against a real database
 * because notes and cached layouts are read from and written to SQL. They
 * assert the two properties that make the graph usable: edges only appear above
 * the threshold, and no node exceeds the neighbour cap.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGraphRepository } from '../../src/db/graph-repository';
import { createNoteRepository } from '../../src/db/note-repository';
import type { GraphRepository } from '../../src/domain/ports';
import { createTestDb } from '../support/db';
import type { TestDbHandle } from '../support/db';
import type { GraphPayload, LayoutInfo } from '../../src/domain/types';

let handle: TestDbHandle;
let graph: GraphRepository;
let notes: ReturnType<typeof createNoteRepository>;

beforeAll(async () => {
  handle = await createTestDb();
  graph = createGraphRepository(handle.db);
  notes = createNoteRepository(handle.db, handle.dialect);
});

afterAll(async () => {
  await handle.dispose();
});

beforeEach(async () => {
  await handle.reset();
});

function unit(index: number, dim = 1024): Float32Array {
  const v = new Float32Array(dim);
  v[index] = 1;
  return v;
}

async function seedVector(authorId: string, body: string, vec: Float32Array): Promise<string> {
  const note = await notes.create({
    authorId,
    authorName: 'Graph',
    title: null,
    body,
    tags: [],
    visibility: 'public',
    embedding: vec,
  });
  return note.id;
}

function layoutInfo(): LayoutInfo {
  return {
    count: 3,
    nNeighbors: 15,
    minDist: 0.1,
    seed: 42,
    generatedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    degraded: false,
    truncated: false,
  };
}

describe('graph repository', () => {
  it('only emits edges above the similarity threshold', async () => {
    const author = await handle.seedUser({ displayName: 'Edges' });
    const a = unit(0);
    const b = unit(0);
    b[1] = 0.05; // cosine ~0.998, well above 0.9
    await seedVector(author, 'a', a);
    await seedVector(author, 'b', b);

    const loaded = await notes.listForGraph(author);
    const high = await graph.edges(loaded, { threshold: 0.9, maxNeighbors: 10 });
    expect(high).toHaveLength(1);

    const impossible = await graph.edges(loaded, { threshold: 0.99999, maxNeighbors: 10 });
    expect(impossible).toHaveLength(0);
  });

  it('caps neighbours per node', async () => {
    const author = await handle.seedUser({ displayName: 'Cap' });
    // Six near-identical notes form a clique of 15 undirected edges; the cap of
    // 2 must reduce it to at most 2 per node.
    for (let i = 0; i < 6; i++) {
      const vec = unit(0);
      vec[1] = i * 0.001;
      await seedVector(author, `note ${i}`, vec);
    }

    const loaded = await notes.listForGraph(author);
    const edges = await graph.edges(loaded, { threshold: 0.9, maxNeighbors: 2 });

    const degree = new Map<string, number>();
    for (const edge of edges) {
      degree.set(edge.sourceId, (degree.get(edge.sourceId) ?? 0) + 1);
      degree.set(edge.targetId, (degree.get(edge.targetId) ?? 0) + 1);
    }
    for (const count of degree.values()) {
      expect(count).toBeLessThanOrEqual(2);
    }
    // De-duplicated undirected pairs: 15 possible, capped to at most 6.
    expect(edges.length).toBeLessThanOrEqual(6);
    expect(edges.length).toBeGreaterThan(0);
  });

  it('saves and loads a layout round-trip', async () => {
    const author = await handle.seedUser({ displayName: 'Layout' });
    const id = await seedVector(author, 'solo', unit(0));

    const payload: GraphPayload = {
      notes: [
        {
          id,
          authorId: author,
          authorName: 'Layout',
          title: null,
          body: 'solo',
          tags: [],
          visibility: 'public',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          x: 0.25,
          y: -0.5,
          cluster: 1,
        },
      ],
      edges: [],
      layout: layoutInfo(),
    };

    await graph.saveLayout('all', payload);
    const loaded = await graph.loadLayout('all');
    expect(loaded).not.toBeNull();
    expect(loaded?.notes[0].id).toBe(id);
    expect(loaded?.notes[0].x).toBeCloseTo(0.25);
    expect(loaded?.layout.degraded).toBe(false);
    expect(loaded?.layout.seed).toBe(42);
  });

  it('overwrites an existing layout for the same viewer', async () => {
    const empty: GraphPayload = { notes: [], edges: [], layout: layoutInfo() };
    await graph.saveLayout('all', empty);

    const author = await handle.seedUser({ displayName: 'Overwrite' });
    const id = await seedVector(author, 'later', unit(0));
    const next: GraphPayload = {
      notes: [
        {
          ...empty.notes[0],
          id,
          authorId: author,
          authorName: 'Overwrite',
          title: null,
          body: 'later',
          tags: [],
          visibility: 'public',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          x: 0,
          y: 0,
          cluster: 0,
        },
      ],
      edges: [],
      layout: { ...layoutInfo(), count: 1 },
    };
    await graph.saveLayout('all', next);

    const loaded = await graph.loadLayout('all');
    expect(loaded?.notes).toHaveLength(1);
    expect(loaded?.layout.count).toBe(1);
  });

  it('returns null when no layout has been cached', async () => {
    expect(await graph.loadLayout('all')).toBeNull();
  });
});

describe('layout cache scoping', () => {
  // Regression test: the repository was originally built with the viewer key
  // bound at construction. A single shared instance then wrote every viewer's
  // graph into one cache row, so a signed-in user's private layout could be
  // served to anonymous visitors. The key is now supplied per call.
  it('keeps per-viewer layouts in separate rows', async () => {
    const authorA = await handle.seedUser({ displayName: 'A' });
    const authorB = await handle.seedUser({ displayName: 'B' });

    const base = layoutInfo();
    const payloadA: GraphPayload = {
      notes: [],
      edges: [],
      layout: { ...base, count: 1, seed: 101 },
    };
    const payloadB: GraphPayload = {
      notes: [],
      edges: [],
      layout: { ...base, count: 2, seed: 202 },
    };

    await graph.saveLayout(`user:${authorA}`, payloadA);
    await graph.saveLayout(`user:${authorB}`, payloadB);

    const loadedA = await graph.loadLayout(`user:${authorA}`);
    const loadedB = await graph.loadLayout(`user:${authorB}`);
    const loadedAnon = await graph.loadLayout('all');

    expect(loadedA?.layout.seed).toBe(101);
    expect(loadedB?.layout.seed).toBe(202);
    expect(loadedAnon).toBeNull();
  });
});
