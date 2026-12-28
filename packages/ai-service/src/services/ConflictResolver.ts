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
  findOptimalSlots,
  formatLocal,
  localParts,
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

function parseHHMM(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function fmtMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Diagnose one participant against the proposed slot. */
function diagnose(
  p: ParticipantAvailability,
  startMs: number,
  endMs: number
): ParticipantConflict | null {
  const tz = p.timeZone;
  const startLocal = localParts(new Date(startMs), tz);
  const endLocal = localParts(new Date(endMs - 60_000), tz);
  const workingDays = new Set(p.workingDays ?? [1, 2, 3, 4, 5]);
  const localDay = formatLocal(new Date(startMs), tz).slice(0, 10);

  if (
    startLocal.year !== endLocal.year ||
    startLocal.month !== endLocal.month ||
    startLocal.day !== endLocal.day
  ) {
    return {
      participantId: p.id,
      kind: 'outside-hours',
      detail: `${p.id}: the slot crosses local midnight in ${tz} (${localDay})`,
    };
  }
  if (!workingDays.has(startLocal.weekday)) {
    return {
      participantId: p.id,
      kind: 'non-working-day',
      detail: `${p.id}: ${localDay} is not a working day in ${tz}`,
    };
  }
  const workStart = parseHHMM(p.workStart);
  const workEnd = parseHHMM(p.workEnd);
  if (startLocal.minutesOfDay < workStart || endLocal.minutesOfDay + 1 > workEnd) {
    return {
      participantId: p.id,
      kind: 'outside-hours',
      detail:
        `${p.id}: ${fmtMinutes(startLocal.minutesOfDay)}–${fmtMinutes(endLocal.minutesOfDay + 1)} local ` +
        `is outside ${p.workStart}–${p.workEnd} in ${tz}`,
    };
  }
  const clash = (p.busy ?? []).find(
    (b) => startMs < new Date(b.end).getTime() && endMs > new Date(b.start).getTime()
  );
  if (clash) {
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
