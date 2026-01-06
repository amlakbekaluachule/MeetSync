import OpenAI from 'openai';
import { Pool } from 'pg';
import { logger } from '../utils/logger';
import { CalendarService } from './CalendarService';

interface TimeSlot {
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

export class SchedulingService {
  private openai: OpenAI;
  private db: Pool;
  private calendarService: CalendarService;

  constructor() {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
    this.db = new Pool({
      connectionString: process.env.DATABASE_URL,
    });
    this.calendarService = new CalendarService();
  }

  async suggestOptimalTimes(
    userId: string,
    participantIds: string[],
    duration: number, // minutes
    preferences?: SchedulingPreferences
  ): Promise<TimeSlot[]> {
    try {
      const allAvailabilities = await Promise.all(
        [userId, ...participantIds].map(async (id) => {
          return this.calendarService.getAvailability(id, new Date().toISOString(), new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString());
        })
      );

      const commonSlots = this.findCommonSlots(allAvailabilities, duration);

      const suggestions = await this.rankTimeSlots(commonSlots, preferences);

      return suggestions.slice(0, 5); // Return top 5 suggestions
    } catch (error) {
      logger.error('Error suggesting optimal times:', error);
      throw error;
    }
  }

  async scheduleMeeting(
    userId: string,
    title: string,
    description: string | undefined,
    participantIds: string[],
    duration: number,
    preferences?: SchedulingPreferences
  ): Promise<any> {
    try {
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
        suggestedBy: 'AI',
      };
    } catch (error) {
      logger.error('Error scheduling meeting:', error);
      throw error;
    }
  }

  async generateMeetingSummary(meetingId: string, userId: string): Promise<string> {
    try {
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
        model: 'gpt-4-turbo-preview',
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
    } catch (error) {
      logger.error('Error generating meeting summary:', error);
      throw error;
    }
  }

  private findCommonSlots(availabilities: any[], duration: number): TimeSlot[] {
    const slots: TimeSlot[] = [];
    return slots;
  }

  private async rankTimeSlots(
    slots: TimeSlot[],
    preferences?: SchedulingPreferences
  ): Promise<TimeSlot[]> {
    if (slots.length === 0) return [];

    const prompt = `Rank these time slots based on optimal meeting times. Consider:
- Business hours (9 AM - 5 PM preferred)
- Time zones
- Avoid early morning or late evening
- Prefer mid-morning or early afternoon

Time slots:
${slots.map((s, i) => `${i + 1}. ${s.startTime} to ${s.endTime}`).join('\n')}

${preferences ? `Preferences: ${JSON.stringify(preferences)}` : ''}

Return a JSON array with ranked slots and reasoning.`;

    try {
      const completion = await this.openai.chat.completions.create({
        model: 'gpt-4-turbo-preview',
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
      return response.rankedSlots || slots;
    } catch (error) {
      logger.error('Error ranking time slots:', error);
      return slots;
    }
  }
}

