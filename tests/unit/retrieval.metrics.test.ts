/**
 * Metrics unit tests.
 *
 * Each metric is checked against a small example worked out by hand, because a
 * metric that is subtly wrong is worse than no metric: it makes a bad retriever
 * look good and nobody notices.
 */
import { describe, expect, it } from 'vitest';
import {
  binaryGrades,
  mean,
  mrr,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  reciprocalRank,
} from '../../src/retrieval/metrics';

describe('recallAtK', () => {
  it('counts found relevant ids over the size of the relevant set', () => {
    const relevant = new Set(['a', 'b', 'c', 'd']);
    // top-3 has a, b -> 2 of 4.
    expect(recallAtK(['a', 'b', 'x'], relevant, 3)).toBeCloseTo(0.5, 12);
    // top-5 adds d -> 3 of 4.
    expect(recallAtK(['a', 'b', 'x', 'y', 'd'], relevant, 5)).toBeCloseTo(0.75, 12);
    // top-1 has a -> 1 of 4.
    expect(recallAtK(['a', 'b', 'x', 'y', 'd'], relevant, 1)).toBeCloseTo(0.25, 12);
  });

  it('is 0 for an empty relevant set', () => {
    expect(recallAtK(['a'], new Set(), 5)).toBe(0);
  });

  it('does not double-count a duplicated id', () => {
    const relevant = new Set(['a', 'b']);
    expect(recallAtK(['a', 'a', 'a'], relevant, 3)).toBeCloseTo(0.5, 12);
  });

  it('is 1 when every relevant id is in the top k', () => {
    expect(recallAtK(['a', 'b'], new Set(['a', 'b']), 10)).toBe(1);
  });

  it('rejects k < 1', () => {
    expect(() => recallAtK(['a'], new Set(['a']), 0)).toThrow(RangeError);
  });
});

describe('precisionAtK', () => {
  it('divides hits by k even when fewer than k were returned', () => {
    // 2 of 5 slots hit; a short list still measures against k.
    expect(precisionAtK(['a', 'b'], new Set(['a', 'b']), 5)).toBeCloseTo(0.4, 12);
  });

  it('is 1 when all k are relevant', () => {
    expect(precisionAtK(['a', 'b', 'c'], new Set(['a', 'b', 'c']), 3)).toBe(1);
  });

  it('is 0 when none are relevant', () => {
    expect(precisionAtK(['x', 'y'], new Set(['a']), 2)).toBe(0);
  });
});

describe('reciprocalRank', () => {
  it('is 1/rank of the first relevant hit', () => {
    expect(reciprocalRank(['a', 'b', 'c'], new Set(['c']))).toBeCloseTo(1 / 3, 12);
    expect(reciprocalRank(['a', 'b'], new Set(['a']))).toBe(1);
  });

  it('is 0 when nothing relevant was retrieved', () => {
    expect(reciprocalRank(['x', 'y'], new Set(['a', 'b']))).toBe(0);
  });
});

describe('mrr', () => {
  it('averages reciprocal rank across queries (hand-computed)', () => {
    // q1: first relevant at rank 1 -> 1;  q2: at rank 2 -> 0.5;  q3: none -> 0
    const queries = [
      { retrieved: ['a', 'x'], relevant: new Set(['a']) },
      { retrieved: ['x', 'a'], relevant: new Set(['a']) },
      { retrieved: ['x', 'y'], relevant: new Set(['z']) },
    ];
    // (1 + 0.5 + 0) / 3 = 0.5
    expect(mrr(queries)).toBeCloseTo(0.5, 12);
  });

  it('skips queries with no relevant ids instead of counting them as 0', () => {
    const queries = [
      { retrieved: ['a'], relevant: new Set(['a']) }, // 1
      { retrieved: ['x'], relevant: new Set<string>() }, // excluded
    ];
    expect(mrr(queries)).toBe(1);
  });

  it('is 0 for an empty query set', () => {
    expect(mrr([])).toBe(0);
  });
});

describe('ndcgAtK', () => {
  it('matches a hand-computed graded example', () => {
    // retrieved [a, x, b]; grades a=2, b=1
    //   DCG  = (2^2-1)/log2(2) + 0 + (2^1-1)/log2(4)
    //        = 3/1 + 0 + 1/2 = 3.5
    //   IDCG(ideal [2,1]) = 3/log2(2) + 1/log2(3)
    //        = 3 + 0.6309297535... = 3.6309297535...
    //   nDCG = 3.5 / 3.6309297535 = 0.963938...
    const grades = new Map([
      ['a', 2],
      ['b', 1],
    ]);
    const expected = 3.5 / (3 + 1 / Math.log2(3));
    expect(ndcgAtK(['a', 'x', 'b'], grades, 10)).toBeCloseTo(expected, 12);
    expect(ndcgAtK(['a', 'x', 'b'], grades, 10)).toBeCloseTo(0.96394, 5);
  });

  it('is 1 when the returned order is already ideal', () => {
    const grades = new Map([
      ['a', 2],
      ['b', 1],
    ]);
    expect(ndcgAtK(['a', 'b'], grades, 10)).toBeCloseTo(1, 12);
  });

  it('scores a worse ordering below a better one', () => {
    const grades = new Map([
      ['a', 2],
      ['b', 1],
    ]);
    const good = ndcgAtK(['a', 'b'], grades, 10);
    const bad = ndcgAtK(['b', 'a'], grades, 10);
    expect(good).toBeGreaterThan(bad);
  });

  it('binary grades behave as ndcg with all rel = 1', () => {
    // retrieved [a, x, b], relevant {a, b}: ideal [1,1]
    //   DCG  = 1/log2(2) + 1/log2(4) = 1 + 0.5 = 1.5
    //   IDCG = 1/log2(2) + 1/log2(3) = 1 + 0.63093 = 1.63093
    const expected = 1.5 / (1 + 1 / Math.log2(3));
    expect(ndcgAtK(['a', 'x', 'b'], binaryGrades(['a', 'b']), 10)).toBeCloseTo(expected, 12);
  });

  it('respects the cut-off k', () => {
    const grades = new Map([['a', 1]]);
    // a is at rank 3; with k=2 it is never seen -> 0.
    expect(ndcgAtK(['x', 'y', 'a'], grades, 2)).toBe(0);
  });

  it('is 0 for an empty grade map', () => {
    expect(ndcgAtK(['a'], new Map(), 10)).toBe(0);
  });

  it('ignores duplicate ids (no double credit)', () => {
    const grades = new Map([['a', 1]]);
    const single = ndcgAtK(['a', 'x'], grades, 10);
    const duplicated = ndcgAtK(['a', 'a'], grades, 10);
    expect(duplicated).toBeCloseTo(single, 12);
  });
});

describe('mean', () => {
  it('averages values and returns 0 for an empty sample', () => {
    expect(mean([1, 2, 3])).toBeCloseTo(2, 12);
    expect(mean([])).toBe(0);
  });
});
