import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { prisma } from '../database';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import {
  InvalidMeetingTimeError,
  assertValidMeetingRange,
  parseMeetingRange,
} from '../utils/meetingTime';

const router = Router();

const meetingInclude = {
  host: {
    select: { id: true, email: true, firstName: true, lastName: true, avatar: true },
  },
  participants: {
    include: {
      user: {
        select: { id: true, email: true, firstName: true, lastName: true, avatar: true },
      },
    },
  },
} as const;

const createMeetingSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  participantIds: z.array(z.string()).max(100).optional(),
});

const updateMeetingSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    startTime: z.string().datetime().optional(),
    endTime: z.string().datetime().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'No fields to update' });

const rsvpSchema = z.object({
  status: z.enum(['ACCEPTED', 'DECLINED']),
});

function handleMeetingError(error: unknown, res: Response, fallback: string): void {
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: 'Validation error', details: error.errors }); return;
  }
  if (error instanceof InvalidMeetingTimeError) {
    res.status(400).json({ error: error.message }); return;
  }
  res.status(500).json({ error: fallback });
}

router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const data = createMeetingSchema.parse(req.body);
    // Reject end <= start (and >24h meetings) instead of storing a
    // meeting that can never be joined at its own time.
    parseMeetingRange(data.startTime, data.endTime);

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
    handleMeetingError(error, res, 'Failed to create meeting');
  }
});

/**
 * Reschedule / rename a meeting. Host only: a non-host (or a stranger)
 * gets the same 404 as a missing meeting, so existence is not leaked.
 * The *merged* range is validated — moving only the start past the
 * existing end is rejected just like creating an inverted meeting.
 */
router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    const data = updateMeetingSchema.parse(req.body);

    const existing = await prisma.meeting.findFirst({
      where: { id: req.params.id, hostId: req.user.id },
    });
    if (!existing) {
      res.status(404).json({ error: 'Meeting not found' }); return;
    }

    const start = data.startTime ? new Date(data.startTime) : new Date(existing.startTime);
    const end = data.endTime ? new Date(data.endTime) : new Date(existing.endTime);
    assertValidMeetingRange(start, end);

    const meeting = await prisma.meeting.update({
      where: { id: req.params.id },
      data: {
        ...(data.title !== undefined && { title: data.title }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.startTime !== undefined && { startTime: start }),
        ...(data.endTime !== undefined && { endTime: end }),
      },
      include: meetingInclude,
    });
    res.json(meeting);
  } catch (error) {
    handleMeetingError(error, res, 'Failed to update meeting');
  }
});

/**
 * Cancel a meeting (host only). Cancellation is a status transition,
 * not a hard delete: participants keep a record that the meeting was
 * cancelled instead of watching it silently vanish.
 */
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    const existing = await prisma.meeting.findFirst({
      where: { id: req.params.id, hostId: req.user.id },
    });
    if (!existing) {
      res.status(404).json({ error: 'Meeting not found' }); return;
    }
    const meeting = await prisma.meeting.update({
      where: { id: req.params.id },
      data: { status: 'CANCELLED' },
      include: meetingInclude,
    });
    res.json({ success: true, status: meeting.status, meeting });
  } catch (error) {
    handleMeetingError(error, res, 'Failed to cancel meeting');
  }
});

/** Accept or decline an invitation. Participants only — the host is
 *  already ACCEPTED by construction and cannot RSVP to themselves. */
router.post('/:id/rsvp', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    const data = rsvpSchema.parse(req.body);

    const meeting = await prisma.meeting.findFirst({
      where: {
        id: req.params.id,
        OR: [
          { hostId: req.user.id },
          { participants: { some: { userId: req.user.id } } },
        ],
      },
    });
    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found' }); return;
    }
    if (meeting.hostId === req.user.id) {
      res.status(400).json({ error: 'The host cannot RSVP to their own meeting' }); return;
    }

    const result = await prisma.participant.updateMany({
      where: { meetingId: req.params.id, userId: req.user.id },
      data: { status: data.status },
    });
    if (!result || result.count === 0) {
      res.status(404).json({ error: 'Invitation not found' }); return;
    }
    res.json({ success: true, status: data.status });
  } catch (error) {
    handleMeetingError(error, res, 'Failed to record RSVP');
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

