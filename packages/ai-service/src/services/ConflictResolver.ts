/**
 * ConflictResolver — diagnose a proposed meeting time and repair it.
 *
 * findOptimalSlots answers "when can everyone meet?". Organizers
 * usually start from the other end: "we want Tuesday 15:00 — why
 * won't that work, and what is the nearest time that does?" This
 * engine answers that:
 *
 *   1. The proposal is checked per participant against their local
 *      working window, working days and busy intervals (the same
 *      rules AvailabilityEngine enforces, evaluated per instant, so
 *      DST is handled by the IANA database rather than fixed
 *      offsets). Every blocker is reported with its kind:
 *      'busy', 'outside-hours' or 'non-working-day'.
 *   2. If the proposal is viable it is returned as-is.
 *   3. Otherwise alternatives are pulled from findOptimalSlots over
 *      a window starting at the proposal, and ranked by a blend of
 *      the engine's quality score and *distance from the proposal* —
 *      the repair should move the meeting as little as possible.
 *      Each alternative carries its per-participant local times, so
 *      the "one hour earlier in London this week" effect of the
 *      US/EU DST-mismatch weeks is visible rather than hidden.
 */

import {
  checkWindow,
  findOptimalSlots,
  formatLocal,
  localParts,
  parseBusyIntervals,
  type ParticipantAvailability,
  type RankedSlot,
} from './AvailabilityEngine';

export type ConflictKind = 'busy' | 'outside-hours' | 'non-working-day';

export interface ParticipantConflict {
  participantId: string;
  kind: ConflictKind;
  detail: string;
}

export interface AlternativeSlot extends RankedSlot {
  /** Signed minutes from the proposed start to this slot's start. */
  shiftMinutes: number;
}

export interface ConflictResolution {
  viable: boolean;
  conflicts: ParticipantConflict[];
  alternatives: AlternativeSlot[];
}

export interface ResolveOptions {
  /** How many days forward from the proposal to search. Defaults to 7. */
  searchDays?: number;
  /** Max alternatives to return. Defaults to 5. */
  limit?: number;
}

function fmtMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Diagnose one participant against the proposed slot.
 *
 * The working-window rules come from AvailabilityEngine.checkWindow —
 * the same code findOptimalSlots enforces — rather than a second,
 * hand-copied implementation. The copy this replaces parsed "HH:MM"
 * with a lax split(':') that turned malformed input into NaN, made
 * every comparison false, and so reported a 03:00 proposal as viable
 * for a participant whose workStart was "banana"; it also had no
 * answer for overnight windows. Busy intervals go through the same
 * validating parser the engine uses, so malformed calendar data
 * throws here too instead of being silently treated as free time.
 */
function diagnose(
  p: ParticipantAvailability,
  startMs: number,
  endMs: number
): ParticipantConflict | null {
  const tz = p.timeZone;
  const busy = parseBusyIntervals(p.id, p.busy);
  const localDay = formatLocal(new Date(startMs), tz).slice(0, 10);

  const window = checkWindow(p, startMs, endMs);
  if (!window.ok && window.reason === 'non-working-day') {
    return {
      participantId: p.id,
      kind: 'non-working-day',
      detail: `${p.id}: ${localDay} is not a working day in ${tz}`,
    };
  }
  if (!window.ok) {
    const startLocal = localParts(new Date(startMs), tz);
    const endLocal = localParts(new Date(endMs - 60_000), tz);
    return {
      participantId: p.id,
      kind: 'outside-hours',
      detail:
        `${p.id}: ${fmtMinutes(startLocal.minutesOfDay)}–${fmtMinutes(endLocal.minutesOfDay + 1)} local ` +
        `is outside ${p.workStart}–${p.workEnd} in ${tz}`,
    };
  }
  const clashIndex = busy.findIndex((b) => startMs < b.end && endMs > b.start);
  if (clashIndex >= 0) {
    const clash = (p.busy ?? [])[clashIndex];
    return {
      participantId: p.id,
      kind: 'busy',
      detail: `${p.id}: busy ${clash.start} – ${clash.end}`,
    };
  }
  return null;
}

/**
 * Check `proposedStart` (an ISO instant) for a meeting of
 * `durationMinutes` across `participants`; when it does not work,
 * return ranked alternative slots nearest to the proposal.
 */
export function resolveConflicts(
  participants: ParticipantAvailability[],
  proposedStart: string,
  durationMinutes: number,
  options: ResolveOptions = {}
): ConflictResolution {
  const startMs = new Date(proposedStart).getTime();
  if (Number.isNaN(startMs)) throw new Error(`Invalid proposed start: ${proposedStart}`);
  // A non-positive duration makes endMs <= startMs, which the window
  // check used to wave through as viable for any proposal.
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    throw new Error(`Invalid durationMinutes: ${durationMinutes}`);
  }
  const endMs = startMs + durationMinutes * 60_000;

  const conflicts = participants
    .map((p) => diagnose(p, startMs, endMs))
    .filter((c): c is ParticipantConflict => c !== null);
  if (conflicts.length === 0) return { viable: true, conflicts: [], alternatives: [] };

  const limit = options.limit ?? 5;
  const found = findOptimalSlots(participants, {
    durationMinutes,
    from: new Date(startMs),
    days: options.searchDays ?? 7,
    limit: 40,
  });
  const alternatives = found
    .map((slot) => ({
      ...slot,
      shiftMinutes: Math.round(
        (new Date(slot.startTime).getTime() - startMs) / 60_000
      ),
    }))
    // Nearest repair first; the engine score breaks ties so a slot
    // five minutes further but mid-workday for everyone can still
    // win on a clear quality margin.
    .sort(
      (a, b) =>
        Math.abs(a.shiftMinutes) - Math.abs(b.shiftMinutes) ||
        b.score - a.score ||
        a.startTime.localeCompare(b.startTime)
    )
    .slice(0, limit);
  return { viable: false, conflicts, alternatives };
}
