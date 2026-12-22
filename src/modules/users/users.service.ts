import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { getUniqueViolationConstraint, isUniqueViolation } from '../../config/database';
import { issueAccessToken } from '../auth/auth.tokens';
import { env } from '../../config/env';
import {
  buildCacheKey,
  deleteCacheByPattern,
  deleteCacheKeys,
  getCachedJson,
  setCachedJson,
} from '../../config/redis';
import { enqueueNotificationJob } from '../../jobs';
import type { AuthUser } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/appError';
import { logger } from '../../utils/logger';
import * as usersRepository from './users.repository';
import type {
  CreateUserInput,
  ListUsersQuery,
  LoginInput,
  LoginResult,
  NewUserRecord,
  PaginatedUsers,
  UpdateUserInput,
  User,
  UserNotification,
  UserPatch,
} from './users.types';

const SCRYPT_KEY_LENGTH = 64;
const PASSWORD_SALT_BYTES = 16;
const EMAIL_UNIQUE_CONSTRAINT = 'users_email_lower_unique_idx';

function mapUniqueViolation(error: unknown): AppError | null {
  if (!isUniqueViolation(error)) {
    return null;
  }
  if (getUniqueViolationConstraint(error) === EMAIL_UNIQUE_CONSTRAINT) {
    return AppError.conflict('EMAIL_TAKEN', 'Email is already registered');
  }
  return AppError.conflict('USERNAME_TAKEN', 'Username is already registered');
}

function deriveKey(password: string, salt: string, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, (error, derivedKey) => {
      if (error) {
        reject(error);
      } else {
        resolve(derivedKey);
      }
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(PASSWORD_SALT_BYTES).toString('hex');
  const derived = await deriveKey(password, salt, SCRYPT_KEY_LENGTH);
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [scheme, salt, hashHex] = storedHash.split(':');
  if (scheme !== 'scrypt' || !salt || !hashHex || !/^[0-9a-f]+$/i.test(hashHex)) {
    return false;
  }
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length === 0) {
    return false;
  }
  const derived = await deriveKey(password, salt, expected.length);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function userProfileCacheKey(id: number): string {
  return buildCacheKey('user', id, 'profile');
}

function userListCachePattern(): string {
  return buildCacheKey('user', 'list', '*');
}

function userListCacheKey(query: ListUsersQuery): string {
  const normalized = JSON.stringify({
    page: query.page,
    limit: query.limit,
    class: query.class ?? null,
    type: query.type ?? null,
  });
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  return buildCacheKey('user', 'list', digest);
}

async function readCache<T>(key: string): Promise<T | null> {
  try {
    return await getCachedJson<T>(key);
  } catch (error) {
    logger.warn({ err: error, key }, 'User cache read failed; falling back to PostgreSQL');
    return null;
  }
}

async function writeCache(key: string, value: unknown): Promise<void> {
  try {
    await setCachedJson(key, value, env.USER_CACHE_TTL_SECONDS);
  } catch (error) {
    logger.warn({ err: error, key }, 'User cache write failed');
  }
}

async function invalidateUserLists(): Promise<void> {
  try {
    await deleteCacheByPattern(userListCachePattern());
  } catch (error) {
    logger.warn({ err: error }, 'User list cache invalidation failed');
  }
}

async function invalidateUserCache(id: number): Promise<void> {
  try {
    await deleteCacheKeys(userProfileCacheKey(id));
    await deleteCacheByPattern(userListCachePattern());
  } catch (error) {
    logger.warn({ err: error, userId: id }, 'User cache invalidation failed');
  }
}

export async function getById(id: number): Promise<User> {
  const key = userProfileCacheKey(id);
  const cached = await readCache<User>(key);
  if (cached) {
    return cached;
  }

  const user = await usersRepository.findUserById(id);
  if (!user) {
    throw AppError.notFound('USER_NOT_FOUND', `User ${id} was not found`);
  }

  await writeCache(key, user);
  return user;
}

export async function list(query: ListUsersQuery): Promise<PaginatedUsers> {
  const key = userListCacheKey(query);
  const cached = await readCache<PaginatedUsers>(key);
  if (cached) {
    return cached;
  }

  const result = await usersRepository.listUsers(query);
  await writeCache(key, result);
  return result;
}

export async function register(input: CreateUserInput): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  const record: NewUserRecord = {
    username: input.username,
    passwordHash,
    email: input.email ?? null,
    holyname: input.holyname ?? null,
    fullname: input.fullname,
    phone_number: input.phone_number ?? null,
    birthday: input.birthday ?? null,
    holy_birthday: input.holy_birthday ?? null,
    type: 'Member',
    class: input.class ?? null,
  };

  let created: User;
  try {
    created = await usersRepository.createUser(record);
  } catch (error) {
    const conflict = mapUniqueViolation(error);
    if (conflict) {
      throw conflict;
    }
    throw error;
  }

  await invalidateUserLists();

  void enqueueNotificationJob(
    {
      userId: created.id,
      notification: {
        data: { type: 'welcome', message: 'Welcome to TNTT' },
        timestamp: new Date().toISOString(),
      },
    },
    `welcome-notification:${created.id}`,
  ).catch((error: unknown) => {
    logger.warn({ err: error, userId: created.id }, 'Failed to enqueue welcome notification');
  });

  return created;
}

export async function login(input: LoginInput): Promise<LoginResult> {
  const credentials = await usersRepository.findUserCredentialsByUsername(input.username);
  if (!credentials || !(await verifyPassword(input.password, credentials.passwordHash))) {
    throw AppError.unauthorized('INVALID_CREDENTIALS', 'Invalid username or password');
  }

  const { passwordHash: _passwordHash, ...user } = credentials;
  const token = issueAccessToken(user);

  return { token, expiresIn: env.JWT_TTL_SECONDS, user };
}

export async function update(
  id: number,
  input: UpdateUserInput,
  actor?: AuthUser,
): Promise<User> {
  if (!actor) {
    throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication is required');
  }
  const isAdmin = actor.type === 'Admin' || actor.type === 'root';
  if (!isAdmin && actor.id !== id) {
    throw AppError.forbidden('FORBIDDEN', 'You can only update your own profile');
  }
  if (!isAdmin && input.type !== undefined) {
    throw AppError.forbidden('FORBIDDEN', 'Only administrators can change a user role');
  }
  if (!isAdmin && input.sso_link_verified !== undefined) {
    throw AppError.forbidden(
      'FORBIDDEN',
      'Only administrators can change SSO link verification',
    );
  }

  const patch: UserPatch = {};
  if (input.username !== undefined) patch.username = input.username;
  if (input.password !== undefined) patch.passwordHash = await hashPassword(input.password);
  if (input.email !== undefined) {
    patch.email = input.email;
    const existing = await usersRepository.findUserById(id);
    const normalizeEmail = (value: string | null | undefined): string | null =>
      value === null || value === undefined ? null : value.trim().toLowerCase();
    const emailChanged = normalizeEmail(existing?.email) !== normalizeEmail(input.email);
    if (emailChanged && !(isAdmin && input.sso_link_verified === true)) {
      // Changing the email invalidates prior SSO-link verification so a
      // self-service email change cannot hijack a future SSO identity. An
      // Admin/root may re-verify explicitly in the same request.
      patch.ssoLinkVerified = false;
    }
  }
  if (input.holyname !== undefined) patch.holyname = input.holyname;
  if (input.fullname !== undefined) patch.fullname = input.fullname;
  if (input.phone_number !== undefined) patch.phone_number = input.phone_number;
  if (input.birthday !== undefined) patch.birthday = input.birthday;
  if (input.holy_birthday !== undefined) patch.holy_birthday = input.holy_birthday;
  if (input.type !== undefined) patch.type = input.type;
  if (input.class !== undefined) patch.class = input.class;
  if (input.sso_link_verified !== undefined) patch.ssoLinkVerified = input.sso_link_verified;

  let updated: User | null;
  try {
    updated = await usersRepository.updateUser(id, patch);
  } catch (error) {
    const conflict = mapUniqueViolation(error);
    if (conflict) {
      throw conflict;
    }
    throw error;
  }

  if (!updated) {
    throw AppError.notFound('USER_NOT_FOUND', `User ${id} was not found`);
  }

  await invalidateUserCache(id);
  return updated;
}

export async function remove(id: number): Promise<void> {
  const deleted = await usersRepository.deleteUser(id);
  if (!deleted) {
    throw AppError.notFound('USER_NOT_FOUND', `User ${id} was not found`);
  }
  await invalidateUserCache(id);
}

export async function appendNotification(
  id: number,
  notification: UserNotification,
): Promise<User> {
  const updated = await usersRepository.appendUserNotification(id, notification);
  if (!updated) {
    throw AppError.notFound('USER_NOT_FOUND', `User ${id} was not found`);
  }
  await invalidateUserCache(id);
  return updated;
}
