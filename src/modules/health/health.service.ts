import { checkRedisConnection } from '../../config/redis';
import { logger } from '../../utils/logger';
import { pingDatabase } from './health.repository';
import type { DependencyHealth, HealthCheckResult } from './health.types';

async function checkDependency(
  name: 'database' | 'redis',
  check: () => Promise<void>,
): Promise<DependencyHealth> {
  const startedAt = Date.now();
  try {
    await check();
    return { status: 'up', latencyMs: Date.now() - startedAt };
  } catch (error) {
    logger.warn({ err: error, dependency: name }, 'Health dependency check failed');
    return { status: 'down', latencyMs: null };
  }
}

export async function getHealth(): Promise<HealthCheckResult> {
  const [database, redis] = await Promise.all([
    checkDependency('database', pingDatabase),
    checkDependency('redis', checkRedisConnection),
  ]);

  const status = database.status === 'up' && redis.status === 'up' ? 'ok' : 'degraded';
  return {
    status,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    checks: { database, redis },
  };
}
