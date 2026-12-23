/**
 * MMR unit tests.
 *
 * Vectors are hand-built 2-D points so every similarity is an exact, obvious
 * number (unit vectors along the axes, or the 45-degree diagonal), which lets the
 * assertions state *why* a candidate wins instead of trusting the implementation.
 */
import { describe, expect, it } from 'vitest';
import { selectMMR, type MmrCandidate } from '../../src/retrieval/mmr';

const unit = (x: number, y: number): Float32Array => {
  const n = Math.hypot(x, y) || 1;
  return new Float32Array([x / n, y / n]);
};

describe('selectMMR', () => {
  it('lambda = 1 reduces to pure relevance ordering', () => {
    const candidates: MmrCandidate[] = [
      { id: 'low', score: 0.2, vector: unit(1, 0) },
      { id: 'high', score: 0.9, vector: unit(1, 0) }, // same direction as low
      { id: 'mid', score: 0.5, vector: unit(0, 1) },
    ];
    const selected = selectMMR(candidates, { lambda: 1, limit: 3 });
    // With no diversity term, order is exactly score desc.
    expect(selected.map((s) => s.id)).toEqual(['high', 'mid', 'low']);
  });

  it('pushes a near-duplicate behind a distinct candidate (lambda = 0.5)', () => {
    // 'dup' is slightly more relevant but points the same way as 'leader';
    // 'fresh' is a little less relevant but orthogonal. Diversification should
    // swap the order that pure relevance would give.
    const candidates: MmrCandidate[] = [
      { id: 'leader', score: 1.0, vector: unit(1, 0) },
      { id: 'dup', score: 0.99, vector: unit(1, 1.0e-4) }, // ~identical direction
      { id: 'fresh', score: 0.6, vector: unit(0, 1) },
    ];

    const byRelevance = [...candidates].sort((a, b) => b.score - a.score).map((c) => c.id);
    expect(byRelevance.slice(0, 2)).toEqual(['leader', 'dup']); // relevance says dup second

    const diversified = selectMMR(candidates, { lambda: 0.5, limit: 3 });
    expect(diversified.map((s) => s.id)).toEqual(['leader', 'fresh', 'dup']);
    // The penalty on dup is real and large (similarity ~1), so it is disclosed.
    const dup = diversified.find((s) => s.id === 'dup');
    expect(dup?.maxSimilarityToSelected).toBeCloseTo(1, 3);
  });

  it('keeps the leader first at the documented lambda = 0.7', () => {
    // At 0.7 the first pick is always the relevance leader (nothing selected yet,
    // penalty 0), which is the property that keeps a strong top-1 intact.
    const candidates: MmrCandidate[] = [
      { id: 'a', score: 0.9, vector: unit(1, 0) },
      { id: 'b', score: 0.95, vector: unit(1, 0.01) },
      { id: 'c', score: 0.4, vector: unit(0, 1) },
    ];
    const selected = selectMMR(candidates, { lambda: 0.7, limit: 3 });
    expect(selected[0].id).toBe('b'); // highest score
    expect(selected[0].maxSimilarityToSelected).toBe(0);
  });

  it('is monotone in lambda: lower lambda increases diversity', () => {
    // Two tight clusters: {a1,a2,a3} around +x, {b1,b2} around +y.
    const candidates: MmrCandidate[] = [
      { id: 'a1', score: 0.9, vector: unit(1, 0) },
      { id: 'a2', score: 0.89, vector: unit(1, 0.02) },
      { id: 'a3', score: 0.88, vector: unit(1, 0.04) },
      { id: 'b1', score: 0.7, vector: unit(0, 1) },
      { id: 'b2', score: 0.69, vector: unit(0.02, 1) },
    ];
    const pure = selectMMR(candidates, { lambda: 1, limit: 2 }).map((s) => s.id);
    const diverse = selectMMR(candidates, { lambda: 0.3, limit: 2 }).map((s) => s.id);
    // Pure relevance takes both from the a-cluster; diversity reaches for b.
    expect(pure).toEqual(['a1', 'a2']);
    expect(diverse).toContain('a1');
    expect(diverse.some((id) => id.startsWith('b'))).toBe(true);
  });

  it('respects limit and never returns more than the input size', () => {
    const candidates: MmrCandidate[] = [
      { id: 'x', score: 0.5, vector: unit(1, 0) },
      { id: 'y', score: 0.4, vector: unit(0, 1) },
    ];
    expect(selectMMR(candidates, { lambda: 0.7, limit: 10 })).toHaveLength(2);
    expect(selectMMR(candidates, { lambda: 0.7, limit: 1 })).toHaveLength(1);
    expect(selectMMR(candidates, { lambda: 0.7, limit: 0 })).toEqual([]);
    expect(selectMMR([], { lambda: 0.7, limit: 5 })).toEqual([]);
  });

  it('does not mutate its inputs', () => {
    const candidates: MmrCandidate[] = [
      { id: 'a', score: 0.5, vector: unit(1, 0) },
      { id: 'b', score: 0.4, vector: unit(0, 1) },
    ];
    const snapshot = candidates.map((c) => ({ id: c.id, score: c.score }));
    selectMMR(candidates, { lambda: 0.5, limit: 2 });
    expect(candidates.map((c) => ({ id: c.id, score: c.score }))).toEqual(snapshot);
  });

  it('is deterministic under exact score ties (tie-break by id)', () => {
    const candidates: MmrCandidate[] = [
      { id: 'm', score: 0.5, vector: unit(1, 0) },
      { id: 'a', score: 0.5, vector: unit(0, 1) },
      { id: 'z', score: 0.5, vector: unit(1, 1) },
    ];
    // First pick has no penalty, so ties among equal scores resolve to 'a'.
    const first = selectMMR(candidates, { lambda: 0.7, limit: 1 });
    expect(first[0].id).toBe('a');
  });

  it('throws on an empty vector rather than returning garbage', () => {
    const candidates: MmrCandidate[] = [
      { id: 'ok', score: 0.5, vector: unit(1, 0) },
      { id: 'empty', score: 0.4, vector: new Float32Array(0) },
    ];
    expect(() => selectMMR(candidates, { lambda: 0.7, limit: 2 })).toThrow(TypeError);
  });

  it('throws on a non-finite vector component', () => {
    const candidates: MmrCandidate[] = [{ id: 'bad', score: 0.5, vector: new Float32Array([1, Number.NaN]) }];
    expect(() => selectMMR(candidates, { lambda: 0.7, limit: 1 })).toThrow(TypeError);
  });

  it('throws on mismatched vector dimensions', () => {
    const candidates: MmrCandidate[] = [
      { id: 'a', score: 0.5, vector: new Float32Array([1, 0]) },
      { id: 'b', score: 0.4, vector: new Float32Array([1, 0, 0]) },
    ];
    expect(() => selectMMR(candidates, { lambda: 0.7, limit: 2 })).toThrow(TypeError);
  });

  it('throws on duplicate candidate ids', () => {
    const candidates: MmrCandidate[] = [
      { id: 'same', score: 0.5, vector: unit(1, 0) },
      { id: 'same', score: 0.4, vector: unit(0, 1) },
    ];
    expect(() => selectMMR(candidates, { lambda: 0.7, limit: 2 })).toThrow(TypeError);
  });

  it('rejects lambda outside [0, 1]', () => {
    const candidates: MmrCandidate[] = [{ id: 'a', score: 0.5, vector: unit(1, 0) }];
    expect(() => selectMMR(candidates, { lambda: 1.5, limit: 1 })).toThrow(RangeError);
    expect(() => selectMMR(candidates, { lambda: -0.1, limit: 1 })).toThrow(RangeError);
  });
});
