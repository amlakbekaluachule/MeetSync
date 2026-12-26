import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { SchedulingService } from './services/SchedulingService';
import { CalendarService } from './services/CalendarService';
import { logger } from './utils/logger';
import { authMiddleware } from './middleware/auth';
import {
  apiRateLimit,
  corsOrigin,
  parseOrigins,
  requestContext,
  securityHeaders,
} from './middleware/http';


const PORT = process.env.PORT || 5000;
const app = express();

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders);
app.use(requestContext);
app.use(cors({
  origin: corsOrigin(parseOrigins(process.env.FRONTEND_URL, process.env.CORS_ORIGINS)),
  credentials: true,
}));
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '256kb' }));
app.use('/api', apiRateLimit());

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'meetsync-ai-service',
    uptimeSeconds: Math.round(process.uptime()),
    openai: process.env.OPENAI_API_KEY ? 'configured' : 'deterministic fallback',
    timestamp: new Date().toISOString(),
  });
});

const schedulingService = new SchedulingService();
const calendarService = new CalendarService();

app.post('/api/suggest-times', authMiddleware, async (req, res) => {
  try {
    const { participantIds, duration, preferences } = req.body;
    const userId = (req as any).user.id;

    const suggestions = await schedulingService.suggestOptimalTimes(
      userId,
      participantIds,
      duration,
      preferences
    );

    res.json({ suggestions });
  } catch (error) {
    logger.error('Error suggesting times:', error);
    res.status(500).json({ error: 'Failed to suggest times' });
  }
});

app.post('/api/schedule-meeting', authMiddleware, async (req, res) => {
  try {
    const { title, description, participantIds, duration, preferences } = req.body;
    const userId = (req as any).user.id;

    const meeting = await schedulingService.scheduleMeeting(
      userId,
      title,
      description,
      participantIds,
      duration,
      preferences
    );

    res.json({ meeting });
  } catch (error) {
    logger.error('Error scheduling meeting:', error);
    res.status(500).json({ error: 'Failed to schedule meeting' });
  }
});

app.post('/api/calendar/sync', authMiddleware, async (req, res) => {
  try {
    const userId = (req as any).user.id;
    const { provider } = req.body;

    const events = await calendarService.syncCalendar(userId, provider);

    res.json({ events, synced: true });
  } catch (error) {
    logger.error('Error syncing calendar:', error);
    res.status(500).json({ error: 'Failed to sync calendar' });
  }
});

app.get('/api/calendar/availability', authMiddleware, async (req, res) => {
  try {
    const userId = (req as any).user.id;
    const { startDate, endDate } = req.query;

    const availability = await calendarService.getAvailability(
      userId,
      startDate as string,
      endDate as string
    );

    res.json({ availability });
  } catch (error) {
    logger.error('Error getting availability:', error);
    res.status(500).json({ error: 'Failed to get availability' });
  }
});

app.post('/api/meetings/:id/summary', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user.id;

    const summary = await schedulingService.generateMeetingSummary(id, userId);

    res.json({ summary });
  } catch (error) {
    logger.error('Error generating summary:', error);
    res.status(500).json({ error: 'Failed to generate summary' });
  }
});

const server = app.listen(PORT, () => {
  logger.info(`🤖 AI Service ready on port ${PORT}`);
});

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down gracefully`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 15_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

