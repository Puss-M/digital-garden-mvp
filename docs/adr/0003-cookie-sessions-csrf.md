# ADR 0003 — Server-side cookie sessions with double-submit CSRF

## Status
Accepted.

## Context
The app needs authentication that is (a) secure against the usual web threats,
(b) simple to reason about, and (c) implementable without a native dependency or
a third-party auth service (no paid keys are available; the image is Alpine and we
want zero native build steps). Two mainstream shapes:

- **Stateless JWTs** in a cookie or `Authorization` header.
- **Opaque tokens backed by a server-side session table.**

And, because auth rides in a cookie, CSRF must be addressed regardless.

## Decision
- **Opaque random session tokens, server-side sessions.** A 32-byte random token
  is sent in an HttpOnly cookie (`dg_session`); the `sessions` table stores only
  its **SHA-256 hash** as `bytea`. A database leak does not yield usable cookies.
  Expiry is `SESSION_TTL_HOURS` (default 168 h); `last_seen_at` is refreshed on
  use.
- **Cookie attributes**: `HttpOnly`, `Secure` when served over https,
  `SameSite=Lax`, `Path=/`, `Max-Age = TTL`.
- **CSRF: double-submit token** bound to the session. A `dg_csrf` value is issued
  with the session; every mutating request must echo it in `x-csrf-token`.
  Mismatch/missing → `403 forbidden`. `SameSite=Lax` is defence in depth.
- **Passwords: scrypt** (`N=2^15, r=8, p=1, keylen=64`, per-password salt),
  compare with `crypto.timingSafeEqual`, stored with parameters so they can be
  raised and upgraded on login.

## Consequences
- **Revocation is real**: deleting the session row logs the user out everywhere
  that token was used. JWTs cannot do this without a denylist (which reintroduces
  the state they were supposed to avoid).
- **Every authenticated request costs one indexed lookup** on `token_hash`. This
  is a cheap primary-key-ish read; acceptable, and it is the same read that
  enforces expiry and refresh.
- **No client-readable auth state**, which blunts XSS token theft (HttpOnly). The
  `dg_csrf` cookie is intentionally readable but carries no authority by itself.
- **Horizontal scaling needs a shared session store** — already true here because
  sessions live in Postgres. No extra work.
- scrypt has no native dependency (Node stdlib) and is memory-hard; the image
  stays Alpine-clean.

## Alternatives rejected
- **JWT stateless auth.** No true logout, no server-side expiry without a
  denylist, and key management to get wrong. For a single-service app the
  stateless upside (no DB hit) is not worth losing revocation. Rejected.
- **`Authorization: Bearer` instead of a cookie.** Immune to CSRF but pushes token
  storage into JS (`localStorage`), which is *worse* under XSS, and forces every
  client call to manage headers. Rejected.
- **`SameSite=Strict` only, no CSRF token.** Breaks legitimate top-level
  navigation logins and is not uniformly enforced by old browsers; a token is the
  reliable control and Lax is the belt. Rejected as sole control.
- **argon2id.** Preferable on paper but needs a native addon; scrypt at these
  parameters is the dependency-free equivalent. Rejected on build simplicity, not
  on security.
