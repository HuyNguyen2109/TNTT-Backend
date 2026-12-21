import { isUniqueViolation } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../utils/appError';
import * as usersRepository from '../users/users.repository';
import type { LoginResult, SsoUserRecord, User } from '../users/users.types';
import { issueAccessToken } from './auth.tokens';
import { verifyIdToken } from './sso.verifier';

function userNotFound(): AppError {
  return AppError.forbidden(
    'USER_NOT_FOUND',
    'No account is provisioned for this SSO identity',
  );
}

function ssoIdentityConflict(): AppError {
  return AppError.forbidden(
    'SSO_IDENTITY_CONFLICT',
    'This account is already linked to a different SSO identity',
  );
}

function toPublicUser(record: SsoUserRecord): User {
  const { ssoSubject: _ssoSubject, ...user } = record;
  return user;
}

export async function verifySsoToken(idToken: string): Promise<LoginResult> {
  const identity = await verifyIdToken(idToken);

  let user = await usersRepository.findUserBySsoSubject(identity.sub);

  if (!user && identity.email) {
    const matched = await usersRepository.findSsoLinkableUserByEmail(identity.email);
    if (!matched) {
      throw userNotFound();
    }
    if (matched.ssoSubject !== null && matched.ssoSubject !== identity.sub) {
      throw ssoIdentityConflict();
    }
    if (matched.ssoSubject === identity.sub) {
      user = toPublicUser(matched);
    } else {
      try {
        const bound = await usersRepository.bindSsoSubject(matched.id, identity.sub);
        if (!bound) {
          throw ssoIdentityConflict();
        }
        user = bound;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw ssoIdentityConflict();
        }
        throw error;
      }
    }
  }

  if (!user) {
    throw userNotFound();
  }

  const token = issueAccessToken(user);
  return { token, expiresIn: env.JWT_TTL_SECONDS, user };
}
