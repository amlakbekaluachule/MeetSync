import Redis from 'ioredis';
import { logger } from './logger';

let redis: Redis | null = null;

/**
 * Redis is a cache, not a hard dependency: if it is unreachable the API
 * still starts (and logs a warning) instead of crash-looping. Callers of
 * getRedis() must handle the null case.
 */
export async function connectRedis(): Promise<void> {
  const client = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 1000)),
  });

  client.on('error', (error) => {
    logger.warn('Redis error:', error.message);
  });

  try {
    await client.connect();
    await client.ping();
    redis = client;
    logger.info('Redis connected');
  } catch (error) {
    logger.warn(
      'Redis unavailable, continuing without cache:',
      error instanceof Error ? error.message : error
    );
    client.disconnect();
    redis = null;
  }
}

export function getRedis(): Redis | null {
  return redis;
}

export async function disconnectRedis(): Promise<void> {
  if (redis) {
    await redis.quit().catch(() => undefined);
    redis = null;
  }
}
