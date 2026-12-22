import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/config/redis')>();
  return {
    ...actual,
    getCachedJson: vi.fn(),
    setCachedJson: vi.fn(),
    deleteCacheKeys: vi.fn(),
    deleteCacheByPattern: vi.fn(),
  };
});

vi.mock('../../src/modules/users/users.repository', () => ({
  createUser: vi.fn(),
  findUserById: vi.fn(),
  findUserCredentialsByUsername: vi.fn(),
  findUserBySsoSubject: vi.fn(),
  findSsoLinkableUserByEmail: vi.fn(),
  bindSsoSubject: vi.fn(),
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  appendUserNotification: vi.fn(),
}));

vi.mock('../../src/jobs', () => ({
  enqueueNotificationJob: vi.fn(),
}));

import { env } from '../../src/config/env';
import {
  deleteCacheByPattern,
  deleteCacheKeys,
  getCachedJson,
  setCachedJson,
} from '../../src/config/redis';
import { enqueueNotificationJob } from '../../src/jobs';
import { AppError } from '../../src/utils/appError';
import * as usersRepository from '../../src/modules/users/users.repository';
import * as usersService from '../../src/modules/users/users.service';
import type { User, UserWithPassword } from '../../src/modules/users/users.types';

const baseUser: User = {
  id: 42,
  username: 'alice',
  email: 'alice@example.com',
  holyname: 'Maria',
  fullname: 'Alice Nguyen',
  phone_number: '0900000000',
  birthday: '1996-03-27',
  holy_birthday: '1996-06-29',
  type: 'Member',
  class: 'BD1A',
  avatar: '',
  avatarMimeType: '',
  avatarLocation: '',
  notifications: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const memberActor = { id: 42, username: 'alice', type: 'Member' };
const adminActor = { id: 1, username: 'root', type: 'root' };

function resetMocks(): void {
  vi.mocked(getCachedJson).mockReset().mockResolvedValue(null);
  vi.mocked(setCachedJson).mockReset().mockResolvedValue(undefined);
  vi.mocked(deleteCacheKeys).mockReset().mockResolvedValue(undefined);
  vi.mocked(deleteCacheByPattern).mockReset().mockResolvedValue(0);
  vi.mocked(enqueueNotificationJob).mockReset().mockResolvedValue(undefined);

  vi.mocked(usersRepository.createUser).mockReset();
  vi.mocked(usersRepository.findUserById).mockReset();
  vi.mocked(usersRepository.findUserCredentialsByUsername).mockReset();
  vi.mocked(usersRepository.listUsers).mockReset();
  vi.mocked(usersRepository.updateUser).mockReset();
  vi.mocked(usersRepository.deleteUser).mockReset();
  vi.mocked(usersRepository.appendUserNotification).mockReset();
}

beforeEach(resetMocks);

describe('usersService.getById', () => {
  it('returns a cached profile without querying PostgreSQL', async () => {
    vi.mocked(getCachedJson).mockResolvedValue(baseUser);

    const result = await usersService.getById(42);

    expect(result).toEqual(baseUser);
    expect(getCachedJson).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(usersRepository.findUserById).not.toHaveBeenCalled();
    expect(setCachedJson).not.toHaveBeenCalled();
  });

  it('loads from PostgreSQL on a cache miss and stores the result with a TTL', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    const result = await usersService.getById(42);

    expect(result).toEqual(baseUser);
    expect(usersRepository.findUserById).toHaveBeenCalledWith(42);
    expect(setCachedJson).toHaveBeenCalledWith(
      'tntt:user:42:profile',
      baseUser,
      env.USER_CACHE_TTL_SECONDS,
    );
  });

  it('throws USER_NOT_FOUND and does not cache missing users', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(null);

    await expect(usersService.getById(999)).rejects.toMatchObject({
      statusCode: 404,
      code: 'USER_NOT_FOUND',
    });
    expect(setCachedJson).not.toHaveBeenCalled();
  });

  it('falls back to PostgreSQL when Redis reads and writes fail', async () => {
    vi.mocked(getCachedJson).mockRejectedValue(new Error('redis unavailable'));
    vi.mocked(setCachedJson).mockRejectedValue(new Error('redis unavailable'));
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    await expect(usersService.getById(42)).resolves.toEqual(baseUser);
  });
});

describe('usersService.list', () => {
  const query = { page: 2, limit: 10, class: 'BD1A' };
  const page = {
    items: [baseUser],
    meta: { page: 2, limit: 10, total: 11, totalPages: 2 },
  };

  it('returns a cached page when present', async () => {
    vi.mocked(getCachedJson).mockResolvedValue(page);

    await expect(usersService.list(query)).resolves.toEqual(page);
    expect(usersRepository.listUsers).not.toHaveBeenCalled();
  });

  it('caches a PostgreSQL page under a namespaced, deterministic key', async () => {
    vi.mocked(usersRepository.listUsers).mockResolvedValue(page);

    await expect(usersService.list(query)).resolves.toEqual(page);

    expect(usersRepository.listUsers).toHaveBeenCalledWith(query);
    expect(setCachedJson).toHaveBeenCalledTimes(1);
    const [key, value, ttl] = vi.mocked(setCachedJson).mock.calls[0]!;
    expect(key).toMatch(/^tntt:user:list:[0-9a-f]{16}$/);
    expect(value).toEqual(page);
    expect(ttl).toBe(env.USER_CACHE_TTL_SECONDS);
  });
});

describe('usersService.register', () => {
  it('hashes the password, forces Member role, invalidates list caches and enqueues a welcome job', async () => {
    let capturedRecord: Parameters<typeof usersRepository.createUser>[0] | undefined;
    vi.mocked(usersRepository.createUser).mockImplementation(async (record) => {
      capturedRecord = record;
      return baseUser;
    });

    const result = await usersService.register({
      username: 'alice',
      password: 'password123',
      fullname: 'Alice Nguyen',
      email: 'alice@example.com',
    });

    expect(result).toEqual(baseUser);
    expect(capturedRecord).toBeDefined();
    expect(capturedRecord!.passwordHash).toMatch(/^scrypt:/);
    expect(capturedRecord!.passwordHash).not.toContain('password123');
    expect(capturedRecord!.type).toBe('Member');
    expect(capturedRecord!.birthday).toBeNull();
    expect(capturedRecord).not.toHaveProperty('ssoLinkVerified');
    expect(deleteCacheByPattern).toHaveBeenCalledWith('tntt:user:list:*');
    expect(enqueueNotificationJob).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        notification: expect.objectContaining({ data: expect.anything() }),
      }),
      'welcome-notification:42',
    );
  });

  it('maps a PostgreSQL username unique violation to USERNAME_TAKEN', async () => {
    const duplicateError = Object.assign(new Error('duplicate key value'), {
      code: '23505',
      constraint: 'users_username_key',
    });
    vi.mocked(usersRepository.createUser).mockRejectedValue(duplicateError);

    await expect(
      usersService.register({
        username: 'alice',
        password: 'password123',
        fullname: 'Alice Nguyen',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'USERNAME_TAKEN' });
    expect(enqueueNotificationJob).not.toHaveBeenCalled();
  });

  it('maps a PostgreSQL email unique violation to EMAIL_TAKEN', async () => {
    vi.mocked(usersRepository.createUser).mockRejectedValue(
      Object.assign(new Error('duplicate key value'), {
        code: '23505',
        constraint: 'users_email_lower_unique_idx',
      }),
    );

    await expect(
      usersService.register({
        username: 'alice',
        password: 'password123',
        fullname: 'Alice Nguyen',
        email: 'alice@example.com',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'EMAIL_TAKEN',
      message: 'Email is already registered',
    });
    expect(enqueueNotificationJob).not.toHaveBeenCalled();
  });

  it('still returns the created user when enqueueing the welcome job fails', async () => {
    vi.mocked(usersRepository.createUser).mockResolvedValue(baseUser);
    vi.mocked(enqueueNotificationJob).mockRejectedValue(new Error('redis unavailable'));

    await expect(
      usersService.register({
        username: 'alice',
        password: 'password123',
        fullname: 'Alice Nguyen',
      }),
    ).resolves.toEqual(baseUser);
  });
});

describe('usersService.login', () => {
  async function registerAndCapturePasswordHash(): Promise<string> {
    let passwordHash = '';
    vi.mocked(usersRepository.createUser).mockImplementation(async (record) => {
      passwordHash = record.passwordHash;
      return baseUser;
    });
    await usersService.register({
      username: 'alice',
      password: 'password123',
      fullname: 'Alice Nguyen',
    });
    return passwordHash;
  }

  it('returns a signed JWT and a public user for valid credentials', async () => {
    const passwordHash = await registerAndCapturePasswordHash();
    const credentials: UserWithPassword = { ...baseUser, passwordHash };
    vi.mocked(usersRepository.findUserCredentialsByUsername).mockResolvedValue(credentials);

    const result = await usersService.login({ username: 'alice', password: 'password123' });

    expect(result.user).toEqual(baseUser);
    expect(result.expiresIn).toBe(env.JWT_TTL_SECONDS);
    const decoded = jwt.verify(result.token, env.JWT_SECRET) as jwt.JwtPayload;
    expect(decoded.sub).toBe('42');
    expect(decoded.username).toBe('alice');
    expect(decoded.type).toBe('Member');
  });

  it('rejects an unknown username with INVALID_CREDENTIALS', async () => {
    vi.mocked(usersRepository.findUserCredentialsByUsername).mockResolvedValue(null);

    await expect(
      usersService.login({ username: 'nobody', password: 'password123' }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });
  });

  it('rejects a wrong password with INVALID_CREDENTIALS', async () => {
    const passwordHash = await registerAndCapturePasswordHash();
    vi.mocked(usersRepository.findUserCredentialsByUsername).mockResolvedValue({
      ...baseUser,
      passwordHash,
    });

    await expect(
      usersService.login({ username: 'alice', password: 'wrong-password' }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });
  });
});

describe('usersService.update', () => {
  it('forbids a non-admin from updating another user', async () => {
    await expect(
      usersService.update(43, { fullname: 'Changed' }, memberActor),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(usersRepository.updateUser).not.toHaveBeenCalled();
  });

  it('forbids a non-admin from changing the role', async () => {
    await expect(
      usersService.update(42, { type: 'Admin' }, memberActor),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(usersRepository.updateUser).not.toHaveBeenCalled();
  });

  it('forbids a non-admin from changing sso_link_verified', async () => {
    await expect(
      usersService.update(42, { sso_link_verified: true }, memberActor),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(usersRepository.updateUser).not.toHaveBeenCalled();
  });

  it('requires an authenticated actor', async () => {
    await expect(usersService.update(42, { fullname: 'Changed' })).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_REQUIRED',
    });
  });

  it('lets an admin update fields and invalidates profile and list caches', async () => {
    const updated: User = { ...baseUser, type: 'Admin', fullname: 'Alice Updated' };
    vi.mocked(usersRepository.updateUser).mockResolvedValue(updated);

    const result = await usersService.update(
      42,
      { fullname: 'Alice Updated', type: 'Admin' },
      adminActor,
    );

    expect(result).toEqual(updated);
    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, {
      fullname: 'Alice Updated',
      type: 'Admin',
    });
    expect(deleteCacheKeys).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(deleteCacheByPattern).toHaveBeenCalledWith('tntt:user:list:*');
  });

  it('resets sso_link_verified when a non-admin changes their email', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);
    vi.mocked(usersRepository.updateUser).mockResolvedValue({
      ...baseUser,
      email: 'new@example.com',
    });

    await usersService.update(42, { email: 'new@example.com' }, memberActor);

    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, {
      email: 'new@example.com',
      ssoLinkVerified: false,
    });
  });

  it('does not reset sso_link_verified when the email is unchanged case-insensitively', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);
    vi.mocked(usersRepository.updateUser).mockResolvedValue(baseUser);

    await usersService.update(42, { email: 'ALICE@Example.com' }, memberActor);

    const patch = vi.mocked(usersRepository.updateUser).mock.calls[0]?.[1];
    expect(patch).toEqual({ email: 'ALICE@Example.com' });
    expect(patch).not.toHaveProperty('ssoLinkVerified');
  });

  it('resets sso_link_verified when an admin changes the email without explicit verification', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);
    vi.mocked(usersRepository.updateUser).mockResolvedValue({
      ...baseUser,
      email: 'new@example.com',
    });

    await usersService.update(42, { email: 'new@example.com' }, adminActor);

    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, {
      email: 'new@example.com',
      ssoLinkVerified: false,
    });
  });

  it('allows an admin to change email and re-verify SSO linking in the same request', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);
    vi.mocked(usersRepository.updateUser).mockResolvedValue({
      ...baseUser,
      email: 'new@example.com',
    });

    await usersService.update(
      42,
      { email: 'new@example.com', sso_link_verified: true },
      adminActor,
    );

    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, {
      email: 'new@example.com',
      ssoLinkVerified: true,
    });
  });

  it('hashes a new password before persisting it', async () => {
    let capturedPatch: Parameters<typeof usersRepository.updateUser>[1] | undefined;
    vi.mocked(usersRepository.updateUser).mockImplementation(async (_id, patch) => {
      capturedPatch = patch;
      return baseUser;
    });

    await usersService.update(42, { password: 'new-password-123' }, memberActor);

    expect(capturedPatch?.passwordHash).toMatch(/^scrypt:/);
    expect(capturedPatch?.passwordHash).not.toContain('new-password-123');
    expect(capturedPatch).not.toHaveProperty('password');
  });

  it('lets an admin verify an account for SSO linking without exposing the flag', async () => {
    vi.mocked(usersRepository.updateUser).mockResolvedValue(baseUser);

    const result = await usersService.update(42, { sso_link_verified: true }, adminActor);

    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, { ssoLinkVerified: true });
    expect(result).toEqual(baseUser);
    expect(result).not.toHaveProperty('ssoLinkVerified');
    expect(result).not.toHaveProperty('sso_link_verified');
  });

  it('throws USER_NOT_FOUND when the user does not exist', async () => {
    vi.mocked(usersRepository.updateUser).mockResolvedValue(null);

    await expect(
      usersService.update(999, { fullname: 'Missing' }, adminActor),
    ).rejects.toMatchObject({ statusCode: 404, code: 'USER_NOT_FOUND' });
    expect(deleteCacheKeys).not.toHaveBeenCalled();
  });

  it('maps a PostgreSQL username unique violation on update to USERNAME_TAKEN', async () => {
    vi.mocked(usersRepository.updateUser).mockRejectedValue(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_username_key',
      }),
    );

    await expect(
      usersService.update(42, { username: 'taken' }, memberActor),
    ).rejects.toMatchObject({ statusCode: 409, code: 'USERNAME_TAKEN' });
  });

  it('maps a PostgreSQL email unique violation on update to EMAIL_TAKEN', async () => {
    vi.mocked(usersRepository.updateUser).mockRejectedValue(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_email_lower_unique_idx',
      }),
    );

    await expect(
      usersService.update(42, { email: 'taken@example.com' }, memberActor),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'EMAIL_TAKEN',
      message: 'Email is already registered',
    });
  });
});

describe('usersService.remove', () => {
  it('deletes the user and invalidates caches', async () => {
    vi.mocked(usersRepository.deleteUser).mockResolvedValue(true);

    await usersService.remove(42);

    expect(usersRepository.deleteUser).toHaveBeenCalledWith(42);
    expect(deleteCacheKeys).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(deleteCacheByPattern).toHaveBeenCalledWith('tntt:user:list:*');
  });

  it('throws USER_NOT_FOUND for a missing user', async () => {
    vi.mocked(usersRepository.deleteUser).mockResolvedValue(false);

    await expect(usersService.remove(42)).rejects.toBeInstanceOf(AppError);
    await expect(usersService.remove(42)).rejects.toMatchObject({
      statusCode: 404,
      code: 'USER_NOT_FOUND',
    });
    expect(deleteCacheKeys).not.toHaveBeenCalled();
  });
});

describe('usersService.appendNotification', () => {
  it('persists the notification and invalidates the profile cache', async () => {
    const notification = { data: { type: 'welcome' }, timestamp: '2026-01-02T00:00:00.000Z' };
    const updated: User = { ...baseUser, notifications: [notification] };
    vi.mocked(usersRepository.appendUserNotification).mockResolvedValue(updated);

    await expect(usersService.appendNotification(42, notification)).resolves.toEqual(updated);
    expect(usersRepository.appendUserNotification).toHaveBeenCalledWith(42, notification);
    expect(deleteCacheKeys).toHaveBeenCalledWith('tntt:user:42:profile');
  });

  it('throws USER_NOT_FOUND for a missing user', async () => {
    vi.mocked(usersRepository.appendUserNotification).mockResolvedValue(null);

    await expect(
      usersService.appendNotification(999, { data: {}, timestamp: '2026-01-02T00:00:00.000Z' }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'USER_NOT_FOUND' });
  });
});
