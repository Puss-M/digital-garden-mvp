# Security

Design of record for authentication, authorisation and the trust boundaries.
Values here are the contract the `src/server/**` and `app/api/**` code
implements; where a value is a tunable it is named with its default.

Related: [ARCHITECTURE.md](ARCHITECTURE.md) §7 (failure modes),
[adr/0003-cookie-sessions-csrf.md](adr/0003-cookie-sessions-csrf.md).

---

## 1. Threat model (STRIDE-lite)

Scope: a single-tenant deployment of the garden. Attacker capabilities assumed:
unauthenticated network access, a valid low-privilege account, and control of
request bodies / headers.

| Threat | STRIDE | Example | Mitigation |
|---|---|---|---|
| Session theft | Spoofing | Stolen cookie replayed | HttpOnly + Secure + SameSite=Lax cookie; session row stores only SHA-256 of the token; TTL expiry (`SESSION_TTL_HOURS`, default 168 h); `last_seen_at` refresh window. |
| CSRF | Tampering | Cross-site form POSTs a note | Double-submit CSRF token bound to the session; `SameSite=Lax` as defence in depth; all mutating routes are POST/DELETE and require the header token. |
| SQL injection | Tampering | `'; drop table notes;--` in `q` | Every query is parameterised (`$1..$n`); no string interpolation of user input into SQL. Only the dialect's fixed fragments are interpolated. |
| Stored XSS | Tampering / Info disclosure | `<script>` in a note body | React escapes by default; no `dangerouslySetInnerHTML` on user content; note body rendered as text. |
| Private note disclosure | Information disclosure | Reading another user's private note by id | Authorisation check in the repository query (`viewer_id` filter), not only in the handler. `visibility='private'` rows are invisible to non-owners at the SQL layer. |
| Enumeration | Information disclosure | Probing which emails exist | Login failure is a uniform `401 unauthorized` regardless of whether the email exists; constant-ish work on the password path. |
| Brute force | Denial of service / Spoofing | Password guessing | Tighter auth token bucket (`RATE_LIMIT_AUTH_*`); per-IP and per-email keys. |
| Resource exhaustion | Denial of service | Huge body / wide query | zod length caps mirroring DB `check`s (body ≤ 8000, title ≤ 200); pagination `limit` clamped; rate limits on all routes. |
| Privilege escalation | Elevation of privilege | Acting as another `author_id` | `author_id` is taken from the session, never from the request body; delete checks `author_id = session.userId` in SQL. |

Out of scope items are listed in §8.

---

## 2. Authentication

- **Credential**: email + password. `users.email` is unique case-insensitively
  via a `lower(email)` unique index (no `citext` dependency).
- **Password storage**: **scrypt** via Node's `crypto.scrypt`.
  - Parameters: `N = 2^15 (32768)`, `r = 8`, `p = 1`, `keylen = 64`, random
    16-byte salt per password. Stored as `scrypt$N$r$p$salt$hash` so parameters
    can be raised later without invalidating old hashes (verify by reading the
    stored parameters, then upgrade-on-login if they are below current).
  - Why scrypt and not bcrypt/argon2: it is in the Node standard library (no
    native build step in the Alpine image), is memory-hard (defeats GPU/ASIC
    cracking in a way bcrypt is not), and has no external dependency to vet.
    Argon2id would be a fine choice too but needs a native addon; scrypt is the
    pragmatic, dependency-free equivalent at these parameters.
  - Comparison uses `crypto.timingSafeEqual` on the derived key.
- **Registration** creates the user and a session in one transaction.

---

## 3. Sessions

Opaque random tokens, server-side sessions — not JWTs.

- **Token**: 32 random bytes, base64url. Sent once to the client in the cookie.
- **Storage**: the `sessions` table stores `token_hash = SHA-256(token)` as
  `bytea`. A database leak does not yield usable cookies, because the raw token
  is never persisted.
- **Lookup**: hash the presented cookie, `select ... where token_hash = $1 and
  expires_at > now()`.
- **Expiry**: `expires_at = now() + SESSION_TTL_HOURS` (default 168 h = 7 days).
  `last_seen_at` is refreshed (throttled) on use; sliding extension is bounded by
  the same TTL so a token cannot live forever.

### Cookie attributes (exact)

| Attribute | Value | Why |
|---|---|---|
| `Name` | `dg_session` | — |
| `HttpOnly` | `true` | JavaScript cannot read it; blunts XSS token theft. |
| `Secure` | `true` when `APP_URL` is https | Never sent over plaintext. In local http dev this is relaxed only because the dev server is http; production must be https. |
| `SameSite` | `Lax` | Not sent on cross-site sub-requests/POSTs; allows top-level navigation. |
| `Path` | `/` | — |
| `Max-Age` | `SESSION_TTL_HOURS × 3600` | Mirrors server expiry so the browser drops it too. |

The CSRF cookie uses the same flags but is readable by the app's own script only
to echo it back in a header (double-submit); it carries no authority on its own.

---

## 4. CSRF

Double-submit token, bound to the session:

1. On login the server issues a random `csrf_token`, stores it alongside the
   session (or derives it from the session id with a server key), and sets it in
   a cookie (`dg_csrf`, not HttpOnly so the client can read it) and makes it
   available to the page.
2. Every mutating request (`POST`, `DELETE`, `PATCH`) must send the same value in
   the `x-csrf-token` header.
3. The server rejects with `403 forbidden` if the header is missing or does not
   match the session's token.

`SameSite=Lax` already blocks the classic cross-site POST; the double-submit
token is the primary control and Lax is defence in depth (older browsers, or
same-site subdomain attacks).

---

## 5. Authorisation

- **Model**: owner-based. A user may create notes; may read `public` notes and
  their own `private` notes; may delete only notes they authored.
- **Enforcement point**: the SQL. Read queries take `viewerId` and add
  `(visibility = 'public' or author_id = $viewer)`. Delete is
  `delete from notes where id = $1 and author_id = $2`. Authorisation that lives
  only in a handler is one refactor away from a hole; it lives in the repository
  contract (`src/domain/ports.ts`).
- **401 vs 403**: no valid session → `401 unauthorized`; valid session but not
  permitted → `403 forbidden`. Private notes that exist but are not yours are
  reported as `404 not_found` to avoid confirming their existence.

---

## 6. Input validation

- **One zod schema per route**, applied before the service is called. The route
  handler is the only place raw `Request` data is touched.
- **Caps mirror the database**: `body` 1–8000 chars, `title` ≤ 200, `tags`
  bounded count and length, `limit` clamped to an allowed range, `mode` and
  `visibility` are enums. A value that passes zod must not trip a DB `check`;
  if it somehow does, that is a bug, surfaced as `500` not silently swallowed.
- **Cursors** are decoded defensively; a malformed cursor is treated as absent.
- **Validation errors** return `400 bad_request` with `details: [{path, message}]`,
  never a stack trace.

---

## 7. Rate limiting and secrets

- **Rate limiting** is a token bucket per `(route-class, identity)` where identity
  is the user id when authenticated and the IP otherwise. State is the
  `rate_limit_buckets` table, so it survives restarts and is shared across
  processes. Two buckets: a general one (`RATE_LIMIT_CAPACITY` /
  `RATE_LIMIT_REFILL_PER_SEC`) and a tighter auth one (`RATE_LIMIT_AUTH_*`).
  Exceeding returns `429 rate_limited` with a `Retry-After` header.
- **Secrets**: read from the environment only (`EMBEDDING_HTTP_KEY`,
  `DATABASE_URL`). Never logged — the logger redacts known secret keys. Never in
  the client bundle: there are no `NEXT_PUBLIC_*` secrets, and auth is entirely
  server-side. `.env*` is git-ignored; `.env.example` contains no real values.
- **Logs** carry a `requestId` and structured fields; request bodies (which may
  contain credentials) are not logged.

---

## 8. Explicitly out of scope

Honest list of what is *not* implemented, so no one assumes it is:

- **Email verification** — accounts are usable immediately; no proof of inbox
  ownership.
- **OAuth / SSO / MFA** — password only.
- **Password reset flow** — not present.
- **Multi-tenant isolation** — the trust model assumes one deployment's users;
  there is no org/tenant boundary.
- **Content moderation / abuse reporting** — public notes are not scanned.
- **Encryption at rest** — delegated to the database/volume; the app does not
  encrypt columns.
- **Audit log** — no tamper-evident record of sensitive actions beyond
  application logs.
- **Denial-of-service beyond rate limits** — no WAF, no per-connection caps at the
  edge; deploy behind a proxy that provides these.

---

## 9. Disclosure

If you find a vulnerability, **do not open a public issue**. Report it privately
to the maintainers via the repository's security advisory channel (GitHub
"Report a vulnerability") or by email to the address on the maintainer's profile.
Include reproduction steps and affected version (`APP_VERSION` from
`/api/health`). We aim to acknowledge within a few business days. Please give us
a reasonable window to ship a fix before public disclosure.
