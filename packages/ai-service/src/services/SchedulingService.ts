import OpenAI from 'openai';
import { Pool } from 'pg';
import { logger } from '../utils/logger';
import { CalendarService } from './CalendarService';
import {
  findOptimalSlots,
  parseBusyIntervals,
  type ParticipantAvailability,
  type RankedSlot,
} from './AvailabilityEngine';

export { findOptimalSlots };
export type { ParticipantAvailability, RankedSlot };

export interface TimeSlot {
  startTime: string;
  endTime: string;
  score: number;
  reason: string;
}

interface SchedulingPreferences {
  preferredTimes?: string[];
  avoidTimes?: string[];
  timezone?: string;
  bufferTime?: number; // minutes
}

interface Availability {
  busy: Array<{ start: string; end: string }>;
  free: Array<{ start: string; end: string }>;
}

/**
 * Deterministic common-slot finder: scans business hours (09:00-17:00 UTC)
 * over the next 7 days in 30-minute steps and keeps slots that do not
 * overlap any participant's busy intervals. Works with no external APIs,
 * so scheduling still functions when OpenAI/calendar sync are unconfigured.
 */
export function findCommonSlots(
  availabilities: Availability[],
  durationMinutes: number,
  now: Date = new Date()
): TimeSlot[] {
  const duration = Math.max(15, durationMinutes || 30);
  // Validated like the AvailabilityEngine path: a malformed busy
  // interval throws instead of silently counting as free time.
  const busy = availabilities.flatMap((a, i) =>
    parseBusyIntervals(`availabilities[${i}]`, a.busy)
  );
  const slots: TimeSlot[] = [];

  for (let day = 0; day < 7; day++) {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() + day);
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue; // skip weekends

    for (let hour = 9; hour < 17; hour++) {
      for (const minute of [0, 30]) {
        const start = new Date(date);
        start.setUTCHours(hour, minute, 0, 0);
        const end = new Date(start.getTime() + duration * 60_000);
        if (start.getTime() <= now.getTime()) continue;
        if (end.getUTCHours() > 17 || (end.getUTCHours() === 17 && end.getUTCMinutes() > 0)) continue;
        const overlaps = busy.some((b) => start.getTime() < b.end && end.getTime() > b.start);
        if (overlaps) continue;
        // Prefer mid-morning / early afternoon.
        const score = hour >= 10 && hour <= 14 ? 90 : 70;
        slots.push({
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          score,
          reason: 'Within business hours and free for all participants',
        });
      }
    }
  }
  // Cap AFTER ranking. The cap used to be applied in scan order
  // (chronological) inside the loops, so the result filled up with
  // early low-scored slots and higher-scored mid-morning slots later
  // in the week were never even generated.
  return slots
    .sort((a, b) => b.score - a.score || a.startTime.localeCompare(b.startTime))
    .slice(0, 20);
}

export class SchedulingService {
  private openai: OpenAI | null;
  private db: Pool;
  private calendarService: CalendarService;

  constructor() {
    // Optional: the service must boot and serve /health + deterministic
    // scheduling without an OpenAI key.
    this.openai = process.env.OPENAI_API_KEY
      ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
      : null;
    if (!this.openai) {
      logger.warn('OPENAI_API_KEY not set; AI ranking/summaries disabled, deterministic scheduling still available');
    }
    this.db = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Bounded pool per replica; see docs/SCALING.md for the
      // replicas x pool-size vs Postgres max_connections budget.
      max: Number(process.env.DATABASE_POOL_SIZE || 10),
      idleTimeoutMillis: Number(process.env.DATABASE_IDLE_TIMEOUT_MS || 30_000),
      connectionTimeoutMillis: Number(process.env.DATABASE_CONNECT_TIMEOUT_MS || 5_000),
    });
    this.calendarService = new CalendarService();
  }

  async suggestOptimalTimes(
    userId: string,
    participantIds: string[] = [],
    duration: number = 30, // minutes
    preferences?: SchedulingPreferences
  ): Promise<TimeSlot[]> {
    const ids = [userId, ...(participantIds || [])];
    const allAvailabilities = await Promise.all(
      ids.map((id) =>
        this.calendarService
          .getAvailability(
            id,
            new Date().toISOString(),
            new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
          )
          // A participant with no calendar connection is simply "free".
          .catch(() => ({ busy: [], free: [] }))
      )
    );

    const commonSlots = findCommonSlots(allAvailabilities, duration);
    const suggestions = await this.rankTimeSlots(commonSlots, preferences);
    return suggestions.slice(0, 5);
  }

  /**
   * Timezone-correct slot search. Unlike suggestOptimalTimes (which
   * scans a fixed UTC business window), this intersects each
   * participant's local working hours using the IANA tz database, so
   * DST transitions and cross-region teams are handled correctly.
   * Pure and deterministic: no database or calendar access.
   */
  findSlotsAcrossTimezones(
    participants: ParticipantAvailability[],
    durationMinutes: number,
    options: { from?: Date; days?: number; limit?: number } = {}
  ): RankedSlot[] {
    return findOptimalSlots(participants, {
      durationMinutes,
      from: options.from,
      days: options.days,
      limit: options.limit,
    });
  }

  async scheduleMeeting(
    userId: string,
    title: string,
    description: string | undefined,
    participantIds: string[] = [],
    duration: number = 30,
    preferences?: SchedulingPreferences
  ): Promise<any> {
    const suggestions = await this.suggestOptimalTimes(
      userId,
      participantIds,
      duration,
      preferences
    );

    if (suggestions.length === 0) {
      throw new Error('No available time slots found');
    }

    const selectedSlot = suggestions[0];

    return {
      title,
      description,
      startTime: selectedSlot.startTime,
      endTime: selectedSlot.endTime,
      participantIds,
      suggestedBy: this.openai ? 'AI' : 'scheduler',
    };
  }

  async generateMeetingSummary(meetingId: string, userId: string): Promise<string> {
    if (!this.openai) {
      throw new Error('OPENAI_API_KEY is not configured; meeting summaries are unavailable');
    }
    const result = await this.db.query(
      `SELECT m.*,
       json_agg(DISTINCT jsonb_build_object('content', cm.content, 'createdAt', cm."createdAt")) as messages
       FROM "Meeting" m
       LEFT JOIN "ChatMessage" cm ON cm."meetingId" = m.id
       WHERE m.id = $1 AND (m."hostId" = $2 OR EXISTS (SELECT 1 FROM "Participant" p WHERE p."meetingId" = m.id AND p."userId" = $2))
       GROUP BY m.id`,
      [meetingId, userId]
    );

    if (result.rows.length === 0) {
      throw new Error('Meeting not found');
    }

    const meeting = result.rows[0];

    const prompt = `Generate a concise meeting summary for the following meeting:
Title: ${meeting.title}
Description: ${meeting.description || 'N/A'}
Start Time: ${meeting.startTime}
End Time: ${meeting.endTime}
Chat Messages: ${JSON.stringify(meeting.messages || [])}

Provide a structured summary with:
1. Key topics discussed
2. Action items
3. Next steps
4. Participants involved`;

    const completion = await this.openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: 'You are a professional meeting assistant that creates concise, actionable meeting summaries.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
      max_tokens: 500,
    });

    return completion.choices[0]?.message?.content || 'Unable to generate summary';
  }

  private async rankTimeSlots(
    slots: TimeSlot[],
    preferences?: SchedulingPreferences
  ): Promise<TimeSlot[]> {
    if (slots.length === 0 || !this.openai) return slots;

    const prompt = `Rank these time slots based on optimal meeting times. Consider:
- Business hours (9 AM - 5 PM preferred)
- Time zones
- Avoid early morning or late evening
- Prefer mid-morning or early afternoon

Time slots:
${slots.map((s, i) => `${i + 1}. ${s.startTime} to ${s.endTime}`).join('\n')}

${preferences ? `Preferences: ${JSON.stringify(preferences)}` : ''}

Return a JSON object with a "rankedSlots" array; each item must keep the
original startTime/endTime and add a numeric score and a short reason.`;

    try {
      const completion = await this.openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: 'You are a scheduling assistant. Return only valid JSON.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        response_format: { type: 'json_object' },
      });

      const response = JSON.parse(completion.choices[0]?.message?.content || '{}');
      const ranked = Array.isArray(response.rankedSlots) ? response.rankedSlots : null;
      // Never trust the model to invent times: only accept slots we offered.
      if (!ranked) return slots;
      const offered = new Set(slots.map((s) => s.startTime));
      const valid = ranked.filter((s: TimeSlot) => offered.has(s.startTime));
      return valid.length > 0 ? valid : slots;
    } catch (error) {
      logger.error('Error ranking time slots:', error);
      return slots;
    }
  }
}
