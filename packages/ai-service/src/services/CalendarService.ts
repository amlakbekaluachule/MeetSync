import { google } from 'googleapis';
import { Pool } from 'pg';
import { logger } from '../utils/logger';

interface CalendarEvent {
  id: string;
  summary: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  description?: string;
}

export interface IntervalISO {
  start: string;
  end: string;
}

/**
 * Merge busy intervals into a sorted, non-overlapping list clipped to
 * [rangeStartMs, rangeEndMs], comparing *instants* (epoch ms).
 *
 * The previous implementation sorted busy intervals with
 * `String.localeCompare` on their ISO strings. That is only
 * chronological when every string uses the same UTC offset: Google
 * returns all-day and non-UTC events with offsets such as `+03:00`,
 * and "2027-01-01T12:00:00+03:00" (09:00Z) sorts *after*
 * "2027-01-01T10:00:00Z" (10:00Z) as text while starting an hour
 * earlier. The free-interval cursor walk then emitted "free" time
 * that overlapped real busy time — a double-booking bug. Intervals
 * that cannot be parsed, or end before they start, throw: silently
 * dropping one would mark its owner free (see parseBusyIntervals in
 * AvailabilityEngine for the same policy).
 */
export function mergeBusyIntervals(
  busy: IntervalISO[],
  rangeStartMs: number,
  rangeEndMs: number
): Array<{ start: number; end: number }> {
  const parsed = busy.map((b, i) => {
    const start = new Date(b.start).getTime();
    const end = new Date(b.end).getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
      throw new Error(`Invalid busy interval at index ${i}: "${b.start}" - "${b.end}"`);
    }
    return { start, end };
  });
  const clipped = parsed
    .filter((b) => b.start < rangeEndMs && b.end > rangeStartMs)
    .map((b) => ({
      start: Math.max(b.start, rangeStartMs),
      end: Math.min(b.end, rangeEndMs),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const b of clipped) {
    const last = merged[merged.length - 1];
    if (last && b.start <= last.end) {
      last.end = Math.max(last.end, b.end);
    } else {
      merged.push({ ...b });
    }
  }
  return merged;
}

/**
 * Compute the free intervals inside [startDate, endDate] given busy
 * intervals from any mix of calendar providers/timezone offsets.
 * Throws on an unparseable or empty range instead of returning
 * NaN-derived garbage.
 */
export function computeFreeIntervals(
  busy: IntervalISO[],
  startDate: string,
  endDate: string
): { busy: IntervalISO[]; free: IntervalISO[] } {
  const rangeStart = new Date(startDate).getTime();
  const rangeEnd = new Date(endDate).getTime();
  if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd)) {
    throw new Error(`Invalid availability range: "${startDate}" - "${endDate}"`);
  }
  if (rangeEnd <= rangeStart) {
    throw new Error(`Availability range ends before it starts: "${startDate}" - "${endDate}"`);
  }
  const merged = mergeBusyIntervals(busy, rangeStart, rangeEnd);
  const free: IntervalISO[] = [];
  let cursor = rangeStart;
  for (const slot of merged) {
    if (slot.start > cursor) {
      free.push({
        start: new Date(cursor).toISOString(),
        end: new Date(slot.start).toISOString(),
      });
    }
    cursor = Math.max(cursor, slot.end);
  }
  if (cursor < rangeEnd) {
    free.push({ start: new Date(cursor).toISOString(), end: new Date(rangeEnd).toISOString() });
  }
  return {
    busy: merged.map((b) => ({
      start: new Date(b.start).toISOString(),
      end: new Date(b.end).toISOString(),
    })),
    free,
  };
}

export class CalendarService {
  private db: Pool;

  constructor() {
    this.db = new Pool({
      connectionString: process.env.DATABASE_URL,
    });
  }

  async syncCalendar(userId: string, provider: 'GOOGLE' | 'OUTLOOK' | 'APPLE'): Promise<CalendarEvent[]> {
    try {
      const connection = await this.getCalendarConnection(userId, provider);
      if (!connection) {
        throw new Error(`No ${provider} calendar connection found`);
      }

      if (provider === 'GOOGLE') {
        return this.syncGoogleCalendar(connection);
      } else if (provider === 'OUTLOOK') {
        return this.syncOutlookCalendar(connection);
      } else {
        throw new Error(`Provider ${provider} not yet implemented`);
      }
    } catch (error) {
      logger.error('Error syncing calendar:', error);
      throw error;
    }
  }

  async getAvailability(
    userId: string,
    startDate: string,
    endDate: string
  ): Promise<{ busy: Array<{ start: string; end: string }>; free: Array<{ start: string; end: string }> }> {
    // Validate the range *before* the try/catch below: a malformed
    // range is a caller bug and must surface, not be swallowed by the
    // "assume free on lookup failure" fallback.
    computeFreeIntervals([], startDate, endDate);
    try {
      const connections = await this.db.query(
        'SELECT * FROM "CalendarConnection" WHERE "userId" = $1 AND "isActive" = true',
        [userId]
      );

      const allBusySlots: Array<{ start: string; end: string }> = [];

      for (const conn of connections.rows) {
        const events = await this.syncCalendar(userId, conn.provider);
        const busySlots = events
          .filter((e) => {
            const eventStart = new Date(e.start.dateTime);
            const eventEnd = new Date(e.end.dateTime);
            const rangeStart = new Date(startDate);
            const rangeEnd = new Date(endDate);
            return eventStart < rangeEnd && eventEnd > rangeStart;
          })
          .map((e) => ({
            start: e.start.dateTime,
            end: e.end.dateTime,
          }));

        allBusySlots.push(...busySlots);
      }

      return computeFreeIntervals(allBusySlots, startDate, endDate);
    } catch (error) {
      // No DB / no calendar connection: treat the user as free rather than
      // failing the whole scheduling request.
      logger.warn('Availability lookup failed, assuming free:', error instanceof Error ? error.message : error);
      return { busy: [], free: [{ start: startDate, end: endDate }] };
    }
  }

  private async syncGoogleCalendar(connection: any): Promise<CalendarEvent[]> {
    try {
      const oauth2Client = new google.auth.OAuth2(
        process.env.GOOGLE_CALENDAR_CLIENT_ID,
        process.env.GOOGLE_CALENDAR_CLIENT_SECRET
      );

      oauth2Client.setCredentials({
        access_token: connection.accessToken,
        refresh_token: connection.refreshToken,
      });

      const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

      const response = await calendar.events.list({
        calendarId: connection.calendarId || 'primary',
        timeMin: new Date().toISOString(),
        maxResults: 100,
        singleEvents: true,
        orderBy: 'startTime',
      });

      return (response.data.items || []).map((event) => ({
        id: event.id || '',
        summary: event.summary || 'No title',
        start: {
          dateTime: event.start?.dateTime || event.start?.date || '',
          timeZone: event.start?.timeZone || 'UTC',
        },
        end: {
          dateTime: event.end?.dateTime || event.end?.date || '',
          timeZone: event.end?.timeZone || 'UTC',
        },
        description: event.description || undefined,
      }));
    } catch (error) {
      logger.error('Error syncing Google Calendar:', error);
      throw error;
    }
  }

  private async syncOutlookCalendar(_connection: any): Promise<CalendarEvent[]> {
    throw new Error('Outlook calendar sync not yet implemented');
  }

  private async getCalendarConnection(userId: string, provider: string): Promise<any> {
    const result = await this.db.query(
      'SELECT * FROM "CalendarConnection" WHERE "userId" = $1 AND provider = $2 AND "isActive" = true',
      [userId, provider]
    );
    return result.rows[0];
  }
}

