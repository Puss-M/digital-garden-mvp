/**
 * Environment configuration — validated once, at the boundary.
 *
 * Why validate at all: a missing DATABASE_URL in production must not surface as
 * a confusing driver error on the first request, and a typo in SQL_DIALECT must
 * not silently fall back to pgvector against a portable database (that would
 * 500 on every search). Failing fast, with every problem listed at once, turns
 * a 2 a.m. incident into a one-line fix.
 */
import { z } from 'zod';

/** `.env` files routinely carry `KEY=` for "unset"; treat that as absent. */
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const positiveInt = (fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().positive().max(max).default(fallback);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_VERSION: z.string().trim().min(1).default('dev'),

    /** Absent means "embedded PGlite", which is the portable dev/test mode. */
    DATABASE_URL: optionalString,
    SQL_DIALECT: z.enum(['pgvector', 'portable']).optional(),

    EMBEDDING_PROVIDER: z.enum(['offline', 'http']).default('offline'),
    EMBEDDING_HTTP_URL: optionalString,
    EMBEDDING_HTTP_KEY: optionalString,
    EMBEDDING_MODEL: optionalString,

    SESSION_TTL_HOURS: positiveInt(720),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    /** Default read budget: 60 burst, 1/s sustained. */
    RATE_LIMIT_CAPACITY: positiveInt(60),
    RATE_LIMIT_REFILL_PER_SEC: z.coerce.number().positive().default(1),
    /** Write budget: 10 burst, ~10/min sustained (the note-create limit). */
    RATE_LIMIT_WRITE_CAPACITY: positiveInt(10),
    RATE_LIMIT_WRITE_REFILL_PER_SEC: z.coerce.number().positive().default(10 / 60),
  })
  // Cross-field rules live here so the error message can name the pair that
  // is inconsistent, rather than the one field that happens to be missing.
  .superRefine((value, ctx) => {
    if (value.EMBEDDING_PROVIDER === 'http' && !value.EMBEDDING_HTTP_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMBEDDING_HTTP_URL'],
        message: 'required when EMBEDDING_PROVIDER=http',
      });
    }
    if (value.DATABASE_URL && !/^postgres(ql)?:\/\//i.test(value.DATABASE_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'must be a postgres:// or postgresql:// connection string',
      });
    }
    if (value.SQL_DIALECT === 'pgvector' && !value.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SQL_DIALECT'],
        message: 'pgvector dialect requires a real DATABASE_URL; embedded mode is portable only',
      });
    }
  });

export type Env = Readonly<z.infer<typeof envSchema>>;

/** Structural shape of a zod issue; avoids binding to a zod internal type path. */
type IssueLike = { readonly path: readonly PropertyKey[]; readonly message: string };

function formatIssues(issues: readonly IssueLike[]): string {
  const lines = issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
    return `  - ${path}: ${issue.message}`;
  });
  return `Invalid environment configuration:\n${lines.join('\n')}`;
}

/** Parse and freeze. Throws a single error listing every problem. */
export function loadEnv(raw: Record<string, string | undefined> = readProcessEnv()): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(formatIssues(parsed.error.issues));
  }
  return Object.freeze(parsed.data);
}

function readProcessEnv(): Record<string, string | undefined> {
  // Edge and browser bundles have no `process`; reading it lazily keeps this
  // module importable there without a bundler-level shim.
  return typeof process === 'undefined' ? {} : process.env;
}

let cached: Env | null = null;

/**
 * Lazily parsed, frozen configuration.
 *
 * Deliberately lazy rather than parsed at import time: a route module is
 * imported by `next build` in an environment that may legitimately have no
 * runtime configuration yet. The failure still happens before any request is
 * served (first property read), so we keep fail-fast behaviour without
 * breaking the build.
 */
export const env: Env = new Proxy({} as Env, {
  get(_target, key) {
    cached ??= loadEnv();
    return cached[key as keyof Env];
  },
  has(_target, key) {
    cached ??= loadEnv();
    return key in cached;
  },
  ownKeys() {
    cached ??= loadEnv();
    return Reflect.ownKeys(cached);
  },
  getOwnPropertyDescriptor(_target, key) {
    cached ??= loadEnv();
    return { configurable: true, enumerable: true, value: cached[key as keyof Env] };
  },
});

/** Test hook: drop the memoised config so a new env can be observed. */
export function resetEnvForTests(): void {
  cached = null;
}
