import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { prisma } from '../database';
import { z } from 'zod';

const router = Router();

const connectCalendarSchema = z.object({
  provider: z.enum(['GOOGLE', 'OUTLOOK', 'APPLE']),
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  tokenExpiry: z.string().datetime().optional(),
  calendarId: z.string().optional(),
});

router.post('/connect', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const data = connectCalendarSchema.parse(req.body);

    const connection = await prisma.calendarConnection.upsert({
      where: {
        userId_provider: {
          userId: req.user.id,
          provider: data.provider,
        },
      },
      update: {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        tokenExpiry: data.tokenExpiry ? new Date(data.tokenExpiry) : null,
        calendarId: data.calendarId,
        isActive: true,
      },
      create: {
        userId: req.user.id,
        provider: data.provider,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        tokenExpiry: data.tokenExpiry ? new Date(data.tokenExpiry) : null,
        calendarId: data.calendarId,
      },
    });

    res.json(connection);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation error', details: error.errors }); return;
    }
    res.status(500).json({ error: 'Failed to connect calendar' });
  }
});

router.get('/connections', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    const connections = await prisma.calendarConnection.findMany({
      where: {
        userId: req.user.id,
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

    res.json(connections);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch calendar connections' });
  }
});

router.delete('/connections/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }

    await prisma.calendarConnection.updateMany({
      where: {
        id: req.params.id,
        userId: req.user.id,
      },
      data: {
        isActive: false,
      },
    });

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to disconnect calendar' });
  }
});

export { router as calendarRoutes };

