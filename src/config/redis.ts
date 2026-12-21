import IORedis, { type Redis } from 'ioredis';
import { env } from './env';
import { logger } from '../utils/logger';

function createRedisClient(): Redis {
  const client = new IORedis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(200 * 2 ** times, 5000),
  });

  client.on('error', (error: Error) => {
    logger.error({ err: error }, 'Redis client error');
  });
  client.on('reconnecting', (delay: number) => {
    logger.warn({ delayMs: delay }, 'Redis client reconnecting');
  });
  client.on('connect', () => {
    logger.info('Redis client connected');
  });
  client.on('close', () => {
    logger.warn('Redis connection closed');
  });

  return client;
}

export const redis = createRedisClient();

/**
 * Enforces the `<app>:<domain>:<id>:<sub-resource>` key convention.
 * Example: tntt:user:1042:profile
 */
export function buildCacheKey(domain: string, id: string | number, subResource: string): string {
  return `${env.APP_NAME}:${domain}:${id}:${subResource}`;
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  const raw = await redis.get(key);
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    logger.warn({ err: error, key }, 'Discarding malformed cache entry');
    await redis.del(key);
    return null;
  }
}

export async function setCachedJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error(`Cache TTL must be a positive integer; received ${ttlSeconds}`);
  }
  await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
}

export async function deleteCacheKeys(...keys: string[]): Promise<void> {
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}

export async function deleteCacheByPattern(pattern: string): Promise<number> {
  let cursor = '0';
  let deleted = 0;
  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    cursor = nextCursor;
    if (keys.length > 0) {
      deleted += await redis.unlink(...keys);
    }
  } while (cursor !== '0');
  return deleted;
}

export async function checkRedisConnection(): Promise<void> {
  if (redis.status === 'wait') {
    await redis.connect();
  }
  await redis.ping();
}

export async function closeRedis(): Promise<void> {
  if (redis.status === 'wait' || redis.status === 'end') {
    return;
  }
  try {
    await redis.quit();
  } catch (error) {
    logger.warn({ err: error }, 'Redis quit failed; disconnecting');
    redis.disconnect();
  }
}
