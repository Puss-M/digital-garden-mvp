/**
 * Container construction for route-level integration tests.
 *
 * Routes read services from the module-level container, so the only way to test
 * them against a real database without module mocking is to inject one built
 * from the PGlite test database. That is exactly what `setContainerForTests`
 * exists for — this helper is the one place that knows how to assemble it.
 *
 * Not a `.test.ts` file on purpose: vitest must not try to run it.
 */
import { createNoteRepository } from '../../src/db/note-repository';
import { createVectorIndex } from '../../src/db/vector-index';
import { createKeywordIndex } from '../../src/db/keyword-index';
import { createGraphRepository } from '../../src/db/graph-repository';
import { createContainer, type Container, type DataLayerBundle } from '../../src/server/container';
import { createOfflineEmbeddingProvider } from '../../src/server/embedding-providers';
import { createMemoryRateLimiter } from '../../src/lib/rate-limit';
import { loadEnv } from '../../src/lib/env';
import type { TestDbHandle } from '../support/db';

/**
 * Builds a container whose data layer is the portable PGlite dialect.
 *
 * Rate limiters are the memory implementation: the SQL limiter is exercised by
 * its own test, and using it here would couple every auth/notes assertion to
 * time-dependent token refill. A fresh limiter per container also means tests do
 * not throttle each other.
 */
export function buildTestContainer(handle: TestDbHandle): Container {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_VERSION: 'test',
    // portable + no DATABASE_URL is the embedded mode; the data layer factory
    // is bypassed here because the handle already owns a migrated client.
    SQL_DIALECT: 'portable',
  });

  // Assemble the same repositories the production factory would, around the
  // handle's already-migrated client. This mirrors `buildRepositories` in
  // src/db/index.ts intentionally: the production entry point boots its own
  // singleton and cannot be pointed at a per-suite database.
  const bundle: DataLayerBundle = {
    db: handle.db,
    notes: createNoteRepository(handle.db, handle.dialect),
    vectors: createVectorIndex(handle.db, handle.dialect),
    keywords: createKeywordIndex(handle.db, handle.dialect),
    graph: createGraphRepository(handle.db),
  };

  const container = createContainer(bundle, createOfflineEmbeddingProvider(), env);

  return {
    ...container,
    limiters: {
      read: createMemoryRateLimiter({ capacity: 1000, refillPerSec: 1000 }),
      write: createMemoryRateLimiter({ capacity: 1000, refillPerSec: 1000 }),
      auth: createMemoryRateLimiter({ capacity: 1000, refillPerSec: 1000 }),
    },
  };
}

/** A request builder that sets the headers a browser would send. */
export function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Extracts a named Set-Cookie value from a response, without a cookie library. */
export function cookieValue(response: Response, name: string): string | undefined {
  const candidates = response.headers.getSetCookie?.() ?? [];
  for (const raw of candidates) {
    const [pair] = raw.split(';');
    const eq = pair.indexOf('=');
    if (eq !== -1 && pair.slice(0, eq).trim() === name) {
      return pair.slice(eq + 1).trim();
    }
  }
  return undefined;
}
