/**
 * TranscriptionService — live caption assembly, latency tracking, and a
 * searchable transcript store.
 *
 * Honest scope: this module does NOT perform speech recognition and
 * makes no "AI transcription" claim. In production, caption chunks
 * arrive from a speech-to-text provider (or the browser's
 * SpeechRecognition API in the peer-to-peer fallback) over the
 * signaling channel. In offline/demo mode they arrive from a scripted
 * stream (see ScriptedCaptionSource). What lives here — and what the
 * tests exercise — is the pipeline downstream of recognition:
 *
 *   chunks (interim + final, possibly out of order, per audio track)
 *     -> assembly into speaker-labelled utterances
 *     -> caption latency statistics (speech end -> caption displayed)
 *     -> a searchable, timestamped transcript store
 *
 * Speaker labels come from audio-track metadata: each media track in a
 * meeting is bound to a participant, so a chunk's trackId resolves to a
 * speaker without any voice-based diarization guesswork.
 */

export interface CaptionChunk {
  /** Audio track the chunk was recognised from; bound to a participant. */
  trackId: string;
  /** Position of the speech on the meeting timeline. */
  startMs: number;
  endMs: number;
  text: string;
  /** Interim chunks are hypotheses and get replaced; finals commit. */
  isFinal: boolean;
  /** Wall-clock ms when the speech ended (same clock as receivedAtMs). */
  speechEndWallMs: number;
  /** Wall-clock ms when this caption reached the pipeline. */
  receivedAtMs: number;
}

export interface TrackBinding {
  trackId: string;
  participantId: string;
  displayName: string;
}

export interface TranscriptSegment {
  id: string;
  participantId: string;
  speakerName: string;
  startMs: number;
  endMs: number;
  text: string;
  /** Caption latency stats over the chunks that formed this segment. */
  meanLatencyMs: number;
}

export interface LatencyStats {
  samples: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

interface PendingChunk {
  chunk: CaptionChunk;
  latencyMs: number;
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export function latencyStats(samples: number[]): LatencyStats {
  if (samples.length === 0) {
    return { samples: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return {
    samples: samples.length,
    meanMs: Math.round(mean),
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1],
  };
}

/** Consecutive finals from one speaker closer than this merge into one utterance. */
const MERGE_GAP_MS = 1500;

export class TranscriptAssembler {
  private bindings = new Map<string, TrackBinding>();
  private pending = new Map<string, PendingChunk>(); // trackId -> interim
  private finals: Array<{
    binding: TrackBinding;
    chunk: CaptionChunk;
    latencyMs: number;
  }> = [];
  private latencies: number[] = [];
  private latenciesBySpeaker = new Map<string, number[]>();
  private segmentSeq = 0;

  bindTrack(binding: TrackBinding): void {
    this.bindings.set(binding.trackId, binding);
  }

  unbindTrack(trackId: string): void {
    this.bindings.delete(trackId);
    this.pending.delete(trackId);
  }

  private bindingFor(trackId: string): TrackBinding {
    return (
      this.bindings.get(trackId) ?? {
        trackId,
        participantId: trackId,
        displayName: 'Unknown speaker',
      }
    );
  }

  /**
   * Feed one caption chunk. Returns the committed segment when a final
   * chunk completes an utterance, otherwise null.
   */
  push(chunk: CaptionChunk): TranscriptSegment | null {
    const latencyMs = Math.max(0, chunk.receivedAtMs - chunk.speechEndWallMs);
    if (!chunk.isFinal) {
      // Interim hypothesis: replace whatever this track last guessed.
      this.pending.set(chunk.trackId, { chunk, latencyMs });
      return null;
    }
    this.pending.delete(chunk.trackId);
    const binding = this.bindingFor(chunk.trackId);
    this.finals.push({ binding, chunk, latencyMs });
    this.latencies.push(latencyMs);
    const perSpeaker = this.latenciesBySpeaker.get(binding.participantId) ?? [];
    perSpeaker.push(latencyMs);
    this.latenciesBySpeaker.set(binding.participantId, perSpeaker);
    return null; // segments are produced by flush()/segments() after merging
  }

  /** The current interim hypothesis for a track, if any. */
  interimText(trackId: string): string {
    return this.pending.get(trackId)?.chunk.text ?? '';
  }

  /**
   * Build the merged segment list from all finals received so far.
   * Finals may arrive out of order (network jitter across tracks), so
   * they are sorted by startMs; consecutive segments from the same
   * speaker separated by <= MERGE_GAP_MS merge into one utterance.
   */
  segments(): TranscriptSegment[] {
    const sorted = [...this.finals].sort(
      (a, b) => a.chunk.startMs - b.chunk.startMs || a.chunk.endMs - b.chunk.endMs
    );
    const out: TranscriptSegment[] = [];
    for (const f of sorted) {
      const last = out[out.length - 1];
      if (
        last &&
        last.participantId === f.binding.participantId &&
        f.chunk.startMs - last.endMs <= MERGE_GAP_MS
      ) {
        last.endMs = Math.max(last.endMs, f.chunk.endMs);
        last.text = `${last.text} ${f.chunk.text}`.trim();
        last.meanLatencyMs = Math.round(
          (last.meanLatencyMs + f.latencyMs) / 2
        );
        continue;
      }
      out.push({
        id: `seg-${++this.segmentSeq}`,
        participantId: f.binding.participantId,
        speakerName: f.binding.displayName,
        startMs: f.chunk.startMs,
        endMs: f.chunk.endMs,
        text: f.chunk.text.trim(),
        meanLatencyMs: f.latencyMs,
      });
    }
    return out;
  }

  latency(): LatencyStats {
    return latencyStats(this.latencies);
  }

  latencyFor(participantId: string): LatencyStats {
    return latencyStats(this.latenciesBySpeaker.get(participantId) ?? []);
  }
}

export interface SearchHit {
  meetingId: string;
  segmentId: string;
  speakerName: string;
  startMs: number;
  /** Segment text with the matched terms wrapped in [brackets]. */
  snippet: string;
  matchedTerms: string[];
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter(Boolean);
}

/**
 * In-memory transcript store with full-text search. Search is a
 * token index lookup (not a substring scan): every segment's tokens
 * are indexed on insert, and a query matches segments containing all
 * query terms.
 */
export class TranscriptStore {
  private meetings = new Map<string, TranscriptSegment[]>();
  private index = new Map<string, Set<string>>(); // term -> "meetingId/segmentId"

  addMeeting(meetingId: string, segments: TranscriptSegment[]): void {
    this.meetings.set(meetingId, segments);
    for (const seg of segments) {
      const key = `${meetingId}/${seg.id}`;
      for (const term of new Set(tokenize(seg.text))) {
        const set = this.index.get(term) ?? new Set<string>();
        set.add(key);
        this.index.set(term, set);
      }
    }
  }

  getMeeting(meetingId: string): TranscriptSegment[] {
    return this.meetings.get(meetingId) ?? [];
  }

  meetingIds(): string[] {
    return [...this.meetings.keys()];
  }

  search(query: string, meetingId?: string): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    let candidates: Set<string> | null = null;
    for (const term of terms) {
      const set = this.index.get(term);
      if (!set) return [];
      const next = new Set<string>();
      for (const key of candidates ?? set) {
        if (set.has(key)) next.add(key);
      }
      candidates = next;
      if (candidates.size === 0) return [];
    }
    const hits: SearchHit[] = [];
    for (const key of candidates!) {
      const [mid, segId] = key.split('/');
      if (meetingId && mid !== meetingId) continue;
      const seg = this.meetings.get(mid)?.find((s) => s.id === segId);
      if (!seg) continue;
      const snippet = seg.text.replace(
        new RegExp(`\\b(${terms.join('|')})\\b`, 'gi'),
        '[$1]'
      );
      hits.push({
        meetingId: mid,
        segmentId: seg.id,
        speakerName: seg.speakerName,
        startMs: seg.startMs,
        snippet,
        matchedTerms: terms,
      });
    }
    return hits.sort((a, b) => a.startMs - b.startMs);
  }

  /** Total speaking time per participant across one meeting, in ms. */
  speakingTime(meetingId: string): Map<string, number> {
    const totals = new Map<string, number>();
    for (const seg of this.meetings.get(meetingId) ?? []) {
      totals.set(
        seg.speakerName,
        (totals.get(seg.speakerName) ?? 0) + (seg.endMs - seg.startMs)
      );
    }
    return totals;
  }
}

/**
 * Offline/demo caption source: replays a scripted chunk list into an
 * assembler. This is how the demo and tests drive the pipeline without
 * a speech recognizer — the chunks are fixtures, not recognition.
 */
export class ScriptedCaptionSource {
  constructor(private chunks: CaptionChunk[]) {}

  replay(assembler: TranscriptAssembler): TranscriptSegment[] {
    for (const chunk of this.chunks) assembler.push(chunk);
    return assembler.segments();
  }
}
