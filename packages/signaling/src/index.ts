import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { config } from 'dotenv';
import { verifyToken } from './utils/auth';
import { logger } from './utils/logger';
import { RoomManager } from './services/RoomManager';
import { JanusClient } from './services/JanusClient';

config();

const PORT = process.env.PORT || 3001;
const app = express();
const httpServer = createServer(app);

const io = new Server(httpServer, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
});

app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
}));
app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

const roomManager = new RoomManager();
const janusClient = new JanusClient(process.env.JANUS_URL || 'http://localhost:8088/janus');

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

  socket.on('join-room', async ({ roomId }: { roomId: string }) => {
    try {
      await roomManager.joinRoom(roomId, socket.id, socket.data.userId);
      socket.join(roomId);

      const session = await janusClient.createSession();
      const handle = await janusClient.attachPlugin(session, 'janus.plugin.videoroom');

      socket.data.roomId = roomId;
      socket.data.janusSession = session;
      socket.data.janusHandle = handle;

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

  socket.on('offer', ({ roomId, offer, targetSocketId }: { roomId: string; offer: RTCSessionDescriptionInit; targetSocketId?: string }) => {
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

  socket.on('answer', ({ roomId, answer, targetSocketId }: { roomId: string; answer: RTCSessionDescriptionInit; targetSocketId: string }) => {
    io.to(targetSocketId).emit('answer', {
      answer,
      fromSocketId: socket.id,
      fromUserId: socket.data.userId,
    });
  });

  socket.on('ice-candidate', ({ roomId, candidate, targetSocketId }: { roomId: string; candidate: RTCIceCandidateInit; targetSocketId?: string }) => {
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

      if (socket.data.janusHandle) {
        await janusClient.detachPlugin(socket.data.janusHandle);
      }
      if (socket.data.janusSession) {
        await janusClient.destroySession(socket.data.janusSession);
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

      if (socket.data.janusHandle) {
        await janusClient.detachPlugin(socket.data.janusHandle);
      }
      if (socket.data.janusSession) {
        await janusClient.destroySession(socket.data.janusSession);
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

