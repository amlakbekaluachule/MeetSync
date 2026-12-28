/**
 * TranscriptSearch — BM25-ranked retrieval over transcript segments.
 *
 * TranscriptStore.search is a boolean AND over a token index: every
 * match is equal, so "the segment that mentions the budget once in
 * passing" ranks the same as "the segment the budget discussion
 * happened in". This index adds the missing ranking with BM25
 * (Okapi), the standard probabilistic ranking function:
 *
 *   score(q, d) = Σ_t idf(t) · f(t,d)·(k1+1) / (f(t,d) + k1·(1-b + b·|d|/avgdl))
 *   idf(t)      = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))
 *
 * with the usual k1 = 1.2, b = 0.75. The idf form is the
 * non-negative variant, so a term appearing in more than half the
 * segments still contributes a small positive weight instead of
 * going negative. Repeated query terms count once (set semantics,
 * like the boolean index). An optional speaker filter restricts the
 * corpus before ranking — document frequencies and the average
 * length are computed over the *filtered* corpus, so scores are
 * comparable within a result list.
 *
 * Deterministic: equal scores are ordered by startMs, then id.
 */

import type { TranscriptSegment } from './TranscriptionService';

export interface SearchHit {
  segment: TranscriptSegment;
  score: number;
}

const K1 = 1.2;
const B = 0.75;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

interface IndexedDoc {
  segment: TranscriptSegment;
  termFreq: Map<string, number>;
  length: number;
}

export class TranscriptSearchIndex {
  private readonly docs: IndexedDoc[] = [];

  constructor(segments: TranscriptSegment[] = []) {
    for (const segment of segments) this.add(segment);
  }

  add(segment: TranscriptSegment): void {
    const tokens = tokenize(segment.text);
    const termFreq = new Map<string, number>();
    for (const token of tokens) {
      termFreq.set(token, (termFreq.get(token) ?? 0) + 1);
    }
    this.docs.push({ segment, termFreq, length: tokens.length });
  }

  get size(): number {
    return this.docs.length;
  }

  /**
   * Rank segments against `query`. Returns hits with score > 0,
   * best first, capped at `limit`. `speakerName` restricts the
   * corpus (exact match, as stored on the segments).
   */
  search(query: string, opts: { limit?: number; speakerName?: string } = {}): SearchHit[] {
    const limit = opts.limit ?? 10;
    const corpus = opts.speakerName
      ? this.docs.filter((d) => d.segment.speakerName === opts.speakerName)
      : this.docs;
    if (corpus.length === 0) return [];

    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];

    const avgdl = corpus.reduce((sum, d) => sum + d.length, 0) / corpus.length;
    const docFreq = new Map<string, number>();
    for (const term of terms) {
      let df = 0;
      for (const doc of corpus) if (doc.termFreq.has(term)) df++;
      docFreq.set(term, df);
    }

    const hits: SearchHit[] = [];
    for (const doc of corpus) {
      let score = 0;
      for (const term of terms) {
        const f = doc.termFreq.get(term) ?? 0;
        if (f === 0) continue;
        const df = docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (corpus.length - df + 0.5) / (df + 0.5));
        const denom = f + K1 * (1 - B + B * (avgdl > 0 ? doc.length / avgdl : 1));
        score += idf * ((f * (K1 + 1)) / denom);
      }
      if (score > 0) hits.push({ segment: doc.segment, score });
    }
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        a.segment.startMs - b.segment.startMs ||
        a.segment.id.localeCompare(b.segment.id)
    );
    return hits.slice(0, limit);
  }
}
