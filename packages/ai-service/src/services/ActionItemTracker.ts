/**
 * ActionItemTracker — commitment tracking for extracted action items.
 *
 * MeetingIntelligence extracts action items with owners and due
 * dates; this module is what happens *after* the meeting: items are
 * registered with a creation date and a status, and the tracker
 * answers the two questions that decide whether commitments survive
 * contact with the calendar:
 *
 *   - "What is slipping?" — the aging / overdue report: open items
 *     bucketed into overdue, due today, due this week, later, and
 *     unscheduled, with overdue items ranked by how late they are.
 *   - "Who owes what?" — the per-person open-items view.
 *
 * All day arithmetic is done on *calendar dates*, never on raw
 * millisecond differences. A due date is a calendar date
 * (YYYY-MM-DD), and "today" is the calendar date in the viewer's
 * timezone. This matters twice a year: across the US spring-forward
 * the instant difference between Saturday noon and Monday midnight
 * is 35 hours, and a naive `floor(ms / 86_400_000)` calls that
 * 1 day when the calendar plainly says the item is due in 2 days.
 * Dates are therefore converted to UTC midnights of their calendar
 * date before any subtraction, which makes every difference an exact
 * whole number of days regardless of DST.
 */

import type { ActionItem } from './MeetingIntelligence';

export type ItemStatus = 'open' | 'done';

export interface TrackedActionItem extends ActionItem {
  id: string;
  status: ItemStatus;
  /** ISO calendar date (YYYY-MM-DD) the item was created — the meeting date. */
  createdDate: string;
}

export type AgingBucket =
  | 'overdue'
  | 'due-today'
  | 'due-this-week'
  | 'later'
  | 'unscheduled'
  | 'done';

export interface AnnotatedItem extends TrackedActionItem {
  /** Whole calendar days from creation to today (never negative). */
  ageDays: number;
  /** Whole calendar days from today to the due date; negative when overdue. */
  daysUntilDue: number | null;
  bucket: AgingBucket;
}

export interface AgingReport {
  today: string;
  openCount: number;
  doneCount: number;
  /** Open items past their due date, most overdue first. */
  overdue: AnnotatedItem[];
  dueToday: AnnotatedItem[];
  dueThisWeek: AnnotatedItem[];
  later: AnnotatedItem[];
  unscheduled: AnnotatedItem[];
  /** Age of the oldest still-open item, in days (0 when none are open). */
  oldestOpenAgeDays: number;
}

export interface PersonOpenItems {
  owner: string;
  items: AnnotatedItem[];
  openCount: number;
  overdueCount: number;
}

const DAY_MS = 86_400_000;

function isoToUtcMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new Error(`Expected a YYYY-MM-DD date, got: ${iso}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  // Date.UTC silently rolls overflow fields forward (2027-02-31
  // becomes 2027-03-03, month 13 becomes next January). A due date
  // that does not exist is an extraction/data bug; accepting the
  // rolled-over date would quietly move a deadline by days. Reject
  // anything that does not round-trip to the same calendar date.
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  ) {
    throw new Error(`Expected a real YYYY-MM-DD calendar date, got: ${iso}`);
  }
  return ms;
}

/**
 * Whole calendar days from `fromISO` to `toISO` (negative when
 * `toISO` is earlier). Exact across DST transitions because both
 * sides are calendar dates, not instants.
 */
export function calendarDaysBetween(fromISO: string, toISO: string): number {
  return Math.round((isoToUtcMs(toISO) - isoToUtcMs(fromISO)) / DAY_MS);
}

/** The calendar date of an instant in an IANA timezone, as YYYY-MM-DD. */
export function localTodayISO(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Whole calendar days from "today" (in `timeZone`) until an item's
 * due date — the DST-safe way to answer "how long do I have?".
 * Null when the item has no due date.
 */
export function daysUntilDue(
  dueDate: string | null,
  now: Date,
  timeZone: string
): number | null {
  if (!dueDate) return null;
  return calendarDaysBetween(localTodayISO(now, timeZone), dueDate);
}

/** Register extracted items as tracked commitments, all starting open. */
export function trackActionItems(
  items: ActionItem[],
  meetingDateISO: string
): TrackedActionItem[] {
  return items.map((item, i) => ({
    ...item,
    id: `ai-${i + 1}`,
    status: 'open' as ItemStatus,
    createdDate: meetingDateISO,
  }));
}

export function annotateItem(
  item: TrackedActionItem,
  todayISO: string
): AnnotatedItem {
  const ageDays = Math.max(0, calendarDaysBetween(item.createdDate, todayISO));
  const due = item.dueDate
    ? calendarDaysBetween(todayISO, item.dueDate)
    : null;
  let bucket: AgingBucket;
  if (item.status === 'done') bucket = 'done';
  else if (due === null) bucket = 'unscheduled';
  else if (due < 0) bucket = 'overdue';
  else if (due === 0) bucket = 'due-today';
  else if (due <= 7) bucket = 'due-this-week';
  else bucket = 'later';
  return { ...item, ageDays, daysUntilDue: due, bucket };
}

export function agingReport(
  items: TrackedActionItem[],
  todayISO: string
): AgingReport {
  const annotated = items.map((i) => annotateItem(i, todayISO));
  const open = annotated.filter((i) => i.status === 'open');
  const byOverdue = (a: AnnotatedItem, b: AnnotatedItem) =>
    (a.daysUntilDue ?? 0) - (b.daysUntilDue ?? 0) || b.ageDays - a.ageDays;
  const byDue = (a: AnnotatedItem, b: AnnotatedItem) =>
    (a.daysUntilDue ?? Number.POSITIVE_INFINITY) -
      (b.daysUntilDue ?? Number.POSITIVE_INFINITY) ||
    b.ageDays - a.ageDays;
  return {
    today: todayISO,
    openCount: open.length,
    doneCount: annotated.length - open.length,
    overdue: open.filter((i) => i.bucket === 'overdue').sort(byOverdue),
    dueToday: open.filter((i) => i.bucket === 'due-today').sort(byDue),
    dueThisWeek: open.filter((i) => i.bucket === 'due-this-week').sort(byDue),
    later: open.filter((i) => i.bucket === 'later').sort(byDue),
    unscheduled: open
      .filter((i) => i.bucket === 'unscheduled')
      .sort((a, b) => b.ageDays - a.ageDays),
    oldestOpenAgeDays: open.reduce((max, i) => Math.max(max, i.ageDays), 0),
  };
}

/**
 * Open items grouped by owner, most-overdue owners first. Items
 * within a person are ordered by due date (unscheduled last), then
 * by age. Completed items are excluded — this is a "who owes what"
 * view, not a history.
 */
export function openItemsByPerson(
  items: TrackedActionItem[],
  todayISO: string
): PersonOpenItems[] {
  const groups = new Map<string, AnnotatedItem[]>();
  for (const item of items) {
    const annotated = annotateItem(item, todayISO);
    if (annotated.status !== 'open') continue;
    const list = groups.get(annotated.owner) ?? [];
    list.push(annotated);
    groups.set(annotated.owner, list);
  }
  const people: PersonOpenItems[] = [...groups.entries()].map(
    ([owner, list]) => ({
      owner,
      items: list.sort(
        (a, b) =>
          (a.daysUntilDue ?? Number.POSITIVE_INFINITY) -
            (b.daysUntilDue ?? Number.POSITIVE_INFINITY) ||
          b.ageDays - a.ageDays
      ),
      openCount: list.length,
      overdueCount: list.filter((i) => i.bucket === 'overdue').length,
    })
  );
  const totalDaysOverdue = (p: PersonOpenItems) =>
    p.items.reduce((sum, i) => sum + Math.max(0, -(i.daysUntilDue ?? 0)), 0);
  return people.sort(
    (a, b) =>
      b.overdueCount - a.overdueCount ||
      totalDaysOverdue(b) - totalDaysOverdue(a) ||
      b.openCount - a.openCount ||
      a.owner.localeCompare(b.owner)
  );
}
