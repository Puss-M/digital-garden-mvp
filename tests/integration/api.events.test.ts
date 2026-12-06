/**
 * Regression tests for the SSE events stream.
 *
 * The bug: GET /api/events had no session check, so an anonymous caller could
 * open it and receive note titles — including private ones — even though
 * docs/API.md says "Auth required". These tests pin the gate so it cannot be
 * quietly removed again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as eventsRoute from '../../app/api/events/route';
import { setContainerForTests } from '../../src/server/container';
import { CSRF_COOKIE, CSRF_HEADER, issueCsrfToken } from '../../src/server/csrf';
import { SESSION_COOKIE } from '../../src/server/session';
import { createTestDb, type TestDbHandle } from '../support/db';
import { buildTestContainer, cookieValue, jsonRequest } from './api-container';

const BASE = 'http://localhost/api';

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

async function registerAndLogin(): Promise<string> {
  const token = issueCsrfToken();
  const headers = { cookie: `${CSRF_COOKIE}=${token}`, [CSRF_HEADER]: token };
  const res = await (
    await import('../../app/api/auth/register/route')
  ).POST(
    jsonRequest(`${BASE}/auth/register`, 'POST', {
      email: `sse-${Date.now()}@example.com`,
      password: 'a-sufficiently-long-password',
      displayName: 'SSE Tester',
    }, headers),
  );
  expect(res.status).toBe(201);
  const session = cookieValue(res, SESSION_COOKIE);
  expect(session).toBeTruthy();
  return session!;
}

describe('GET /api/events', () => {
  it('rejects an anonymous caller with 401', async () => {
    const res = await eventsRoute.GET(new Request(`${BASE}/events`));
    expect(res.status).toBe(401);
  });

  it('rejects an invalid session cookie with 401', async () => {
    const res = await eventsRoute.GET(
      new Request(`${BASE}/events`, { headers: { cookie: `${SESSION_COOKIE}=not-a-real-token` } }),
    );
    expect(res.status).toBe(401);
  });

  it('opens a stream for an authenticated caller', async () => {
    const session = await registerAndLogin();
    const res = await eventsRoute.GET(
      new Request(`${BASE}/events`, {
        headers: { cookie: `${SESSION_COOKIE}=${session}` },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    // Read just the greeting frame, then cancel so the test does not hang.
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    const frame = new TextDecoder().decode(value);
    expect(frame).toContain('event: hello');
    await reader.cancel();
  });
});
