import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth.middleware';
import { rateLimiter } from '../../middlewares/rateLimiter.middleware';
import { validate } from '../../middlewares/validate.middleware';
import * as usersController from './users.controller';
import {
  listUsersQuerySchema,
  loginUserSchema,
  registerUserSchema,
  updateUserSchema,
  userIdParamsSchema,
} from './users.schema';

export const usersRouter = Router();

const loginLimiter = rateLimiter({ scope: 'login', max: 10 });
const registerLimiter = rateLimiter({ scope: 'register', max: 20 });
const readLimiter = rateLimiter({ scope: 'users-read' });
const writeLimiter = rateLimiter({ scope: 'users-write' });

usersRouter.post(
  '/register',
  registerLimiter,
  validate({ body: registerUserSchema }),
  usersController.register,
);

usersRouter.post(
  '/login',
  loginLimiter,
  validate({ body: loginUserSchema }),
  usersController.login,
);

usersRouter.get(
  '/',
  authenticate,
  readLimiter,
  validate({ query: listUsersQuerySchema }),
  usersController.list,
);

usersRouter.get('/me', authenticate, readLimiter, usersController.getMe);

usersRouter.get(
  '/:id',
  authenticate,
  readLimiter,
  validate({ params: userIdParamsSchema }),
  usersController.getById,
);

usersRouter.patch(
  '/:id',
  authenticate,
  writeLimiter,
  validate({ params: userIdParamsSchema, body: updateUserSchema }),
  usersController.update,
);

usersRouter.delete(
  '/:id',
  authenticate,
  authorize('Admin', 'root'),
  writeLimiter,
  validate({ params: userIdParamsSchema }),
  usersController.remove,
);
