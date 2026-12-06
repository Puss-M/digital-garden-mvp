import { describe, expect, it } from 'vitest';
import {
  EMBEDDING_DIM,
  cosineSimilarity,
  deterministicEmbedding,
  isValidEmbedding,
} from '@/src/domain/embedding';

describe('deterministicEmbedding', () => {
  it('always produces a unit-length vector of the declared dimension', () => {
    for (const text of ['pgvector', '向量数据库语义检索', 'a b c d e', '']) {
      const v = deterministicEmbedding(text);
      expect(v).toHaveLength(EMBEDDING_DIM);
      let norm = 0;
      for (const x of v) norm += x * x;
      expect(Math.sqrt(norm)).toBeCloseTo(1, 5);
    }
  });

  it('is identical for identical text (reproducible fixtures)', () => {
    expect(Array.from(deterministicEmbedding('sourdough hydration'))).toEqual(
      Array.from(deterministicEmbedding('sourdough hydration')),
    );
  });

  it('places texts sharing tokens closer than unrelated texts', () => {
    const query = deterministicEmbedding('pgvector approximate nearest neighbour index');
    const related = deterministicEmbedding('pgvector nearest neighbour search with an index');
    const unrelated = deterministicEmbedding('sourdough bread oven spring hydration');

    const simRelated = cosineSimilarity(query, related);
    const simUnrelated = cosineSimilarity(query, unrelated);
    expect(simRelated).toBeGreaterThan(simUnrelated);
  });

  it('is case and punctuation insensitive', () => {
    const a = deterministicEmbedding('Vector Database, PGVECTOR!');
    const b = deterministicEmbedding('vector database pgvector');
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);
  });

  it('handles CJK text without whitespace separators', () => {
    const a = deterministicEmbedding('向量数据库用于语义检索');
    const b = deterministicEmbedding('语义检索依赖向量数据库');
    expect(cosineSimilarity(a, b)).toBeGreaterThan(0.3);
  });
});

describe('cosineSimilarity', () => {
  it('returns 1 for identical direction and 0 for orthogonal vectors', () => {
    expect(cosineSimilarity(new Float32Array([1, 0, 0]), new Float32Array([2, 0, 0]))).toBeCloseTo(
      1,
      6,
    );
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBeCloseTo(0, 6);
  });

  it('returns 0 for a zero vector or a dimension mismatch instead of NaN', () => {
    expect(cosineSimilarity(new Float32Array([0, 0]), new Float32Array([1, 1]))).toBe(0);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([1, 0, 0]))).toBe(0);
    expect(cosineSimilarity(new Float32Array([]), new Float32Array([]))).toBe(0);
  });
});

describe('isValidEmbedding', () => {
  it('accepts a normalised vector of the right size', () => {
    expect(isValidEmbedding(deterministicEmbedding('hello world'))).toBe(true);
  });

  it('rejects wrong length, non-float input, non-finite values and zero vectors', () => {
    expect(isValidEmbedding(new Float32Array(3))).toBe(false);
    expect(isValidEmbedding([1, 2, 3])).toBe(false);
    const nan = new Float32Array(EMBEDDING_DIM).fill(Number.NaN);
    expect(isValidEmbedding(nan)).toBe(false);
    expect(isValidEmbedding(new Float32Array(EMBEDDING_DIM))).toBe(false);
  });
});
