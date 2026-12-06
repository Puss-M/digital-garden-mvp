/**
 * CSRF double-submit verification.
 *
 * The three cases that matter: header matches cookie (allow), header present
 * but wrong or mismatched (deny), and either side missing (deny). A request
 * with no cookie at all must be denied — otherwise a fresh client that never
 * received a token could perform mutations.
 */
import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  assertCsrf,
  issueCsrfToken,
  serializeCsrfCookie,
} from '../../src/server/csrf';

function req(headers: Record<string, string>): Request {
  return new Request('http://localhost/api/notes', { method: 'POST', headers });
}

describe('assertCsrf', () => {
  it('accepts a matching header and cookie', () => {
    const token = issueCsrfToken();
    const request = req({
      cookie: `${CSRF_COOKIE}=${token}`,
      [CSRF_HEADER]: token,
    });
    expect(() => assertCsrf(request)).not.toThrow();
  });

  it('rejects a header that does not match the cookie', () => {
    const request = req({
      cookie: `${CSRF_COOKIE}=${issueCsrfToken()}`,
      [CSRF_HEADER]: issueCsrfToken(),
    });
    expect(() => assertCsrf(request)).toThrow(AppError);
    try {
      assertCsrf(request);
    } catch (err) {
      expect((err as AppError).code).toBe('forbidden');
      expect((err as AppError).status).toBe(403);
    }
  });

  it('rejects a missing header', () => {
    const token = issueCsrfToken();
    const request = req({ cookie: `${CSRF_COOKIE}=${token}` });
    expect(() => assertCsrf(request)).toThrow(AppError);
  });

  it('rejects a missing cookie', () => {
    const request = req({ [CSRF_HEADER]: issueCsrfToken() });
    expect(() => assertCsrf(request)).toThrow(AppError);
  });

  it('rejects when both are missing', () => {
    expect(() => assertCsrf(req({}))).toThrow(AppError);
  });

  it('finds the csrf cookie among other cookies', () => {
    const token = issueCsrfToken();
    const request = req({
      cookie: `dg_session=abc; ${CSRF_COOKIE}=${token}; theme=dark`,
      [CSRF_HEADER]: token,
    });
    expect(() => assertCsrf(request)).not.toThrow();
  });

  it('does not accept a prefix match (length and content must agree)', () => {
    const token = issueCsrfToken();
    const request = req({
      cookie: `${CSRF_COOKIE}=${token}`,
      [CSRF_HEADER]: token.slice(0, -1),
    });
    expect(() => assertCsrf(request)).toThrow(AppError);
  });
});

describe('issueCsrfToken / serializeCsrfCookie', () => {
  it('issues distinct, URL-safe tokens', () => {
    const a = issueCsrfToken();
    const b = issueCsrfToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.length).toBeGreaterThanOrEqual(32);
  });

  it('serialises a readable cookie with a path and max-age', () => {
    const cookie = serializeCsrfCookie('tok', 60);
    expect(cookie.startsWith(`${CSRF_COOKIE}=tok`)).toBe(true);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=60');
    // The CSRF cookie must NOT be HttpOnly: the client has to echo it.
    expect(cookie).not.toContain('HttpOnly');
  });
});
