# MeetSync AI Service

AI-powered scheduling and calendar intelligence service.

## Features

- 🤖 AI-powered meeting time suggestions
- 📅 Calendar integration (Google, Outlook)
- 🧠 Smart scheduling algorithms
- 📝 Meeting summary generation
- ⏰ Availability checking

## API Endpoints

- `POST /api/suggest-times` - Get AI-suggested optimal meeting times
- `POST /api/schedule-meeting` - Schedule meeting with AI assistance
- `POST /api/calendar/sync` - Sync calendar events
- `GET /api/calendar/availability` - Get user availability
- `POST /api/meetings/:id/summary` - Generate meeting summary

## Development

```bash
npm install
npm run dev
```

## Environment Variables

- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_URL` - Redis connection string
- `OPENAI_API_KEY` - OpenAI API key for AI features
- `GOOGLE_CALENDAR_CLIENT_ID` - Google Calendar OAuth client ID
- `GOOGLE_CALENDAR_CLIENT_SECRET` - Google Calendar OAuth secret

## AI Features

The service uses OpenAI GPT-4 for:
- Intelligent time slot ranking
- Meeting summary generation
- Natural language processing for scheduling preferences

