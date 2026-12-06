import { describe, expect, it, vi } from 'vitest';
import { createGraphService, viewerCacheKey } from '@/src/graph/graph-service';
import type { GraphRepository, NoteRepository, StoredNote } from '@/src/domain/ports';
import type { GraphPayload } from '@/src/domain/types';
import { deterministicEmbedding } from '@/src/domain/embedding';

const BODIES = [
  'pgvector cosine similarity for embeddings',
  'sourdough hydration and oven spring',
  'kubernetes scheduler node affinity',
  'transformer attention positional encoding',
];

function stored(id: string, body: string, visibility: 'public' | 'private' = 'public'): StoredNote {
  return {
    id,
    authorId: 'u1',
    authorName: 'author',
    title: null,
    body,
    tags: [],
    visibility,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    embedding: deterministicEmbedding(body),
  };
}

function makeDeps(overrides: Partial<GraphServiceDepsForTest> = {}) {
  const notes: StoredNote[] = overrides.notes ?? BODIES.map((b, i) => stored(`n${i}`, b));
  const saved: GraphPayload[] = [];
  const noteRepo = {
    countVisible: vi.fn(async () => notes.length),
    listForGraph: vi.fn(async () => notes),
  } as unknown as NoteRepository;
  const graphRepo = {
    loadLayout: vi.fn(async (_key: string) => overrides.cached ?? null),
    saveLayout: vi.fn(async (_key: string, payload: GraphPayload) => {
      saved.push(payload);
    }),
    edges: vi.fn(),
  } as unknown as GraphRepository;
  return { noteRepo, graphRepo, saved, notes };
}

type GraphServiceDepsForTest = {
  notes?: StoredNote[];
  cached?: GraphPayload | null;
};

describe('viewerCacheKey', () => {
  it('separates anonymous and per-user views', () => {
    expect(viewerCacheKey()).toBe('all');
    expect(viewerCacheKey('abc')).toBe('user:abc');
  });
});

describe('createGraphService', () => {
  it('computes and caches a projection on a cache miss', async () => {
    const { noteRepo, graphRepo, saved } = makeDeps();
    const service = createGraphService({ notes: noteRepo, graph: graphRepo });
    const payload = await service.get();

    expect(payload.notes).toHaveLength(4);
    expect(payload.layout.count).toBe(4);
    expect(saved).toHaveLength(1);
    expect(saved[0].layout.count).toBe(4);
  });

  it('serves a cached layout without touching the notes table', async () => {
    const { noteRepo, graphRepo } = makeDeps();
    const first = await createGraphService({ notes: noteRepo, graph: graphRepo }).get();
    noteRepo.listForGraph = vi.fn(async () => []);
    graphRepo.loadLayout = vi.fn(async () => first);

    const second = await createGraphService({ notes: noteRepo, graph: graphRepo }).get();
    expect(second).toEqual(first);
    expect(noteRepo.listForGraph).not.toHaveBeenCalled();
  });

  it('recomputes when the visible note count changed', async () => {
    const { noteRepo, graphRepo } = makeDeps();
    const stale = {
      notes: [],
      edges: [],
      layout: {
        count: 99,
        nNeighbors: 0,
        minDist: 0.1,
        seed: 42,
        generatedAt: 'x',
        degraded: false,
        truncated: false,
      },
    } satisfies GraphPayload;
    graphRepo.loadLayout = vi.fn(async () => stale);

    const payload = await createGraphService({ notes: noteRepo, graph: graphRepo }).get();
    expect(payload.layout.count).toBe(4);
    expect(noteRepo.listForGraph).toHaveBeenCalled();
  });

  it('bypasses the cache when forceRefresh is set', async () => {
    const { noteRepo, graphRepo } = makeDeps();
    const service = createGraphService({ notes: noteRepo, graph: graphRepo, forceRefresh: true });
    await service.get();
    expect(graphRepo.loadLayout).not.toHaveBeenCalled();
  });

  it('still returns a payload when persisting the cache fails', async () => {
    const { noteRepo, graphRepo } = makeDeps();
    graphRepo.saveLayout = vi.fn(async () => {
      throw new Error('disk full');
    });
    const payload = await createGraphService({ notes: noteRepo, graph: graphRepo }).get();
    expect(payload.notes).toHaveLength(4);
  });

  it('scopes the cache key to the viewer', async () => {
    const { noteRepo, graphRepo } = makeDeps();
    await createGraphService({ notes: noteRepo, graph: graphRepo }).get('user-7');
    expect(noteRepo.countVisible).toHaveBeenCalledWith('user-7');
    expect(graphRepo.loadLayout).toHaveBeenCalledWith('user:user-7');
  });
});
