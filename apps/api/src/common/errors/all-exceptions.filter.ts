import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import mongoose from 'mongoose';
import { AppRequest } from '../auth/auth-user';

/**
 * Uniform error body: { statusCode, code, message, errors?, requestId }.
 * Database errors are translated to 4xx where the client is at fault, and internal details
 * (stack traces, query shapes) never leak to the client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<AppRequest>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = { code: 'INTERNAL_ERROR', message: 'Something went wrong' };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      body =
        typeof r === 'string'
          ? { code: defaultCode(status), message: r }
          : { code: defaultCode(status), ...(r as Record<string, unknown>) };
      // Nest's default bodies include statusCode/error; normalise.
      delete body.statusCode;
      delete body.error;
    } else if (isDuplicateKey(exception)) {
      status = HttpStatus.CONFLICT;
      const field = Object.keys((exception as { keyPattern?: object }).keyPattern ?? {})[0];
      body = { code: 'DUPLICATE', message: field ? `${field} already exists` : 'Already exists', field };
    } else if (exception instanceof mongoose.Error.ValidationError) {
      status = HttpStatus.BAD_REQUEST;
      body = {
        code: 'VALIDATION_FAILED',
        message: 'Some fields are invalid',
        errors: Object.values(exception.errors).map((e) => ({ path: e.path, message: e.message })),
      };
    } else if (exception instanceof mongoose.Error.CastError) {
      status = HttpStatus.BAD_REQUEST;
      body = { code: 'INVALID_ID', message: `Invalid value for ${exception.path}` };
    }

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.url} [${req.id}]`, exception instanceof Error ? exception.stack : String(exception));
    }

    res.status(status).json({ statusCode: status, ...body, requestId: req.id });
  }
}

function isDuplicateKey(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: number }).code === 11000;
}

function defaultCode(status: number): string {
  switch (status) {
    case 400: return 'BAD_REQUEST';
    case 401: return 'UNAUTHORIZED';
    case 403: return 'FORBIDDEN';
    case 404: return 'NOT_FOUND';
    case 409: return 'CONFLICT';
    case 423: return 'LOCKED';
    case 429: return 'TOO_MANY_REQUESTS';
    default: return status >= 500 ? 'INTERNAL_ERROR' : 'ERROR';
  }
}
