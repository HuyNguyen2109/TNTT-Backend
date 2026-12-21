import type { Request, Response } from 'express';
import { AppError } from '../../utils/appError';
import * as usersService from './users.service';
import type {
  ListUsersQueryParams,
  LoginUserBody,
  RegisterUserBody,
  UpdateUserBody,
  UserIdParams,
} from './users.schema';

export async function register(req: Request, res: Response): Promise<void> {
  const user = await usersService.register(req.body as RegisterUserBody);
  res.status(201).json({ success: true, data: user });
}

export async function login(req: Request, res: Response): Promise<void> {
  const result = await usersService.login(req.body as LoginUserBody);
  res.status(200).json({ success: true, data: result });
}

export async function list(req: Request, res: Response): Promise<void> {
  const query = req.query as unknown as ListUsersQueryParams;
  const result = await usersService.list(query);
  res.status(200).json({ success: true, data: result.items, meta: result.meta });
}

export async function getMe(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw AppError.unauthorized('AUTH_REQUIRED', 'Authentication is required');
  }
  const user = await usersService.getById(req.user.id);
  res.status(200).json({ success: true, data: user });
}

export async function getById(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as UserIdParams;
  const user = await usersService.getById(id);
  res.status(200).json({ success: true, data: user });
}

export async function update(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as UserIdParams;
  const user = await usersService.update(id, req.body as UpdateUserBody, req.user);
  res.status(200).json({ success: true, data: user });
}

export async function remove(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as UserIdParams;
  await usersService.remove(id);
  res.status(200).json({ success: true, data: null });
}
