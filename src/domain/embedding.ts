/**
 * Embedding port.
 *
 * The system must produce vectors three ways — a hosted provider in
 * production, a local model in the browser for offline use, and a deterministic
 * fake in tests — without the retrieval core knowing which one ran. That is
 * why this is a port with a single narrow method instead of a concrete client.
 */
import { EMBEDDING_DIM } from './types';

export { EMBEDDING_DIM };

export interface EmbeddingProvider {
  readonly id: string;
  readonly dim: number;
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
}

export class EmbeddingError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'EmbeddingError';
  }
}

/** Cosine similarity for Float32Array pairs. Pure, total, no allocation. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** True when the vector is finite, correctly sized and non-degenerate. */
export function isValidEmbedding(v: unknown): v is Float32Array {
  if (!(v instanceof Float32Array)) return false;
  if (v.length !== EMBEDDING_DIM) return false;
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) return false;
    norm += v[i] * v[i];
  }
  return norm > 1e-8;
}

/**
 * Deterministic embedding for tests, CI and offline demos.
 *
 * Uses a hashed bag-of-tokens projection: identical text yields identical
 * vectors, and texts sharing tokens land closer together. This is *not* a
 * semantic model, but it makes ranking assertions meaningful and reproducible,
 * which is the property the tests actually need.
 */
export function deterministicEmbedding(text: string, dim = EMBEDDING_DIM): Float32Array {
  const vec = new Float32Array(dim);

  for (const token of tokenize(text)) {
    // Two hashes per token reduces collisions enough for fixture-scale data.
    for (const salt of [0x9e3779b1, 0x85ebca77]) {
      const idx = hash(token, salt) % dim;
      vec[idx] += (hash(token, salt) & 1) === 1 ? 1 : -1;
    }
  }

  let norm = 0;
  for (let i = 0; i < dim; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm === 0) {
    // Empty token stream: a fixed unit vector keeps downstream maths defined.
    vec[0] = 1;
    return vec;
  }
  for (let i = 0; i < dim; i++) vec[i] /= norm;
  return vec;
}

function hash(token: string, salt: number): number {
  let h = salt >>> 0;
  for (let i = 0; i < token.length; i++) {
    h = Math.imul(h ^ token.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Tokenises into words *and* character bigrams/trigrams.
 *
 * Whitespace tokenisation alone is wrong for Chinese: a whole sentence becomes
 * one token, so two sentences about the same topic share nothing and every
 * similarity collapses to zero. Character n-grams restore the co-occurrence
 * signal that a real segmentation model would provide, without shipping a
 * dictionary. English text also benefits (prefix/suffix overlap), and word
 * tokens stay in the set so exact identifiers remain precise.
 */
export function tokenize(text: string): string[] {
  const normalised = text.toLowerCase();
  const words = normalised.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
  const tokens = [...words];

  for (const word of words) {
    const chars = Array.from(word);
    // Only short, unspaced runs need n-grams; long Latin words are already
    // fully captured by their word token and n-grams would add noise.
    if (chars.length > 12) continue;
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= chars.length; i++) {
        tokens.push(chars.slice(i, i + n).join(''));
      }
    }
  }
  return tokens;
}
