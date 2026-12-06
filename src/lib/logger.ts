/**
 * Structured JSON logger — hand-rolled on purpose.
 *
 * A logging dependency (pino etc.) buys transports and serialisers we do not
 * need, and costs a bundle-time edge incompatibility. Forty lines of JSON
 * gives machine-readable lines in production and readable fallback in tests.
 *
 * Redaction runs on every payload: an `Authorization` header captured by a
 * generic request log must never reach a log aggregator in plaintext.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const REDACT_PATTERN = /password|token|secret|authorization|cookie|apikey|api_key/i;
const REDACTED = '[redacted]';

let activeLevel: LogLevel = 'info';

export function setLogLevel(level: LogLevel): void {
  activeLevel = level;
}

/** Deep-redact, bounded in depth and breadth so a cyclic/huge object cannot hang a request. */
function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redact(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = REDACT_PATTERN.test(key) ? REDACTED : redact(inner, depth + 1);
  }
  return out;
}

function emit(level: LogLevel, fields: Record<string, unknown>, msg: string): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[activeLevel]) return;
  const record = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(redact(fields) as Record<string, unknown>),
  };

  // Edge runtimes and the browser can lack process.stdout; fall back to the
  // console facade, which every runtime provides. These `console` reads are this
  // module's terminal sink — the one place a console reference is the
  // implementation rather than a stray debug statement.
  const line = safeStringify(record);
  const stream = typeof process !== 'undefined' ? process.stdout : undefined;
  if (stream && typeof stream.write === 'function') {
    stream.write(line + '\n');
    return;
  }
  /* eslint-disable no-console -- terminal sink when process.stdout is absent */
  const target =
    level === 'error' && typeof console.error === 'function'
      ? console.error
      : level === 'warn' && typeof console.warn === 'function'
        ? console.warn
        : typeof console.log === 'function'
          ? console.log
          : undefined;
  /* eslint-enable no-console */
  target?.(line);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    // A circular reference or a BigInt must not take down the request that
    // was merely trying to log.
    return JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'log serialization failed' });
  }
}

export interface Logger {
  debug(fields: Record<string, unknown>, msg: string): void;
  info(fields: Record<string, unknown>, msg: string): void;
  warn(fields: Record<string, unknown>, msg: string): void;
  error(fields: Record<string, unknown>, msg: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

function makeLogger(bindings: Record<string, unknown>): Logger {
  const write = (level: LogLevel) => (fields: Record<string, unknown>, msg: string) =>
    emit(level, { ...bindings, ...fields }, msg);
  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child: (extra) => makeLogger({ ...bindings, ...extra }),
  };
}

export const logger: Logger = makeLogger({});
