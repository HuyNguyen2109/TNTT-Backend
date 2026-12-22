import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/modules/auth/sso.verifier', () => ({
  verifyIdToken: vi.fn(),
  fetchUserInfo: vi.fn(),
}));

vi.mock('../../src/modules/users/users.repository', () => ({
  findUserBySsoSubject: vi.fn(),
  findSsoLinkableUserByEmail: vi.fn(),
  bindSsoSubject: vi.fn(),
}));

import { env } from '../../src/config/env';
import * as authService from '../../src/modules/auth/auth.service';
import { fetchUserInfo, verifyIdToken } from '../../src/modules/auth/sso.verifier';
import * as usersRepository from '../../src/modules/users/users.repository';
import type { SsoUserRecord, User } from '../../src/modules/users/users.types';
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

const unboundSsoRecord: SsoUserRecord = { ...baseUser, ssoSubject: null };

beforeEach(() => {
  vi.mocked(verifyIdToken).mockReset();
  vi.mocked(fetchUserInfo).mockReset();
  vi.mocked(usersRepository.findUserBySsoSubject).mockReset();
  vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockReset();
  vi.mocked(usersRepository.bindSsoSubject).mockReset();
});

describe('authService.verifySsoToken', () => {
  it('authenticates a bound subject even when the email claim is missing', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-123' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(verifyIdToken).toHaveBeenCalledWith('oidc-id-token');
    expect(usersRepository.findUserBySsoSubject).toHaveBeenCalledWith('subject-123');
    expect(fetchUserInfo).not.toHaveBeenCalled();
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
    expect(result.user).toEqual(baseUser);
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.user).not.toHaveProperty('ssoSubject');
    expect(result.expiresIn).toBe(env.JWT_TTL_SECONDS);

    const decoded = jwt.verify(result.token, env.JWT_SECRET) as jwt.JwtPayload;
    expect(decoded.sub).toBe('42');
    expect(decoded.username).toBe('alice');
    expect(decoded.type).toBe('Member');
    expect(decoded.exp).toBeDefined();
  });

  it('authenticates a bound subject when the email changed or is unverified', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'changed@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(usersRepository.findUserBySsoSubject).toHaveBeenCalledWith('subject-123');
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(result.user).toEqual(baseUser);
  });

  it('links an eligible (sso_link_verified=true) account by verified email and binds sso_subject', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'Alice@Example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(unboundSsoRecord);
    vi.mocked(usersRepository.bindSsoSubject).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('Alice@Example.com');
    expect(usersRepository.bindSsoSubject).toHaveBeenCalledWith(
      42,
      'subject-123',
      'Alice@Example.com',
    );
    expect(result.user).toEqual(baseUser);
    expect(result.user.updatedAt).toBe(baseUser.updatedAt);
    expect(result.user).not.toHaveProperty('ssoSubject');
    expect(result.user).not.toHaveProperty('passwordHash');

    const decoded = jwt.verify(result.token, env.JWT_SECRET) as jwt.JwtPayload;
    expect(decoded.sub).toBe('42');
  });

  it('uses userinfo endpoint with the access token when ID token has no verified email', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-123' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(fetchUserInfo).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(unboundSsoRecord);
    vi.mocked(usersRepository.bindSsoSubject).mockResolvedValue(baseUser);

    const result = await authService.verifySsoToken('oidc-id-token', 'oidc-access-token');

    expect(fetchUserInfo).toHaveBeenCalledWith('oidc-access-token', 'subject-123');
    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(usersRepository.bindSsoSubject).toHaveBeenCalledWith(
      42,
      'subject-123',
      'alice@example.com',
    );
    expect(result.user).toEqual(baseUser);
  });

  it('does not call userinfo when the ID token already has a verified email', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(unboundSsoRecord);
    vi.mocked(usersRepository.bindSsoSubject).mockResolvedValue(baseUser);

    await authService.verifySsoToken('oidc-id-token', 'oidc-access-token');

    expect(fetchUserInfo).not.toHaveBeenCalled();
  });

  it('propagates userinfo failures without querying linkable accounts', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'subject-123' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(fetchUserInfo).mockRejectedValue(
      AppError.serviceUnavailable('SSO_PROVIDER_UNAVAILABLE', 'SSO provider is unavailable'),
    );

    await expect(
      authService.verifySsoToken('oidc-id-token', 'oidc-access-token'),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('rejects an ineligible local account (sso_link_verified=false) with USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(null);

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'USER_NOT_FOUND',
      message: 'No account is provisioned for this SSO identity',
    });
    expect(usersRepository.findSsoLinkableUserByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('does not rebind an account that already has a different sso_subject', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'new-subject',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: 'existing-subject',
    });

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'SSO_IDENTITY_CONFLICT',
    });
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('maps a unique violation while binding sso_subject to SSO_IDENTITY_CONFLICT', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(unboundSsoRecord);
    vi.mocked(usersRepository.bindSsoSubject).mockRejectedValue(
      Object.assign(new Error('duplicate key value'), { code: '23505' }),
    );

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'SSO_IDENTITY_CONFLICT',
    });
  });

  it('uses the matched public user when the same subject was bound concurrently', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue({
      ...baseUser,
      ssoSubject: 'subject-123',
    });

    const result = await authService.verifySsoToken('oidc-id-token');

    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
    expect(result.user).toEqual(baseUser);
    expect(result.user).not.toHaveProperty('ssoSubject');
  });

  it('rejects an unknown subject with no verified email as USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({ sub: 'unknown-subject' });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'USER_NOT_FOUND',
      message: 'No account is provisioned for this SSO identity',
    });
    expect(fetchUserInfo).not.toHaveBeenCalled();
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('ignores legacy preferred_username identity claims and does not fall back to usernames', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'unknown-subject',
      preferredUsername: 'alice',
    } as never);
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'USER_NOT_FOUND',
    });
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('rejects a verified email with no provisioned account as USER_NOT_FOUND', async () => {
    vi.mocked(verifyIdToken).mockResolvedValue({
      sub: 'subject-404',
      email: 'missing@example.com',
    });
    vi.mocked(usersRepository.findUserBySsoSubject).mockResolvedValue(null);
    vi.mocked(usersRepository.findSsoLinkableUserByEmail).mockResolvedValue(null);

    await expect(authService.verifySsoToken('oidc-id-token')).rejects.toMatchObject({
      statusCode: 403,
      code: 'USER_NOT_FOUND',
      message: 'No account is provisioned for this SSO identity',
    });
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });

  it('propagates token verification failures without querying users', async () => {
    vi.mocked(verifyIdToken).mockRejectedValue(
      AppError.unauthorized('INVALID_SSO_TOKEN', 'Invalid or expired SSO token'),
    );

    await expect(authService.verifySsoToken('bad-token')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
    expect(usersRepository.findUserBySsoSubject).not.toHaveBeenCalled();
    expect(usersRepository.findSsoLinkableUserByEmail).not.toHaveBeenCalled();
    expect(usersRepository.bindSsoSubject).not.toHaveBeenCalled();
  });
});
