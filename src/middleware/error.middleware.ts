import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { AppError } from '../utils/AppError';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(
    new AppError(
      `Route ${req.method} ${req.originalUrl} not found on Kannur City Police Sports Server.`,
      404,
      'ROUTE_NOT_FOUND'
    )
  );
}

export function globalErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const isProd = process.env.NODE_ENV === 'production';

  if (err instanceof AppError) {
    const statusCode = err.statusCode;
    // Never leak internal diagnostic text on 5xx operational errors in production
    const safeMessage =
      isProd && statusCode >= 500
        ? 'An unexpected internal error occurred on the department server.'
        : err.message;

    res.status(statusCode).json({
      success: false,
      errorCode: err.errorCode,
      message: safeMessage,
      ...(!isProd || statusCode < 500 ? (err.details ? { details: err.details } : {}) : {}),
    });
    return;
  }

  // Handle Express body-parser size limit / malformed JSON errors cleanly
  const anyErr = err as { type?: string; status?: number; statusCode?: number; code?: string };
  if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413) {
    res.status(413).json({
      success: false,
      errorCode: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds the maximum allowed size limit (100 KB).',
    });
    return;
  }

  if (anyErr?.type === 'entity.parse.failed') {
    res.status(400).json({
      success: false,
      errorCode: 'INVALID_JSON_PAYLOAD',
      message: 'Malformed JSON in request body.',
    });
    return;
  }

  // Log full diagnostic context server-side only (never sent in HTTP responses)
  console.error('[Unhandled Server Error]:', {
    method: req.method,
    path: req.originalUrl,
    error: err,
  });

  // Sanitize Prisma database errors so SQL queries, schema names, and file paths never leak
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({
        success: false,
        errorCode: 'RESOURCE_CONFLICT',
        message: 'A record with the supplied unique details already exists.',
      });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        success: false,
        errorCode: 'RESOURCE_NOT_FOUND',
        message: 'The requested record could not be found.',
      });
      return;
    }
  }

  // Never include stack traces, raw Prisma messages, or internal file paths
  res.status(500).json({
    success: false,
    errorCode: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected internal error occurred on the department server.',
  });
}
