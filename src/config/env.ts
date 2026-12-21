import 'dotenv/config';
import { z } from 'zod';

const httpUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => /^https?:\/\//i.test(value),
    'Must be an http or https URL',
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_IDLE_TIMEOUT_MS: z.coerce.number().int().min(0).default(30000),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1).default(5000),
  REDIS_URL: z.string().url(),
  APP_NAME: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*$/, 'APP_NAME must be lowercase letters, numbers, "-" or "_"')
    .default('tntt'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGIN: z.string().trim().min(1).default('*'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long'),
  JWT_TTL_SECONDS: z.coerce.number().int().min(60).default(3600),
  OIDC_ISSUER_URL: httpUrlSchema,
  OIDC_CLIENT_ID: z.string().trim().min(1, 'OIDC_CLIENT_ID is required'),
  OIDC_JWKS_URI: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    httpUrlSchema.optional(),
  ),
  USER_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).default(300),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(100).default(10000),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'env'}: ${issue.message}`)
      .join('; ');
    const message = `Invalid environment configuration: ${issues}`;
    process.stderr.write(`${message}\n`);
    throw new Error(message);
  }
  return result.data;
}

export const env = parseEnv(process.env);
