/**
 * Shared test types.
 *
 * Small helpers so integration tests can name the shapes the ports return
 * without importing domain types twice.
 */
import type { Note, Paginated } from '../../src/domain/types';

export type PageNote = Paginated<Note>;
export type NoteItem = Note;
