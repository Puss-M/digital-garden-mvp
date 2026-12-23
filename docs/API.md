# API

HTTP interface for the garden. Handlers live under `app/api/**` (owned by the
server layer); request/response *shapes* are fixed by `src/domain/types.ts` and
the zod schemas at each route. This document is the contract those handlers
implement — if a shape here and the code disagree, the code is wrong.

Base URL: `APP_URL` (default `http://localhost:3000`).

## Conventions

- All bodies are JSON (`Content-Type: application/json`).
- All responses are JSON, including errors, except the SSE stream.
- **Auth** is the `dg_session` cookie (HttpOnly). No bearer tokens.
- **CSRF**: every mutating request (`POST`/`PATCH`/`DELETE`) must send the
  `x-csrf-token` header equal to the `dg_csrf` cookie. Missing/mismatched → `403`.
- **Error envelope** (every non-2xx except SSE):

```jsonc
{
  "error": {
    "code": "bad_request",           // see the enum below
    "message": "human readable",
    "details": [{ "path": "body", "message": "String must contain at least 1 character(s)" }],
    "requestId": "01J..."            // greps to one server log line
  }
}
```

### Error codes (`ApiErrorCode`)

| Code | HTTP | Meaning |
|---|---|---|
| `bad_request` | 400 | Validation failed; see `details`. |
| `unauthorized` | 401 | No/expired session. |
| `forbidden` | 403 | Authenticated but not allowed (or CSRF failure). |
| `not_found` | 404 | Resource absent *or* not visible to you. |
| `conflict` | 409 | Uniqueness violation (e.g. email already registered). |
| `rate_limited` | 429 | Token bucket empty; honour `Retry-After`. |
| `unavailable` | 503 | Database or a required dependency is down. |
| `internal` | 500 | Unexpected; `requestId` correlates to the log. |

### Identifiers & types

`id`, `authorId` are UUID strings. `createdAt`/`updatedAt` are ISO-8601.
`visibility` is `"public" | "private"`, default `"public"`. `mode` is
`"hybrid" | "vector" | "keyword"`, default `"hybrid"`.

---

## Endpoints

| Method | Path | Auth | CSRF | Purpose |
|---|---|---|---|---|
| GET | `/api/health` | none | — | Liveness/readiness report. |
| POST | `/api/auth/register` | none | yes | Create account + session. |
| POST | `/api/auth/login` | none | yes | Authenticate, issue session. |
| POST | `/api/auth/logout` | session | yes | Revoke current session. |
| GET | `/api/auth/me` | session | — | Current user. |
| GET | `/api/notes` | optional | — | List feed (cursor paginated). |
| POST | `/api/notes` | session | yes | Create a note; returns related. |
| GET | `/api/notes/:id` | optional | — | Fetch one note. |
| DELETE | `/api/notes/:id` | session | yes | Delete own note. |
| GET | `/api/search` | optional | — | Hybrid retrieval. |
| GET | `/api/graph` | optional | — | Projected notes + edges. |
| GET | `/api/events` | session | — | SSE: note-created broadcast. |

---

### GET `/api/health`

No auth. Always `200` unless the process is dead; a `degraded` status is still
`200` so orchestrators keep the pod in rotation while a soft check is failing.

Response `HealthReport`:

```jsonc
{
  "status": "ok",                 // "ok" | "degraded"
  "version": "0.2.0",             // APP_VERSION
  "uptimeSeconds": 1234,
  "checks": [
    { "name": "db",        "ok": true, "latencyMs": 3 },
    { "name": "embedding", "ok": true, "detail": "offline" }
  ]
}
```

---

### POST `/api/auth/register`

Request:

| Field | Type | Rules |
|---|---|---|
| `email` | string | valid email, ≤ 320 chars |
| `password` | string | 8–200 chars |
| `displayName` | string | 1–64 chars |

Response `201`:

```jsonc
{ "user": { "id": "…", "email": "a@b.c", "displayName": "Ada", "createdAt": "2026-01-01T00:00:00.000Z" } }
```

Sets `dg_session` and `dg_csrf` cookies. `409 conflict` if the email exists.

---

### POST `/api/auth/login`

Request: `{ "email": string, "password": string }`.

Response `200`: `{ "user": User }`, fresh cookies. Wrong email or password is a
uniform `401 unauthorized` (no enumeration). Rate-limited with the auth bucket;
`429` includes `Retry-After`.

---

### POST `/api/auth/logout`

Revokes the current session, clears cookies. `204 No Content`.

---

### GET `/api/auth/me`

`200 { "user": User }` or `401 unauthorized`.

---

### GET `/api/notes`

Query (`ListNotesQuery`):

| Param | Type | Default | Notes |
|---|---|---|---|
| `limit` | int | 20 | clamped 1–100 |
| `cursor` | string | — | opaque keyset cursor from a prior `nextCursor` |
| `q` | string | — | optional lexical filter |
| `tag` | string | — | single tag filter |
| `includePrivate` | bool | false | only honoured when authenticated |

Response `200` `Paginated<Note>`:

```jsonc
{ "items": [ /* Note, no embedding */ ], "nextCursor": "eyJjcmVhdGVkQXQiOi…" }
```

`nextCursor` is `null` on the last page.

---

### POST `/api/notes`

Auth required. Request `CreateNoteInput`:

| Field | Type | Rules |
|---|---|---|
| `title` | string? | ≤ 200 chars |
| `body` | string | 1–8000 chars |
| `tags` | string[]? | ≤ 20 tags, each ≤ 40 chars |
| `visibility` | `"public" \| "private"`? | default `"public"` |

Response `201` `CreateNoteResult`:

```jsonc
{
  "note": { "id": "…", "authorId": "…", "authorName": "Ada", "title": "…", "body": "…",
            "tags": ["pgvector"], "visibility": "public",
            "createdAt": "…", "updatedAt": "…" },
  "related": [
    { "note": { /* Note */ }, "score": 0.83, "reason": "shares tags: pgvector",
      "signals": { "vectorRank": 1, "vectorScore": 0.91, "keywordRank": 3,
                   "keywordScore": 0.42, "fusedScore": 0.83 } }
  ]
}
```

If the embedding provider is down, `related` is `[]` and the note is still
created (degraded, see ARCHITECTURE §7).

---

### GET `/api/notes/:id`

`200 { "note": Note }`. `404 not_found` if absent *or* private and not yours.
`401` is not used here — a private note of someone else is a `404`.

---

### DELETE `/api/notes/:id`

Auth required; deletes only if `author_id` matches. `204` on success,
`404` if not found or not yours.

---

### GET `/api/search`

Auth optional (`viewerId` lets private notes appear for their owner). Query
(`SearchRequest`, all from the query string):

| Param | Type | Default | Notes |
|---|---|---|---|
| `q` | string | (required) | 1–500 chars; missing → `400` |
| `limit` | int | 10 | clamped 1–50 |
| `mode` | `hybrid\|vector\|keyword` | `hybrid` | |
| `diversify` | bool | true | MMR on/off |
| `authorId` | uuid? | — | restrict to one author |

Response `200`:

```jsonc
{ "hits": [ { "note": Note, "score": 0.87, "reason": "…", "signals": { … } } ] }
```

---

### GET `/api/graph`

Auth optional. Response `200` `GraphPayload`:

```jsonc
{
  "notes": [ { "...Note": true, "x": 12.3, "y": -4.5, "cluster": 2 } ],
  "edges": [ { "sourceId": "…", "targetId": "…", "weight": 0.72 } ],
  "layout": { "count": 60, "nNeighbors": 15, "minDist": 0.1, "seed": 42, "generatedAt": "…" }
}
```

`cluster` is the integer cluster label; `weight` is cosine similarity in `[0,1]`.
Layouts are cached per viewer (`graph_layouts`), so repeat calls are a row read.

---

### GET `/api/events` (SSE)

Auth required. `Content-Type: text/event-stream`. Frames:

```
event: note.created
data: {"note": { /* Note */ }}
```

Clients reconcile by refetching lists; a missed frame is not fatal. Delivery is
best-effort — a dropped stream never affects a write.

---

## CSRF flow — copy-paste curl

```bash
BASE=http://localhost:3000

# 1) Register and capture cookies into a jar.
curl -s -c jar.txt -X POST "$BASE/api/auth/register" \
  -H 'content-type: application/json' \
  -d '{"email":"demo@example.com","password":"demo-password-123","displayName":"Demo"}'

# 2) Read the CSRF token from the cookie jar (dg_csrf).
CSRF=$(awk '$6=="dg_csrf"{print $7}' jar.txt)

# 3) Create a note, echoing the token in the header.
curl -s -b jar.txt -X POST "$BASE/api/notes" \
  -H 'content-type: application/json' \
  -H "x-csrf-token: $CSRF" \
  -d '{"title":"pgvector 与 HNSW","body":"向量检索的近似最近邻索引","tags":["pgvector","向量检索"],"visibility":"public"}'

# 4) Search (no CSRF needed for GET).
curl -s "$BASE/api/search?q=向量检索&limit=5"

# 5) Health.
curl -s "$BASE/api/health"
```

A mutating request without step 3's header returns `403 forbidden`.
