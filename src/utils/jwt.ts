import jwt, { SignOptions } from 'jsonwebtoken';
import { CookieOptions, Response } from 'express';
import { UserRole } from '@prisma/client';
import { env } from '../config/env';
import { AppError } from './AppError';

export interface JwtSessionPayload {
  sub: string;
  userId?: string;
  username: string;
  role: UserRole;
  token_version: number;
  iat?: number;
  exp?: number;
}

/**
 * Resolves the `Secure` cookie flag safely (true in production unless explicitly overridden).
 * In local development/test over HTTP (`http://localhost:5173`), this evaluates to `false`
 * so browsers reliably persist and send the HttpOnly `kcp_session` cookie through the Vite proxy.
 */
export function isSecureCookieEnabled(): boolean {
  // Vitest loads root `.env` automatically; keep test cookies compatible with plain HTTP supertest agents
  if ((process.env.NODE_ENV ?? env.NODE_ENV) === 'test') {
    return false;
  }
  if (process.env.SESSION_COOKIE_SECURE === 'true') return true;
  if (process.env.SESSION_COOKIE_SECURE === 'false') return false;
  return (process.env.NODE_ENV ?? env.NODE_ENV) === 'production';
}

export function getSessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: isSecureCookieEnabled(),
    sameSite: 'lax',
    path: '/',
  };
}

/**
 * Signs a session JWT locked explicitly to HS256, embedding `token_version`
 * alongside `sub`/`userId` and `role` for instant server-side revocation.
 */
export function signSessionToken(payload: {
  id: string;
  username: string;
  role: UserRole;
  token_version?: number;
}): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
    issuer: 'kcp-sports-onprem',
    audience: 'kcp-web-portal',
  };

  return jwt.sign(
    {
      sub: payload.id,
      userId: payload.id,
      username: payload.username,
      role: payload.role,
      token_version: Number(payload.token_version ?? 0),
    },
    env.JWT_SECRET,
    options
  );
}

/**
 * Verifies a session JWT strictly locked to algorithm HS256 and returns its decoded payload.
 */
export function verifySessionToken(token: string): JwtSessionPayload {
  try {
    return jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: 'kcp-sports-onprem',
      audience: 'kcp-web-portal',
    }) as JwtSessionPayload;
  } catch {
    throw new AppError(
      'Invalid or expired authentication session. Please log in again.',
      401,
      'INVALID_SESSION_TOKEN'
    );
  }
}

/**
 * Attaches an HttpOnly, SameSite=Lax, Secure (in production) session cookie to the response.
 */
export function setSessionCookie(res: Response, token: string): void {
  res.cookie(env.SESSION_COOKIE_NAME, token, {
    ...getSessionCookieOptions(),
    maxAge: 8 * 60 * 60 * 1000, // 8 hours in ms
  });
}

/**
 * Clears the HttpOnly session cookie on logout or session invalidation.
 */
export function clearSessionCookie(res: Response): void {
  res.clearCookie(env.SESSION_COOKIE_NAME, getSessionCookieOptions());
}
