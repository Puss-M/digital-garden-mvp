/**
 * Token-bucket rate limiting.
 *
 * Two implementations behind one interface: an in-memory bucket for tests and
 * single-process dev, and a SQL bucket that is correct across processes.
 *
 * Why atomicity matters here: the naive implementation reads `tokens`, adds the
 * elapsed refill, compares to the cost, writes back. Two requests interleaving
 * between the read and the write both observe the same `tokens` and both
 * succeed, so a limit of 10/min lets 20 through — the exact failure a limiter
 * exists to prevent. The SQL below does the refill, the comparison and the
 * decrement inside a single `insert ... on conflict do update ... returning`,
 * which Postgres executes under a row lock. There is no window between the read
 * and the write for a second transaction to slip into.
 */
import type { SqlClient } from '../domain/ports';

export interface RateLimitResult {
  allowed: boolean;
  /** 0 when allowed; otherwise the wait before the next token is available. */
  retryAfterMs: number;
  /** Whole tokens left after this call (never negative). */
  remaining: number;
}

export interface RateLimiter {
  take(key: string, cost?: number): Promise<RateLimitResult>;
}

export interface BucketOptions {
  /** Burst size: the most tokens a key can accumulate. */
  capacity: number;
  /** Sustained rate. */
  refillPerSec: number;
}

/**
 * Builds the result from the balance *after* the call and whether the spend
 * succeeded.
 *
 * A denied call refills the bucket but spends nothing, so the deficit is
 * `cost - balance`. Deriving retryAfter from a negative post-take balance would
 * understate the wait: the caller would sit out the quoted time and still be
 * denied. Debt is never accumulated, which also means a burst of abuse cannot
 * starve the key for hours after it should have recovered.
 */
function toResult(balanceAfter: number, spent: boolean, cost: number, refillPerSec: number): RateLimitResult {
  return {
    allowed: spent,
    retryAfterMs: spent ? 0 : Math.ceil(((cost - balanceAfter) / refillPerSec) * 1000),
    remaining: Math.max(0, Math.floor(balanceAfter)),
  };
}

export function createMemoryRateLimiter(opts: BucketOptions): RateLimiter {
  if (opts.capacity <= 0 || opts.refillPerSec <= 0) {
    throw new Error('rate limiter requires positive capacity and refillPerSec');
  }
  const buckets = new Map<string, { tokens: number; updatedAtMs: number }>();

  return {
    async take(key, cost = 1) {
      const now = Date.now();
      const existing = buckets.get(key);
      const refilled = existing
        ? Math.min(opts.capacity, existing.tokens + ((now - existing.updatedAtMs) / 1000) * opts.refillPerSec)
        : opts.capacity;

      const spent = refilled >= cost;
      const after = spent ? refilled - cost : refilled;
      buckets.set(key, { tokens: after, updatedAtMs: now });
      return toResult(after, spent, cost, opts.refillPerSec);
    },
  };
}

/**
 * Atomic SQL bucket.
 *
 * $1 bucket_key, $2 capacity, $3 cost, $4 refill_per_sec.
 *
 * Atomicity, precisely: the refill is computed from a `select ... for update`,
 * which takes the row lock for the remainder of this statement. A concurrent
 * request blocks there until the first commits, then re-reads the *committed*
 * balance (Postgres re-evaluates the row after acquiring the lock in READ
 * COMMITTED). The upsert that follows runs in the same transaction, so the
 * whole read-compute-write is one indivisible step. Splitting it into a JS
 * read and a JS write is what would let two requests both see 1 token and both
 * spend it.
 *
 * `spent` is returned by SQL rather than inferred from the balance: "denied
 * with 0.4 tokens left" and "allowed, spent, with 0.4 left" are numerically
 * identical, so guessing would fabricate wrong retryAfter values.
 *
 * Cold start: two *first-ever* requests for one key both observe no row (there
 * is nothing to lock) and both insert; the loser's `on conflict` writes the
 * same intended value. The worst case is one extra token granted exactly once
 * per key, never per request — an acceptable trade for never blocking on a
 * missing row.
 */
const TAKE_SQL = `
with calc as (
  select coalesce(
    (
      select least(
        $2::double precision,
        tokens + $4::double precision * extract(epoch from (now() - updated_at))
      )
      from rate_limit_buckets
      where bucket_key = $1
      for update
    ),
    $2::double precision
  ) as available
),
upsert as (
  insert into rate_limit_buckets (bucket_key, tokens, updated_at)
  select
    $1,
    case when available >= $3::double precision then available - $3::double precision else available end,
    now()
  from calc
  on conflict (bucket_key) do update set
    tokens = excluded.tokens,
    updated_at = now()
  returning tokens
)
select u.tokens, (c.available >= $3::double precision) as spent
  from upsert u, calc c;
`;

export function createSqlRateLimiter(db: SqlClient, opts: BucketOptions): RateLimiter {
  if (opts.capacity <= 0 || opts.refillPerSec <= 0) {
    throw new Error('rate limiter requires positive capacity and refillPerSec');
  }
  return {
    async take(key, cost = 1) {
      const result = await db.query<{ tokens: number; spent: boolean }>(TAKE_SQL, [
        key,
        opts.capacity,
        cost,
        opts.refillPerSec,
      ]);
      const row = result.rows[0];
      if (!row) {
        // Should be unreachable (the statement always returns the upserted
        // row); if it happens, deny rather than silently unlimit the caller.
        return { allowed: false, retryAfterMs: 1000, remaining: 0 };
      }
      // pg and PGlite both hand back a real boolean for a boolean column, but
      // this value decides whether a request is allowed, so it is narrowed from
      // unknown rather than trusted: a driver that ever returned "false" as a
      // string would otherwise read as truthy.
      const balance = Number(row.tokens);
      const spent = row.spent === true;
      return toResult(balance, spent, cost, opts.refillPerSec);
    },
  };
}
