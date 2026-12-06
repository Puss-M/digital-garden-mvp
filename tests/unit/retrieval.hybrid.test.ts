/**
 * Hybrid orchestrator tests.
 *
 * The fakes return *scripted* results so the test can state the exact ranking it
 * expects. That is the point of the port design: no database, no embedder
 * download, and the fusion order is asserted rather than inferred from floating
 * point similarity.
 */
import { describe, expect, it } from 'vitest';
import type { KeywordIndex, StoredNote, VectorIndex } from '../../src/domain/ports';
import type { EmbeddingProvider } from '../../src/domain/embedding';
import type { SearchRequest } from '../../src/domain/types';
import {
  createRetriever,
  HYBRID_KEYWORD_WEIGHT,
  HYBRID_VECTOR_WEIGHT,
  MAX_LIMIT,
  MIN_LIMIT,
  RetrievalError,
} from '../../src/retrieval/hybrid';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function note(id: string, embedding?: Float32Array): StoredNote {
  return {
    id,
    authorId: 'author',
    authorName: 'Author',
    title: id,
    body: `body of ${id}`,
    tags: [],
    visibility: 'public',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    embedding: embedding ?? null,
  };
}

/** A provider that returns a fixed vector, so vector hits from the fake index
 *  already carry an embedding and MMR never needs to embed on demand. */
function fixedEmbedder(vector: Float32Array): EmbeddingProvider {
  return {
    id: 'fake',
    dim: vector.length,
    async embed() {
      return vector;
    },
    async embedBatch(texts: string[]) {
      return texts.map(() => vector);
    },
  };
}

interface FakeOptions {
  vector?: { id: string; distance: number; vector?: Float32Array }[];
  keyword?: { id: string; score: number }[];
}

function fakes(opts: FakeOptions) {
  const vectors: VectorIndex = {
    async nearest(_e, o) {
      return (opts.vector ?? []).slice(0, o.limit).map((r) => ({
        note: note(r.id, r.vector ?? new Float32Array([1, 0])),
        distance: r.distance,
      }));
    },
  };
  const keywords: KeywordIndex = {
    async search(_q, o) {
      return (opts.keyword ?? []).slice(0, o.limit).map((r) => ({
        note: note(r.id, new Float32Array([1, 0])),
        score: r.score,
      }));
    },
  };
  return { vectors, keywords };
}

function req(overrides: Partial<SearchRequest> = {}): SearchRequest {
  return { query: 'anything', limit: 5, mode: 'hybrid', diversify: false, ...overrides };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createRetriever — request guards', () => {
  it('throws a typed error on an empty or whitespace-only query', async () => {
    const retriever = createRetriever({ ...fakes({}), embed: fixedEmbedder(new Float32Array([1, 0])) });

    await expect(retriever.search(req({ query: '' }))).rejects.toBeInstanceOf(RetrievalError);
    await expect(retriever.search(req({ query: '   ' }))).rejects.toMatchObject({ code: 'empty_query' });
  });

  it('clamps limit into [1, 50] rather than rejecting', async () => {
    const script = { vector: [{ id: 'n1', distance: 0 }, { id: 'n2', distance: 0.1 }] };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    // A too-large limit does not throw; it is clamped, so the search succeeds.
    const big = await retriever.search(req({ limit: 9999, mode: 'vector' }));
    expect(big.length).toBeLessThanOrEqual(MAX_LIMIT);

    // A zero/negative limit is clamped up to MIN_LIMIT, so at least one hit.
    const small = await retriever.search(req({ limit: -5, mode: 'vector' }));
    expect(small).toHaveLength(MIN_LIMIT);
  });

  it('rejects a non-finite limit', async () => {
    const retriever = createRetriever({ ...fakes({}), embed: fixedEmbedder(new Float32Array([1, 0])) });
    await expect(retriever.search(req({ limit: Number.NaN }))).rejects.toMatchObject({
      code: 'invalid_limit',
    });
  });
});

describe('createRetriever — single-signal modes', () => {
  it('vector mode preserves the index rank order', async () => {
    const script = {
      vector: [
        { id: 'a', distance: 0.0 },
        { id: 'b', distance: 0.2 },
        { id: 'c', distance: 0.5 },
      ],
      keyword: [{ id: 'z', score: 100 }], // must be ignored in vector mode
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'vector', limit: 3 }));
    expect(hits.map((h) => h.note.id)).toEqual(['a', 'b', 'c']);
    // Similarity is 1 - distance, and rank is 1-based.
    expect(hits[0].signals.vectorRank).toBe(1);
    expect(hits[0].signals.vectorScore).toBeCloseTo(1, 12);
    expect(hits[1].signals.vectorScore).toBeCloseTo(0.8, 12);
    expect(hits[0].signals.keywordRank).toBeUndefined();
  });

  it('keyword mode preserves the index rank order', async () => {
    const script = {
      vector: [{ id: 'ignore', distance: 0 }],
      keyword: [
        { id: 'k1', score: 9 },
        { id: 'k2', score: 4 },
      ],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'keyword', limit: 5 }));
    expect(hits.map((h) => h.note.id)).toEqual(['k1', 'k2']);
    expect(hits[0].signals.keywordRank).toBe(1);
    expect(hits[0].signals.vectorRank).toBeUndefined();
  });

  it('never embeds in keyword-only mode (no wasted provider call)', async () => {
    let embedded = 0;
    const provider: EmbeddingProvider = {
      id: 'counting',
      dim: 2,
      async embed() {
        embedded++;
        return new Float32Array([1, 0]);
      },
      async embedBatch(texts) {
        embedded += texts.length;
        return texts.map(() => new Float32Array([1, 0]));
      },
    };
    const retriever = createRetriever({
      ...fakes({ keyword: [{ id: 'k1', score: 1 }] }),
      embed: provider,
    });
    await retriever.search(req({ mode: 'keyword' }));
    expect(embedded).toBe(0);
  });
});

describe('createRetriever — hybrid fusion', () => {
  it('ranks a note found by both signals above one found by either alone', async () => {
    // 'both' is rank 2 in each list; 'vectorOnly' is rank 1 in vector;
    // 'keywordOnly' is rank 1 in keyword. RRF with 0.65/0.35:
    //   both      = .65/62 + .35/62 = .010000/...
    //   vectorOnly= .65/61         = .010655/...
    //   keywordOnly= .35/61        = .005737/...
    // So both (two medium ranks) beats keywordOnly but not vectorOnly here —
    // that is the documented consequence of weighting vector higher.
    const script = {
      vector: [
        { id: 'vectorOnly', distance: 0.0 },
        { id: 'both', distance: 0.1 },
      ],
      keyword: [
        { id: 'keywordOnly', score: 10 },
        { id: 'both', score: 5 },
      ],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'hybrid', limit: 5 }));
    const order = hits.map((h) => h.note.id);

    const both = hits.find((h) => h.note.id === 'both')!;
    const keywordOnly = hits.find((h) => h.note.id === 'keywordOnly')!;
    const vectorOnly = hits.find((h) => h.note.id === 'vectorOnly')!;

    // Facts about the breakdown must be truthful.
    expect(both.signals.vectorRank).toBe(2);
    expect(both.signals.keywordRank).toBe(2);
    expect(vectorOnly.signals.keywordRank).toBeUndefined();
    expect(keywordOnly.signals.vectorRank).toBeUndefined();

    // Fusion puts the two-signal note above the keyword-only one.
    expect(order.indexOf('both')).toBeLessThan(order.indexOf('keywordOnly'));
    expect(both.signals.fusedScore).toBeGreaterThan(keywordOnly.signals.fusedScore);
    // Concrete expected order given the captured-score RRF.
    expect(order).toEqual(['both', 'vectorOnly', 'keywordOnly']);
  });

  it('uses the documented 0.65 / 0.35 weights', async () => {
    expect(HYBRID_VECTOR_WEIGHT).toBe(0.65);
    expect(HYBRID_KEYWORD_WEIGHT).toBe(0.35);
    expect(HYBRID_VECTOR_WEIGHT + HYBRID_KEYWORD_WEIGHT).toBeCloseTo(1, 12);
  });

  it('deduplicates a note appearing in both signals into one hit', async () => {
    const script = {
      vector: [{ id: 'shared', distance: 0 }],
      keyword: [{ id: 'shared', score: 3 }],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'hybrid', limit: 5 }));
    expect(hits).toHaveLength(1);
    expect(hits[0].note.id).toBe('shared');
    expect(hits[0].signals.vectorRank).toBe(1);
    expect(hits[0].signals.keywordRank).toBe(1);
  });

  it('produces a reason string derived from real signals', async () => {
    const script = {
      vector: [{ id: 'n1', distance: 0.18 }], // cosine similarity 0.82
      keyword: [{ id: 'n1', score: 2 }],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ query: 'n1', mode: 'hybrid', limit: 1 }));
    // Vector similarity 0.82 is reported; the note's title/body contains "n1".
    expect(hits[0].reason).toContain('语义相近 0.82');
    expect(hits[0].reason).toContain('关键词命中 n1');
  });

  it('returns [] when both signals are empty', async () => {
    const retriever = createRetriever({ ...fakes({}), embed: fixedEmbedder(new Float32Array([1, 0])) });
    expect(await retriever.search(req())).toEqual([]);
  });
});

describe('createRetriever — diversification', () => {
  it('changes the tail but never the head, and disclosures are present', async () => {
    // Five vector hits: leader + two near-duplicates pointing the same way,
    // then two orthogonal distinct notes. Pure ranking would keep the cluster;
    // MMR should pull the distinct notes up, but the leader stays first.
    const leader = new Float32Array([1, 0]);
    const dupA = new Float32Array([0.999, 0.01]);
    const dupB = new Float32Array([0.998, 0.02]);
    const freshA = new Float32Array([0, 1]);
    const freshB = new Float32Array([0.02, 0.999]);

    const script = {
      vector: [
        { id: 'leader', distance: 0.0, vector: leader },
        { id: 'dupA', distance: 0.05, vector: dupA },
        { id: 'dupB', distance: 0.06, vector: dupB },
        { id: 'freshA', distance: 0.5, vector: freshA },
        { id: 'freshB', distance: 0.55, vector: freshB },
      ],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(leader) });

    const plain = await retriever.search(req({ mode: 'vector', limit: 4, diversify: false }));
    const diversified = await retriever.search(req({ mode: 'vector', limit: 4, diversify: true }));

    // Head is unchanged: the most relevant note is still first.
    expect(plain[0].note.id).toBe('leader');
    expect(diversified[0].note.id).toBe('leader');

    // Plain keeps the near-duplicate cluster; diversified reaches for distinct
    // notes. After leader + freshA, the redundancy of both dups is ~1, so the
    // remaining slots land on the lower-scored but still-decent dupA then dupB
    // (freshB is far from freshA's direction only weakly, and scores lower).
    expect(plain.map((h) => h.note.id)).toEqual(['leader', 'dupA', 'dupB', 'freshA']);
    expect(diversified.map((h) => h.note.id)).toEqual(['leader', 'freshA', 'dupA', 'dupB']);

    // The diversified notes carry an MMR penalty derived from similarity.
    const dup = diversified.find((h) => h.note.id === 'dupA')!;
    expect(dup.signals.mmrPenalty).toBeGreaterThan(0);
    expect(dup.reason).toContain('多样性降权');
  });

  it('over-fetches (asks the index for 4x the limit) when diversifying', async () => {
    let requested = -1;
    const vectors: VectorIndex = {
      async nearest(_e, o) {
        requested = o.limit;
        return [];
      },
    };
    const keywords: KeywordIndex = { async search() { return []; } };
    const retriever = createRetriever({ vectors, keywords, embed: fixedEmbedder(new Float32Array([1, 0])) });

    await retriever.search(req({ mode: 'vector', limit: 3, diversify: true }));
    expect(requested).toBe(12); // 3 * 4
  });

  it('embeds keyword-only hits on demand so MMR has vectors', async () => {
    const keywords: KeywordIndex = {
      async search() {
        return [{ note: note('lonely'), score: 5 }];
      },
    };
    let batchCalls = 0;
    const provider: EmbeddingProvider = {
      id: 'on-demand',
      dim: 2,
      async embed() {
        return new Float32Array([1, 0]);
      },
      async embedBatch(texts) {
        batchCalls++;
        return texts.map(() => new Float32Array([1, 0]));
      },
    };
    const vectors: VectorIndex = { async nearest() { return []; } };
    const retriever = createRetriever({ vectors, keywords, embed: provider });

    const hits = await retriever.search(req({ mode: 'keyword', diversify: true, limit: 5 }));
    expect(hits.map((h) => h.note.id)).toEqual(['lonely']);
    expect(batchCalls).toBe(1); // the stored embedding was null, so it was computed
  });
});

describe('createRetriever — result shape', () => {
  it('strips the embedding from the returned note', async () => {
    const script = { vector: [{ id: 'n1', distance: 0, vector: new Float32Array([1, 0]) }] };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const [hit] = await retriever.search(req({ mode: 'vector', limit: 1 }));
    expect('embedding' in hit.note).toBe(false);
  });

  it('normalises fused score into [0, 1]', async () => {
    const script = {
      vector: [{ id: 'a', distance: 0 }, { id: 'b', distance: 0.5 }],
      keyword: [{ id: 'a', score: 5 }],
    };
    const retriever = createRetriever({ ...fakes(script), embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'hybrid', limit: 5 }));
    for (const hit of hits) {
      expect(hit.score).toBeGreaterThanOrEqual(0);
      expect(hit.score).toBeLessThanOrEqual(1);
    }
    // Best result is the theoretical max for this weight set.
    expect(hits[0].score).toBeCloseTo(1, 6);
  });
});

describe('createRetriever — signal ordering resilience', () => {
  it('re-ranks out-of-order driver rows by score, not input position', async () => {
    // The fake returns rows deliberately shuffled. Distances are all above the
    // similarity floor (1 - 0.9 = 0.1 would be below it): this test is about
    // ordering, not about filtering, so the fixtures must be eligible.
    const vectors: VectorIndex = {
      async nearest() {
        return [
          { note: note('far', new Float32Array([1, 0])), distance: 0.45 },
          { note: note('near', new Float32Array([1, 0])), distance: 0.0 },
          { note: note('mid', new Float32Array([1, 0])), distance: 0.3 },
        ];
      },
    };
    const keywords: KeywordIndex = { async search() { return []; } };
    const retriever = createRetriever({ vectors, keywords, embed: fixedEmbedder(new Float32Array([1, 0])) });

    const hits = await retriever.search(req({ mode: 'vector', limit: 3 }));
    expect(hits.map((h) => h.note.id)).toEqual(['near', 'mid', 'far']);
  });
  it('drops vector hits that are unrelated even when the index returns them', async () => {
    // A weak embedder on an out-of-domain query returns "nearest" notes at
    // similarity ~0.10. Those are not matches; letting them through would give
    // noise a rank that RRF then rewards, displacing correct keyword results.
    const vectors: VectorIndex = {
      async nearest() {
        return [
          { note: note('noise-a'), distance: 0.9 }, // similarity 0.10
          { note: note('noise-b'), distance: 0.88 }, // similarity 0.12
        ];
      },
    };
    const keywords: KeywordIndex = { async search() { return []; } };
    const retriever = createRetriever({
      vectors,
      keywords,
      embed: fixedEmbedder(new Float32Array([1, 0])),
    });

    const hits = await retriever.search(req({ mode: 'vector', limit: 5 }));
    expect(hits).toEqual([]);
  });

  it('keeps the competitive head and drops the far tail of one result set', async () => {
    // Relative floor: with a strong top hit, a distant tail member must not be
    // reported as a match just because the index returned it.
    const vectors: VectorIndex = {
      async nearest() {
        return [
          { note: note('strong'), distance: 0.1 }, // similarity 0.90
          { note: note('tail'), distance: 0.62 }, // similarity 0.38 < 0.90 * 0.5
        ];
      },
    };
    const keywords: KeywordIndex = { async search() { return []; } };
    const retriever = createRetriever({
      vectors,
      keywords,
      embed: fixedEmbedder(new Float32Array([1, 0])),
    });

    const hits = await retriever.search(req({ mode: 'vector', limit: 5 }));
    expect(hits.map((h) => h.note.id)).toEqual(['strong']);
  });
});
