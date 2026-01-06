import { logger } from '../utils/logger';

interface RoomParticipant {
  socketId: string;
  userId: string;
  joinedAt: Date;
}

export class RoomManager {
  private rooms: Map<string, Map<string, RoomParticipant>> = new Map();

  async joinRoom(roomId: string, socketId: string, userId: string): Promise<void> {
    if (!this.rooms.has(roomId)) {
      this.rooms.set(roomId, new Map());
    }

    const room = this.rooms.get(roomId)!;
    room.set(socketId, {
      socketId,
      userId,
      joinedAt: new Date(),
    });

    logger.debug(`User ${userId} joined room ${roomId} (Socket: ${socketId})`);
  }

  async leaveRoom(roomId: string, socketId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const participant = room.get(socketId);
    if (participant) {
      room.delete(socketId);
      logger.debug(`User ${participant.userId} left room ${roomId} (Socket: ${socketId})`);
    }

    if (room.size === 0) {
      this.rooms.delete(roomId);
      logger.debug(`Room ${roomId} is now empty and removed`);
    }
  }

  getRoomParticipants(roomId: string): RoomParticipant[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];

    return Array.from(room.values());
  }

  getParticipantCount(roomId: string): number {
    const room = this.rooms.get(roomId);
    return room ? room.size : 0;
  }

  getRoomIds(): string[] {
    return Array.from(this.rooms.keys());
  }
}

