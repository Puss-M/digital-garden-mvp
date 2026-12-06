/**
 * HTTP boundary helpers.
 *
 * One wrapper owns the cross-cutting concerns — request id, error
 * normalisation, timing metrics, no-store on mutations — so a route body can
 * stay a linear "auth → csrf → limit → validate → service → response" and no
 * route can forget to map a 500 correctly.
 */
import { z } from 'zod';
import { AppError, badRequest, isAppError, toApiError, unauthorized } from '../lib/errors';
import { logger } from '../lib/logger';
import { observeRequest } from '../lib/metrics';
import { SESSION_COOKIE, readCookie, resolveSession } from './session';
import type { SqlClient } from '../domain/ports';
import type { ApiError, User } from '../domain/types';

export interface ApiContext {
  requestId: string;
}

type ApiHandler<C extends object> = (req: Request, ctx: ApiContext & C) => Promise<Response>;

/**
 * Context is `unknown`-adjacent on purpose: Next passes `{ params }` for
 * dynamic segments and an empty object otherwise, and the wrapper must be
 * assignable to both shapes without per-route boilerplate.
 */
type RouteContext<C extends object> = C;

/** Upper bound on request bodies; a note is capped at 8000 chars by schema. */
const MAX_BODY_BYTES = 64 * 1024;

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, headers });
}

/**
 * Parse + validate a JSON body.
 *
 * `details` carries the field path and message from zod so the client can
 * highlight the offending input. The raw zod issue object is not forwarded —
 * it can carry the received value, which may be a password.
 */
export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const declared = req.headers.get('content-length');
  if (declared && Number(declared) > MAX_BODY_BYTES) {
    throw badRequest('Request body is too large.');
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw badRequest('Request body must be valid JSON.');
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(
      'Request validation failed.',
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(body)',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

/** Query params: same contract as readJson, for the URL. */
export function readQuery<T>(req: Request, schema: z.ZodType<T>): T {
  const url = new URL(req.url);
  const entries: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    // First occurrence wins; a repeated param is a client bug, not a vector.
    if (!(key in entries)) entries[key] = value;
  }
  const parsed = schema.safeParse(entries);
  if (!parsed.success) {
    throw badRequest(
      'Invalid query parameters.',
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '(query)',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

function errorResponse(err: unknown, requestId: string): Response {
  const appError = isAppError(err) ? err : toApiErrorToAppError(err);
  const body: ApiError = toApiError(appError, requestId);
  const headers = new Headers({ 'cache-control': 'no-store', 'x-request-id': requestId });
  if (appError.retryAfterMs !== undefined) {
    headers.set('retry-after', String(Math.max(1, Math.ceil(appError.retryAfterMs / 1000))));
  }
  return json(body, { status: appError.status, headers });
}

function toApiErrorToAppError(err: unknown): AppError {
  // Unknown throws become a generic internal error; the cause is logged by the
  // caller with the request id, never serialised to the client.
  return new AppError('internal', 'An unexpected error occurred.', { cause: err });
}

export function withApi<C extends object = Record<string, never>>(
  route: string,
  handler: ApiHandler<C>,
): (req: Request, routeCtx?: RouteContext<C>) => Promise<Response> {
  return async (req, routeCtx) => {
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    const ctx = { requestId, ...(routeCtx ?? ({} as C)) } as ApiContext & C;

    let response: Response;
    try {
      const handlerResponse = await handler(req, ctx);
      response = handlerResponse;
      // Headers on a Response we constructed are mutable; on a Response from
      // fetch they are not, hence the guard rather than a bare set.
      safeSetHeader(response, 'x-request-id', requestId);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        safeSetHeader(response, 'cache-control', 'no-store');
      }
    } catch (err) {
      if (!(err instanceof AppError)) {
        logger.error(
          { requestId, route, method: req.method, err: err instanceof Error ? err : { message: String(err) } },
          'unhandled error in route',
        );
      } else {
        logger.warn({ requestId, route, code: err.code, status: err.status }, 'request rejected');
      }
      response = errorResponse(err, requestId);
    }

    observeRequest(route, response.status, Date.now() - startedAt);
    return response;
  };
}

function safeSetHeader(response: Response, name: string, value: string): void {
  try {
    response.headers.set(name, value);
  } catch {
    // Immutable headers (a proxied Response): the status still gets counted,
    // and losing a tracing header is not worth failing the request over.
  }
}

/**
 * Resolve the caller or throw 401.
 *
 * Deliberately a hard throw: a route that needs a user must not be able to
 * proceed with `null` and accidentally operate unscoped.
 */
export async function requireUser(req: Request, db: SqlClient): Promise<User> {
  const token = readCookie(req.headers.get('cookie'), SESSION_COOKIE);
  const user = await resolveSession(db, token);
  if (!user) throw unauthorized();
  return user;
}

/** Optional variant for public-but-personalised endpoints (search, graph). */
export async function optionalUser(req: Request, db: SqlClient): Promise<User | null> {
  const token = readCookie(req.headers.get('cookie'), SESSION_COOKIE);
  if (!token) return null;
  return resolveSession(db, token);
}
