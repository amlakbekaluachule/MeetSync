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

      const sortedBusy = allBusySlots.sort((a, b) => a.start.localeCompare(b.start));
      const free: Array<{ start: string; end: string }> = [];
      let cursor = new Date(startDate).getTime();
      const rangeEnd = new Date(endDate).getTime();
      for (const slot of sortedBusy) {
        const busyStart = new Date(slot.start).getTime();
        if (busyStart > cursor) {
          free.push({ start: new Date(cursor).toISOString(), end: new Date(Math.min(busyStart, rangeEnd)).toISOString() });
        }
        cursor = Math.max(cursor, new Date(slot.end).getTime());
      }
      if (cursor < rangeEnd) {
        free.push({ start: new Date(cursor).toISOString(), end: new Date(rangeEnd).toISOString() });
      }
      return { busy: sortedBusy, free };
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

