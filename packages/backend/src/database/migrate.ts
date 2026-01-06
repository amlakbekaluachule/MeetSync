import { PrismaClient } from '@prisma/client';
import { execSync } from 'child_process';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

async function migrate() {
  try {
    logger.info('Running database migrations...');
    execSync('npx prisma migrate deploy', { stdio: 'inherit' });
    logger.info('Database migrations completed');
  } catch (error) {
    logger.error('Migration failed:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

migrate();

