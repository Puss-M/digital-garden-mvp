-- 0001_init.sql — canonical schema.
--
-- This file is written once and executed by both dialects:
--   * production : managed Postgres 16 + pgvector  (EMBEDDING_TYPE = vector(1024))
--   * embedded   : PGlite WASM Postgres            (EMBEDDING_TYPE = real[])
--
-- The migration runner substitutes the {{...}} placeholders. Keeping one file
-- avoids the classic failure mode where the test schema and the prod schema
-- drift apart and every integration test passes against a fiction.

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- ---------------------------------------------------------------------------
-- users & sessions
-- ---------------------------------------------------------------------------

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  display_name  text not null check (length(display_name) between 1 and 64),
  password_hash text not null,
  created_at    timestamptz not null default now()
);
-- case-insensitive uniqueness without depending on citext being installed
create unique index if not exists users_email_lower_key on users (lower(email));

create table if not exists sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  -- SHA-256 of the opaque cookie value; the raw token never touches the DB.
  token_hash   bytea not null unique,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists sessions_user_idx on sessions (user_id);
create index if not exists sessions_expiry_idx on sessions (expires_at);

-- ---------------------------------------------------------------------------
-- notes
-- ---------------------------------------------------------------------------

create table if not exists notes (
  id         uuid primary key default gen_random_uuid(),
  author_id  uuid not null references users (id) on delete cascade,
  title      text check (title is null or length(title) <= 200),
  body       text not null check (length(body) between 1 and 8000),
  tags       text[] not null default '{}',
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  embedding  {{EMBEDDING_TYPE}} null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Lexical index is a generated column: it can never fall out of sync with
  -- `body`, which is the bug that kills every hand-maintained FTS column.
  fts        tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))) stored
);

create index if not exists notes_created_idx on notes (created_at desc, id desc);
create index if not exists notes_author_idx  on notes (author_id, created_at desc);
create index if not exists notes_tags_idx    on notes using gin (tags);
create index if not exists notes_fts_idx     on notes using gin (fts);
-- trigram index carries the CJK/fuzzy case that tsvector's 'simple'
-- dictionary cannot segment; without it Chinese keyword search degrades to a
-- full scan.
create index if not exists notes_body_trgm_idx on notes using gin (body gin_trgm_ops);

{{EMBEDDING_INDEX}}

-- ---------------------------------------------------------------------------
-- cached graph layouts
-- ---------------------------------------------------------------------------

create table if not exists graph_layouts (
  -- 'all' for the public garden, 'user:<uuid>' for a private-scoped view.
  viewer_key text primary key,
  payload    jsonb not null,
  note_count integer not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- rate limiting (survives restarts and works across processes)
-- ---------------------------------------------------------------------------

create table if not exists rate_limit_buckets (
  bucket_key text primary key,
  tokens     double precision not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- lexical scoring
-- ---------------------------------------------------------------------------
-- Combines word-level ranking (ts_rank) with trigram similarity so that a
-- Chinese query still gets a meaningful lexical signal. Returns 0 when neither
-- signal fires, which lets the caller distinguish "no lexical match" from
-- "matched with score 0".
create or replace function lexical_score(q text, doc_fts tsvector, doc_body text)
returns double precision
language sql
immutable
as $$
  select greatest(
    coalesce(ts_rank(doc_fts, plainto_tsquery('simple', q)), 0)::double precision,
    similarity(doc_body, q)::double precision * 0.5
  );
$$;
