import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/modules/auth/sso.verifier', () => ({
  verifyIdToken: vi.fn(),
}));

vi.mock('../../src/modules/users/users.repository', () => ({
  findUserByEmail: vi.fn(),
  findUserByUsername: vi.fn(),
}));

import { env } from '../../src/config/env';
import * as authService from '../../src/modules/auth/auth.service';
import { verifyIdToken } from '../../src/modules/auth/sso.verifier';
import * as usersRepository from '../../src/modules/users/users.repository';
import type { User } from '../../src/modules/users/users.types';
import { AppError } from '../../src/utils/appError';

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

beforeEach(() => {
  vi.mocked(verifyIdToken).mockReset();
  vi.mocked(usersRepository.findUserByEmail).mockReset();
  vi.mocked(usersRepository.findUserByUsername).mockReset();
});

describe('authService.verifySsoToken', () => {
  it('matches an existing user by email and issues the standard backend JWT', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'Alice@Example.com',
      preferredUsername: 'alice',
    });
    vi.mocked(usersRepository.findUserByEmail).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(verifyIdToken).toHaveBeenCalledWith('oidc-id-token');
    expect(usersRepository.findUserByEmail).toHaveBeenCalledWith('Alice@Example.com');
    expect(usersRepository.findUserByUsername).not.toHaveBeenCalled();
    expect(result.user).toEqual(baseUser);
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.expiresIn).toBe(env.JWT_TTL_SECONDS);

    const decoded = jwt.verify(result.token, env.JWT_SECRET) as jwt.JwtPayload;
    expect(decoded.sub).toBe('42');
    expect(decoded.username).toBe('alice');
    expect(decoded.type).toBe('Member');
    expect(decoded.exp).toBeDefined();
  });

  it('falls back to preferred_username when no user matches the email', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'unknown@example.com',
      preferredUsername: 'alice',
    });
    vi.mocked(usersRepository.findUserByEmail).mockResolvedValue(null);
    vi.mocked(usersRepository.findUserByUsername).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(usersRepository.findUserByEmail).toHaveBeenCalledWith('unknown@example.com');
    expect(usersRepository.findUserByUsername).toHaveBeenCalledWith('alice');
    expect(result.user).toEqual(baseUser);
  });

  it('matches by preferred_username when the email claim is absent', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      preferredUsername: 'alice',
    });
    vi.mocked(usersRepository.findUserByUsername).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(usersRepository.findUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.findUserByUsername).toHaveBeenCalledWith('alice');
    expect(result.user).toEqual(baseUser);
  });

  it('rejects an identity with no provisioned account as USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-404',
      email: 'missing@example.com',
      preferredUsername: 'missing',
    });
    vi.mocked(usersRepository.findUserByEmail).mockResolvedValue(null);
    vi.mocked(usersRepository.findUserByUsername).mockResolvedValue(null);

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'USER_NOT_FOUND',
      message: 'No account is provisioned for this SSO identity',
    });
  });

  it('propagates token verification failures without querying users', async () => {
    vi.mocked(verifyIdToken).mockRejectedValue(
      AppError.unauthorized('INVALID_SSO_TOKEN', 'Invalid or expired SSO token'),
    );

    await expect(authService.verifySsoToken('bad-token')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
    expect(usersRepository.findUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.findUserByUsername).not.toHaveBeenCalled();
  });
});
