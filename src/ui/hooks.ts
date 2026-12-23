'use client';

/**
 * Public surface for the garden's data hooks.
 *
 * Implementations live in `./hooks/*` so each stays small and independently
 * reviewable; this barrel is what components import, so the contract
 * (`useNotes`, `useSearch`, `useSession` from `src/ui/hooks`) holds.
 */
export { useNotes } from './hooks/notes';
export type { CreateOutcome, LoadState, UseNotesResult } from './hooks/notes';
export { useSearch } from './hooks/search';
export type { UseSearchResult } from './hooks/search';
export { useSession } from './hooks/session';
export type { SessionState, UseSessionResult } from './hooks/session';
