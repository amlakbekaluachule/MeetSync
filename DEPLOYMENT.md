# MeetSync Deployment Guide

Production deployment guide for MeetSync video conferencing platform.

## Prerequisites

- Docker and Docker Compose installed
- PostgreSQL 14+ (or use Docker image)
- Redis 7+ (or use Docker image)
- Node.js 18+ (for local development)
- Domain name with SSL certificate (for production)

## Quick Start with Docker Compose

1. **Clone and configure:**
   ```bash
   cd Meetsync
   cp .env.example .env
   # Edit .env with your configuration
   ```

2. **Start all services:**
   ```bash
   docker-compose up -d
   ```

3. **Run database migrations:**
   ```bash
   docker-compose exec backend npm run migrate
   ```

4. **Access the application:**
   - Frontend: http://localhost:3000
   - Backend API: http://localhost:4000
   - GraphQL: http://localhost:4000/graphql
   - Signaling: http://localhost:3001
   - AI Service: http://localhost:5000

## Production Deployment

### 1. Environment Configuration

Set the following environment variables in production:

```bash
# Database
DATABASE_URL=postgresql://user:password@postgres-host:5432/meetsync

# Redis
REDIS_URL=redis://redis-host:6379

# JWT
JWT_SECRET=your-super-secret-jwt-key-min-32-chars
JWT_EXPIRES_IN=7d

# API Keys
OPENAI_API_KEY=your-openai-api-key
GOOGLE_CALENDAR_CLIENT_ID=your-google-client-id
GOOGLE_CALENDAR_CLIENT_SECRET=your-google-client-secret

# URLs (use your production domain)
API_URL=https://api.meetsync.com
SIGNALING_URL=https://signaling.meetsync.com
FRONTEND_URL=https://meetsync.com
```

### 2. Database Setup

```bash
# Create database
createdb meetsync

# Run migrations
cd packages/backend
npm run migrate
```

### 3. Build and Deploy

#### Option A: Docker Compose (Recommended)

```bash
docker-compose -f docker-compose.prod.yml up -d
```

#### Option B: Kubernetes

1. Build Docker images:
   ```bash
   docker build -t meetsync-backend ./packages/backend
   docker build -t meetsync-frontend ./packages/frontend
   docker build -t meetsync-signaling ./packages/signaling
   docker build -t meetsync-ai ./packages/ai-service
   ```

2. Push to container registry
3. Deploy using Kubernetes manifests

### 4. Reverse Proxy (Nginx)

Example Nginx configuration:

```nginx
upstream backend {
    server localhost:4000;
}

upstream signaling {
    server localhost:3001;
}

server {
    listen 80;
    server_name meetsync.com;

    # Frontend
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }

    # Backend API
    location /api {
        proxy_pass http://backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # GraphQL
    location /graphql {
        proxy_pass http://backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # WebSocket for signaling
    location /socket.io {
        proxy_pass http://signaling;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
    }
}
```

### 5. SSL/TLS Setup

Use Let's Encrypt with Certbot:

```bash
sudo certbot --nginx -d meetsync.com -d api.meetsync.com
```

## Scaling

### Horizontal Scaling

- **Backend API**: Stateless, can scale horizontally
- **Signaling Server**: Use Redis adapter for multi-instance support
- **Frontend**: Stateless, can scale horizontally
- **AI Service**: Stateless, can scale horizontally

### Database Scaling

- Use read replicas for read-heavy operations
- Implement connection pooling
- Use Redis for caching frequently accessed data

### Media Server Scaling

- Deploy multiple Janus instances
- Use load balancer for Janus servers
- Configure STUN/TURN servers for NAT traversal

## Monitoring

### Health Checks

All services expose `/health` endpoints:
- Backend: `GET /health`
- Signaling: `GET /health`
- AI Service: `GET /health`

### Logging

- Use centralized logging (ELK stack, Datadog, etc.)
- Configure log rotation
- Monitor error rates and response times

### Metrics

Monitor:
- API response times
- WebRTC connection success rates
- Database query performance
- Redis cache hit rates
- CPU and memory usage

## Security

1. **Use HTTPS everywhere**
2. **Set secure JWT secrets** (min 32 characters)
3. **Enable CORS properly** (whitelist domains)
4. **Rate limiting** (use Redis for distributed rate limiting)
5. **Input validation** (already implemented with Zod)
6. **SQL injection protection** (Prisma handles this)
7. **XSS protection** (React handles this)
8. **CSRF protection** (implement token-based CSRF)

## Backup Strategy

1. **Database backups**: Daily automated backups
2. **Recordings**: Store in S3 or similar object storage
3. **Configuration**: Version control all configs

## Troubleshooting

### Common Issues

1. **WebRTC connections failing**
   - Check STUN/TURN server configuration
   - Verify firewall rules for UDP ports
   - Check browser console for errors

2. **Database connection errors**
   - Verify DATABASE_URL
   - Check PostgreSQL is running
   - Verify network connectivity

3. **Signaling server not connecting**
   - Check JWT token validity
   - Verify CORS configuration
   - Check WebSocket connection

## Support

For issues and questions, refer to individual package READMEs:
- [Backend](./packages/backend/README.md)
- [Frontend](./packages/frontend/README.md)
- [Signaling](./packages/signaling/README.md)
- [AI Service](./packages/ai-service/README.md)

