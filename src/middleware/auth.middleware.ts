import { Request, Response, NextFunction } from 'express';
import { AccountStatus, GovtVerificationStatus, UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';
import { clearSessionCookie, verifySessionToken } from '../utils/jwt';

/**
 * Extracts the JWT session token from the HttpOnly cookie (primary)
 * or Authorization Bearer header (secondary fallback for API clients & tests).
 */
export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[env.SESSION_COOKIE_NAME];
  if (cookieToken && typeof cookieToken === 'string') {
    return cookieToken;
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  return null;
}

/**
 * Middleware: Authenticates the incoming request via HttpOnly JWT cookie or Bearer token,
 * verifies `token_version` against the live DB record for instant revocation,
 * and re-verifies live database account status (`ACTIVE`, `SUSPENDED`, `BANNED`).
 */
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractSessionToken(req);

    if (!token) {
      throw new AppError(
        'Authentication required. Please log in with your email or username and password.',
        401,
        'AUTHENTICATION_REQUIRED'
      );
    }

    let payload;
    try {
      payload = verifySessionToken(token);
    } catch (verifyError) {
      clearSessionCookie(res);
      throw verifyError;
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        role: true,
        account_status: true,
        govtVerificationStatus: true,
        ban_reason: true,
        profile_photo_url: true,
        token_version: true,
        must_change_password: true,
      },
    });

    if (!user) {
      clearSessionCookie(res);
      throw new AppError(
        'User account associated with this session no longer exists.',
        401,
        'USER_NOT_FOUND'
      );
    }

    const liveTokenVersion = Number(user.token_version ?? 0);
    const jwtTokenVersion = Number(payload.token_version ?? 0);
    if (jwtTokenVersion !== liveTokenVersion) {
      clearSessionCookie(res);
      throw new AppError(
        'This session has been revoked. Please sign in again.',
        401,
        'SESSION_REVOKED'
      );
    }

    if (user.account_status === AccountStatus.BANNED) {
      clearSessionCookie(res);
      const reasonSuffix = user.ban_reason ? ` Reason: ${user.ban_reason}` : '';
      throw new AppError(
        `Access denied. Your account has been permanently BANNED by the Kannur City Police Sports Administration.${reasonSuffix}`,
        403,
        'ACCOUNT_BANNED'
      );
    }

    if (user.account_status === AccountStatus.SUSPENDED) {
      clearSessionCookie(res);
      const reasonSuffix = user.ban_reason ? ` Reason: ${user.ban_reason}` : '';
      throw new AppError(
        `Access denied. Your account is currently SUSPENDED.${reasonSuffix}`,
        403,
        'ACCOUNT_SUSPENDED'
      );
    }

    req.user = {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      account_status: user.account_status,
      govtVerificationStatus: user.govtVerificationStatus ?? GovtVerificationStatus.NONE,
      profile_photo_url: user.profile_photo_url,
      token_version: liveTokenVersion,
      must_change_password: Boolean(user.must_change_password),
    };

    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Middleware: Optionally authenticates the incoming request if a session cookie or Bearer token
 * is present. If no token is provided or the session is expired, invalid, revoked, or suspended/banned,
 * clears any invalid session cookie and continues as an unauthenticated public viewer.
 */
export async function optionalAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractSessionToken(req);
  if (!token) {
    return next();
  }

  const hasSessionCookie = Boolean(req.cookies?.[env.SESSION_COOKIE_NAME]);

  try {
    let payload;
    try {
      payload = verifySessionToken(token);
    } catch {
      if (hasSessionCookie) {
        clearSessionCookie(res);
      }
      req.user = undefined;
      return next();
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        role: true,
        account_status: true,
        govtVerificationStatus: true,
        ban_reason: true,
        profile_photo_url: true,
        token_version: true,
        must_change_password: true,
      },
    });

    if (!user) {
      if (hasSessionCookie) {
        clearSessionCookie(res);
      }
      req.user = undefined;
      return next();
    }

    const liveTokenVersion = Number(user.token_version ?? 0);
    const jwtTokenVersion = Number(payload.token_version ?? 0);
    if (
      jwtTokenVersion !== liveTokenVersion ||
      user.account_status === AccountStatus.BANNED ||
      user.account_status === AccountStatus.SUSPENDED
    ) {
      if (hasSessionCookie) {
        clearSessionCookie(res);
      }
      req.user = undefined;
      return next();
    }

    req.user = {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      account_status: user.account_status,
      govtVerificationStatus: user.govtVerificationStatus ?? GovtVerificationStatus.NONE,
      profile_photo_url: user.profile_photo_url,
      token_version: liveTokenVersion,
      must_change_password: Boolean(user.must_change_password),
    };

    next();
  } catch {
    req.user = undefined;
    next();
  }
}

/**
 * Middleware: Blocks booking, membership, and checkout mutations while the user has
 * `must_change_password === true` (after an Admin Desk Password Reset) until they update their password.
 */
export function requirePasswordChanged(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (req.user?.must_change_password) {
    return next(
      new AppError(
        'Password replacement required. Please set a new password via /api/auth/change-password before performing this action.',
        403,
        'PASSWORD_CHANGE_REQUIRED'
      )
    );
  }
  next();
}

/**
 * Middleware: Hard backend access gate for Govt / Police PEN verification.
 * Blocks booking creation, membership enrollment/renewal, and payment initiation
 * whenever a logged-in non-admin user has `govtVerificationStatus` equal to
 * `PENDING` or `DECLINED`.
 */
export function requireGovtVerificationApproved(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (
    req.user &&
    req.user.role !== UserRole.STAFF_ADMIN &&
    (req.user.govtVerificationStatus === GovtVerificationStatus.PENDING ||
      req.user.govtVerificationStatus === GovtVerificationStatus.DECLINED)
  ) {
    return next(
      new AppError(
        'Your Govt / Police PEN verification is pending admin approval.',
        403,
        'GOVT_VERIFICATION_PENDING'
      )
    );
  }
  next();
}

/**
 * Middleware Factory: Restricts endpoint access to specific UserRole(s).
 * Must be placed after `authenticate`.
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(
        new AppError(
          'Authentication required before verifying role permissions.',
          401,
          'AUTHENTICATION_REQUIRED'
        )
      );
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError(
          `Access forbidden: role '${req.user.role}' is not authorized for this resource. Required role(s): ${allowedRoles.join(', ')}.`,
          403,
          'INSUFFICIENT_ROLE_PERMISSIONS'
        )
      );
    }

    next();
  };
}
