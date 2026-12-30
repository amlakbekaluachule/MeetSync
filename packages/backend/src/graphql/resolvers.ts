import { verifyToken } from '../utils/auth';
import { assertValidMeetingRange } from '../utils/meetingTime';
import { prisma } from '../database';
import { nanoid } from 'nanoid';
import { GraphQLScalarType, Kind } from 'graphql';

interface Context {
  token?: string;
  req?: any;
}

const getUserId = (context: Context): string | null => {
  if (!context.token) return null;
  try {
    const payload = verifyToken(context.token);
    return payload.userId;
  } catch {
    return null;
  }
};

const DateTimeScalar = new GraphQLScalarType({
  name: 'DateTime',
  description: 'ISO-8601 date-time string',
  serialize: (value) => (value instanceof Date ? value.toISOString() : new Date(value as string).toISOString()),
  parseValue: (value) => new Date(value as string),
  parseLiteral: (ast) => (ast.kind === Kind.STRING ? new Date(ast.value) : null),
});

export const resolvers = {
  DateTime: DateTimeScalar,
  Query: {
    me: async (_: any, __: any, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          avatar: true,
          timezone: true,
          createdAt: true,
        },
      });

      return user;
    },

    meetings: async (_: any, __: any, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      return prisma.meeting.findMany({
        where: {
          OR: [
            { hostId: userId },
            { participants: { some: { userId } } },
          ],
        },
        include: {
          host: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
        orderBy: {
          startTime: 'desc',
        },
      });
    },

    meeting: async (_: any, { id }: { id: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const meeting = await prisma.meeting.findFirst({
        where: {
          id,
          OR: [
            { hostId: userId },
            { participants: { some: { userId } } },
          ],
        },
        include: {
          host: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
      });

      if (!meeting) throw new Error('Meeting not found');
      return meeting;
    },

    meetingByRoomId: async (_: any, { roomId }: { roomId: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const meeting = await prisma.meeting.findUnique({
        where: { roomId },
        include: {
          host: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
      });

      if (!meeting) throw new Error('Meeting not found');

      const isParticipant = meeting.participants.some((p: { userId: string }) => p.userId === userId);
      if (!isParticipant && meeting.hostId !== userId) {
        throw new Error('Access denied');
      }

      return meeting;
    },

    searchUsers: async (_: any, { query }: { query: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      if (query.length < 2) {
        return [];
      }

      return prisma.user.findMany({
        where: {
          OR: [
            { email: { contains: query, mode: 'insensitive' } },
            { firstName: { contains: query, mode: 'insensitive' } },
            { lastName: { contains: query, mode: 'insensitive' } },
          ],
          NOT: { id: userId },
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          avatar: true,
        },
        take: 20,
      });
    },

    calendarConnections: async (_: any, __: any, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      return prisma.calendarConnection.findMany({
        where: {
          userId,
          isActive: true,
        },
        select: {
          id: true,
          provider: true,
          calendarId: true,
          isActive: true,
          createdAt: true,
        },
      });
    },
  },

  Mutation: {
    createMeeting: async (
      _: any,
      {
        title,
        description,
        startTime,
        endTime,
        participantIds,
      }: {
        title: string;
        description?: string;
        startTime: Date;
        endTime: Date;
        participantIds?: string[];
      },
      context: Context
    ) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      assertValidMeetingRange(new Date(startTime), new Date(endTime));

      const roomId = nanoid(12);

      return prisma.meeting.create({
        data: {
          title,
          description,
          startTime: new Date(startTime),
          endTime: new Date(endTime),
          roomId,
          hostId: userId,
          participants: {
            create: [
              {
                userId,
                isHost: true,
                status: 'ACCEPTED',
              },
              ...[...new Set(participantIds || [])].filter((id) => id !== userId).map((id) => ({
                userId: id,
                isHost: false,
                status: 'INVITED',
              })),
            ],
          },
        },
        include: {
          host: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
      });
    },

    updateMeeting: async (
      _: any,
      {
        id,
        title,
        description,
        startTime,
        endTime,
      }: {
        id: string;
        title?: string;
        description?: string;
        startTime?: Date;
        endTime?: Date;
      },
      context: Context
    ) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const meeting = await prisma.meeting.findFirst({
        where: {
          id,
          hostId: userId,
        },
      });

      if (!meeting) throw new Error('Meeting not found or access denied');

      // Validate the merged range: moving only the start past the
      // existing end must fail just like an inverted create.
      assertValidMeetingRange(
        startTime ? new Date(startTime) : new Date(meeting.startTime),
        endTime ? new Date(endTime) : new Date(meeting.endTime)
      );

      return prisma.meeting.update({
        where: { id },
        data: {
          ...(title && { title }),
          ...(description !== undefined && { description }),
          ...(startTime && { startTime: new Date(startTime) }),
          ...(endTime && { endTime: new Date(endTime) }),
        },
        include: {
          host: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
      });
    },

    deleteMeeting: async (_: any, { id }: { id: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const meeting = await prisma.meeting.findFirst({
        where: {
          id,
          hostId: userId,
        },
      });

      if (!meeting) throw new Error('Meeting not found or access denied');

      await prisma.meeting.delete({
        where: { id },
      });

      return true;
    },

    joinMeeting: async (_: any, { roomId }: { roomId: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      const meeting = await prisma.meeting.findUnique({
        where: { roomId },
      });

      if (!meeting) throw new Error('Meeting not found');

      const participant = await prisma.participant.upsert({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId,
          },
        },
        update: {
          status: 'JOINED',
          joinedAt: new Date(),
        },
        create: {
          meetingId: meeting.id,
          userId,
          status: 'JOINED',
          joinedAt: new Date(),
        },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatar: true,
            },
          },
        },
      });

      return participant;
    },

    leaveMeeting: async (_: any, { meetingId }: { meetingId: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      await prisma.participant.updateMany({
        where: {
          meetingId,
          userId,
        },
        data: {
          status: 'LEFT',
          leftAt: new Date(),
        },
      });

      return true;
    },

    connectCalendar: async (
      _: any,
      {
        provider,
        accessToken,
        refreshToken,
        tokenExpiry,
        calendarId,
      }: {
        provider: 'GOOGLE' | 'OUTLOOK' | 'APPLE';
        accessToken: string;
        refreshToken?: string;
        tokenExpiry?: Date;
        calendarId?: string;
      },
      context: Context
    ) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      return prisma.calendarConnection.upsert({
        where: {
          userId_provider: {
            userId,
            provider,
          },
        },
        update: {
          accessToken,
          refreshToken,
          tokenExpiry: tokenExpiry ? new Date(tokenExpiry) : null,
          calendarId,
          isActive: true,
        },
        create: {
          userId,
          provider,
          accessToken,
          refreshToken,
          tokenExpiry: tokenExpiry ? new Date(tokenExpiry) : null,
          calendarId,
        },
      });
    },

    disconnectCalendar: async (_: any, { id }: { id: string }, context: Context) => {
      const userId = getUserId(context);
      if (!userId) throw new Error('Unauthorized');

      await prisma.calendarConnection.updateMany({
        where: {
          id,
          userId,
        },
        data: {
          isActive: false,
        },
      });

      return true;
    },
  },

  Meeting: {
    host: async (parent: any) =>
      parent.host ?? prisma.user.findUnique({ where: { id: parent.hostId } }),
    participants: async (parent: any) => parent.participants ?? [],
  },

  Participant: {
    user: async (parent: any) =>
      parent.user ?? prisma.user.findUnique({ where: { id: parent.userId } }),
    meeting: async (parent: any) =>
      parent.meeting ?? prisma.meeting.findUnique({ where: { id: parent.meetingId } }),
  },
};

