import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { AppError } from '../utils/appError';

type RequestSource = 'body' | 'params' | 'query';

export type RequestValidationSchemas = Partial<Record<RequestSource, ZodTypeAny>>;

function setRequestValue(req: Request, source: RequestSource, value: unknown): void {
  Object.defineProperty(req, source, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

export function validate(schemas: RequestValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      for (const source of ['params', 'query', 'body'] as const) {
        const schema = schemas[source];
        if (schema) {
          const parsed: unknown = schema.parse(req[source]);
          setRequestValue(req, source, parsed);
        }
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const details = error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
          code: issue.code,
        }));
        next(AppError.badRequest('VALIDATION_ERROR', 'Request validation failed', details));
        return;
      }
      next(error);
    }
  };
}
