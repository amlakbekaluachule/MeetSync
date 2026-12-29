/**
 * AvailabilityEngine — timezone-correct availability intersection.
 *
 * The original SchedulingService scanned a fixed 09:00–17:00 UTC window,
 * which is wrong for any team spread across timezones: 09:00 UTC is
 * 04:00 in New York and 18:00 in Tokyo. This engine instead works with
 * each participant's *local* working hours, converted to UTC instants
 * with the real IANA tz database (via Intl), intersects those windows,
 * subtracts busy intervals, and ranks the surviving slots.
 *
 * DST is handled by computing the UTC offset *at the candidate instant*
 * rather than assuming a fixed offset per zone: the offset of
 * America/New_York is -5h in January and -4h in July, and during the
 * weeks where the US and EU change clocks on different dates the
 * transatlantic overlap window moves by an hour. All of that falls out
 * of evaluating offsets per instant.
 *
 * Working windows whose end is not after their start (22:00–06:00)
 * wrap past local midnight: the window is anchored to the local date
 * it starts on, which is the date that must be a working day, and a
 * slot in the small hours is checked against the tail of the previous
 * day's window as well as its own day's.
 */

export interface BusyInterval {
  start: string; // ISO 8601 instant
  end: string; // ISO 8601 instant
}

export interface ParticipantAvailability {
  id: string;
  /** IANA timezone name, e.g. "America/New_York". */
  timeZone: string;
  /** Local wall-clock working window, "HH:MM" 24h. */
  workStart: string;
  workEnd: string;
  /** Local days of week that are working days. 0 = Sunday … 6 = Saturday. */
  workingDays?: number[];
  busy?: BusyInterval[];
}

export interface RankedSlot {
  startTime: string; // ISO instant
  endTime: string; // ISO instant
  score: number; // 0–100, higher is better
  reason: string;
  /** The slot rendered in each participant's local timezone. */
  localTimes: Array<{
    participantId: string;
    timeZone: string;
    startLocal: string;
    endLocal: string;
    /** 0 at workStart, 1 at workEnd — how far through the workday the slot starts. */
    dayProgress: number;
  }>;
}

export interface FindSlotsOptions {
  durationMinutes: number;
  /** Search window start (instant). Defaults to now. */
  from?: Date;
  /** Number of days to search forward. Defaults to 14. */
  days?: number;
  /** Candidate grid granularity in minutes. Defaults to 15. */
  stepMinutes?: number;
  /** Max slots to return. Defaults to 10. */
  limit?: number;
}

const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5]; // Mon–Fri

export function parseHHMM(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`Invalid "HH:MM" time: ${value}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Invalid "HH:MM" time: ${value}`);
  return h * 60 + min;
}

/**
 * Parse and validate busy intervals into epoch milliseconds.
 *
 * A busy interval that cannot be parsed, or whose end is not after
 * its start, is a data bug upstream (usually a broken calendar
 * sync). Throwing is deliberate: silently dropping the interval
 * would treat the participant as free at that time and the engine
 * would happily double-book them.
 */
export function parseBusyIntervals(
  ownerId: string,
  busy: BusyInterval[] | undefined
): Array<{ start: number; end: number }> {
  return (busy ?? []).map((b, i) => {
    const start = new Date(b.start).getTime();
    const end = new Date(b.end).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new Error(
        `Invalid busy interval for ${ownerId} at index ${i}: "${b.start}" - "${b.end}"`
      );
    }
    if (end <= start) {
      throw new Error(
        `Busy interval for ${ownerId} at index ${i} ends before it starts: "${b.start}" - "${b.end}"`
      );
    }
    return { start, end };
  });
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface LocalParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
  /** Minutes since local midnight. */
  minutesOfDay: number;
}

/** Break an instant into wall-clock parts in the given timezone. */
export function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = formatter(timeZone).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour,
    minute,
    second: Number(get('second')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * UTC offset (ms) of `timeZone` at `instant`: local = utc + offset.
 * Derived by formatting the instant in the zone and re-interpreting the
 * wall-clock reading as UTC.
 */
export function tzOffsetMs(instant: Date, timeZone: string): number {
  const p = localParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return asUtc - truncated;
}

/**
 * Convert a local wall-clock time in `timeZone` to the corresponding UTC
 * instant. Iterates the offset lookup because the offset depends on the
 * answer. In the spring-forward gap the wall time does not exist; the
 * iteration then settles on the instant just after the gap, which is the
 * least surprising behaviour for working-window boundaries.
 */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wallAsUtc;
  for (let i = 0; i < 4; i++) {
    const next = wallAsUtc - tzOffsetMs(new Date(guess), timeZone);
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** Format an instant as "YYYY-MM-DD HH:MM" in the given timezone. */
export function formatLocal(instant: Date, timeZone: string): string {
  const p = localParts(instant, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

interface PreparedParticipant {
  source: ParticipantAvailability;
  workStartMin: number;
  workEndMin: number;
  workingDays: Set<number>;
  busy: Array<{ start: number; end: number }>;
}

function prepare(p: ParticipantAvailability): PreparedParticipant {
  // Validate the timezone eagerly so a typo fails loudly, not silently.
  formatter(p.timeZone);
  return {
    source: p,
    workStartMin: parseHHMM(p.workStart),
    workEndMin: parseHHMM(p.workEnd),
    workingDays: new Set(p.workingDays ?? DEFAULT_WORKING_DAYS),
    busy: parseBusyIntervals(p.id, p.busy),
  };
}

export type WindowCheck =
  | { ok: true; dayProgress: number }
  | { ok: false; reason: 'non-working-day' | 'outside-hours' };

interface WindowSpec {
  timeZone: string;
  workStartMin: number;
  workEndMin: number;
  workingDays: Set<number>;
}

interface LocalDate {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

/** Shift a local calendar date by whole days. Pure calendar math on
 *  the date fields (via Date.UTC), so DST never distorts it. */
function shiftLocalDate(date: LocalDate, deltaDays: number): LocalDate {
  const t = new Date(Date.UTC(date.year, date.month - 1, date.day + deltaDays));
  return {
    year: t.getUTCFullYear(),
    month: t.getUTCMonth() + 1,
    day: t.getUTCDate(),
    weekday: t.getUTCDay(),
  };
}

/**
 * Check whether [startMs, endMs) lies entirely inside one of the
 * participant's working windows, in instants rather than wall-clock
 * minutes, so a window that contains a DST transition is measured in
 * elapsed time and its boundaries are the real zoned instants.
 *
 * A window whose end is not after its start (e.g. 22:00–06:00) wraps
 * past local midnight: it is anchored to the local date it *starts*
 * on — that date must be a working day — and runs into the next
 * calendar date. A slot in the small hours is therefore tested
 * against both today's window and the tail of yesterday's.
 */
function checkWindowCore(w: WindowSpec, startMs: number, endMs: number): WindowCheck {
  if (endMs <= startMs) return { ok: false, reason: 'outside-hours' };
  const wraps = w.workEndMin <= w.workStartMin;
  const startLocal = localParts(new Date(startMs), w.timeZone);
  const startDate: LocalDate = {
    year: startLocal.year,
    month: startLocal.month,
    day: startLocal.day,
    weekday: startLocal.weekday,
  };
  const anchors = wraps ? [startDate, shiftLocalDate(startDate, -1)] : [startDate];

  for (const anchor of anchors) {
    if (!w.workingDays.has(anchor.weekday)) continue;
    const windowStart = zonedTimeToUtc(
      anchor.year,
      anchor.month,
      anchor.day,
      Math.floor(w.workStartMin / 60),
      w.workStartMin % 60,
      w.timeZone
    ).getTime();
    const endDate = wraps ? shiftLocalDate(anchor, 1) : anchor;
    const windowEnd = zonedTimeToUtc(
      endDate.year,
      endDate.month,
      endDate.day,
      Math.floor(w.workEndMin / 60),
      w.workEndMin % 60,
      w.timeZone
    ).getTime();
    if (startMs >= windowStart && endMs <= windowEnd) {
      return {
        ok: true,
        dayProgress: (startMs - windowStart) / (windowEnd - windowStart),
      };
    }
  }

  // Diagnose the failure. A slot in the early hours of an overnight
  // window belongs to the previous day's window, so its verdict rides
  // on that day; anything else rides on the day the slot starts.
  if (wraps && startLocal.minutesOfDay < w.workEndMin) {
    const prev = shiftLocalDate(startDate, -1);
    return {
      ok: false,
      reason: w.workingDays.has(prev.weekday) ? 'outside-hours' : 'non-working-day',
    };
  }
  return {
    ok: false,
    reason: w.workingDays.has(startDate.weekday)
      ? 'outside-hours'
      : 'non-working-day',
  };
}

/**
 * Validate a participant's working window against a proposed slot.
 * Shared by findOptimalSlots and ConflictResolver so both enforce
 * exactly the same rules (timezone validity, strict "HH:MM" parsing,
 * working days, overnight wrap) instead of diverging copies.
 */
export function checkWindow(
  p: ParticipantAvailability,
  startMs: number,
  endMs: number
): WindowCheck {
  formatter(p.timeZone); // validate the zone eagerly, as prepare() does
  return checkWindowCore(
    {
      timeZone: p.timeZone,
      workStartMin: parseHHMM(p.workStart),
      workEndMin: parseHHMM(p.workEnd),
      workingDays: new Set(p.workingDays ?? DEFAULT_WORKING_DAYS),
    },
    startMs,
    endMs
  );
}

/**
 * Check whether [startMs, endMs) lies entirely inside the participant's
 * working window, and clear of busy time. Returns the slot's
 * dayProgress (start position within the workday) or null when the
 * slot is not viable for this participant.
 */
function checkParticipant(
  p: PreparedParticipant,
  startMs: number,
  endMs: number
): number | null {
  const w = checkWindowCore(
    {
      timeZone: p.source.timeZone,
      workStartMin: p.workStartMin,
      workEndMin: p.workEndMin,
      workingDays: p.workingDays,
    },
    startMs,
    endMs
  );
  if (!w.ok) return null;
  const overlapsBusy = p.busy.some((b) => startMs < b.end && endMs > b.start);
  if (overlapsBusy) return null;
  return w.dayProgress;
}

/**
 * Score a slot that works for everyone. Mid-workday for everyone beats
 * 09:00 sharp for one person and 16:45 for another; earlier days beat
 * later days by a small margin so "today if possible" wins ties.
 */
function scoreSlot(dayProgresses: number[], daysFromStart: number): number {
  // Distance of each participant's slot-start from the middle of their
  // workday; 0.5 (early afternoon start for a mid-length meeting) ideal.
  const deviations = dayProgresses.map((d) => Math.abs(d - 0.42));
  const avgDeviation = deviations.reduce((a, b) => a + b, 0) / deviations.length;
  const worstDeviation = Math.max(...deviations);
  let score = 100 - avgDeviation * 55 - worstDeviation * 25;
  score -= Math.min(daysFromStart, 10) * 0.8; // gentle preference for sooner
  return Math.max(0, Math.round(score * 10) / 10);
}

/**
 * Find ranked meeting slots that fall inside every participant's local
 * working hours and clear of every participant's busy intervals.
 */
export function findOptimalSlots(
  participants: ParticipantAvailability[],
  options: FindSlotsOptions
): RankedSlot[] {
  if (participants.length === 0) return [];
  const duration = Math.max(5, options.durationMinutes || 30);
  const from = options.from ?? new Date();
  if (Number.isNaN(from.getTime())) {
    throw new Error(`Invalid "from" date: ${options.from}`);
  }
  // Validate the scan parameters before looping: a non-positive step
  // makes the candidate cursor never advance (an infinite loop for
  // negative values, a silently empty result for zero), and non-finite
  // values degrade to silent empty results. Fail loudly instead.
  const days = options.days ?? 14;
  if (!Number.isFinite(days) || days < 0) {
    throw new RangeError(`days must be a finite number >= 0, got ${options.days}`);
  }
  const step = options.stepMinutes ?? 15;
  if (!Number.isFinite(step) || step < 1) {
    throw new RangeError(
      `stepMinutes must be a finite number >= 1, got ${options.stepMinutes}`
    );
  }
  const limitRaw = options.limit ?? 10;
  if (!Number.isFinite(limitRaw) || limitRaw < 0) {
    throw new RangeError(`limit must be a finite number >= 0, got ${options.limit}`);
  }
  const limit = Math.floor(limitRaw);

  const prepared = participants.map(prepare);
  const durationMs = duration * 60_000;
  const stepMs = step * 60_000;
  const searchEnd = from.getTime() + days * 24 * 60 * 60_000;

  // Align the candidate grid to the step boundary.
  let cursor = Math.ceil(from.getTime() / stepMs) * stepMs;
  const slots: RankedSlot[] = [];

  for (; cursor + durationMs <= searchEnd; cursor += stepMs) {
    const startMs = cursor;
    const endMs = startMs + durationMs;
    const progresses: number[] = [];
    let viable = true;
    for (const p of prepared) {
      const progress = checkParticipant(p, startMs, endMs);
      if (progress === null) {
        viable = false;
        break;
      }
      progresses.push(progress);
    }
    if (!viable) continue;

    const start = new Date(startMs);
    const end = new Date(endMs);
    const daysFromStart = Math.floor((startMs - from.getTime()) / (24 * 60 * 60_000));
    slots.push({
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      score: scoreSlot(progresses, daysFromStart),
      reason:
        'Inside working hours for all participants and free of conflicts',
      localTimes: prepared.map((p, i) => ({
        participantId: p.source.id,
        timeZone: p.source.timeZone,
        startLocal: formatLocal(start, p.source.timeZone),
        endLocal: formatLocal(end, p.source.timeZone),
        dayProgress: Math.round(progresses[i] * 1000) / 1000,
      })),
    });
  }

  return slots
    .sort((a, b) => b.score - a.score || a.startTime.localeCompare(b.startTime))
    .slice(0, limit);
}
