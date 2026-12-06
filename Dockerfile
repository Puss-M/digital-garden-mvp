# syntax=docker/dockerfile:1.7
# =============================================================================
# Digital Garden — production image (multi-stage).
#
#   deps     -> install exact deps from the lockfile (cached npm download dir)
#   builder  -> next build (no secrets required at build time)
#   migrator -> small image that can run db:migrate (scripts/migrate.ts) once
#   runner   -> distroless-ish node:22-alpine running the standalone server
#
# IMPORTANT: the runner copies `.next/standalone`. That directory exists because
# next.config.ts sets `output: 'standalone'`. The builder stage asserts the
# artefact is present, so an edit that drops the setting fails here with a clear
# message instead of producing an image that cannot start.
# =============================================================================

# ---- deps -------------------------------------------------------------------
# Only the manifests are copied, so this layer cache survives every source edit.
FROM node:22-alpine AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# Cache mount keeps the npm download cache out of the image layer.
# (Requires BuildKit, which is the default engine and what build-push-action uses.)
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ---- builder ----------------------------------------------------------------
FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time env is deliberately minimal and secret-free: the app must not need
# credentials to compile (verified: `npm run build` succeeds with no DATABASE_URL;
# the DB/embedding clients are constructed at request time, not module load).
ARG APP_VERSION=0.2.0
ENV APP_VERSION=${APP_VERSION}
RUN npm run build
# Fail with a clear message (not a cryptic COPY error) if standalone output is off.
RUN test -f .next/standalone/server.js \
    || (echo "ERROR: .next/standalone not found. next.config.ts must set output: 'standalone'." >&2; exit 1)

# ---- migrator ---------------------------------------------------------------
# One-shot image for `docker compose run migrate`. Needs tsx (a devDependency),
# the migration files and the data-layer source, but not the Next build.
FROM node:22-alpine AS migrator
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY db ./db
COPY scripts ./scripts
CMD ["npx", "tsx", "scripts/migrate.ts"]

# ---- runner -----------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Non-root runtime user. Fixed uid/gid so volume permissions are predictable.
RUN addgroup -g 10001 -S app \
 && adduser -u 10001 -S app -G app

COPY --from=builder --chown=app:app /app/public ./public
# standalone bundles the minimal node_modules and dist server; static assets and
# public/ are NOT inside it and must be copied alongside.
COPY --from=builder --chown=app:app /app/.next/standalone ./
COPY --from=builder --chown=app:app /app/.next/static ./.next/static
# Migrations ship with the image so the same artefact can run db:migrate.
COPY --from=builder --chown=app:app /app/db ./db

USER app
EXPOSE 3000

# /api/health returns 200 with a JSON HealthReport; degraded bodies still 200.
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["node", "server.js"]
