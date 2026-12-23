/**
 * Error taxonomy for the HTTP boundary.
 *
 * Why a class instead of throwing strings: the status code and the wire
 * `code` must be decided by the code that *knows* what went wrong, not by a
 * mapping table at the edge that guesses from a message. Guessing is how a
 * duplicate-email conflict becomes a 500 and how an SQL fragment ends up in a
 * user-visible message.
 */
import type { ApiError, ApiErrorCode } from '../domain/types';

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
};

/** Message used for anything we did not author ourselves. */
const GENERIC_INTERNAL = 'An unexpected error occurred.';

export type ErrorDetail = { path: string; message: string };

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: ErrorDetail[];
  /** Present on 429/503 so the transport can emit `Retry-After`. */
  readonly retryAfterMs?: number;

  constructor(
    code: ApiErrorCode,
    message: string,
    options: { details?: ErrorDetail[]; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export function badRequest(message: string, details?: ErrorDetail[]): AppError {
  return new AppError('bad_request', message, { details });
}
export function unauthorized(message = 'Authentication required.'): AppError {
  return new AppError('unauthorized', message);
}
export function forbidden(message = 'You do not have access to this resource.'): AppError {
  return new AppError('forbidden', message);
}
export function notFound(message = 'Not found.'): AppError {
  return new AppError('not_found', message);
}
export function conflict(message: string): AppError {
  return new AppError('conflict', message);
}
export function rateLimited(retryAfterMs: number): AppError {
  return new AppError('rate_limited', 'Too many requests. Please slow down.', { retryAfterMs });
}
export function unavailable(message = 'Service temporarily unavailable.'): AppError {
  return new AppError('unavailable', message);
}
export function internal(message = GENERIC_INTERNAL, cause?: unknown): AppError {
  return new AppError('internal', message, { cause });
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Normalise anything thrown into the wire shape.
 *
 * The non-AppError branch intentionally drops the original message: it may be a
 * driver error containing the failing SQL, a column name, or a connection
 * string. The stack and cause stay server-side, in the log line the caller
 * writes next to this call.
 */
export function toApiError(err: unknown, requestId: string): ApiError {
  if (isAppError(err)) {
    const isInternal = err.code === 'internal';
    return {
      error: {
        code: err.code,
        message: isInternal ? GENERIC_INTERNAL : err.message,
        // Field details are only meaningful for client-caused failures; echoing
        // them for 5xx would describe our internals back to the caller.
        ...(err.details && !isInternal ? { details: err.details } : {}),
        requestId,
      },
    };
  }
  return { error: { code: 'internal', message: GENERIC_INTERNAL, requestId } };
}
