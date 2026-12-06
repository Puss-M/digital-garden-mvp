/**
 * In-memory test doubles for the retrieval ports.
 *
 * These stand in for the Postgres-backed indexes so the orchestrator and the
 * eval harness can run with no database, no network and no embedding download.
 * They implement the real `VectorIndex` / `KeywordIndex` contracts, so a change
 * that breaks the production path would also break these — which is the point:
 * the eval measures the same code the app runs, only over a different store.
 */
import { cosineSimilarity, deterministicEmbedding, type EmbeddingProvider } from '../domain/embedding';
import type { KeywordIndex, StoredNote, VectorIndex } from '../domain/ports';
import type { Note } from '../domain/types';

// ---------------------------------------------------------------------------
// Offline embedder
// ---------------------------------------------------------------------------

/**
 * The offline embedder is the app's own deterministic fallback, which already
 * tokenises words *and* CJK character bigrams/trigrams. Reusing it here is the
 * point: the eval measures the retriever as it will actually behave offline, not
 * a friendlier stand-in. A whitespace-only tokenizer would have made Chinese
 * retrieval look impossible and the corpus unfairly hard on the vector signal.
 *
 * LIMITATION, stated plainly: this is a hashed subword projection, not a neural
 * model. It rewards shared substrings (morphology, CJK n-grams, near-identical
 * phrasing) but it CANNOT answer a deep paraphrase that shares no surface form —
 * measured as 0.0 recall for *both* signals on such queries. That is why the
 * fixture's semantic bucket is morphological variants (`morph-*`), not free
 * paraphrase: those are the queries where a subword embedder genuinely adds
 * information over exact-word BM25, and the only honest place to claim the
 * hybrid wins. A production bge-m3 embedding would extend the win to paraphrase;
 * this offline fallback does not, and the eval does not pretend otherwise.
 */
export function embedText(text: string): Float32Array {
  return deterministicEmbedding(text);
}

/** Text that represents a note to the embedder: title, body and tags. Tags are
 *  part of the note's content, so they legitimately help retrieval. */
export function noteText(note: Pick<Note, 'title' | 'body' | 'tags'>): string {
  return [note.title ?? '', note.body, note.tags.join(' ')].join(' ');
}

/** A deterministic provider so evals never touch the network. */
export function offlineEmbeddingProvider(): EmbeddingProvider {
  const dim = 1024;
  return {
    id: 'offline-hash-bigram',
    dim,
    async embed(text: string): Promise<Float32Array> {
      return embedText(text);
    },
    async embedBatch(texts: string[]): Promise<Float32Array[]> {
      return texts.map(embedText);
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory indexes
// ---------------------------------------------------------------------------

/**
 * BM25 parameters from the standard literature (k1 = 1.2, b = 0.75). k1 controls
 * term-frequency saturation, b the length-normalisation strength; these values
 * are the well-behaved default for short documents such as notes.
 */
const BM25_K1 = 1.2;
const BM25_B = 0.75;

interface IndexedNote {
  note: StoredNote;
  length: number;
  termFreq: Map<string, number>;
}

/**
 * BM25 tokenisation: whole words, plus character bigrams for Han runs.
 *
 * This deliberately differs from the embedder's tokeniser. BM25 is a *term*
 * model, and English character bigrams ("ru", "us" from "rust") are not terms —
 * they match arbitrary substrings and inflate the lexical baseline into
 * something no real keyword index would be. Han is the opposite case: there are
 * no spaces, so bigrams are the only terms available and a keyword index must
 * use them. Getting this distinction right is what makes the keyword baseline
 * honest rather than either artificially weak or artificially strong.
 */
function tokenizeForKeyword(text: string): string[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const terms: string[] = [];
  for (const word of words) {
    if (/\p{Script=Han}/u.test(word)) {
      const chars = [...word];
      // Single Han runs can be a whole query; bigrams recover phrase overlap.
      for (let i = 0; i + 1 < chars.length; i++) terms.push(chars[i] + chars[i + 1]);
      if (chars.length === 1) terms.push(chars[0]);
    } else {
      terms.push(word);
    }
  }
  return terms;
}

export interface InMemoryIndexes {
  vectors: VectorIndex;
  keywords: KeywordIndex;
  embed: EmbeddingProvider;
}

/** Build the two indexes over a corpus. Embeddings are computed once and shared
 *  with the returned StoredNotes, so MMR diversification has vectors available. */
export function createInMemoryIndexes(notes: readonly Note[]): InMemoryIndexes {
  const stored: StoredNote[] = notes.map((note) => ({
    ...note,
    tags: [...note.tags],
    embedding: embedText(noteText(note)),
  }));

  const indexed: IndexedNote[] = stored.map((note) => {
    const tokens = tokenizeForKeyword(`${noteText(note)} ${note.tags.join(' ')}`);
    const termFreq = new Map<string, number>();
    for (const token of tokens) termFreq.set(token, (termFreq.get(token) ?? 0) + 1);
    return { note, length: tokens.length, termFreq };
  });

  const docFreq = new Map<string, number>();
  for (const doc of indexed) {
    for (const term of doc.termFreq.keys()) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
  }
  const avgLength =
    indexed.length === 0 ? 0 : indexed.reduce((sum, doc) => sum + doc.length, 0) / indexed.length;
  const total = indexed.length;

  const vectors: VectorIndex = {
    async nearest(embedding, opts) {
      const scored = stored
        .filter((note) => eligible(note, opts))
        .map((note) => ({
          note,
          distance: note.embedding ? 1 - cosineSimilarity(embedding, note.embedding) : 1,
        }))
        .sort((a, b) => a.distance - b.distance || a.note.id.localeCompare(b.note.id));
      return scored.slice(0, Math.max(0, opts.limit));
    },
  };

  const keywords: KeywordIndex = {
    async search(query, opts) {
      const terms = tokenizeForKeyword(query);
      if (terms.length === 0 || total === 0) return [];

      const scored: { note: StoredNote; score: number }[] = [];
      for (const doc of indexed) {
        if (!eligible(doc.note, opts)) continue;
        let score = 0;
        for (const term of new Set(terms)) {
          const tf = doc.termFreq.get(term);
          if (tf === undefined) continue;
          const df = docFreq.get(term) ?? 0;
          // BM25+ style idf floor keeps terms that occur in every doc from
          // scoring negative, which is a known flaw of the classic formula.
          const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
          const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * doc.length) / (avgLength || 1));
          score += idf * ((tf * (BM25_K1 + 1)) / (denom || 1));
        }
        if (score > 0) scored.push({ note: doc.note, score });
      }

      return scored
        .sort((a, b) => b.score - a.score || a.note.id.localeCompare(b.note.id))
        .slice(0, Math.max(0, opts.limit));
    },
  };

  return { vectors, keywords, embed: offlineEmbeddingProvider() };
}

function eligible(
  note: StoredNote,
  opts: { viewerId?: string; authorId?: string },
): boolean {
  if (opts.authorId && note.authorId !== opts.authorId) return false;
  // A private note is visible only to its owner; the ports model that as the
  // viewer id, so the harness enforces the same rule the SQL will.
  if (note.visibility === 'private' && note.authorId !== opts.viewerId) return false;
  return true;
}
