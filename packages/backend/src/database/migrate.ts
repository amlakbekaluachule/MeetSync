import 'dotenv/config';
import { execSync } from 'child_process';
import path from 'path';
import { logger } from '../utils/logger';

async function migrate() {
  try {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set to run migrations (in-memory store needs none)');
    }
    logger.info('Running database migrations...');
    execSync('npx prisma migrate deploy', {
      stdio: 'inherit',
      cwd: path.join(__dirname, '..', '..'),
    });
    logger.info('Database migrations completed');
  } catch (error) {
    logger.error('Migration failed:', error);
    process.exit(1);
  }
}

migrate();

