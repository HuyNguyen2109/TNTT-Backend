import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { isUniqueViolation } from '../config/database';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';

interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

interface NormalizedError {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

function normalizeError(error: unknown): NormalizedError {
  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }

  if (error instanceof ZodError) {
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    };
  }

  if (isUniqueViolation(error)) {
    return { statusCode: 409, code: 'CONFLICT', message: 'Resource already exists' };
  }

  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return {
        statusCode: status,
        code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
        message: status === 413 ? 'Request payload is too large' : 'Malformed request',
      };
    }
  }

  return {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Internal server error',
  };
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(AppError.notFound('ROUTE_NOT_FOUND', `Route ${req.method} ${req.originalUrl} not found`));
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const normalized = normalizeError(error);
  const rawRequestId = (req as Request & { id?: unknown }).id;
  const requestId =
    typeof rawRequestId === 'string' || typeof rawRequestId === 'number'
      ? String(rawRequestId)
      : undefined;

  const logContext = {
    err: error,
    requestId,
    method: req.method,
    url: req.originalUrl,
    statusCode: normalized.statusCode,
    code: normalized.code,
  };
  if (normalized.statusCode >= 500) {
    logger.error(logContext, 'Request failed');
  } else {
    logger.warn(logContext, 'Request failed');
  }

  if (res.headersSent) {
    next(error);
    return;
  }

  const body: ErrorEnvelope = {
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details !== undefined ? { details: normalized.details } : {}),
      ...(requestId ? { requestId } : {}),
    },
  };

  res.status(normalized.statusCode).json(body);
}
