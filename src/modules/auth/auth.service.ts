import { env } from '../../config/env';
import { AppError } from '../../utils/appError';
import * as usersRepository from '../users/users.repository';
import type { LoginResult } from '../users/users.types';
import { issueAccessToken } from './auth.tokens';
import { verifyIdToken } from './sso.verifier';

export async function verifySsoToken(idToken: string): Promise<LoginResult> {
  const identity = await verifyIdToken(idToken);

  let user = identity.email ? await usersRepository.findUserByEmail(identity.email) : null;
  if (!user && identity.preferredUsername) {
    user = await usersRepository.findUserByUsername(identity.preferredUsername);
  }
  if (!user) {
    throw AppError.forbidden(
      'USER_NOT_FOUND',
      'No account is provisioned for this SSO identity',
    );
  }

  const token = issueAccessToken(user);
  return { token, expiresIn: env.JWT_TTL_SECONDS, user };
}
