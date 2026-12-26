import { logger } from '../utils/logger';
import { MemoryStore } from './memoryStore';

/**
 * Store selection:
 * - DATABASE_URL set (and MEETSYNC_STORE != memory): real Prisma/PostgreSQL.
 * - Otherwise: in-memory store, so the full stack runs and is testable
 *   locally with no external services. Production must set DATABASE_URL;
 *   the in-memory fallback refuses to run when NODE_ENV=production unless
 *   MEETSYNC_STORE=memory is set explicitly.
 */
function createStore(): any {
  const forceMemory = process.env.MEETSYNC_STORE === 'memory';
  if (!forceMemory && process.env.DATABASE_URL) {
    try {
      // Required lazily so a missing/un-generated Prisma client can never
      // crash local development; production still fails loudly below.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { PrismaClient } = require('@prisma/client');
      // Explicit pool sizing for horizontal scaling: every replica gets
      // DATABASE_POOL_SIZE connections (default 10). Keep
      // replicas * pool size under the Postgres max_connections budget,
      // or front Postgres with PgBouncer (see docs/SCALING.md). Explicit
      // connection_limit/pool_timeout in DATABASE_URL always win.
      const url = new URL(process.env.DATABASE_URL as string);
      if (!url.searchParams.has('connection_limit')) {
        url.searchParams.set('connection_limit', process.env.DATABASE_POOL_SIZE || '10');
      }
      if (!url.searchParams.has('pool_timeout')) {
        url.searchParams.set('pool_timeout', process.env.DATABASE_POOL_TIMEOUT || '20');
      }
      return new PrismaClient({
        datasources: { db: { url: url.toString() } },
        log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
      });
    } catch (error) {
      if (process.env.NODE_ENV === 'production') throw error;
      logger.warn(
        'Prisma client unavailable (run `npx prisma generate`), falling back to in-memory store:',
        error instanceof Error ? error.message : error
      );
    }
  } else if (process.env.NODE_ENV === 'production' && !forceMemory) {
    throw new Error('DATABASE_URL must be set in production');
  } else {
    logger.warn('DATABASE_URL not set; using in-memory store (data will not persist)');
  }
  return new MemoryStore();
}

const prisma: any = createStore();

export async function connectDatabase() {
  try {
    await prisma.$connect();
    logger.info('Database connection established');
  } catch (error) {
    logger.error('Database connection failed:', error);
    throw error;
  }
}

export async function disconnectDatabase() {
  await prisma.$disconnect();
}

export { prisma };
