/**
 * Notes repository integration tests: real SQL against PGlite.
 *
 * These assert behaviour that matters: author scoping on delete, the
 * visibility rule, and keyset pagination stability (no duplicates, no gaps)
 * across pages, plus transaction rollback semantics.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createNoteRepository } from '../../src/db/note-repository';
import type { NoteRepository } from '../../src/domain/ports';
import { createTestDb } from '../support/db';
import type { TestDbHandle } from '../support/db';
import { deterministicEmbedding } from '../../src/domain/embedding';
import type { PageNote } from './helpers';

let handle: TestDbHandle;
let repo: NoteRepository;

beforeAll(async () => {
  handle = await createTestDb();
  repo = createNoteRepository(handle.db, handle.dialect);
});

afterAll(async () => {
  await handle.dispose();
});

beforeEach(async () => {
  await handle.reset();
});

describe('note repository', () => {
  it('creates a note and finds it by id, with the vector preserved', async () => {
    const author = await handle.seedUser({ displayName: 'Ada' });
    const embedding = deterministicEmbedding('hello world');
    const created = await repo.create({
      authorId: author,
      authorName: 'Ada',
      title: 'First',
      body: 'hello world',
      tags: ['intro'],
      visibility: 'public',
      embedding,
    });

    expect(created.id).toBeTruthy();
    expect(created.authorName).toBe('Ada');
    expect(created.tags).toEqual(['intro']);
    expect(created.embedding).toBeInstanceOf(Float32Array);
    expect(created.embedding?.length).toBe(embedding.length);

    const found = await repo.findById(created.id);
    expect(found?.id).toBe(created.id);
    expect(found?.body).toBe('hello world');
  });

  it('returns null for a malformed id rather than throwing', async () => {
    expect(await repo.findById('not-a-uuid')).toBeNull();
  });

  it('deletes only the author own note', async () => {
    const owner = await handle.seedUser({ displayName: 'Owner' });
    const other = await handle.seedUser({ displayName: 'Other' });
    const id = await handle.seedNote({ authorId: owner, body: 'owned' });

    // A different user cannot delete it.
    expect(await repo.delete(id, other)).toBe(false);
    expect(await repo.findById(id)).not.toBeNull();

    // The owner can.
    expect(await repo.delete(id, owner)).toBe(true);
    expect(await repo.findById(id)).toBeNull();
  });

  it('hides private notes from other viewers but shows them to the owner', async () => {
    const owner = await handle.seedUser({ displayName: 'Owner' });
    const viewer = await handle.seedUser({ displayName: 'Viewer' });
    const privateId = await handle.seedNote({
      authorId: owner,
      body: 'a private thought',
      visibility: 'private',
    });
    await handle.seedNote({ authorId: owner, body: 'a public thought' });

    const asViewer = await repo.list({ limit: 50, viewerId: viewer, includePrivate: true });
    expect(asViewer.items.map((n) => n.id)).not.toContain(privateId);

    const asAnon = await repo.list({ limit: 50, includePrivate: true });
    expect(asAnon.items.map((n) => n.id)).not.toContain(privateId);

    const asOwner = await repo.list({ limit: 50, viewerId: owner, includePrivate: true });
    expect(asOwner.items.map((n) => n.id)).toContain(privateId);

    expect(await repo.countVisible(viewer)).toBe(1);
    expect(await repo.countVisible(owner)).toBe(2);
  });

  it('paginates a feed with a stable cursor and no duplicates or gaps', async () => {
    const author = await handle.seedUser({ displayName: 'Pager' });
    // Notes may share a millisecond; the UUID tiebreak must still order them.
    for (let i = 0; i < 11; i++) {
      await handle.seedNote({ authorId: author, body: `note number ${i}`, title: `n${i}` });
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result: PageNote = await repo.list({
        limit: 4,
        viewerId: author,
        includePrivate: false,
        cursor,
      });
      seen.push(...result.items.map((n) => n.id));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }

    expect(seen).toHaveLength(11);
    expect(new Set(seen).size).toBe(11);

    // The order is strictly descending on (created_at, id) with no gaps.
    const full = await repo.list({ limit: 100, viewerId: author, includePrivate: false });
    expect(full.items.map((n) => n.id)).toEqual(seen);
  });

  it('filters by tag and by lexical query', async () => {
    const author = await handle.seedUser({ displayName: 'Filter' });
    const tagged = await handle.seedNote({
      authorId: author,
      body: 'all about pgvector indexing',
      tags: ['pgvector'],
    });
    await handle.seedNote({ authorId: author, body: 'unrelated cooking notes', tags: ['food'] });

    const byTag = await repo.list({ limit: 50, tag: 'pgvector', viewerId: author });
    expect(byTag.items.map((n) => n.id)).toEqual([tagged]);

    const byQuery = await repo.list({ limit: 50, q: 'pgvector', viewerId: author });
    expect(byQuery.items.map((n) => n.id)).toEqual([tagged]);
  });

  it('rolls back an insert when the transaction throws', async () => {
    const author = await handle.seedUser({ displayName: 'Tx' });

    await expect(
      handle.db.transaction(async (tx) => {
        await tx.query(
          `insert into notes (author_id, body) values ($1, $2)`,
          [author, 'should not survive'],
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const count = await repo.countVisible(author);
    expect(count).toBe(0);
  });

  it('supports nested transactions via savepoints without leaking the inner rollback', async () => {
    const author = await handle.seedUser({ displayName: 'Nested' });

    await handle.db.transaction(async (tx) => {
      await tx.query(`insert into notes (author_id, body) values ($1, $2)`, [author, 'outer']);

      await expect(
        tx.transaction(async (inner) => {
          await inner.query(`insert into notes (author_id, body) values ($1, $2)`, [
            author,
            'inner',
          ]);
          throw new Error('inner boom');
        }),
      ).rejects.toThrow('inner boom');

      await tx.query(`insert into notes (author_id, body) values ($1, $2)`, [author, 'outer2']);
    });

    const all = await repo.list({ limit: 50, viewerId: author });
    expect(all.items.map((n) => n.body).sort()).toEqual(['outer', 'outer2']);
  });
});
