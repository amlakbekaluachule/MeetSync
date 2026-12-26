import 'dotenv/config';
import { prisma } from './index';
import { hashPassword } from '../utils/auth';
import { logger } from '../utils/logger';

async function seed() {
  const email = process.env.SEED_USER_EMAIL || 'demo@meetsync.local';
  // Dev-only demo account; override via SEED_USER_PASSWORD outside local dev.
  const password = process.env.SEED_USER_PASSWORD || 'demo-password';

  const user = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      passwordHash: await hashPassword(password),
      firstName: 'Demo',
      lastName: 'User',
    },
  });

  const startTime = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const meeting = await prisma.meeting.upsert({
    where: { roomId: 'demo-room' },
    update: {},
    create: {
      title: 'Welcome to MeetSync',
      description: 'Seeded demo meeting',
      startTime,
      endTime: new Date(startTime.getTime() + 60 * 60 * 1000),
      roomId: 'demo-room',
      hostId: user.id,
      participants: {
        create: [{ userId: user.id, isHost: true, status: 'ACCEPTED' }],
      },
    },
  });

  logger.info(`Seeded demo user ${user.email} and meeting ${meeting.roomId}`);
}

seed()
  .catch((error) => {
    logger.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
