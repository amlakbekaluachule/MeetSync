# MeetSync Backend API

Production-ready backend API server for MeetSync video conferencing platform.

## Features

- RESTful API endpoints
- GraphQL API with Apollo Server
- JWT-based authentication
- PostgreSQL database with Prisma ORM
- Redis caching
- Comprehensive error handling
- Type-safe with TypeScript

## API Endpoints

### Authentication
- `POST /api/auth/register` - Register new user
- `POST /api/auth/login` - Login user

### Meetings
- `GET /api/meetings` - List user's meetings
- `POST /api/meetings` - Create new meeting
- `GET /api/meetings/:id` - Get meeting details
- `GET /api/meetings/room/:roomId` - Get meeting by room ID

### Users
- `GET /api/users/me` - Get current user
- `GET /api/users/search?q=query` - Search users

### Calendar
- `POST /api/calendar/connect` - Connect calendar
- `GET /api/calendar/connections` - List calendar connections
- `DELETE /api/calendar/connections/:id` - Disconnect calendar

### GraphQL
- Endpoint: `/graphql`
- Supports queries and mutations for all resources

## Development

```bash
npm install
npm run dev
```

## Database

```bash
# Generate Prisma client
npx prisma generate

# Run migrations
npm run migrate

# Seed database (optional)
npm run seed
```

## Environment Variables

- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_URL` - Redis connection string
- `JWT_SECRET` - Secret for JWT tokens
- `JWT_EXPIRES_IN` - JWT expiration
- `PORT` - Server port (default: 4000)

