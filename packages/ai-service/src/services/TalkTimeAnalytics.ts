/**
 * TalkTimeAnalytics — who talked, who got talked over, and whether
 * the meeting was a conversation or a lecture.
 *
 * Input is the structured segment list the transcription pipeline
 * already produces (speaker-labelled, timestamped turns). Everything
 * here is deterministic arithmetic over those turns:
 *
 *   - Talk share: each speaker's summed segment duration as a
 *     percentage of total speaking time. Overlapping speech is
 *     counted for both speakers (that is what "share of voice"
 *     means in the meeting-analytics literature), so shares can sum
 *     to slightly over 100% in a heated meeting.
 *   - Interruptions: a turn that starts while a *different* speaker
 *     still holds the floor — i.e. it begins more than
 *     `overlapGraceMs` before the current floor-holder's turn ends.
 *     The grace window keeps backchannels and cross-talk at turn
 *     boundaries ("yeah—", "—right") from counting as interruptions.
 *     This is an overlap heuristic, not a semantic judgement: a
 *     welcomed interjection and a hostile cut-off look identical in
 *     timing data, and the report says so.
 *   - Balance score: normalised Shannon entropy of the talk shares,
 *     scaled 0–100. 100 means every speaker held the floor for
 *     exactly the same total time; 0 means one speaker did all the
 *     talking. Entropy is used because it punishes a long tail of
 *     near-silent participants, not just a dominant top speaker.
 *   - Monologues: single turns at or over `monologueMs` (default
 *     two minutes). A flagged monologue is a fact about turn length,
 *     not a claim the content was worthless — a design review may
 *     legitimately contain one.
 */

import type { TranscriptSegment } from './TranscriptionService';

export interface TalkTimeOptions {
  /** Single turns at least this long count as monologues. */
  monologueMs?: number;
  /** Overlap shorter than this is turn-boundary cross-talk, not an interruption. */
  overlapGraceMs?: number;
}

export interface SpeakerTalkStats {
  participantId: string;
  speakerName: string;
  /** Total time this speaker held the floor, ms. */
  talkMs: number;
  /** Share of total speaking time, 0–100, one decimal. */
  talkSharePct: number;
  /** Number of turns (segments) taken. */
  turns: number;
  /** Turns that began while another speaker still held the floor. */
  interruptionsMade: number;
  /** Turns of this speaker that were cut into by someone else. */
  interruptionsSuffered: number;
  /** Longest single turn, ms. */
  longestTurnMs: number;
  /** Turns at or over the monologue threshold. */
  monologueTurns: number;
}

export type MeetingBalanceVerdict =
  | 'balanced'
  | 'uneven'
  | 'dominated'
  | 'no-speech';

export interface MeetingHealth {
  speakerCount: number;
  totalTalkMs: number;
  /** Normalised entropy of talk shares, 0–100, one decimal. */
  balanceScore: number;
  verdict: MeetingBalanceVerdict;
  /** Speaker with the largest share, or null when nobody spoke. */
  dominantSpeaker: string | null;
  dominantSharePct: number;
  totalInterruptions: number;
  /** Speakers with at least one monologue-length turn. */
  monologueSpeakers: string[];
}

export interface TalkTimeReport {
  speakers: SpeakerTalkStats[];
  health: MeetingHealth;
}

const DEFAULTS = {
  monologueMs: 120_000,
  overlapGraceMs: 250,
};

export function analyzeTalkTime(
  segments: TranscriptSegment[],
  options: TalkTimeOptions = {}
): TalkTimeReport {
  const monologueMs = options.monologueMs ?? DEFAULTS.monologueMs;
  const graceMs = options.overlapGraceMs ?? DEFAULTS.overlapGraceMs;

  const bySpeaker = new Map<string, SpeakerTalkStats>();
  const statsFor = (seg: TranscriptSegment): SpeakerTalkStats => {
    let s = bySpeaker.get(seg.participantId);
    if (!s) {
      s = {
        participantId: seg.participantId,
        speakerName: seg.speakerName,
        talkMs: 0,
        talkSharePct: 0,
        turns: 0,
        interruptionsMade: 0,
        interruptionsSuffered: 0,
        longestTurnMs: 0,
        monologueTurns: 0,
      };
      bySpeaker.set(seg.participantId, s);
    }
    return s;
  };

  const ordered = [...segments].sort(
    (a, b) => a.startMs - b.startMs || b.endMs - a.endMs
  );

  // The floor-holder is the already-started turn with the latest end
  // time. A new turn from a different speaker that starts before the
  // floor-holder finishes (beyond the grace window) interrupts them.
  let floor: TranscriptSegment | null = null;
  let totalInterruptions = 0;

  for (const seg of ordered) {
    const s = statsFor(seg);
    const durationMs = Math.max(0, seg.endMs - seg.startMs);
    s.talkMs += durationMs;
    s.turns += 1;
    s.longestTurnMs = Math.max(s.longestTurnMs, durationMs);
    if (durationMs >= monologueMs) s.monologueTurns += 1;

    if (
      floor &&
      floor.participantId !== seg.participantId &&
      seg.startMs >= floor.startMs &&
      seg.startMs < floor.endMs - graceMs
    ) {
      s.interruptionsMade += 1;
      statsFor(floor).interruptionsSuffered += 1;
      totalInterruptions += 1;
    }
    if (!floor || seg.endMs > floor.endMs) floor = seg;
  }

  const speakers = [...bySpeaker.values()];
  const totalTalkMs = speakers.reduce((a, s) => a + s.talkMs, 0);
  for (const s of speakers) {
    s.talkSharePct =
      totalTalkMs > 0
        ? Math.round((s.talkMs / totalTalkMs) * 1000) / 10
        : 0;
  }
  speakers.sort((a, b) => b.talkMs - a.talkMs);

  // Normalised Shannon entropy of the share distribution.
  let balanceScore = 0;
  if (speakers.length > 1 && totalTalkMs > 0) {
    let entropy = 0;
    for (const s of speakers) {
      const p = s.talkMs / totalTalkMs;
      if (p > 0) entropy -= p * Math.log2(p);
    }
    balanceScore = Math.round((entropy / Math.log2(speakers.length)) * 1000) / 10;
  }

  const dominant = speakers[0] ?? null;
  const verdict: MeetingBalanceVerdict =
    speakers.length === 0
      ? 'no-speech'
      : balanceScore >= 75
        ? 'balanced'
        : balanceScore >= 45
          ? 'uneven'
          : 'dominated';

  return {
    speakers,
    health: {
      speakerCount: speakers.length,
      totalTalkMs,
      balanceScore,
      verdict,
      dominantSpeaker: dominant?.speakerName ?? null,
      dominantSharePct: dominant?.talkSharePct ?? 0,
      totalInterruptions,
      monologueSpeakers: speakers
        .filter((s) => s.monologueTurns > 0)
        .map((s) => s.speakerName),
    },
  };
}
