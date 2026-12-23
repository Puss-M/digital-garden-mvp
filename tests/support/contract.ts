/**
 * Contract for the test database harness.
 *
 * Implemented by the data-layer agent in `tests/support/db.ts`. Every
 * integration test in the repo depends on this signature, so it is pinned here.
 */
import type { SqlClient } from '../../src/domain/ports';

export interface TestDb {
  db: SqlClient;
  /** Seed a user and return its id. */
  seedUser(input?: { email?: string; displayName?: string }): Promise<string>;
  /** Seed a note; embedding is derived deterministically from the body. */
  seedNote(input: {
    authorId: string;
    body: string;
    title?: string | null;
    tags?: string[];
    visibility?: 'public' | 'private';
  }): Promise<string>;
  reset(): Promise<void>;
  dispose(): Promise<void>;
}
