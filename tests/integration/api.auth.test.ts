/**
 * Auth API end-to-end against a real PGlite database.
 *
 * These assertions are about the wire contract a browser depends on: a
 * successful register/login sets an HttpOnly session cookie *and* a readable
 * CSRF cookie, the duplicate-email path is a 409 conflict rather than a 500, and
 * a wrong password is a flat 401 that does not say which half was wrong.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as registerRoute from '../../app/api/auth/register/route';
import * as loginRoute from '../../app/api/auth/login/route';
import * as logoutRoute from '../../app/api/auth/logout/route';
import * as meRoute from '../../app/api/auth/me/route';
import { setContainerForTests } from '../../src/server/container';
import { CSRF_COOKIE, CSRF_HEADER, issueCsrfToken } from '../../src/server/csrf';
import { SESSION_COOKIE } from '../../src/server/session';
import { createTestDb, type TestDbHandle } from '../support/db';
import { buildTestContainer, cookieValue, jsonRequest } from './api-container';

const BASE = 'http://localhost/api/auth';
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

/** Every mutating request needs a matching cookie+header pair. */
function csrfHeaders(): Record<string, string> {
  const token = issueCsrfToken();
  return { cookie: `${CSRF_COOKIE}=${token}`, [CSRF_HEADER]: token };
}

describe('POST /api/auth/register', () => {
  it('creates the account and sets session + csrf cookies', async () => {
    const res = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'New.User@Example.com',
        password: PASSWORD,
        displayName: 'New User',
      }, csrfHeaders()),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { user: { id: string; email: string; displayName: string }; csrfToken: string };
    // Email is normalised on the way in, so the caller learns the canonical form.
    expect(body.user.email).toBe('new.user@example.com');
    expect(body.user.displayName).toBe('New User');
    expect(body.user).not.toHaveProperty('password_hash');
    expect(body.user).not.toHaveProperty('passwordHash');

    const sessionCookie = cookieValue(res, SESSION_COOKIE);
    expect(sessionCookie).toBeTruthy();
    const csrfCookie = cookieValue(res, CSRF_COOKIE);
    expect(csrfCookie).toBe(body.csrfToken);
    // The session cookie must be HttpOnly; the CSRF cookie must not be.
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=`) && c.includes('HttpOnly'))).toBe(true);
    expect(setCookies.some((c) => c.startsWith(`${CSRF_COOKIE}=`) && !c.includes('HttpOnly'))).toBe(true);
  });

  it('rejects a duplicate email with 409, case-insensitively', async () => {
    const payload = { email: 'dup@example.com', password: PASSWORD, displayName: 'First' };
    const first = await registerRoute.POST(jsonRequest(`${BASE}/register`, 'POST', payload, csrfHeaders()));
    expect(first.status).toBe(201);

    const second = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', { ...payload, email: 'DUP@example.com' }, csrfHeaders()),
    );
    expect(second.status).toBe(409);
    const body = (await second.json()) as { error: { code: string } };
    expect(body.error.code).toBe('conflict');
  });

  it('rejects a missing CSRF token with 403 before touching the database', async () => {
    const res = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'x@example.com',
        password: PASSWORD,
        displayName: 'X',
      }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('forbidden');
  });

  it('rejects a short password with 400 and field details', async () => {
    const res = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'x@example.com',
        password: 'short',
        displayName: 'X',
      }, csrfHeaders()),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details?: { path: string }[] } };
    expect(body.error.code).toBe('bad_request');
    expect(body.error.details?.some((d) => d.path === 'password')).toBe(true);
  });
});

describe('POST /api/auth/login', () => {
  async function seedAccount(): Promise<void> {
    await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'login@example.com',
        password: PASSWORD,
        displayName: 'Login User',
      }, csrfHeaders()),
    );
  }

  it('logs in with the right password and returns a session cookie', async () => {
    await seedAccount();
    const res = await loginRoute.POST(
      jsonRequest(`${BASE}/login`, 'POST', { email: 'LOGIN@example.com', password: PASSWORD }, csrfHeaders()),
    );
    expect(res.status).toBe(200);
    expect(cookieValue(res, SESSION_COOKIE)).toBeTruthy();
  });

  it('rejects a wrong password with 401 and an indistinguishable message', async () => {
    await seedAccount();
    const wrong = await loginRoute.POST(
      jsonRequest(`${BASE}/login`, 'POST', { email: 'login@example.com', password: 'wrong-password-x' }, csrfHeaders()),
    );
    const unknown = await loginRoute.POST(
      jsonRequest(`${BASE}/login`, 'POST', { email: 'nobody@example.com', password: 'wrong-password-x' }, csrfHeaders()),
    );

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const a = (await wrong.json()) as { error: { message: string } };
    const b = (await unknown.json()) as { error: { message: string } };
    // Same message for both: no account-enumeration oracle.
    expect(a.error.message).toBe(b.error.message);
  });
});

describe('GET /api/auth/me and POST /api/auth/logout', () => {
  it('me is 401 without a session and 200 with one', async () => {
    const anon = await meRoute.GET(new Request(`${BASE}/me`));
    expect(anon.status).toBe(401);

    const registered = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'me@example.com',
        password: PASSWORD,
        displayName: 'Me',
      }, csrfHeaders()),
    );
    const token = cookieValue(registered, SESSION_COOKIE);
    expect(token).toBeTruthy();

    const authed = await meRoute.GET(
      new Request(`${BASE}/me`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } }),
    );
    expect(authed.status).toBe(200);
    const body = (await authed.json()) as { user: { email: string } };
    expect(body.user.email).toBe('me@example.com');
  });

  it('logout destroys the session so the token stops working', async () => {
    const registered = await registerRoute.POST(
      jsonRequest(`${BASE}/register`, 'POST', {
        email: 'bye@example.com',
        password: PASSWORD,
        displayName: 'Bye',
      }, csrfHeaders()),
    );
    const token = cookieValue(registered, SESSION_COOKIE);
    expect(token).toBeTruthy();

    const csrf = csrfHeaders();
    const logout = await logoutRoute.POST(
      jsonRequest(`${BASE}/logout`, 'POST', undefined, {
        ...csrf,
        cookie: `${SESSION_COOKIE}=${token}; ${csrf.cookie}`,
      }),
    );
    expect(logout.status).toBe(200);

    const me = await meRoute.GET(
      new Request(`${BASE}/me`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } }),
    );
    expect(me.status).toBe(401);
  });
});
