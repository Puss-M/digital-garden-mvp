/**
 * Regression tests for the CSRF bootstrap.
 *
 * The bug: login and register required a `dg_csrf` cookie that was only minted
 * on a *successful* login response, so a first-time visitor had no way to obtain
 * one and every attempt was a 403 with no escape. Verified live against a dev
 * server: before the fix, `POST /api/auth/login` with no cookie returned 403;
 * after it, the bootstrap cookie is issued and the request reaches the auth
 * layer (401 for bad credentials, 201 for a valid registration).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as csrfRoute from '../../app/api/auth/csrf/route';
import * as loginRoute from '../../app/api/auth/login/route';
import * as registerRoute from '../../app/api/auth/register/route';
import { setContainerForTests } from '../../src/server/container';
import { CSRF_COOKIE, CSRF_HEADER } from '../../src/server/csrf';
import { createTestDb, type TestDbHandle } from '../support/db';
import { buildTestContainer, jsonRequest } from './api-container';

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

/** Pull the csrf token out of the bootstrap response's Set-Cookie header. */
function csrfFromResponse(res: Response): { token: string; cookie: string } {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = new RegExp(`${CSRF_COOKIE}=([^;]+)`).exec(setCookie);
  expect(match, 'bootstrap must set the csrf cookie').toBeTruthy();
  const token = match![1];
  return { token, cookie: `${CSRF_COOKIE}=${token}` };
}

describe('GET /api/auth/csrf', () => {
  it('mints a token and sets the readable cookie', async () => {
    const res = await csrfRoute.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const body = (await res.json()) as { csrfToken: string };
    expect(body.csrfToken).toBeTruthy();

    const { token, cookie } = csrfFromResponse(res);
    // The body value and the cookie must agree: the client sends one and the
    // server compares against the other.
    expect(token).toBe(body.csrfToken);
    expect(cookie).toContain(body.csrfToken);
  });

  it('issues a different token each call', async () => {
    const a = (await (await csrfRoute.GET()).json()) as { csrfToken: string };
    const b = (await (await csrfRoute.GET()).json()) as { csrfToken: string };
    expect(a.csrfToken).not.toBe(b.csrfToken);
  });
});

describe('login after bootstrap (the self-lock that this fixes)', () => {
  it('rejects a request that skipped the bootstrap', async () => {
    const res = await loginRoute.POST(
      jsonRequest(`${BASE}/login`, 'POST', {
        email: 'nobody@example.com',
        password: PASSWORD,
      }),
    );
    expect(res.status).toBe(403);
  });

  it('reaches the auth layer once the bootstrap token is used', async () => {
    const { token, cookie } = csrfFromResponse(await csrfRoute.GET());

    const res = await loginRoute.POST(
      jsonRequest(
        `${BASE}/login`,
        'POST',
        { email: 'nobody@example.com', password: PASSWORD },
        { cookie, [CSRF_HEADER]: token },
      ),
    );
    // 401 (bad credentials), NOT 403: CSRF passed, so the door is open.
    expect(res.status).toBe(401);
  });

  it('lets a brand-new visitor register end to end', async () => {
    const { token, cookie } = csrfFromResponse(await csrfRoute.GET());

    const res = await registerRoute.POST(
      jsonRequest(
        `${BASE}/register`,
        'POST',
        { email: 'brand-new@example.com', password: PASSWORD, displayName: 'Brand New' },
        { cookie, [CSRF_HEADER]: token },
      ),
    );
    expect(res.status).toBe(201);
  });
});
