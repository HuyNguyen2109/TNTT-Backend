import { Router } from 'express';
import { rateLimiter } from '../../middlewares/rateLimiter.middleware';
import * as authController from './auth.controller';

export const authRouter = Router();

const ssoVerifyLimiter = rateLimiter({ scope: 'sso-verify' });

authRouter.post('/sso/verify', ssoVerifyLimiter, authController.verifySso);
