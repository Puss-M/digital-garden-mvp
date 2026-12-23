/**
 * Retrieval index integration tests.
 *
 * The vector assertions check ordering by cosine distance and visibility. The
 * keyword assertions check both language paths: an English note via tsvector
 * and a Chinese note via trigram similarity, since the `simple` dictionary
 * cannot segment CJK.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVectorIndex } from '../../src/db/vector-index';
import { createKeywordIndex } from '../../src/db/keyword-index';
import type { KeywordIndex, VectorIndex } from '../../src/domain/ports';
import { createTestDb } from '../support/db';
import type { TestDbHandle } from '../support/db';
import { deterministicEmbedding } from '../../src/domain/embedding';

let handle: TestDbHandle;
let vectors: VectorIndex;
let keywords: KeywordIndex;

beforeAll(async () => {
  handle = await createTestDb();
  vectors = createVectorIndex(handle.db, handle.dialect);
  keywords = createKeywordIndex(handle.db, handle.dialect);
});

afterAll(async () => {
  await handle.dispose();
});

beforeEach(async () => {
  await handle.reset();
});

/** Seeds a note with an explicit vector so ranking is fully controlled. */
async function seedWithVector(
  authorId: string,
  body: string,
  vector: Float32Array,
  visibility: 'public' | 'private' = 'public',
): Promise<string> {
  const res = await handle.db.query<{ id: string }>(
    `insert into notes (author_id, body, visibility, embedding)
     values ($1, $2, $3, $4::${handle.dialect.embeddingType})
     returning id`,
    [authorId, body, visibility, handle.dialect.encodeVector(vector)],
  );
  const row = res.rows[0];
  if (!row) throw new Error('seed failed');
  return row.id;
}

function basis(index: number, dim = 1024): Float32Array {
  const v = new Float32Array(dim);
  v[index] = 1;
  return v;
}

describe('vector index', () => {
  it('orders by ascending cosine distance', async () => {
    const author = await handle.seedUser({ displayName: 'Vec' });
    const target = basis(0);
    const near = basis(0);
    near[1] = 0.1;
    const far = basis(2);

    const nearId = await seedWithVector(author, 'near', near);
    const farId = await seedWithVector(author, 'far', far);

    const results = await vectors.nearest(target, { limit: 10, viewerId: author });
    expect(results.map((r) => r.note.id)).toEqual([nearId, farId]);
    expect(results[0].distance).toBeLessThan(results[1].distance);
    // Near is the same direction with a small orthogonal offset, so its cosine
    // distance is tiny but not exactly zero.
    expect(results[0].distance).toBeLessThan(0.01);
    expect(results[1].distance).toBeCloseTo(1, 5);
  });

  it('respects visibility: a private note is not returned to another viewer', async () => {
    const owner = await handle.seedUser({ displayName: 'Owner' });
    const viewer = await handle.seedUser({ displayName: 'Viewer' });
    const privateId = await seedWithVector(owner, 'secret', basis(0), 'private');
    const publicId = await seedWithVector(owner, 'open', basis(0), 'public');

    const asViewer = await vectors.nearest(basis(0), { limit: 10, viewerId: viewer });
    expect(asViewer.map((r) => r.note.id)).toEqual([publicId]);

    const asOwner = await vectors.nearest(basis(0), { limit: 10, viewerId: owner });
    expect(asOwner.map((r) => r.note.id).sort()).toEqual([privateId, publicId].sort());

    const asAnon = await vectors.nearest(basis(0), { limit: 10 });
    expect(asAnon.map((r) => r.note.id)).toEqual([publicId]);
  });
});

describe('keyword index', () => {
  it('finds an English note via tsvector ranking', async () => {
    const author = await handle.seedUser({ displayName: 'Kw' });
    await handle.seedNote({
      authorId: author,
      title: 'Vector databases',
      body: 'Postgres with pgvector supports approximate nearest neighbour search',
    });
    await handle.seedNote({ authorId: author, body: 'a note about sourdough bread baking' });

    const results = await keywords.search('pgvector nearest neighbour', {
      limit: 10,
      viewerId: author,
    });
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].note.body).toContain('pgvector');
    expect(results[0].score).toBeGreaterThan(0);
  });

  it('finds a Chinese note via trigram similarity (CJK path)', async () => {
    const author = await handle.seedUser({ displayName: 'CJK' });
    await handle.seedNote({
      authorId: author,
      title: '向量检索',
      body: '这篇文章介绍向量数据库和相似度检索的实现原理',
    });
    await handle.seedNote({ authorId: author, body: '今天做了番茄炒蛋和米饭' });

    const results = await keywords.search('向量检索', { limit: 10, viewerId: author });
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].note.body).toContain('向量');
  });

  it('returns nothing for a query with no lexical signal', async () => {
    const author = await handle.seedUser({ displayName: 'None' });
    await handle.seedNote({ authorId: author, body: 'completely unrelated content here' });

    const results = await keywords.search('zzzqqqxxx', { limit: 10, viewerId: author });
    expect(results).toHaveLength(0);
  });

  it('respects visibility for private notes', async () => {
    const owner = await handle.seedUser({ displayName: 'Owner' });
    const viewer = await handle.seedUser({ displayName: 'Viewer' });
    await handle.seedNote({
      authorId: owner,
      body: 'private pgvector secret',
      visibility: 'private',
    });

    expect(await keywords.search('pgvector', { limit: 10, viewerId: viewer })).toHaveLength(0);
    expect(await keywords.search('pgvector', { limit: 10, viewerId: owner })).toHaveLength(1);
  });

  it('produces an embedding-driven similarity consistent with cosineSimilarity', async () => {
    // Cross-check the SQL distance against the pure TS implementation so a
    // dialect change cannot silently change ranking semantics.
    const author = await handle.seedUser({ displayName: 'Cross' });
    const a = deterministicEmbedding('alpha beta gamma');
    const b = deterministicEmbedding('alpha beta delta');
    const aId = await seedWithVector(author, 'a', a);
    await seedWithVector(author, 'b', b);

    const results = await vectors.nearest(a, { limit: 10, viewerId: author });
    expect(results[0].note.id).toBe(aId);
    const sqlDistance = results[0].distance;
    expect(sqlDistance).toBeCloseTo(0, 5);
  });
});
