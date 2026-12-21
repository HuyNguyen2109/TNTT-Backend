import { z } from 'zod';

const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(100, 'Username must be at most 100 characters')
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    'Username may contain only letters, numbers, dots, underscores and hyphens',
  );

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

function isValidDateOnly(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date')
  .refine(isValidDateOnly, 'Invalid calendar date');

export const registerUserSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  email: z.string().trim().email('Invalid email address').max(255).optional(),
  holyname: z.string().trim().max(255).optional(),
  fullname: z.string().trim().min(1, 'Full name is required').max(255),
  phone_number: z.string().trim().min(1).max(32).optional(),
  birthday: dateOnlySchema.optional(),
  holy_birthday: dateOnlySchema.optional(),
  class: z.string().trim().max(100).optional(),
});

export const updateUserSchema = z
  .object({
    username: usernameSchema.optional(),
    password: passwordSchema.optional(),
    email: z.string().trim().email('Invalid email address').max(255).nullable().optional(),
    holyname: z.string().trim().max(255).nullable().optional(),
    fullname: z.string().trim().min(1, 'Full name is required').max(255).optional(),
    phone_number: z.string().trim().min(1).max(32).nullable().optional(),
    birthday: dateOnlySchema.nullable().optional(),
    holy_birthday: dateOnlySchema.nullable().optional(),
    type: z.enum(['Member', 'Admin']).optional(),
    class: z.string().trim().max(100).nullable().optional(),
    sso_link_verified: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const loginUserSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(100),
  password: z.string().min(1, 'Password is required').max(128),
});

export const userIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  class: z.string().trim().min(1).max(100).optional(),
  type: z.enum(['Member', 'Admin', 'root']).optional(),
});

export type RegisterUserBody = z.infer<typeof registerUserSchema>;
export type UpdateUserBody = z.infer<typeof updateUserSchema>;
export type LoginUserBody = z.infer<typeof loginUserSchema>;
export type UserIdParams = z.infer<typeof userIdParamsSchema>;
export type ListUsersQueryParams = z.infer<typeof listUsersQuerySchema>;
