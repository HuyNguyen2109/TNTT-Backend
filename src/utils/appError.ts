export interface AppErrorOptions {
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly isOperational = true;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = options.details;
    Error.captureStackTrace?.(this, AppError);
  }

  static badRequest(code: string, message: string, details?: unknown): AppError {
    return new AppError(400, code, message, { details });
  }

  static unauthorized(code = 'UNAUTHORIZED', message = 'Authentication is required'): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(code = 'FORBIDDEN', message = 'You do not have permission to perform this action'): AppError {
    return new AppError(403, code, message);
  }

  static notFound(code = 'NOT_FOUND', message = 'Resource not found'): AppError {
    return new AppError(404, code, message);
  }

  static conflict(code = 'CONFLICT', message = 'Resource conflict'): AppError {
    return new AppError(409, code, message);
  }

  static tooManyRequests(code = 'RATE_LIMITED', message = 'Too many requests'): AppError {
    return new AppError(429, code, message);
  }

  static serviceUnavailable(code = 'SERVICE_UNAVAILABLE', message = 'Service unavailable'): AppError {
    return new AppError(503, code, message);
  }

  static internal(code = 'INTERNAL_SERVER_ERROR', message = 'Internal server error', cause?: unknown): AppError {
    return new AppError(500, code, message, { cause });
  }
}
