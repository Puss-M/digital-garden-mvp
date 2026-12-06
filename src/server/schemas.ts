/**
 * Request schemas — the single definition of what the API accepts.
 *
 * Kept apart from the routes so the same constraint can be asserted in tests
 * without importing a route module (which pulls in the container). Every field
 * here mirrors a domain type in `src/domain/types.ts`; where the schema is
 * stricter than the type it is because the type is an internal view and the API
 * is an untrusted boundary.
 */
import { z } from 'zod';
import { MAX_LIMIT } from '../retrieval/hybrid';

const email = z.email({ message: 'Enter a valid email address.' }).max(254).transform((v) => v.trim().toLowerCase());

/** Length bounds match the password module's policy so the error is 400, not 500. */
const password = z.string().min(10, 'Password must be at least 10 characters.').max(200);

const displayName = z.string().trim().min(1, 'Display name is required.').max(64);

const tag = z.string().trim().min(1).max(40);

export const registerSchema = z.object({
  email,
  password,
  displayName,
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(200),
});

/** Title is optional and nullable; empty string normalises to "no title". */
const title = z
  .string()
  .max(200, 'Title must be at most 200 characters.')
  .optional()
  .transform((v) => {
    const trimmed = v?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

export const createNoteSchema = z.object({
  title,
  body: z
    .string()
    .trim()
    .min(1, 'Note body is required.')
    .max(8000, 'Note body must be at most 8000 characters.'),
  tags: z.array(tag).max(20).optional().default([]),
  visibility: z.enum(['public', 'private']).optional().default('public'),
});

const cursor = z.string().max(512).optional();

export const listNotesQuerySchema = z.object({
  // Query strings arrive as text; z.coerce turns "20" into 20 and rejects "abc"
  // rather than silently NaN-ing into a default.
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(20),
  cursor,
  q: z.string().trim().min(1).max(500).optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  includePrivate: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
});

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query is required.').max(500),
  mode: z.enum(['hybrid', 'vector', 'keyword']).optional().default('hybrid'),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(10),
  diversify: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
});

/** `/api/notes/[id]` — ids are uuid PKs; reject anything else before a query. */
export const noteIdSchema = z.uuid({ message: 'Note id must be a UUID.' });

export type RegisterBody = z.infer<typeof registerSchema>;
export type LoginBody = z.infer<typeof loginSchema>;
export type CreateNoteBody = z.infer<typeof createNoteSchema>;
export type ListNotesParams = z.infer<typeof listNotesQuerySchema>;
export type SearchParams = z.infer<typeof searchQuerySchema>;
