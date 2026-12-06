/**
 * Vector index.
 *
 * Ordering is done by `dialect.distanceExpr`, which is index-backed in
 * production (`<=>` + HNSW) and exact-by-design in the portable dialect
 * (plpgsql `cosine_distance` over `real[]`). The portable path deliberately
 * lacks an index: it exists for tests and offline dev with tiny datasets, and
 * an `ORDER BY` over an unindexed expression there is a full scan of a few
 * rows, not a production query.
 */
import type { SqlClient, StoredNote, VectorIndex } from '../domain/ports';
import { toStoredNote } from './row-mapping';
import type { NoteRow } from './row-mapping';
import type { Dialect } from './dialect';
import {
  ParamList,
  STORED_NOTE_COLUMNS,
  clampLimit,
  scopePredicate,
} from './sql-fragments';

export function createVectorIndex(
  db: SqlClient,
  dialect: Dialect,
): VectorIndex {
  async function nearest(
    embedding: Float32Array,
    opts: { limit: number; viewerId?: string; authorId?: string },
  ): Promise<{ note: StoredNote; distance: number }[]> {
    const p = new ParamList();
    const encoded = p.add(dialect.encodeVector(embedding));
    const where = scopePredicate(p, {
      viewerId: opts.viewerId,
      authorId: opts.authorId,
      // Retrieval may surface the viewer's own private notes; never others'.
      includePrivate: true,
    });
    const distance = dialect.distanceExpr('n.embedding', encoded);
    const limit = p.add(clampLimit(opts.limit));

    const sql = `
      select ${STORED_NOTE_COLUMNS}, ${distance} as distance
        from notes n
        join users u on u.id = n.author_id
       where ${where} and n.embedding is not null
       order by distance asc
       limit ${limit}
    `;
    const res = await db.query<NoteRow & { distance: number }>(sql, p.params);
    return res.rows.map((row) => ({
      note: toStoredNote(row),
      distance: Number(row.distance),
    }));
  }

  return { nearest };
}
