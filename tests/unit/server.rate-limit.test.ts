/**
 * Token-bucket rate limiter (memory implementation).
 *
 * The behaviour under test is the *rate*, not the storage: a burst is allowed
 * up to capacity, sustained calls refill at the configured rate, and the
 * retryAfter hint is honest about how long the wait actually is. Fake timers
 * are used so the assertions are about arithmetic, not about sleeping.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRateLimiter } from '../../src/lib/rate-limit';

describe('createMemoryRateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows exactly `capacity` calls, then denies', async () => {
    const limiter = createMemoryRateLimiter({ capacity: 3, refillPerSec: 1 });

    const results = [];
    for (let i = 0; i < 3; i++) results.push(await limiter.take('k'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0]);

    const denied = await limiter.take('k');
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
  });

  it('refills over time and allows again once a token accrues', async () => {
    const limiter = createMemoryRateLimiter({ capacity: 2, refillPerSec: 1 });
    await limiter.take('k');
    await limiter.take('k');

    // 500 ms is not enough for a whole token at 1/s.
    vi.advanceTimersByTime(500);
    expect((await limiter.take('k')).allowed).toBe(false);

    // One second since the last update is exactly one token.
    vi.advanceTimersByTime(500);
    expect((await limiter.take('k')).allowed).toBe(true);
  });

  it('caps refill at capacity and never accumulates a surplus', async () => {
    const limiter = createMemoryRateLimiter({ capacity: 3, refillPerSec: 10 });
    // Idle for a minute: 600 tokens would accrue uncapped.
    vi.advanceTimersByTime(60_000);
    const burst = [];
    for (let i = 0; i < 3; i++) burst.push(await limiter.take('k'));
    expect(burst.every((r) => r.allowed)).toBe(true);
    expect((await limiter.take('k')).allowed).toBe(false);
  });

  it('reports a sane retryAfterMs that matches the refill duration', async () => {
    // 0.5 tokens/s -> one token takes 2000 ms.
    const limiter = createMemoryRateLimiter({ capacity: 1, refillPerSec: 0.5 });
    await limiter.take('k');
    const denied = await limiter.take('k');
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(2000);
    // And the hint is honest: waiting it out allows the next call.
    vi.advanceTimersByTime(denied.retryAfterMs);
    expect((await limiter.take('k')).allowed).toBe(true);
  });

  it('isolates keys from one another', async () => {
    const limiter = createMemoryRateLimiter({ capacity: 1, refillPerSec: 1 });
    expect((await limiter.take('a')).allowed).toBe(true);
    expect((await limiter.take('a')).allowed).toBe(false);
    expect((await limiter.take('b')).allowed).toBe(true);
  });

  it('charges a higher cost against the bucket', async () => {
    const limiter = createMemoryRateLimiter({ capacity: 5, refillPerSec: 1 });
    expect((await limiter.take('k', 3)).remaining).toBe(2);
    expect((await limiter.take('k', 3)).allowed).toBe(false);
  });

  it('rejects nonsensical configuration', () => {
    expect(() => createMemoryRateLimiter({ capacity: 0, refillPerSec: 1 })).toThrow();
    expect(() => createMemoryRateLimiter({ capacity: 1, refillPerSec: 0 })).toThrow();
  });
});
