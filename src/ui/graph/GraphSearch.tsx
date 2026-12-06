'use client';

/**
 * "Search to focus": pick the node whose title/body best matches free text.
 *
 * Matching runs on the client over the already-loaded notes because the graph
 * payload is the full set — asking the server again would add latency for a jump
 * that should feel instant. Scoring is a cheap trigram-ish overlap, which is
 * enough to find a note you can half-remember, and deliberately not a second
 * vector search: the graph is the semantic view, this is a finder.
 */
import { useId, useMemo, useState } from 'react';
import type { ProjectedNote } from '@/src/domain/types';
import { cx, input, pill } from '../theme';

interface GraphSearchProps {
  notes: ProjectedNote[];
  onFocus: (id: string) => void;
}

export function GraphSearch({ notes, onFocus }: GraphSearchProps) {
  const [query, setQuery] = useState('');
  const listId = useId();
  const inputId = useId();

  const matches = useMemo(() => rankNotes(notes, query).slice(0, 6), [notes, query]);
  const trimmed = query.trim();

  return (
    <div className="relative">
      <label htmlFor={inputId} className="sr-only">
        在图中查找笔记
      </label>
      <input
        id={inputId}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="在图里找一条笔记…"
        className={cx(input.field, 'py-1.5 text-[0.8125rem]')}
        aria-describedby={`${listId}-hint`}
        autoComplete="off"
      />
      {trimmed ? (
        <div className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-line bg-surface shadow-panel">
          <ul id={listId} aria-label="匹配的笔记">
            {matches.length === 0 ? (
              <li className="px-3 py-2 text-[0.8125rem] text-ink-subtle">没有匹配的笔记</li>
            ) : (
              matches.map((match) => (
                <li key={match.note.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onFocus(match.note.id);
                      setQuery('');
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-ink-muted hover:bg-surface-muted hover:text-ink"
                  >
                    <span className="truncate">
                      {match.note.title ?? match.note.body.slice(0, 40)}
                    </span>
                    <span className={`${pill.base} ${pill.neutral} ml-auto shrink-0 font-mono`}>
                      {match.score.toFixed(2)}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
      <p id={`${listId}-hint`} className="sr-only">
        输入关键词，按结果聚焦到对应节点。
      </p>
      <span className="sr-only" aria-live="polite">
        {trimmed ? `${matches.length} 条匹配，点击结果即可聚焦` : ''}
      </span>
    </div>
  );
}

export interface RankedNote {
  note: ProjectedNote;
  score: number;
}

/**
 * Case-insensitive substring first (that is what people expect from a finder),
 * then character overlap as a fuzzy fallback so a typo or a word order flip still
 * lands somewhere sensible.
 */
export function rankNotes(notes: ProjectedNote[], rawQuery: string): RankedNote[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const terms = query.split(/\s+/).filter(Boolean);
  const scored: RankedNote[] = [];

  for (const note of notes) {
    const haystack = `${note.title ?? ''}\n${note.body}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (haystack.includes(term)) score += 1;
      else score += overlap(term, haystack) * 0.5;
    }
    if (score > 0) scored.push({ note, score: score / terms.length });
  }

  return scored.sort((a, b) => b.score - a.score);
}

/** Fraction of the query's bigrams that appear anywhere in the haystack. */
function overlap(term: string, haystack: string): number {
  if (term.length < 2) return haystack.includes(term) ? 1 : 0;
  let hits = 0;
  const total = term.length - 1;
  for (let index = 0; index < total; index += 1) {
    if (haystack.includes(term.slice(index, index + 2))) hits += 1;
  }
  return hits / total;
}
