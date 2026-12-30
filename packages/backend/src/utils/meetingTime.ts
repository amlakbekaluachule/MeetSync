/**
 * Meeting time-range validation, shared by the REST routes and the
 * GraphQL resolvers.
 *
 * Until now nothing checked that a meeting ends after it starts:
 * both create paths accepted endTime <= startTime (and NaN dates from
 * unparseable input), producing meetings that render at negative
 * height in calendars, sort nonsensically, and can never be joined
 * "at" their time. The 24-hour cap matches the product reality that
 * a MeetSync meeting is a single session, not a multi-day event;
 * recurring series are separate occurrences.
 */

export const MAX_MEETING_DURATION_MS = 24 * 60 * 60 * 1000;

export class InvalidMeetingTimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMeetingTimeError';
  }
}

export function assertValidMeetingRange(start: Date, end: Date): void {
  if (!(start instanceof Date) || Number.isNaN(start.getTime())) {
    throw new InvalidMeetingTimeError('startTime is not a valid date');
  }
  if (!(end instanceof Date) || Number.isNaN(end.getTime())) {
    throw new InvalidMeetingTimeError('endTime is not a valid date');
  }
  if (end.getTime() <= start.getTime()) {
    throw new InvalidMeetingTimeError('endTime must be after startTime');
  }
  if (end.getTime() - start.getTime() > MAX_MEETING_DURATION_MS) {
    throw new InvalidMeetingTimeError('meeting duration must not exceed 24 hours');
  }
}

/** Parse an ISO pair and validate it, or throw InvalidMeetingTimeError. */
export function parseMeetingRange(
  startISO: string,
  endISO: string
): { start: Date; end: Date } {
  const start = new Date(startISO);
  const end = new Date(endISO);
  assertValidMeetingRange(start, end);
  return { start, end };
}
