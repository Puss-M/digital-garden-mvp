/**
 * Embedding providers.
 *
 * Three requirements collide here: the system must run with no paid key (CI,
 * offline demo), must talk to a real OpenAI-compatible model in production, and
 * must degrade predictably when that remote endpoint misbehaves. So the port
 * has two implementations and a factory, and the remote one owns its own
 * resilience (timeout, one retry, circuit breaker) rather than pushing that
 * concern onto every caller.
 */
import { z } from 'zod';
import type { Env } from '../lib/env';
import { logger } from '../lib/logger';
import { metrics } from '../lib/metrics';
import {
  EmbeddingError,
  deterministicEmbedding,
  isValidEmbedding,
  type EmbeddingProvider,
} from '../domain/embedding';
import { EMBEDDING_DIM, EMBEDDING_MODEL } from '../domain/types';

export const OFFLINE_PROVIDER_ID = 'offline-hash';

/** Deterministic, zero-dependency, identical for identical text. Used in dev/CI. */
export function createOfflineEmbeddingProvider(): EmbeddingProvider {
  return {
    id: OFFLINE_PROVIDER_ID,
    dim: EMBEDDING_DIM,
    async embed(text) {
      return deterministicEmbedding(text, EMBEDDING_DIM);
    },
    async embedBatch(texts) {
      return texts.map((text) => deterministicEmbedding(text, EMBEDDING_DIM));
    },
  };
}

// --- remote provider -------------------------------------------------------

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 2;
const BREAKER_THRESHOLD = 3;
const BREAKER_OPEN_MS = 30_000;

const embeddingResponseSchema = z.object({
  data: z
    .array(
      z.object({
        embedding: z.array(z.number().finite()),
        index: z.number().int().nonnegative().optional(),
      }),
    )
    .min(1),
});

export interface HttpProviderOptions {
  url: string;
  key?: string;
  model?: string;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injected clock for breaker tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type BreakerState = 'closed' | 'open' | 'half-open';

export function createHttpEmbeddingProvider(opts: HttpProviderOptions): EmbeddingProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const model = opts.model ?? EMBEDDING_MODEL;

  let state: BreakerState = 'closed';
  let consecutiveFailures = 0;
  let openedAtMs = 0;

  function breakerAllows(): boolean {
    if (state === 'open' && now() - openedAtMs >= BREAKER_OPEN_MS) {
      // Half-open: let a single probe through. A success closes the breaker; a
      // failure re-opens it for a full window. This is what stops a dead
      // upstream from costing every request a full 8 s timeout * 2 attempts.
      state = 'half-open';
      return true;
    }
    return state !== 'open';
  }

  function recordSuccess(): void {
    consecutiveFailures = 0;
    state = 'closed';
  }

  function recordFailure(reason: unknown): void {
    consecutiveFailures += 1;
    metrics.embeddingFailures.inc();
    if (state === 'half-open' || consecutiveFailures >= BREAKER_THRESHOLD) {
      state = 'open';
      openedAtMs = now();
    }
    logger.warn({ provider: 'http', failures: consecutiveFailures, reason }, 'embedding request failed');
  }

  async function attempt(texts: string[]): Promise<Float32Array[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(opts.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}),
        },
        body: JSON.stringify({ model, input: texts }),
        signal: controller.signal,
      });

      if (!response.ok) {
        // 429 and 5xx are retryable; 4xx (bad key, bad model) is not, and
        // retrying it only wastes the caller's latency budget.
        const retryable = response.status === 429 || response.status >= 500;
        throw new EmbeddingHttpError(response.status, retryable, `embedding API returned ${response.status}`);
      }

      const json: unknown = await response.json();
      return parseAndValidate(json, texts.length);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    id: 'http',
    dim: EMBEDDING_DIM,
    async embed(text) {
      const [vector] = await this.embedBatch([text]);
      return vector;
    },
    async embedBatch(texts) {
      if (texts.length === 0) return [];
      if (!breakerAllows()) {
        throw new EmbeddingError('embedding provider circuit is open');
      }

      let lastError: unknown;
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        try {
          const vectors = await attempt(texts);
          recordSuccess();
          return vectors;
        } catch (err) {
          lastError = err;
          const retryable = !(err instanceof EmbeddingHttpError) || err.retryable;
          if (!retryable || i === MAX_ATTEMPTS - 1) break;
          // Jittered backoff: a fixed delay synchronises every client's retry
          // into a thundering herd against an upstream that is already failing.
          await sleep(100 + Math.floor(Math.random() * 200));
        }
      }
      recordFailure(lastError);
      throw new EmbeddingError('embedding request failed', lastError);
    },
  };
}

class EmbeddingHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'EmbeddingHttpError';
  }
}

/**
 * Shape + semantics validation.
 *
 * Two separate checks: the wire shape via zod (so a proxy returning an HTML
 * error page fails with a clear message instead of `undefined.length`), and the
 * vector semantics via `isValidEmbedding` (right dimension, finite, non-zero).
 * A model or endpoint swap that silently changes dimension must fail loudly
 * here rather than poison the vector index with incomparable rows.
 */
function parseAndValidate(json: unknown, expected: number): Float32Array[] {
  const parsed = embeddingResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new EmbeddingError('embedding API returned an unexpected shape', parsed.error.issues);
  }
  if (parsed.data.data.length !== expected) {
    throw new EmbeddingError(
      `embedding API returned ${parsed.data.data.length} vectors for ${expected} inputs`,
    );
  }
  const vectors = parsed.data.data
    .slice()
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((item) => Float32Array.from(item.embedding));

  for (const vector of vectors) {
    // Read the length before the predicate: `isValidEmbedding` is a type guard,
    // so the false branch narrows `vector` to `never` and `vector.length`
    // becomes unreadable — precisely in the error message that needs it.
    const receivedDim = vector.length;
    if (!isValidEmbedding(vector)) {
      throw new EmbeddingError(
        `embedding dimension mismatch: expected ${EMBEDDING_DIM}, got ${receivedDim}`,
      );
    }
  }
  return vectors;
}

/** Selects the provider from configuration; one place decides, everywhere else asks. */
export function createEmbeddingProvider(config: Pick<Env, 'EMBEDDING_PROVIDER' | 'EMBEDDING_HTTP_URL' | 'EMBEDDING_HTTP_KEY' | 'EMBEDDING_MODEL'>): EmbeddingProvider {
  if (config.EMBEDDING_PROVIDER === 'http') {
    if (!config.EMBEDDING_HTTP_URL) {
      // env validation already enforces this; kept as a defensive invariant so
      // this module is safe to call with a hand-built object in tests.
      throw new Error('EMBEDDING_PROVIDER=http requires EMBEDDING_HTTP_URL');
    }
    return createHttpEmbeddingProvider({
      url: config.EMBEDDING_HTTP_URL,
      key: config.EMBEDDING_HTTP_KEY,
      model: config.EMBEDDING_MODEL,
    });
  }
  return createOfflineEmbeddingProvider();
}
