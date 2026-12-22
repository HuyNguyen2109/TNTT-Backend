import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/config/redis')>();
  return {
    ...actual,
    redis: { eval: vi.fn() },
    getCachedJson: vi.fn(),
    setCachedJson: vi.fn(),
    deleteCacheKeys: vi.fn(),
    deleteCacheByPattern: vi.fn(),
    checkRedisConnection: vi.fn(),
    closeRedis: vi.fn(),
  };
});

vi.mock('../../src/config/database', () => ({
  db: { query: vi.fn() },
  isUniqueViolation: (error: unknown) =>
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505',
  getUniqueViolationConstraint: (error: unknown) => {
    if (
      typeof error !== 'object' ||
      error === null ||
      !('code' in error) ||
      (error as { code?: unknown }).code !== '23505'
    ) {
      return null;
    }
    const constraint = (error as { constraint?: unknown }).constraint;
    return typeof constraint === 'string' ? constraint : null;
  },
  checkDatabaseConnection: vi.fn(),
  closeDatabase: vi.fn(),
}));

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

vi.mock('../../src/modules/auth/sso.verifier', () => ({
  verifyIdToken: vi.fn(),
  fetchUserInfo: vi.fn(),
}));

vi.mock('../../src/modules/health/health.repository', () => ({
  pingDatabase: vi.fn(),
}));

vi.mock('../../src/jobs', () => ({
  enqueueNotificationJob: vi.fn(),
}));

import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import {
  checkRedisConnection,
  deleteCacheByPattern,
  deleteCacheKeys,
  getCachedJson,
  redis,
  setCachedJson,
} from '../../src/config/redis';
import { enqueueNotificationJob } from '../../src/jobs';
import { pingDatabase } from '../../src/modules/health/health.repository';
import { fetchUserInfo, verifyIdToken } from '../../src/modules/auth/sso.verifier';
import * as usersRepository from '../../src/modules/users/users.repository';
import type { User } from '../../src/modules/users/users.types';
import { AppError } from '../../src/utils/appError';

const app = createApp();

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

const memberToken = jwt.sign({ username: 'alice', type: 'Member' }, env.JWT_SECRET, {
  subject: '42',
  expiresIn: 3600,
});
const adminToken = jwt.sign({ username: 'root', type: 'root' }, env.JWT_SECRET, {
  subject: '1',
  expiresIn: 3600,
});

function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

beforeEach(() => {
  vi.mocked(redis.eval).mockReset().mockResolvedValue([1, 60] as never);
  vi.mocked(getCachedJson).mockReset().mockResolvedValue(null);
  vi.mocked(setCachedJson).mockReset().mockResolvedValue(undefined);
  vi.mocked(deleteCacheKeys).mockReset().mockResolvedValue(undefined);
  vi.mocked(deleteCacheByPattern).mockReset().mockResolvedValue(0);
  vi.mocked(checkRedisConnection).mockReset().mockResolvedValue(undefined);
  vi.mocked(pingDatabase).mockReset().mockResolvedValue(undefined);
  vi.mocked(enqueueNotificationJob).mockReset().mockResolvedValue(undefined);

  vi.mocked(usersRepository.createUser).mockReset();
  vi.mocked(usersRepository.findUserById).mockReset();
  vi.mocked(usersRepository.findUserCredentialsByUsername).mockReset();
  vi.mocked(usersRepository.findUserBySsoSubject).mockReset();
  vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockReset();
  vi.mocked(usersRepository.bindSsoSubject).mockReset();
  vi.mocked(usersRepository.listUsers).mockReset();
  vi.mocked(usersRepository.updateUser).mockReset();
  vi.mocked(usersRepository.deleteUser).mockReset();
  vi.mocked(usersRepository.appendUserNotification).mockReset();
  vi.mocked(verifyIdToken).mockReset();
  vi.mocked(fetchUserInfo).mockReset();
});

describe('health endpoints', () => {
  it('returns 200 with dependency status when PostgreSQL and Redis are up', async () => {
    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        status: 'ok',
        checks: {
          database: { status: 'up' },
          redis: { status: 'up' },
        },
      },
    });
  });

  it('returns 503 with degraded status when a dependency is down', async () => {
    vi.mocked(pingDatabase).mockRejectedValue(new Error('postgres down'));

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      data: {
        status: 'degraded',
        checks: {
          database: { status: 'down' },
          redis: { status: 'up' },
        },
      },
    });
  });
});

describe('users HTTP flow', () => {
  it('registers, logs in and reads the user through cache-aside', async () => {
    let passwordHash = '';
    vi.mocked(usersRepository.createUser).mockImplementation(async (record) => {
      passwordHash = record.passwordHash;
      return baseUser;
    });
    vi.mocked(usersRepository.findUserCredentialsByUsername).mockImplementation(async () => ({
      ...baseUser,
      passwordHash,
    }));
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    const registerResponse = await request(app).post('/api/v1/users/register').send({
      username: 'alice',
      password: 'password123',
      fullname: 'Alice Nguyen',
      email: 'alice@example.com',
    });

    expect(registerResponse.status).toBe(201);
    expect(registerResponse.body).toEqual({ success: true, data: baseUser });
    expect(JSON.stringify(registerResponse.body)).not.toContain('password');
    expect(passwordHash).toMatch(/^scrypt:/);

    const wrongLogin = await request(app).post('/api/v1/users/login').send({
      username: 'alice',
      password: 'wrong-password',
    });
    expect(wrongLogin.status).toBe(401);
    expect(wrongLogin.body.error.code).toBe('INVALID_CREDENTIALS');

    const loginResponse = await request(app).post('/api/v1/users/login').send({
      username: 'alice',
      password: 'password123',
    });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.body.success).toBe(true);
    expect(loginResponse.body.data.user).toEqual(baseUser);
    expect(loginResponse.body.data.token).toEqual(expect.any(String));
    expect(loginResponse.body.data.expiresIn).toBe(env.JWT_TTL_SECONDS);

    const token = loginResponse.body.data.token as string;
    const getResponse = await request(app).get('/api/v1/users/42').set(auth(token));

    expect(getResponse.status).toBe(200);
    expect(getResponse.body).toEqual({ success: true, data: baseUser });
    expect(getCachedJson).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(usersRepository.findUserById).toHaveBeenCalledWith(42);
    expect(setCachedJson).toHaveBeenCalledWith(
      'tntt:user:42:profile',
      baseUser,
      env.USER_CACHE_TTL_SECONDS,
    );
  });

  it('returns a 400 validation envelope for invalid registration input', async () => {
    const response = await request(app).post('/api/v1/users/register').send({
      username: 'a',
      password: 'short',
      fullname: '',
    });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'username' }),
        expect.objectContaining({ path: 'password' }),
        expect.objectContaining({ path: 'fullname' }),
      ]),
    );
    expect(usersRepository.createUser).not.toHaveBeenCalled();
  });

  it('coerces and filters the list query and returns pagination metadata', async () => {
    const page = {
      items: [baseUser],
      meta: { page: 2, limit: 5, total: 6, totalPages: 2 },
    };
    vi.mocked(usersRepository.listUsers).mockResolvedValue(page);

    const response = await request(app)
      .get('/api/v1/users?page=2&limit=5&class=BD1A')
      .set(auth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: page.items,
      meta: page.meta,
    });
    expect(usersRepository.listUsers).toHaveBeenCalledWith({
      page: 2,
      limit: 5,
      class: 'BD1A',
    });
  });

  it('rejects an out-of-range page size', async () => {
    const response = await request(app).get('/api/v1/users?limit=1000').set(auth(memberToken));

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('requires a valid bearer token for protected routes', async () => {
    const missing = await request(app).get('/api/v1/users/42');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('AUTH_REQUIRED');

    const invalid = await request(app)
      .get('/api/v1/users/42')
      .set(auth('not-a-real-token'));
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('INVALID_TOKEN');

    const expiredToken = jwt.sign({ username: 'alice', type: 'Member' }, env.JWT_SECRET, {
      subject: '42',
      expiresIn: -10,
    });
    const expired = await request(app).get('/api/v1/users/42').set(auth(expiredToken));
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('INVALID_TOKEN');
  });

  it('returns 404 for missing users and enforces update ownership and role rules', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(null);
    const missing = await request(app).get('/api/v1/users/999').set(auth(memberToken));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('USER_NOT_FOUND');

    const otherUser = await request(app)
      .patch('/api/v1/users/43')
      .set(auth(memberToken))
      .send({ fullname: 'Someone Else' });
    expect(otherUser.status).toBe(403);
    expect(otherUser.body.error.code).toBe('FORBIDDEN');

    const roleEscalation = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(memberToken))
      .send({ type: 'Admin' });
    expect(roleEscalation.status).toBe(403);
    expect(roleEscalation.body.error.code).toBe('FORBIDDEN');

    const updatedUser = { ...baseUser, fullname: 'Alice Updated' };
    vi.mocked(usersRepository.updateUser).mockResolvedValue(updatedUser);
    const ownUpdate = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(memberToken))
      .send({ fullname: 'Alice Updated' });
    expect(ownUpdate.status).toBe(200);
    expect(ownUpdate.body).toEqual({ success: true, data: updatedUser });
    expect(deleteCacheKeys).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(deleteCacheByPattern).toHaveBeenCalledWith('tntt:user:list:*');
  });

  it('restricts deletion to admin/root roles', async () => {
    vi.mocked(usersRepository.deleteUser).mockResolvedValue(true);

    const forbidden = await request(app).delete('/api/v1/users/42').set(auth(memberToken));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    expect(usersRepository.deleteUser).not.toHaveBeenCalled();

    const allowed = await request(app).delete('/api/v1/users/42').set(auth(adminToken));
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ success: true, data: null });
    expect(usersRepository.deleteUser).toHaveBeenCalledWith(42);
  });

  it('lets only Admin/root change sso_link_verified', async () => {
    const forbidden = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(memberToken))
      .send({ sso_link_verified: true });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    expect(usersRepository.updateUser).not.toHaveBeenCalled();

    vi.mocked(usersRepository.updateUser).mockResolvedValue(baseUser);
    const allowed = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(adminToken))
      .send({ sso_link_verified: true });

    expect(allowed.status).toBe(200);
    expect(usersRepository.updateUser).toHaveBeenCalledWith(42, { ssoLinkVerified: true });
    expect(allowed.body).toEqual({ success: true, data: baseUser });
    expect(JSON.stringify(allowed.body)).not.toContain('sso_link_verified');
  });

  it('maps duplicate registration email and username constraints to distinct conflict codes', async () => {
    vi.mocked(usersRepository.createUser).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_email_lower_unique_idx',
      }),
    );
    const emailResponse = await request(app).post('/api/v1/users/register').send({
      username: 'alice',
      password: 'password123',
      fullname: 'Alice Nguyen',
      email: 'alice@example.com',
    });
    expect(emailResponse.status).toBe(409);
    expect(emailResponse.body).toMatchObject({
      success: false,
      error: { code: 'EMAIL_TAKEN', message: 'Email is already registered' },
    });

    vi.mocked(usersRepository.createUser).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_username_key',
      }),
    );
    const usernameResponse = await request(app).post('/api/v1/users/register').send({
      username: 'alice',
      password: 'password123',
      fullname: 'Alice Nguyen',
    });
    expect(usernameResponse.status).toBe(409);
    expect(usernameResponse.body.error.code).toBe('USERNAME_TAKEN');
  });

  it('maps duplicate update email and username constraints to distinct conflict codes', async () => {
    vi.mocked(usersRepository.updateUser).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_email_lower_unique_idx',
      }),
    );
    const emailResponse = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(memberToken))
      .send({ email: 'taken@example.com' });
    expect(emailResponse.status).toBe(409);
    expect(emailResponse.body).toMatchObject({
      success: false,
      error: { code: 'EMAIL_TAKEN', message: 'Email is already registered' },
    });

    vi.mocked(usersRepository.updateUser).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_username_key',
      }),
    );
    const usernameResponse = await request(app)
      .patch('/api/v1/users/42')
      .set(auth(memberToken))
      .send({ username: 'taken' });
    expect(usernameResponse.status).toBe(409);
    expect(usernameResponse.body.error.code).toBe('USERNAME_TAKEN');
  });
});

describe('sso verify HTTP flow', () => {
  it('authenticates a bound subject and returns a backend JWT', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-123' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(baseUser);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(200);
    expect(verifyIdToken).toHaveBeenCalledWith('oidc-id-token');
    expect(usersRepository.findUserBySsoSubject).toHaveBeenCalledWith('subject-123');
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
    expect(response.body).toEqual({
      success: true,
      data: {
        token: expect.any(String),
        expiresIn: env.JWT_TTL_SECONDS,
        user: baseUser,
      },
    });
    expect(JSON.stringify(response.body)).not.toContain('password');
    expect(JSON.stringify(response.body)).not.toContain('ssoSubject');

    const decoded = jwt.verify(response.body.data.token, env.JWT_SECRET) as jwt.JwtPayload;
    expect(decoded.sub).toBe('42');
    expect(decoded.username).toBe('alice');
    expect(decoded.type).toBe('Member');

    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      expect.stringContaining('tntt:ratelimit-sso-verify:'),
      String(env.RATE_LIMIT_WINDOW_SECONDS),
    );
  });

  it('links an unbound account using userinfo when the ID token has no verified email', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-123' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(fetchUserInfo).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: null,
    });
    vi.mocked(usersRepository.bindSsoSubject).mockResolvedValue(baseUser);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'))
      .set('X-OIDC-Access-Token', 'oidc-access-token');

    expect(response.status).toBe(200);
    expect(fetchUserInfo).toHaveBeenCalledWith('oidc-access-token', 'subject-123');
    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(usersRepository.bindSsoSubject).toHaveBeenCalledWith(
      42,
      'subject-123',
      'alice@example.com',
    );
    expect(response.body.data.user).toEqual(baseUser);
    expect(JSON.stringify(response.body)).not.toContain('password');
  });

  it('authenticates a bound subject even when the token email changed', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'changed@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(baseUser);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(200);
    expect(usersRepository.findUserBySsoSubject).toHaveBeenCalledWith('subject-123');
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(response.body.data.user).toEqual(baseUser);
  });

  it('links an unbound account by verified email on first login', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: null,
    });
    vi.mocked(usersRepository.bindSsoSubject).mockResolvedValue(baseUser);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(200);
    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(usersRepository.bindSsoSubject).toHaveBeenCalledWith(
      42,
      'subject-123',
      'alice@example.com',
    );
    expect(response.body.data.user).toEqual(baseUser);
    expect(response.body.data.user).not.toHaveProperty('ssoSubject');
    expect(response.body.data.user).not.toHaveProperty('passwordHash');
  });

  it('rejects linking an account already bound to a different subject', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'new-subject',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: 'existing-subject',
    });

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('SSO_IDENTITY_CONFLICT');
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
    expect(response.body.data).toBeUndefined();
  });

  it('maps a unique violation while binding to 403 SSO_IDENTITY_CONFLICT', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: null,
    });
    vi.mocked(usersRepository.bindSsoSubject).mockRejectedValue(
      Object.assign(new Error('duplicate key value'), { code: '23505' }),
    );

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('SSO_IDENTITY_CONFLICT');
    expect(usersRepository.bindSsoSubject).toHaveBeenCalledWith(
      42,
      'subject-123',
      'alice@example.com',
    );
  });

  it('rejects a verified email with no provisioned account with 403 USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-404',
      email: 'missing@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(null);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      error: {
        code: 'USER_NOT_FOUND',
        message: 'No account is provisioned for this SSO identity',
      },
    });
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('rejects a first-time SSO login for an unverified public-registration account', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(null);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('USER_NOT_FOUND');
    expect(response.body.data).toBeUndefined();
    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('rejects an unknown subject without verified email as USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-404' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('USER_NOT_FOUND');
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('rejects a missing SSO bearer token with 401 INVALID_SSO_TOKEN', async () => {
    const response = await request(app).post('/api/v1/auth/sso/verify');

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_SSO_TOKEN');
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it('maps invalid SSO tokens to 401 INVALID_SSO_TOKEN', async () => {
    vi.mocked(verifyIdToken).mockRejectedValue(
      AppError.unauthorized('INVALID_SSO_TOKEN', 'Invalid or expired SSO token'),
    );

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('expired-or-forged-token'));

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_SSO_TOKEN');
    expect(usersRepository.findUserBySsoSubject).not.toHaveBeenCalled();
  });

  it('maps SSO provider failures to 503 SSO_PROVIDER_UNAVAILABLE', async () => {
    vi.mocked(verifyIdToken).mockRejectedValue(
      AppError.serviceUnavailable('SSO_PROVIDER_UNAVAILABLE', 'SSO provider is unavailable'),
    );

    const response = await request(app)
      .post('/api/v1/auth/sso/verify')
      .set(auth('oidc-id-token'));

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('SSO_PROVIDER_UNAVAILABLE');
  });
});

describe('users /me HTTP flow', () => {
  it('returns the authenticated user profile through cache-aside before /:id', async () => {
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    const response = await request(app).get('/api/v1/users/me').set(auth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: baseUser });
    expect(getCachedJson).toHaveBeenCalledWith('tntt:user:42:profile');
    expect(usersRepository.findUserById).toHaveBeenCalledWith(42);
    expect(setCachedJson).toHaveBeenCalledWith(
      'tntt:user:42:profile',
      baseUser,
      env.USER_CACHE_TTL_SECONDS,
    );
  });

  it('returns a cached profile for /me without querying PostgreSQL', async () => {
    vi.mocked(getCachedJson).mockResolvedValue(baseUser);

    const response = await request(app).get('/api/v1/users/me').set(auth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: baseUser });
    expect(usersRepository.findUserById).not.toHaveBeenCalled();
  });

  it('requires a valid backend JWT for /me', async () => {
    const missing = await request(app).get('/api/v1/users/me');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('AUTH_REQUIRED');

    const invalid = await request(app).get('/api/v1/users/me').set(auth('not-a-real-token'));
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('INVALID_TOKEN');
  });
});

describe('error handling and resilience', () => {
  it('returns a 404 envelope for unknown routes', async () => {
    const response = await request(app).get('/api/v1/unknown-route');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ROUTE_NOT_FOUND');
  });

  it('does not leak internal error details or stacks in 500 responses', async () => {
    vi.mocked(usersRepository.findUserById).mockRejectedValue(
      new Error('pg secret detail: connection string password=tntt_password'),
    );

    const response = await request(app).get('/api/v1/users/42').set(auth(memberToken));

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(response.body.error.message).toBe('Internal server error');
    expect(JSON.stringify(response.body)).not.toContain('pg secret detail');
    expect(JSON.stringify(response.body)).not.toContain('stack');
  });

  it('maps malformed JSON bodies to a 400 envelope', async () => {
    const response = await request(app)
      .post('/api/v1/users/login')
      .set('Content-Type', 'application/json')
      .send('{"username": ');

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe('BAD_REQUEST');
  });

  it('returns 429 with rate limit headers when the limit is exceeded', async () => {
    vi.mocked(redis.eval).mockResolvedValue([101, 30] as never);
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    const response = await request(app).get('/api/v1/users/42').set(auth(memberToken));

    expect(response.status).toBe(429);
    expect(response.body.error.code).toBe('RATE_LIMITED');
    expect(response.headers['ratelimit-limit']).toBe(String(env.RATE_LIMIT_MAX));
    expect(response.headers['ratelimit-remaining']).toBe('0');
    expect(response.headers['retry-after']).toBe('30');
  });

  it('fails open for availability when the Redis rate limiter errors', async () => {
    vi.mocked(redis.eval).mockRejectedValue(new Error('redis down'));
    vi.mocked(usersRepository.findUserById).mockResolvedValue(baseUser);

    const response = await request(app).get('/api/v1/users/42').set(auth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual(baseUser);
  });
});
