import jwt from 'jsonwebtoken';
import { env } from '../../config/env';

export interface AccessTokenUser {
  id: number;
  username: string;
  type: string;
}

export function issueAccessToken(user: AccessTokenUser): string {
  return jwt.sign(
    { username: user.username, type: user.type },
    env.JWT_SECRET,
    { subject: String(user.id), expiresIn: env.JWT_TTL_SECONDS },
  );
}
