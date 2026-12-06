/**
 * Keyword index.
 *
 * Scoring is `lexical_score(q, fts, body)` from the migration: `ts_rank` for
 * word tokens (indexed by the GIN tsvector) plus trigram similarity for
 * languages the `simple` dictionary cannot segment, which is the only way a
 * Chinese query gets a non-zero lexical signal without an external tokenizer.
 *
 * The `ORDER BY` is over a function of the row, and it is served by the two
 * GIN indexes on `fts` and `body` in production. The portable dialect evaluates
 * it exactly over a few test rows; it is not a production-scale plan.
 */
import type { KeywordIndex, SqlClient, StoredNote } from '../domain/ports';
import { toStoredNote } from './row-mapping';
import type { NoteRow } from './row-mapping';
import type { Dialect } from './dialect';
import {
  ParamList,
  STORED_NOTE_COLUMNS,
  clampLimit,
  scopePredicate,
} from './sql-fragments';

export function createKeywordIndex(
  db: SqlClient,
  dialect: Dialect,
): KeywordIndex {
  void dialect;

  async function search(
    query: string,
    opts: { limit: number; viewerId?: string; authorId?: string },
  ): Promise<{ note: StoredNote; score: number }[]> {
    const q = query.trim();
    if (q === '') return [];

    const p = new ParamList();
    const bound = p.add(q);
    const where = scopePredicate(p, {
      viewerId: opts.viewerId,
      authorId: opts.authorId,
      includePrivate: true,
    });
    const limit = p.add(clampLimit(opts.limit));

    const sql = `
      select ${STORED_NOTE_COLUMNS},
             lexical_score(${bound}, n.fts, n.body) as score
        from notes n
        join users u on u.id = n.author_id
       where ${where}
         and lexical_score(${bound}, n.fts, n.body) > 0
       order by score desc, n.created_at desc
       limit ${limit}
    `;
    const res = await db.query<NoteRow & { score: number }>(sql, p.params);
    return res.rows.map((row) => ({
      note: toStoredNote(row),
      score: Number(row.score),
    }));
  }

  return { search };
}
