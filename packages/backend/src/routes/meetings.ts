import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { prisma } from '../database';
import { z } from 'zod';
import { nanoid } from 'nanoid';

const router = Router();

const createMeetingSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  participantIds: z.array(z.string()).optional(),
});

router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const data = createMeetingSchema.parse(req.body);

    const roomId = nanoid(12);

    const meeting = await prisma.meeting.create({
      data: {
        title: data.title,
        description: data.description,
        startTime: new Date(data.startTime),
        endTime: new Date(data.endTime),
        roomId,
        hostId: req.user.id,
        participants: {
          create: [
            {
              userId: req.user.id,
              isHost: true,
              status: 'ACCEPTED',
            },
            ...[...new Set(data.participantIds || [])].filter((userId) => userId !== req.user!.id).map((userId) => ({
              userId,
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

    res.status(201).json(meeting);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation error', details: error.errors }); return;
    }
    res.status(500).json({ error: 'Failed to create meeting' });
  }
});

router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const meetings = await prisma.meeting.findMany({
      where: {
        OR: [
          { hostId: req.user.id },
          { participants: { some: { userId: req.user.id } } },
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

    res.json(meetings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch meetings' });
  }
});

router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const meeting = await prisma.meeting.findFirst({
      where: {
        id: req.params.id,
        OR: [
          { hostId: req.user.id },
          { participants: { some: { userId: req.user.id } } },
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

    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found' }); return;
    }

    res.json(meeting);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch meeting' });
  }
});

router.get('/room/:roomId', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const meeting = await prisma.meeting.findUnique({
      where: {
        roomId: req.params.roomId,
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

    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found' }); return;
    }

    const isParticipant = meeting.participants.some(
      (p: { userId: string }) => p.userId === req.user!.id
    );

    if (!isParticipant && meeting.hostId !== req.user!.id) {
      res.status(403).json({ error: 'Access denied' }); return;
    }

    res.json(meeting);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch meeting' });
  }
});

export { router as meetingRoutes };

