/**
 * MeetingCost — what a meeting actually costs, in dollars.
 *
 * The arithmetic is deliberately boring: for each participant,
 * cost = loaded hourly rate × duration. The two decisions that make
 * the numbers trustworthy rather than decorative:
 *
 *   - Money is integer cents everywhere. Rates are configured in
 *     cents per hour, each participant's cost is rounded to the
 *     nearest cent *per person* (the way a finance report would
 *     book it), and totals are sums of those rounded line items —
 *     so a breakdown always adds up exactly to the headline total.
 *   - The rate card is an explicit input, not a hidden constant.
 *     DEFAULT_RATE_CARD_CENTS holds illustrative example rates so
 *     the module works out of the box; callers are expected to pass
 *     their own card. An unknown role is an error, never a silent
 *     zero — a missing rate quietly under-costing a meeting is
 *     exactly the failure this estimator exists to prevent.
 *
 * A recurring series is costed as per-meeting cost × occurrences;
 * the module takes the occurrence count as an input rather than
 * guessing at a calendar.
 */

/** Role name -> loaded cost in cents per hour. */
export type RateCard = Readonly<Record<string, number>>;

/** Illustrative example rates — replace with your organisation's. */
export const DEFAULT_RATE_CARD_CENTS: RateCard = {
  Executive: 30_000, // $300/h
  Manager: 15_000, //   $150/h
  Engineer: 12_500, //  $125/h
  Designer: 11_000, //  $110/h
  Analyst: 9_000, //    $90/h
  Intern: 4_000, //     $40/h
};

export interface CostParticipant {
  name: string;
  role: string;
}

export interface CostLine {
  name: string;
  role: string;
  rateCentsPerHour: number;
  costCents: number;
}

export interface MeetingCostEstimate {
  lines: CostLine[];
  participantCount: number;
  durationMin: number;
  totalCents: number;
}

export interface SeriesCostEstimate extends MeetingCostEstimate {
  occurrences: number;
  /** Per-person totals across the whole series. */
  seriesLines: CostLine[];
  seriesTotalCents: number;
}

function rateFor(role: string, rateCard: RateCard): number {
  const rate = rateCard[role];
  if (rate === undefined) {
    throw new Error(
      `No rate configured for role "${role}". Add it to the rate card instead of costing this participant at $0.`
    );
  }
  return rate;
}

export function estimateMeetingCost(
  participants: CostParticipant[],
  durationMin: number,
  rateCard: RateCard = DEFAULT_RATE_CARD_CENTS
): MeetingCostEstimate {
  if (!(durationMin > 0)) {
    throw new Error(`durationMin must be positive, got ${durationMin}`);
  }
  const lines = participants.map((p) => {
    const rate = rateFor(p.role, rateCard);
    return {
      name: p.name,
      role: p.role,
      rateCentsPerHour: rate,
      costCents: Math.round((rate * durationMin) / 60),
    };
  });
  return {
    lines,
    participantCount: participants.length,
    durationMin,
    totalCents: lines.reduce((a, l) => a + l.costCents, 0),
  };
}

export function estimateSeriesCost(
  participants: CostParticipant[],
  durationMin: number,
  occurrences: number,
  rateCard: RateCard = DEFAULT_RATE_CARD_CENTS
): SeriesCostEstimate {
  if (!Number.isInteger(occurrences) || occurrences < 1) {
    throw new Error(`occurrences must be a positive integer, got ${occurrences}`);
  }
  const perMeeting = estimateMeetingCost(participants, durationMin, rateCard);
  return {
    ...perMeeting,
    occurrences,
    seriesLines: perMeeting.lines.map((l) => ({
      ...l,
      costCents: l.costCents * occurrences,
    })),
    seriesTotalCents: perMeeting.totalCents * occurrences,
  };
}

/** "$1,234.56" — manual grouping so output is locale-independent. */
export function formatUSD(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${grouped}.${String(remainder).padStart(2, '0')}`;
}
