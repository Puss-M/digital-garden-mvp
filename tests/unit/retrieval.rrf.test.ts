/**
 * RRF unit tests.
 *
 * The load-bearing test is a hand-computed example: the expected scores are
 * written out as literals and asserted exactly (within float tolerance), so a
 * refactor that quietly changes the formula fails here rather than silently
 * shifting every downstream ranking.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RRF_K, fuseRankings, type WeightedRanking } from '../../src/retrieval/rrf';

describe('fuseRankings', () => {
  it('matches a hand-computed two-list example (k=60, weight 1)', () => {
    // List A = [a, b, c] ranked; List B = [b, a].
    const rankings: WeightedRanking[] = [
      { weight: 1, items: [{ id: 'a', score: 9 }, { id: 'b', score: 5 }, { id: 'c', score: 1 }] },
      { weight: 1, items: [{ id: 'b', score: 0.9 }, { id: 'a', score: 0.8 }] },
    ];

    // a: 1/61 + 1/62 = 0.03252247...
    // b: 1/62 + 1/61 = 0.03252247...  (identical: a and b tie)
    // c: 1/63        = 0.01587301...
    const expected = {
      a: 1 / 61 + 1 / 62,
      b: 1 / 62 + 1 / 61,
      c: 1 / 63,
    };

    const fused = fuseRankings(rankings);

    // Tie between a and b is broken by id ascending, so a precedes b despite
    // both lists ranking b first in one of them.
    expect(fused.map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(fused[0].score).toBeCloseTo(expected.a, 12);
    expect(fused[1].score).toBeCloseTo(expected.b, 12);
    expect(fused[2].score).toBeCloseTo(expected.c, 12);
  });

  it('applies weights multiplicatively (hand-computed)', () => {
    // Vector weight 0.65, keyword 0.35 — the orchestrator's constants.
    const rankings: WeightedRanking[] = [
      { weight: 0.65, items: [{ id: 'v', score: 1 }] },
      { weight: 0.35, items: [{ id: 'k', score: 1 }] },
    ];
    const fused = fuseRankings(rankings);
    const byId = new Map(fused.map((f) => [f.id, f.score]));
    expect(byId.get('v')).toBeCloseTo(0.65 / 61, 12);
    expect(byId.get('k')).toBeCloseTo(0.35 / 61, 12);
    expect(fused[0].id).toBe('v'); // heavier signal ranks first
  });

  it('sums contributions for ids present in both lists', () => {
    const rankings: WeightedRanking[] = [
      { weight: 1, items: [{ id: 'x', score: 3 }] },
      { weight: 1, items: [{ id: 'x', score: 2 }] },
    ];
    const fused = fuseRankings(rankings);
    expect(fused).toHaveLength(1);
    expect(fused[0].score).toBeCloseTo(2 / 61, 12);
  });

  it('handles empty lists and zero-weight signals without NaNs', () => {
    const fused = fuseRankings([
      { weight: 1, items: [] },
      { weight: 0, items: [{ id: 'ignored', score: 5 }] },
      { weight: 1, items: [{ id: 'only', score: 1 }] },
    ]);
    expect(fused.map((f) => f.id)).toEqual(['only']);
    expect(Number.isFinite(fused[0].score)).toBe(true);
  });

  it('returns [] for no rankings at all', () => {
    expect(fuseRankings([])).toEqual([]);
  });

  it('de-duplicates a repeated id inside one list (keeps its best rank once)', () => {
    // A duplicated row must not be paid for twice; the first occurrence wins.
    const fused = fuseRankings([
      { weight: 1, items: [{ id: 'dup', score: 9 }, { id: 'dup', score: 9 }] },
    ]);
    expect(fused).toHaveLength(1);
    expect(fused[0].score).toBeCloseTo(1 / 61, 12);
  });

  it('breaks full ties by id ascending, deterministically', () => {
    const tied = fuseRankings([
      {
        weight: 1,
        items: [
          { id: 'zeta', score: 5 },
          { id: 'alpha', score: 5 },
          { id: 'mike', score: 5 },
        ],
      },
    ]);
    expect(tied.map((f) => f.id)).toEqual(['alpha', 'mike', 'zeta']);
  });

  it('is independent of input list order (fusion is commutative)', () => {
    const a: WeightedRanking = { weight: 1, items: [{ id: 'p', score: 3 }, { id: 'q', score: 1 }] };
    const b: WeightedRanking = { weight: 1, items: [{ id: 'q', score: 2 }] };
    const forward = fuseRankings([a, b]);
    const reversed = fuseRankings([b, a]);
    expect(reverseStable(forward)).toEqual(reverseStable(reversed));
  });

  it('k=0 degenerates to plain reciprocal rank', () => {
    const fused = fuseRankings([{ weight: 1, items: [{ id: 'one', score: 1 }, { id: 'two', score: 0.5 }] }], 0);
    expect(fused[0].score).toBeCloseTo(1, 12); // rank 1 -> 1/(0+1)
    expect(fused[1].score).toBeCloseTo(0.5, 12); // rank 2 -> 1/(0+2)
  });

  it('defaults to k=60', () => {
    expect(DEFAULT_RRF_K).toBe(60);
  });

  it('rejects a negative or non-finite k', () => {
    expect(() => fuseRankings([], -1)).toThrow(RangeError);
    expect(() => fuseRankings([], Number.NaN)).toThrow(RangeError);
  });

  it('rejects a negative weight rather than silently corrupting the ranking', () => {
    expect(() => fuseRankings([{ weight: -1, items: [] }])).toThrow(RangeError);
    expect(() => fuseRankings([{ weight: Number.POSITIVE_INFINITY, items: [] }])).toThrow(RangeError);
  });

  it('ignores items with an empty or non-string id', () => {
    const fused = fuseRankings([
      { weight: 1, items: [{ id: '', score: 9 }, { id: 'keep', score: 1 }] },
    ]);
    expect(fused.map((f) => f.id)).toEqual(['keep']);
  });
});

/** Compare two fused lists ignoring summation-order noise in the scores. */
function reverseStable(items: { id: string; score: number }[]): string {
  return items.map((f) => `${f.id}:${f.score.toFixed(9)}`).join('|');
}
