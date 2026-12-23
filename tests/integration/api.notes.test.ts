/**
 * Notes API end-to-end against real SQL.
 *
 * The behaviours that matter and are easy to regress: an unauthenticated create
 * is 401 (not 500 from a null user), a missing CSRF token is 403, a successful
 * create is 201 with a `related` array, a private note is invisible to an
 * anonymous reader *and* to another user, and only the author can delete.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as notesRoute from '../../app/api/notes/route';
import * as noteRoute from '../../app/api/notes/[id]/route';
import * as registerRoute from '../../app/api/auth/register/route';
import { setContainerForTests } from '../../src/server/container';
import { CSRF_COOKIE, CSRF_HEADER, issueCsrfToken } from '../../src/server/csrf';
import { SESSION_COOKIE } from '../../src/server/session';
import { createTestDb, type TestDbHandle } from '../support/db';
import { buildTestContainer, cookieValue, jsonRequest } from './api-container';

const PASSWORD = 'a-sufficiently-long-password';

let handle: TestDbHandle;

beforeAll(async () => {
  handle = await createTestDb();
});
afterAll(async () => {
  await handle.dispose();
});
beforeEach(async () => {
  await handle.reset();
  setContainerForTests(buildTestContainer(handle));
});

interface Session {
  cookie: string;
  csrf: { cookie: string; header: Record<string, string> };
}

async function registerUser(email: string): Promise<Session> {
  const token = issueCsrfToken();
  const res = await registerRoute.POST(
    jsonRequest(
      'http://localhost/api/auth/register',
      'POST',
      { email, password: PASSWORD, displayName: email.split('@')[0] },
      { cookie: `${CSRF_COOKIE}=${token}`, [CSRF_HEADER]: token },
    ),
  );
  const sessionToken = cookieValue(res, SESSION_COOKIE);
  if (!sessionToken) throw new Error('register did not set a session cookie');
  const csrfToken = issueCsrfToken();
  return {
    cookie: `${SESSION_COOKIE}=${sessionToken}`,
    csrf: {
      cookie: `${CSRF_COOKIE}=${csrfToken}`,
      header: { [CSRF_HEADER]: csrfToken },
    },
  };
}

function authHeaders(session: Session, withCsrf = true): Record<string, string> {
  return withCsrf
    ? { cookie: `${session.cookie}; ${session.csrf.cookie}`, ...session.csrf.header }
    : { cookie: session.cookie };
}

function createNote(
  session: Session,
  body: Record<string, unknown>,
  withCsrf = true,
): Promise<Response> {
  return notesRoute.POST(
    jsonRequest('http://localhost/api/notes', 'POST', body, authHeaders(session, withCsrf)),
  );
}

describe('POST /api/notes', () => {
  it('rejects an unauthenticated create with 401', async () => {
    const token = issueCsrfToken();
    const res = await notesRoute.POST(
      jsonRequest(
        'http://localhost/api/notes',
        'POST',
        { body: 'unauthenticated' },
        { cookie: `${CSRF_COOKIE}=${token}`, [CSRF_HEADER]: token },
      ),
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('unauthorized');
  });

  it('rejects a missing CSRF token with 403 even when authenticated', async () => {
    const session = await registerUser('noc@example.com');
    const res = await createNote(session, { body: 'no csrf here' }, false);
    expect(res.status).toBe(403);
  });

  it('creates a note and returns 201 with a related array', async () => {
    const session = await registerUser('author@example.com');
    const res = await createNote(session, {
      title: 'Vector databases',
      body: 'pgvector stores embeddings for semantic search over notes.',
      tags: ['pgvector', 'search'],
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      note: { id: string; title: string | null; body: string; visibility: string };
      related: unknown[];
    };
    expect(body.note.title).toBe('Vector databases');
    expect(body.note.visibility).toBe('public');
    expect(Array.isArray(body.related)).toBe(true);
    // The created note must never echo an embedding or author secret.
    expect(body.note).not.toHaveProperty('embedding');
  });

  it('returns related notes when a similar note already exists', async () => {
    const session = await registerUser('rel@example.com');
    await createNote(session, {
      title: 'Cosine similarity',
      body: 'cosine similarity measures the angle between embedding vectors for ranking.',
    });
    const res = await createNote(session, {
      title: 'Embedding ranking',
      body: 'Ranking notes by cosine similarity of their embedding vectors finds neighbours.',
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { related: { note: { id: string } }[] };
    expect(body.related.length).toBeGreaterThan(0);
  });

  it('validates the body and reports the offending field', async () => {
    const session = await registerUser('bad@example.com');
    const res = await createNote(session, { body: '' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { details?: { path: string }[] } };
    expect(body.error.details?.some((d) => d.path === 'body')).toBe(true);
  });
});

describe('GET /api/notes/[id]', () => {
  it('hides a private note from anonymous readers (403)', async () => {
    const session = await registerUser('priv@example.com');
    const created = await createNote(session, {
      title: 'Secret',
      body: 'a private thought',
      visibility: 'private',
    });
    const { note } = (await created.json()) as { note: { id: string } };

    const res = await noteRoute.GET(new Request(`http://localhost/api/notes/${note.id}`), {
      params: Promise.resolve({ id: note.id }),
    });
    expect(res.status).toBe(403);
  });

  it('hides a private note from a different logged-in user (403)', async () => {
    const owner = await registerUser('owner@example.com');
    const other = await registerUser('other@example.com');
    const created = await createNote(owner, { body: 'private', visibility: 'private' });
    const { note } = (await created.json()) as { note: { id: string } };

    const res = await noteRoute.GET(
      new Request(`http://localhost/api/notes/${note.id}`, { headers: authHeaders(other) }),
      { params: Promise.resolve({ id: note.id }) },
    );
    expect(res.status).toBe(403);
  });

  it('serves a public note to anonymous readers', async () => {
    const session = await registerUser('pub@example.com');
    const created = await createNote(session, { body: 'a public thought' });
    const { note } = (await created.json()) as { note: { id: string } };

    const res = await noteRoute.GET(new Request(`http://localhost/api/notes/${note.id}`), {
      params: Promise.resolve({ id: note.id }),
    });
    expect(res.status).toBe(200);
  });

  it('rejects a non-UUID id with 400', async () => {
    const res = await noteRoute.GET(new Request('http://localhost/api/notes/not-a-uuid'), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/notes/[id]', () => {
  it('refuses deletion by a non-author with 403', async () => {
    const owner = await registerUser('del-owner@example.com');
    const stranger = await registerUser('del-stranger@example.com');
    const created = await createNote(owner, { body: 'mine' });
    const { note } = (await created.json()) as { note: { id: string } };

    const res = await noteRoute.DELETE(
      jsonRequest(`http://localhost/api/notes/${note.id}`, 'DELETE', undefined, authHeaders(stranger)),
      { params: Promise.resolve({ id: note.id }) },
    );
    expect(res.status).toBe(403);
  });

  it('allows the author to delete, after which the note is 404', async () => {
    const owner = await registerUser('del-self@example.com');
    const created = await createNote(owner, { body: 'to be deleted' });
    const { note } = (await created.json()) as { note: { id: string } };

    const del = await noteRoute.DELETE(
      jsonRequest(`http://localhost/api/notes/${note.id}`, 'DELETE', undefined, authHeaders(owner)),
      { params: Promise.resolve({ id: note.id }) },
    );
    expect(del.status).toBe(200);

    const get = await noteRoute.GET(new Request(`http://localhost/api/notes/${note.id}`), {
      params: Promise.resolve({ id: note.id }),
    });
    expect(get.status).toBe(404);
  });
});

describe('GET /api/notes', () => {
  it('lists public notes for an anonymous caller and validates limit', async () => {
    const session = await registerUser('list@example.com');
    await createNote(session, { body: 'listable note one' });
    await createNote(session, { body: 'listable note two' });

    const res = await notesRoute.GET(new Request('http://localhost/api/notes?limit=10'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string }[]; nextCursor: string | null };
    expect(body.items.length).toBe(2);

    const bad = await notesRoute.GET(new Request('http://localhost/api/notes?limit=abc'));
    expect(bad.status).toBe(400);
  });

  it('includes the viewer private notes only when authenticated and asked', async () => {
    const session = await registerUser('mix@example.com');
    await createNote(session, { body: 'public one', visibility: 'public' });
    await createNote(session, { body: 'private one', visibility: 'private' });

    const anon = await notesRoute.GET(new Request('http://localhost/api/notes'));
    expect(((await anon.json()) as { items: unknown[] }).items.length).toBe(1);

    const owner = await notesRoute.GET(
      new Request('http://localhost/api/notes?includePrivate=true', { headers: { cookie: session.cookie } }),
    );
    expect(((await owner.json()) as { items: unknown[] }).items.length).toBe(2);
  });
});
