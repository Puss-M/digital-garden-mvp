/**
 * Note repository: the write path and the feed.
 *
 * Every SELECT composes its WHERE clause through `scopePredicate`, so the
 * visibility rule cannot be omitted by accident. Cursors are keyset pagination
 * on `(created_at, id)` in SQL, not OFFSET: offsets drift as notes are added
 * and produce duplicates/gaps between pages.
 */
import type { SqlClient, NoteRepository, StoredNote } from '../domain/ports';
import type {
  ListNotesQuery,
  Note,
  Paginated,
  Visibility,
} from '../domain/types';
import { isUuid, toNote, toStoredNote } from './row-mapping';
import type { NoteRow } from './row-mapping';
import {
  CURSOR_TS_EXPR,
  NOTE_COLUMNS,
  ParamList,
  STORED_NOTE_COLUMNS,
  clampLimit,
  scopePredicate,
  toTextArrayLiteral,
} from './sql-fragments';
import type { Dialect } from './dialect';

interface DecodedCursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): DecodedCursor {
  const raw = Buffer.from(cursor, 'base64url').toString('utf8');
  const sep = raw.lastIndexOf('|');
  if (sep <= 0) throw new Error('malformed cursor');
  const createdAt = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  if (Number.isNaN(new Date(createdAt).getTime())) throw new Error('malformed cursor timestamp');
  if (!isUuid(id)) throw new Error('malformed cursor id');
  return { createdAt, id };
}

export function createNoteRepository(
  db: SqlClient,
  dialect: Dialect,
): NoteRepository {
  async function create(input: {
    authorId: string;
    authorName: string;
    title: string | null;
    body: string;
    tags: string[];
    visibility: Visibility;
    embedding: Float32Array | null;
  }): Promise<StoredNote> {
    const p = new ParamList();
    const author = p.add(input.authorId);
    const title = p.add(input.title);
    const body = p.add(input.body);
    const tags = p.add(toTextArrayLiteral(input.tags));
    const visibility = p.add(input.visibility);
    const embedding = p.add(
      input.embedding ? dialect.encodeVector(input.embedding) : null,
    );

    const sql = `
      with inserted as (
        insert into notes (author_id, title, body, tags, visibility, embedding)
        values (${author}, ${title}, ${body}, ${tags}::text[], ${visibility}, ${embedding}::${dialect.embeddingType})
        returning id, author_id, title, body, tags, visibility,
                  created_at, updated_at, embedding
      )
      select i.id, i.author_id, u.display_name as author_name, i.title, i.body,
             i.tags, i.visibility, i.created_at, i.updated_at, i.embedding
      from inserted i
      join users u on u.id = i.author_id
    `;
    const res = await db.query<NoteRow>(sql, p.params);
    const row = res.rows[0];
    if (!row) throw new Error('note insert returned no row');
    return toStoredNote(row);
  }

  async function findById(id: string): Promise<StoredNote | null> {
    if (!isUuid(id)) return null;
    const p = new ParamList();
    const noteId = p.add(id);
    const res = await db.query<NoteRow>(
      `select ${STORED_NOTE_COLUMNS}
         from notes n
         join users u on u.id = n.author_id
        where n.id = ${noteId}`,
      p.params,
    );
    const row = res.rows[0];
    return row ? toStoredNote(row) : null;
  }

  async function list(
    query: ListNotesQuery & { viewerId?: string },
  ): Promise<Paginated<Note>> {
    const limit = clampLimit(query.limit);
    const p = new ParamList();
    const conditions: string[] = [
      scopePredicate(p, {
        viewerId: query.viewerId,
        // Undefined keeps the base rule (author sees their own private notes);
        // an explicit false is the "public preview" feed.
        includePrivate: query.includePrivate ?? true,
      }),
    ];

    if (query.tag) {
      conditions.push(`n.tags @> ${p.add(toTextArrayLiteral([query.tag]))}::text[]`);
    }
    if (query.q && query.q.trim() !== '') {
      const q = p.add(query.q.trim());
      conditions.push(`lexical_score(${q}, n.fts, n.body) > 0`);
    }
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      conditions.push(
        `(n.created_at, n.id) < (${p.add(cursor.createdAt)}::timestamptz, ${p.add(cursor.id)}::uuid)`,
      );
    }

    // Fetch one extra row to learn whether another page exists without a
    // second round trip.
    const sql = `
      select ${NOTE_COLUMNS}, ${CURSOR_TS_EXPR}
        from notes n
        join users u on u.id = n.author_id
       where ${conditions.join(' and ')}
       order by n.created_at desc, n.id desc
       limit ${p.add(limit + 1)}
    `;
    const res = await db.query<NoteRow & { cursor_ts: string }>(sql, p.params);
    const hasMore = res.rows.length > limit;
    const page = hasMore ? res.rows.slice(0, limit) : res.rows;
    const items = page.map(toNote);
    const last = page[page.length - 1];
    return {
      items,
      nextCursor:
        hasMore && last ? encodeCursor(last.cursor_ts, last.id) : null,
    };
  }

  async function remove(id: string, authorId: string): Promise<boolean> {
    if (!isUuid(id) || !isUuid(authorId)) return false;
    const p = new ParamList();
    const res = await db.query<{ id: string }>(
      `delete from notes where id = ${p.add(id)} and author_id = ${p.add(authorId)} returning id`,
      p.params,
    );
    return res.rowCount > 0;
  }

  async function listForGraph(
    viewerId?: string,
    limit = 2000,
  ): Promise<StoredNote[]> {
    const p = new ParamList();
    const where = scopePredicate(p, { viewerId, includePrivate: true });
    const res = await db.query<NoteRow>(
      `select ${STORED_NOTE_COLUMNS}
         from notes n
         join users u on u.id = n.author_id
        where ${where} and n.embedding is not null
        order by n.created_at desc
        limit ${p.add(clampLimit(limit, 5000))}`,
      p.params,
    );
    return res.rows.map(toStoredNote);
  }

  async function countVisible(viewerId?: string): Promise<number> {
    const p = new ParamList();
    const where = scopePredicate(p, { viewerId, includePrivate: true });
    const res = await db.query<{ count: number }>(
      `select count(*)::int as count from notes n where ${where}`,
      p.params,
    );
    return res.rows[0]?.count ?? 0;
  }

  return {
    create,
    findById,
    list,
    delete: remove,
    listForGraph,
    countVisible,
  };
}
