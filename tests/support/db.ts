/**
 * Test database harness.
 *
 * Wires the real data layer against an in-memory PGlite instance with the
 * portable dialect, so integration tests exercise real SQL, real transactions
 * and real index behaviour with no network and no container.
 *
 * The shared singleton in `src/db/index.ts` is bypassed on purpose: each suite
 * needs its own isolated database, and a failed test must not leak state into
 * the next one.
 */
import type { SqlClient } from '../../src/domain/ports';
import type { TestDb } from './contract';
import { createPgliteClient } from '../../src/db/sql-client';
import { migrate } from '../../src/db/migrate';
import { portableDialect } from '../../src/db/dialect';
import { deterministicEmbedding } from '../../src/domain/embedding';
import { toTextArrayLiteral } from '../../src/db/sql-fragments';

export interface TestDbHandle extends TestDb {
  /** Repository factory convenience so tests do not import the factory each time. */
  readonly dialect: typeof portableDialect;
}

function embeddingText(input: {
  body: string;
  title?: string | null;
  tags?: string[];
}): string {
  return [input.title ?? '', input.body, ...(input.tags ?? [])]
    .filter((part) => part !== '')
    .join(' ');
}

export async function createTestDb(): Promise<TestDbHandle> {
  const db: SqlClient = await createPgliteClient();
  await migrate(db, portableDialect);

  async function seedUser(
    input: { email?: string; displayName?: string } = {},
  ): Promise<string> {
    const email = input.email ?? `user-${crypto.randomUUID()}@example.test`;
    const displayName = input.displayName ?? 'Test User';
    const res = await db.query<{ id: string }>(
      `insert into users (email, display_name, password_hash)
       values ($1, $2, $3)
       returning id`,
      [email, displayName, 'x'],
    );
    const row = res.rows[0];
    if (!row) throw new Error('seedUser returned no row');
    return row.id;
  }

  async function seedNote(input: {
    authorId: string;
    body: string;
    title?: string | null;
    tags?: string[];
    visibility?: 'public' | 'private';
  }): Promise<string> {
    const vector = deterministicEmbedding(embeddingText(input));
    const res = await db.query<{ id: string }>(
      `insert into notes (author_id, title, body, tags, visibility, embedding)
       values ($1, $2, $3, $4::text[], $5, $6::${portableDialect.embeddingType})
       returning id`,
      [
        input.authorId,
        input.title ?? null,
        input.body,
        toTextArrayLiteral(input.tags ?? []),
        input.visibility ?? 'public',
        portableDialect.encodeVector(vector),
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('seedNote returned no row');
    return row.id;
  }

  async function reset(): Promise<void> {
    // Cascade clears notes/sessions via FKs; rate-limit and layout tables have
    // no FKs, so they are truncated explicitly.
    await db.exec(
      `truncate table graph_layouts, rate_limit_buckets, sessions, notes, users cascade`,
    );
  }

  async function dispose(): Promise<void> {
    await db.close();
  }

  return { db, dialect: portableDialect, seedUser, seedNote, reset, dispose };
}
