import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { buildCacheKey, redis } from '../config/redis';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';

export interface RateLimiterOptions {
  windowSeconds?: number;
  max?: number;
  scope?: string;
  keyGenerator?: (req: Request) => string;
}

// Atomic fixed-window counter. EXPIRE is always set with the first increment,
// so every key written to Redis has a TTL.
const FIXED_WINDOW_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

function defaultKeyGenerator(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function rateLimiter(options: RateLimiterOptions = {}) {
  const windowSeconds = options.windowSeconds ?? env.RATE_LIMIT_WINDOW_SECONDS;
  const max = options.max ?? env.RATE_LIMIT_MAX;
  const scope = options.scope ?? 'global';
  const keyGenerator = options.keyGenerator ?? defaultKeyGenerator;

  if (!Number.isInteger(windowSeconds) || windowSeconds <= 0) {
    throw new Error('Rate limiter windowSeconds must be a positive integer');
  }
  if (!Number.isInteger(max) || max <= 0) {
    throw new Error('Rate limiter max must be a positive integer');
  }

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const identifier = keyGenerator(req).replace(/[^a-zA-Z0-9._-]/g, '_') || 'unknown';
    const key = buildCacheKey(`ratelimit-${scope}`, identifier, 'requests');

    let count: number;
    let ttl: number;
    try {
      const result = (await redis.eval(FIXED_WINDOW_SCRIPT, 1, key, String(windowSeconds))) as [
        number | string,
        number | string,
      ];
      count = Number(result[0]);
      ttl = Number(result[1]);
    } catch (error) {
      // Fail open for availability; the error is logged and the route still
      // has authentication and validation in front of it.
      logger.error({ err: error, key }, 'Rate limiter unavailable; allowing request through');
      next();
      return;
    }

    const remaining = Math.max(0, max - count);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(Math.max(0, ttl)));

    if (count > max) {
      res.setHeader('Retry-After', String(Math.max(1, ttl)));
      next(AppError.tooManyRequests('RATE_LIMITED', 'Too many requests, please try again later'));
      return;
    }

    next();
  };
}
