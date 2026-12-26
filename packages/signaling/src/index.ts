import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { verifyToken } from './utils/auth';
import { logger } from './utils/logger';
import { RoomManager } from './services/RoomManager';
import { JanusClient } from './services/JanusClient';
import {
  apiRateLimit,
  corsOrigin,
  parseOrigins,
  requestContext,
  securityHeaders,
} from './middleware/http';


const PORT = process.env.PORT || 3001;

// Minimal WebRTC payload shapes (DOM lib types are not available in Node).
interface SessionDescriptionInit { type: string; sdp?: string }
interface IceCandidateInit { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null }
const app = express();
const httpServer = createServer(app);

const roomManager = new RoomManager();
const janusClient = new JanusClient(process.env.JANUS_URL || 'http://localhost:8088/janus');
const allowedOrigins = parseOrigins(process.env.FRONTEND_URL, process.env.CORS_ORIGINS);

const io = new Server(httpServer, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  // Bound per-message size; SDP/ICE payloads are small.
  maxHttpBufferSize: Number(process.env.SOCKET_MAX_BUFFER_BYTES || 1_000_000),
});

/**
 * Horizontal scaling: with REDIS_URL set, the Socket.io Redis adapter
 * fans room events out across every signaling replica, so participants
 * in the same room can land on different instances (sticky sessions are
 * still recommended for the polling transport — see docs/SCALING.md).
 * Without REDIS_URL the server runs single-instance, which is the
 * local/demo default. Adapter failure never blocks startup.
 */
let redisAdapterActive = false;
async function attachRedisAdapter(): Promise<void> {
  if (!process.env.REDIS_URL) {
    logger.info('REDIS_URL not set; signaling running single-instance (no Redis adapter)');
    return;
  }
  try {
    const { createAdapter } = await import('@socket.io/redis-adapter');
    const { createClient } = await import('redis');
    const pubClient = createClient({ url: process.env.REDIS_URL });
    const subClient = pubClient.duplicate();
    pubClient.on('error', (err) => logger.warn('Redis pub client error:', err.message));
    subClient.on('error', (err) => logger.warn('Redis sub client error:', err.message));
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
    redisAdapterActive = true;
    logger.info('Socket.io Redis adapter attached; signaling can scale horizontally');
  } catch (error) {
    logger.warn(
      'Redis adapter unavailable, continuing single-instance:',
      error instanceof Error ? error.message : error
    );
  }
}
void attachRedisAdapter();

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders);
app.use(requestContext);
app.use(cors({
  origin: corsOrigin(allowedOrigins),
  credentials: true,
}));
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '256kb' }));
app.use(apiRateLimit());

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'meetsync-signaling',
    uptimeSeconds: Math.round(process.uptime()),
    redisAdapter: redisAdapterActive,
    rooms: roomManager.getRoomIds().length,
    timestamp: new Date().toISOString(),
  });
});


io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth.token;
    if (!token) {
      return next(new Error('Authentication required'));
    }

    const payload = verifyToken(token);
    socket.data.userId = payload.userId;
    socket.data.email = payload.email;
    next();
  } catch (error) {
    next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  logger.info(`Client connected: ${socket.id} (User: ${socket.data.userId})`);

  // Per-socket event budget: signaling is chatty (ICE) but bounded.
  // A client blowing through it is buggy or abusive; drop its events.
  const eventWindowMs = Number(process.env.SOCKET_EVENT_WINDOW_MS || 10_000);
  const eventMax = Number(process.env.SOCKET_EVENT_MAX || 300);
  let eventCount = 0;
  let windowStart = Date.now();
  socket.use((_packet, next) => {
    const now = Date.now();
    if (now - windowStart > eventWindowMs) {
      windowStart = now;
      eventCount = 0;
    }
    eventCount += 1;
    if (eventCount > eventMax) {
      logger.warn(`Socket ${socket.id} exceeded signaling event budget; dropping event`);
      return next(new Error('Signaling rate limit exceeded'));
    }
    next();
  });

  socket.on('join-room', async ({ roomId }: { roomId: string }) => {
    try {
      await roomManager.joinRoom(roomId, socket.id, socket.data.userId);
      socket.join(roomId);

      socket.data.roomId = roomId;
      // Janus is optional: peer-to-peer WebRTC signaling must keep working
      // when no SFU is deployed (the default local/docker setup).
      try {
        const session = await janusClient.createSession();
        const handle = await janusClient.attachPlugin(session, 'janus.plugin.videoroom');
        socket.data.janusSession = session;
        socket.data.janusHandle = handle;
      } catch (janusError) {
        logger.warn('Janus unavailable, continuing with peer-to-peer signaling:', janusError instanceof Error ? janusError.message : janusError);
      }

      socket.to(roomId).emit('user-joined', {
        userId: socket.data.userId,
        socketId: socket.id,
      });

      const participants = roomManager.getRoomParticipants(roomId);
      socket.emit('room-participants', participants);

      logger.info(`User ${socket.data.userId} joined room ${roomId}`);
    } catch (error) {
      logger.error('Error joining room:', error);
      socket.emit('error', { message: 'Failed to join room' });
    }
  });

  socket.on('offer', ({ roomId, offer, targetSocketId }: { roomId: string; offer: SessionDescriptionInit; targetSocketId?: string }) => {
    if (targetSocketId) {
      io.to(targetSocketId).emit('offer', {
        offer,
        fromSocketId: socket.id,
        fromUserId: socket.data.userId,
      });
    } else {
      socket.to(roomId).emit('offer', {
        offer,
        fromSocketId: socket.id,
        fromUserId: socket.data.userId,
      });
    }
  });

  socket.on('answer', ({ answer, targetSocketId }: { roomId: string; answer: SessionDescriptionInit; targetSocketId: string }) => {
    io.to(targetSocketId).emit('answer', {
      answer,
      fromSocketId: socket.id,
      fromUserId: socket.data.userId,
    });
  });

  socket.on('ice-candidate', ({ roomId, candidate, targetSocketId }: { roomId: string; candidate: IceCandidateInit; targetSocketId?: string }) => {
    if (targetSocketId) {
      io.to(targetSocketId).emit('ice-candidate', {
        candidate,
        fromSocketId: socket.id,
        fromUserId: socket.data.userId,
      });
    } else {
      socket.to(roomId).emit('ice-candidate', {
        candidate,
        fromSocketId: socket.id,
        fromUserId: socket.data.userId,
      });
    }
  });

  socket.on('start-screen-share', ({ roomId }: { roomId: string }) => {
    socket.to(roomId).emit('user-started-screen-share', {
      userId: socket.data.userId,
      socketId: socket.id,
    });
  });

  socket.on('stop-screen-share', ({ roomId }: { roomId: string }) => {
    socket.to(roomId).emit('user-stopped-screen-share', {
      userId: socket.data.userId,
      socketId: socket.id,
    });
  });

  socket.on('chat-message', ({ roomId, message }: { roomId: string; message: string }) => {
    io.to(roomId).emit('chat-message', {
      userId: socket.data.userId,
      email: socket.data.email,
      message,
      timestamp: new Date().toISOString(),
    });
  });

  socket.on('toggle-audio', ({ roomId, isMuted }: { roomId: string; isMuted: boolean }) => {
    socket.to(roomId).emit('user-audio-toggled', {
      userId: socket.data.userId,
      socketId: socket.id,
      isMuted,
    });
  });

  socket.on('toggle-video', ({ roomId, isVideoOff }: { roomId: string; isVideoOff: boolean }) => {
    socket.to(roomId).emit('user-video-toggled', {
      userId: socket.data.userId,
      socketId: socket.id,
      isVideoOff,
    });
  });

  socket.on('leave-room', async ({ roomId }: { roomId: string }) => {
    try {
      await roomManager.leaveRoom(roomId, socket.id);
      socket.leave(roomId);

      try {
        if (socket.data.janusHandle) await janusClient.detachPlugin(socket.data.janusHandle);
        if (socket.data.janusSession) await janusClient.destroySession(socket.data.janusSession);
      } catch (janusError) {
        logger.warn('Janus cleanup failed:', janusError instanceof Error ? janusError.message : janusError);
      }

      socket.to(roomId).emit('user-left', {
        userId: socket.data.userId,
        socketId: socket.id,
      });

      logger.info(`User ${socket.data.userId} left room ${roomId}`);
    } catch (error) {
      logger.error('Error leaving room:', error);
    }
  });

  socket.on('disconnect', async () => {
    try {
      const roomId = socket.data.roomId;
      if (roomId) {
        await roomManager.leaveRoom(roomId, socket.id);
        socket.to(roomId).emit('user-left', {
          userId: socket.data.userId,
          socketId: socket.id,
        });
      }

      try {
        if (socket.data.janusHandle) await janusClient.detachPlugin(socket.data.janusHandle);
        if (socket.data.janusSession) await janusClient.destroySession(socket.data.janusSession);
      } catch (janusError) {
        logger.warn('Janus cleanup failed:', janusError instanceof Error ? janusError.message : janusError);
      }

      logger.info(`Client disconnected: ${socket.id}`);
    } catch (error) {
      logger.error('Error on disconnect:', error);
    }
  });
});

httpServer.listen(PORT, () => {
  logger.info(`🚀 Signaling server ready on port ${PORT}`);
});

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down gracefully`);
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 15_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

