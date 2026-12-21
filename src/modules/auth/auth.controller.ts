import type { Request, Response } from 'express';
import { extractBearerToken } from '../../middlewares/auth.middleware';
import { AppError } from '../../utils/appError';
import * as authService from './auth.service';

export async function verifySso(req: Request, res: Response): Promise<void> {
  const idToken = extractBearerToken(req.headers.authorization);
  if (!idToken) {
    throw AppError.unauthorized('INVALID_SSO_TOKEN', 'Missing or invalid SSO token');
  }

  const result = await authService.verifySsoToken(idToken);
  res.status(200).json({ success: true, data: result });
}
