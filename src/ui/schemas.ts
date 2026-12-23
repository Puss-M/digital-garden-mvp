/**
 * Runtime schemas for everything that arrives from the network.
 *
 * The domain types describe the shape we *expect*; these schemas describe what we
 * *accept*. Parsing at this boundary means a malformed or future-shaped payload
 * surfaces as a typed internal error instead of `undefined` leaking into render
 * code. Every schema mirrors an interface in `src/domain/types.ts`; when that
 * file changes, this one must follow.
 */
import { z } from 'zod';

const isoString = z.string().min(1);

export const visibilitySchema = z.enum(['public', 'private']);
export const retrievalModeSchema = z.enum(['hybrid', 'vector', 'keyword']);

export const noteSchema = z.object({
  id: z.string().min(1),
  authorId: z.string().min(1),
  authorName: z.string(),
  title: z.string().nullable(),
  body: z.string(),
  tags: z.array(z.string()),
  visibility: visibilitySchema,
  createdAt: isoString,
  updatedAt: isoString,
});

export const userSchema = z.object({
  id: z.string().min(1),
  email: z.string(),
  displayName: z.string(),
  createdAt: isoString,
});

export const searchHitSchema = z.object({
  note: noteSchema,
  score: z.number(),
  signals: z.object({
    vectorRank: z.number().optional(),
    vectorScore: z.number().optional(),
    keywordRank: z.number().optional(),
    keywordScore: z.number().optional(),
    fusedScore: z.number(),
    mmrPenalty: z.number().optional(),
  }),
  reason: z.string(),
});

export const paginatedNotesSchema = z.object({
  items: z.array(noteSchema),
  nextCursor: z.string().nullable(),
});

export const searchResponseSchema = z.object({
  hits: z.array(searchHitSchema),
});

export const createNoteResultSchema = z.object({
  note: noteSchema,
  related: z.array(searchHitSchema),
});

export const sessionResponseSchema = z.object({ user: userSchema });

export const projectedNoteSchema = noteSchema.extend({
  x: z.number(),
  y: z.number(),
  cluster: z.number(),
});

export const graphPayloadSchema = z.object({
  notes: z.array(projectedNoteSchema),
  edges: z.array(
    z.object({
      sourceId: z.string(),
      targetId: z.string(),
      weight: z.number(),
    }),
  ),
  layout: z.object({
    count: z.number(),
    nNeighbors: z.number(),
    minDist: z.number(),
    seed: z.number(),
    generatedAt: isoString,
    degraded: z.boolean(),
    truncated: z.boolean(),
  }),
});

export const apiErrorCodeSchema = z.enum([
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
  'internal',
]);

export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    details: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional(),
    requestId: z.string(),
  }),
});

/**
 * Endpoints such as DELETE and logout reply with no meaningful body. Parsing
 * `unknown` keeps the client's uniform "always validate" rule without inventing
 * a payload shape the server never promised.
 */
export const emptySchema = z.unknown().transform((): null => null);

/**
 * Server-sent events are validated leniently: the transport must stay forgiving
 * so a single unexpected frame cannot tear down a working stream.
 */
export const noteCreatedEventSchema = z.union([
  z.object({ note: noteSchema }),
  noteSchema,
]);

export const noteDeletedEventSchema = z.union([
  z.object({ id: z.string() }),
  z.object({ noteId: z.string() }),
  z.string(),
]);
