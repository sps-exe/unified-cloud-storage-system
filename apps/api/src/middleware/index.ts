// =============================================================================
// UCSS API — Express Middleware Stack
// =============================================================================

import type { Request, Response, NextFunction } from 'express';
import type { ZodType } from 'zod';
import { AppError, ValidationError, UnauthorizedError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { env } from '../lib/env.js';
import jwt from 'jsonwebtoken';
import type { ApiError } from '@ucss/shared';

// ─── Auth Middleware ──────────────────────────────────────────────────────────

interface JwtPayload {
  sub: string;   // userId
  email: string;
  /** Present on file link tokens only: the one file this token can read. */
  file?: string;
  /** Present on share links only: when the link was made, so "stop sharing" can cancel it. */
  shared?: string;
  iat: number;
  exp: number;
}

/** Verifies a login token. File link tokens are refused: they travel in URLs. */
export function verifyAccessToken(token: string): { id: string; email: string } {
  const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as JwtPayload;
  if (payload.file) throw new UnauthorizedError('Invalid or expired access token');
  return { id: payload.sub, email: payload.email };
}

// Link tokens end up in URLs and in other people's hands, and anyone can read what is inside a token: ids only, no email.
/** Token for <video>/<img>/download links: reads one file and outlives the 15 min login token, so long videos keep seeking. */
export function signFileToken(user: { id: string; email: string }, fileId: string): string {
  return jwt.sign({ sub: user.id, file: fileId }, env.JWT_ACCESS_SECRET, { expiresIn: '6h' });
}

/** A link anyone can use to download one file. */
export function signShareToken(user: { id: string; email: string }, fileId: string, madeAt: Date, seconds: number): string {
  return jwt.sign({ sub: user.id, file: fileId, shared: madeAt.toISOString() }, env.JWT_ACCESS_SECRET, { expiresIn: seconds });
}

export function verifyShareToken(token: string) {
  const { sub, file, shared } = jwt.verify(token, env.JWT_ACCESS_SECRET) as JwtPayload;
  if (!file || !shared) throw new UnauthorizedError('This link is not valid');
  return { user: { id: sub, email: '' }, fileId: file, madeAt: new Date(shared) };
}

// Extend Express Request to carry the authenticated user
declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

/**
 * requireAuth — Verifies the JWT access token from the Authorization header.
 * Attaches req.user on success. Throws UnauthorizedError on failure.
 */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  try {
    const authHeader = req.headers['authorization'];
    // <img>/<video>/<iframe> can't send headers, so the file-content GETs also accept a file link token
    const linkedFile = req.method === 'GET' ? /\/files\/([^/]+)\/(?:stream|download)$/.exec(req.originalUrl.split('?')[0]!)?.[1] : undefined;

    if (authHeader?.startsWith('Bearer ')) {
      req.user = verifyAccessToken(authHeader.slice(7));
    } else if (linkedFile && typeof req.query.token === 'string') {
      const payload = jwt.verify(req.query.token, env.JWT_ACCESS_SECRET) as JwtPayload;
      if (payload.shared || payload.file !== linkedFile) throw new UnauthorizedError('This link is not valid for this file');
      req.user = { id: payload.sub, email: '' };
    } else {
      throw new UnauthorizedError('Missing or malformed Authorization header');
    }
    next();
  } catch (error) {
    if (error instanceof AppError) {
      next(error);
    } else {
      next(new UnauthorizedError('Invalid or expired access token'));
    }
  }
}

// ─── Validation Middleware ────────────────────────────────────────────────────

/**
 * validateBody — Validates req.body against a Zod schema.
 * Returns 400 with field-level errors if validation fails.
 */
export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const message = firstIssue?.message || 'Request body validation failed';
      next(
        new ValidationError(message, result.error.flatten()),
      );
      return;
    }
    req.body = result.data;
    next();
  };
}

/**
 * validateQuery — Validates req.query against a Zod schema.
 */
export function validateQuery<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const message = firstIssue?.message || 'Query parameter validation failed';
      next(
        new ValidationError(message, result.error.flatten()),
      );
      return;
    }
    // Attach parsed/coerced query to req for type safety downstream
    (req as Request & { parsedQuery: T }).parsedQuery = result.data;
    next();
  };
}

/** A share link's address is its password, so it stays out of the log. */
const logPath = (req: Request) => req.path.replace(/\/shared\/.+/, '/shared/[Redacted]');

// ─── Error Handler ────────────────────────────────────────────────────────────

/**
 * globalErrorHandler — Must be registered LAST in Express middleware chain.
 * Converts all errors (AppError and unexpected) to a consistent API response.
 * NEVER exposes internal stack traces to clients in production.
 */
export function globalErrorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof AppError) {
    // Known, expected errors
    logger.warn(
      { statusCode: error.statusCode, code: error.code, path: logPath(req) },
      error.message,
    );

    const body: ApiError = {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        // Only include details in non-production environments
        ...(env.NODE_ENV !== 'production' && error.details !== undefined
          ? { details: error.details }
          : {}),
      },
    };

    res.status(error.statusCode).json(body);
    return;
  }

  // Express and its parsers put a 4xx status on errors the client caused (broken JSON, bad %-encoding)
  const clientStatus = Number((error as { status?: unknown })?.status);
  if (clientStatus >= 400 && clientStatus < 500) {
    const body: ApiError = { ok: false, error: { code: 'BAD_REQUEST', message: 'The request could not be read' } };
    res.status(clientStatus).json(body);
    return;
  }

  // Unknown errors — log full details server-side, return generic message to client
  logger.error(
    { error, path: logPath(req), method: req.method },
    'Unhandled error in request handler',
  );

  const body: ApiError = {
    ok: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred. Please try again.',
    },
  };

  res.status(500).json(body);
}

// ─── Not Found Handler ────────────────────────────────────────────────────────

export function notFoundHandler(req: Request, res: Response): void {
  const body: ApiError = {
    ok: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} does not exist`,
    },
  };
  res.status(404).json(body);
}
