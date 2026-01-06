# MeetSync

Production-ready video conferencing platform with AI-powered scheduling and calendar intelligence.

## Architecture

MeetSync is built with a microservices architecture:

- **Frontend**: Next.js 14 with TypeScript, React, and Tailwind CSS
- **Backend API**: Node.js/Express with TypeScript, GraphQL, and REST
- **Signaling Server**: Node.js with Socket.io for WebRTC signaling
- **AI Service**: Python-based AI scheduling and calendar intelligence
- **Database**: PostgreSQL for persistent data, Redis for caching
- **Media Server**: Janus WebRTC server for SFU functionality

## Features

- 🎥 High-quality video/audio conferencing with WebRTC
- 📺 Screen sharing
- 💬 Real-time chat
- 📹 Meeting recording
- 🤖 AI-powered scheduling
- 📅 Calendar integration (Google Calendar, Outlook)
- 🔐 Enterprise-grade authentication
- 👥 User and room management
- 📊 Analytics and insights

## Quick Start

### Prerequisites

- Node.js 18+
- Docker and Docker Compose
- PostgreSQL 14+
- Redis 7+

### Development Setup

1. Clone the repository
2. Install dependencies:
   ```bash
   npm install
   ```

3. Set up environment variables:
   ```bash
   cp .env.example .env
   # Edit .env with your configuration
   ```

4. Start services with Docker Compose:
   ```bash
   docker-compose up -d
   ```

5. Run database migrations:
   ```bash
   npm run migrate --workspace=packages/backend
   ```

6. Start development servers:
   ```bash
   npm run dev
   ```

## Project Structure

```
meetsync/
├── packages/
│   ├── backend/          # API server
│   ├── signaling/         # WebRTC signaling server
│   ├── ai-service/        # AI scheduling service
│   └── frontend/          # Next.js frontend
├── docker-compose.yml
├── Dockerfile
└── README.md
```

## Documentation

See individual package READMEs for detailed documentation:
- [Backend API](./packages/backend/README.md)
- [Frontend](./packages/frontend/README.md)
- [AI Service](./packages/ai-service/README.md)

## License

Proprietary - All rights reserved

