/**
 * Error taxonomy and its wire projection.
 *
 * The security-relevant property is the last test group: whatever is thrown
 * internally, the client must never receive a stack, an SQL fragment, or a
 * driver message. That is asserted by throwing an Error whose message *is* a
 * realistic leaked query and checking it does not survive normalisation.
 */
import { describe, expect, it } from 'vitest';
import type { ApiError } from '../../src/domain/types';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  internal,
  isAppError,
  notFound,
  rateLimited,
  toApiError,
  unauthorized,
  unavailable,
} from '../../src/lib/errors';

const RID = 'req-123';

describe('AppError factories', () => {
  it.each([
    [badRequest('x'), 'bad_request', 400],
    [unauthorized(), 'unauthorized', 401],
    [forbidden(), 'forbidden', 403],
    [notFound(), 'not_found', 404],
    [conflict('x'), 'conflict', 409],
    [rateLimited(1500), 'rate_limited', 429],
    [unavailable(), 'unavailable', 503],
    [internal(), 'internal', 500],
  ] as const)('maps %# to the right code and status', (err, code, status) => {
    expect(err).toBeInstanceOf(AppError);
    expect(isAppError(err)).toBe(true);
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
  });

  it('carries validation details through toApiError for client errors', () => {
    const err = badRequest('bad', [{ path: 'body.title', message: 'too long' }]);
    const body = toApiError(err, RID);
    expect(body.error.code).toBe('bad_request');
    expect(body.error.details).toEqual([{ path: 'body.title', message: 'too long' }]);
    expect(body.error.requestId).toBe(RID);
  });

  it('carries retryAfterMs for rate-limited errors so the transport can emit Retry-After', () => {
    expect(rateLimited(2500).retryAfterMs).toBe(2500);
  });
});

describe('toApiError normalisation', () => {
  it('never leaks a driver/SQL message from an unknown throw', () => {
    const leaky = new Error(
      'error: column "password_hash" does not exist in insert into users (email, password_hash) values ($1,$2)',
    );
    const body: ApiError = toApiError(leaky, RID);
    expect(body.error.code).toBe('internal');
    expect(body.error.message).toBe('An unexpected error occurred.');
    expect(JSON.stringify(body)).not.toContain('password_hash');
    expect(JSON.stringify(body)).not.toContain('insert into');
  });

  it('never leaks a stack trace', () => {
    const leaky = new Error('boom');
    const serialised = JSON.stringify(toApiError(leaky, RID));
    expect(serialised).not.toContain('at ');
    expect(serialised).not.toContain('.ts:');
  });

  it('drops details and hides an internal AppError message', () => {
    const err = internal('scrypt params invalid: N=0', new Error('nested'));
    const body = toApiError(err, RID);
    expect(body.error.message).toBe('An unexpected error occurred.');
    expect(body.error.details).toBeUndefined();
  });

  it('normalises a thrown string and a thrown non-Error object', () => {
    expect(toApiError('just a string', RID).error.code).toBe('internal');
    expect(toApiError({ weird: true }, RID).error.code).toBe('internal');
    expect(toApiError(undefined, RID).error.code).toBe('internal');
  });

  it('preserves the request id on every path', () => {
    expect(toApiError(badRequest('x'), RID).error.requestId).toBe(RID);
    expect(toApiError(new Error('x'), RID).error.requestId).toBe(RID);
  });
});
