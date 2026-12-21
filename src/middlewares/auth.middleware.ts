import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AppError } from '../utils/appError';

export interface AuthUser {
  id: number;
  username: string;
  type: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const BEARER_TOKEN_PATTERN = /^Bearer\s+(\S+)\s*$/i;

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = BEARER_TOKEN_PATTERN.exec(header);
  return match?.[1] ?? null;
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    next(AppError.unauthorized('AUTH_REQUIRED', 'Missing or invalid Authorization header'));
    return;
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (typeof decoded === 'string') {
      throw new Error('Unexpected token payload');
    }
    const id = Number(decoded.sub);
    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      typeof decoded.username !== 'string' ||
      typeof decoded.type !== 'string'
    ) {
      throw new Error('Malformed token payload');
    }
    req.user = { id, username: decoded.username, type: decoded.type };
    next();
  } catch {
    next(AppError.unauthorized('INVALID_TOKEN', 'Invalid or expired access token'));
  }
}

export function authorize(...allowedTypes: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(AppError.unauthorized('AUTH_REQUIRED', 'Authentication is required'));
      return;
    }
    if (!allowedTypes.includes(req.user.type)) {
      next(AppError.forbidden('FORBIDDEN', 'You do not have permission to perform this action'));
      return;
    }
    next();
  };
}
