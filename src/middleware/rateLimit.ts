import { Request, Response } from 'express';
import rateLimit, {
  ipKeyGenerator,
  Options,
  RateLimitRequestHandler,
} from 'express-rate-limit';
import { RateLimitTier, resolveRateLimits } from '../config/env';

const ONE_MINUTE_MS = 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const SAFE_READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Skips rate limiting by default during automated Vitest runs (`NODE_ENV === 'test'`)
 * unless explicitly opted-in via `ENABLE_RATE_LIMIT_IN_TEST=true` or the dedicated
 * test header `x-enable-rate-limit-test: true`.
 */
function shouldSkipRateLimit(req: Request): boolean {
  if (process.env.NODE_ENV !== 'test') {
    return false;
  }
  if (process.env.ENABLE_RATE_LIMIT_IN_TEST === 'true') {
    return false;
  }
  if (req.headers['x-enable-rate-limit-test'] === 'true') {
    return false;
  }
  return true;
}

/**
 * Extracts and normalizes the client IP from Express (`req.ip`, respecting `trust proxy`
 * for both direct `127.0.0.1` local dev with `TRUST_PROXY=0` and Nginx production with
 * `TRUST_PROXY=1`), stripping any optional port suffix before IPv6-safe normalization.
 */
export function extractCleanClientIp(req: Request): string {
  const raw = (req.ip || req.socket?.remoteAddress || '127.0.0.1').trim();

  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(raw);
  if (ipv4WithPort) {
    return ipv4WithPort[1];
  }

  const bracketedIpv6WithPort = /^\[([^\]]+)\]:\d+$/.exec(raw);
  if (bracketedIpv6WithPort) {
    return bracketedIpv6WithPort[1];
  }

  return raw || '127.0.0.1';
}

/**
 * Resolves an IP-keyed rate-limit bucket safely via `express-rate-limit`'s `ipKeyGenerator`
 * (normalizing IPv4-mapped IPv6 addresses like `::ffff:127.0.0.1` and IPv6 `/56` subnets).
 * Used for unauthenticated brute-force protection (`authLimiter`, `passwordResetLimiter`)
 * and general API flood protection (`generalApiLimiter`).
 *
 * In automated test mode only, an optional `x-rate-limit-test-key` header allows
 * independent test cases to use isolated rate-limit buckets cleanly.
 */
export function resolveIpRateLimitKey(req: Request): string {
  if (process.env.NODE_ENV === 'test') {
    const testKey = req.headers['x-rate-limit-test-key'];
    if (typeof testKey === 'string' && testKey.trim().length > 0) {
      return `test:${testKey.trim()}`;
    }
  }
  return ipKeyGenerator(extractCleanClientIp(req));
}

/**
 * Resolves the booking/checkout rate-limit bucket key:
 * - For authenticated requests (`req.user?.id` populated after `authenticate`), keys by
 *   `user:${req.user.id}` so citizens or office desk staff sharing one Sports Complex Wi-Fi
 *   or office NAT IP never lock each other out.
 * - Falls back to normalized client IP (`ip:${ipKeyGenerator(...)}`) only when unauthenticated.
 */
export function resolveBookingRateLimitKey(req: Request): string {
  const authenticatedUserId = req.user?.id?.trim();
  if (authenticatedUserId) {
    if (process.env.NODE_ENV === 'test') {
      const testScope = req.headers['x-rate-limit-test-scope'];
      if (typeof testScope === 'string' && testScope.trim().length > 0) {
        return `test:${testScope.trim()}:user:${authenticatedUserId}`;
      }
    }
    return `user:${authenticatedUserId}`;
  }

  if (process.env.NODE_ENV === 'test') {
    const testKey = req.headers['x-rate-limit-test-key'];
    if (typeof testKey === 'string' && testKey.trim().length > 0) {
      return `test:${testKey.trim()}`;
    }
  }

  return `ip:${ipKeyGenerator(extractCleanClientIp(req))}`;
}

function createJsonRateLimiter(config: {
  windowMs: number;
  tier?: RateLimitTier;
  limit?: () => number;
  keyGenerator: (req: Request) => string;
  message: string | ((req: Request) => string);
  skipPaths?: string[];
  mutatingOnly?: boolean;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: config.windowMs,
    limit: config.limit ?? (() => resolveRateLimits(process.env)[config.tier ?? 'api']),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: config.keyGenerator,
    skip: (req: Request) => {
      if (config.mutatingOnly && SAFE_READ_ONLY_METHODS.has(req.method.toUpperCase())) {
        return true;
      }
      if (config.skipPaths && config.skipPaths.includes(req.path)) {
        return true;
      }
      return shouldSkipRateLimit(req);
    },
    handler: (req: Request, res: Response, _next, options: Options) => {
      const rateInfo = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(
          (rateInfo?.resetTime
            ? rateInfo.resetTime.getTime() - Date.now()
            : options.windowMs) / 1000
        )
      );
      const message =
        typeof config.message === 'function' ? config.message(req) : config.message;
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        success: false,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        message,
        retryAfterSeconds,
      });
    },
  });
}

/**
 * Brute-force protection on authentication endpoints (`/api/auth/login`, `/api/auth/register`).
 * Strictly IP-keyed. Default: 10 req / 15 min in production (50 in local development).
 */
export const authLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'auth',
  keyGenerator: resolveIpRateLimitKey,
  message:
    'Too many authentication attempts from this IP address. Please wait 15 minutes before trying again.',
});

/**
 * Abuse & token-guessing protection on `/api/auth/forgot-password` and `/api/auth/reset-password`.
 * Strictly IP-keyed. Default: 5 req / 15 min in production (25 in local development).
 */
export const passwordResetLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'reset',
  keyGenerator: resolveIpRateLimitKey,
  message:
    'Too many password recovery attempts from this IP address. Please wait 15 minutes before trying again.',
});

/**
 * Booking & checkout burst protection scoped STRICTLY to mutating write endpoints
 * (`POST` / `PATCH` / `DELETE`) after authentication:
 * - `POST /api/bookings/reserve`, `POST /api/bookings/:id/cancel`
 * - `POST /api/payments/settle`
 * - `POST /api/memberships/apply`, `POST /api/memberships/enroll`,
 *   `PATCH /api/memberships/:id/period`, `POST /api/memberships/:membershipId/renew`
 *
 * Never applies to read-only `GET` endpoints (slot availability, receipts, `my-bookings`, etc.).
 * Keyed by `user:${req.user.id}` when authenticated (falling back to IP only when unauthenticated).
 * Default: 30 req / 15 min in production (120 in local development).
 */
export const bookingCheckoutLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'booking',
  keyGenerator: resolveBookingRateLimitKey,
  mutatingOnly: true,
  message: (req: Request) =>
    req.user?.id
      ? 'Too many booking or checkout requests for this account. Please wait a few minutes and try again.'
      : 'Too many booking or checkout requests from this IP address. Please wait a few minutes and try again.',
});

/**
 * General API rate limiter applied across `/api/*` (excluding `/api/health` probes).
 * Covers all read-only `GET` browsing (facilities, slots, availability summaries, receipts, etc.).
 * Default: 600 req / 15 min per IP in production (2000 in local development).
 */
export const generalApiLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'api',
  keyGenerator: resolveIpRateLimitKey,
  skipPaths: ['/health'],
  message:
    'API request rate limit exceeded for this IP address. Please slow down and try again shortly.',
});

/**
 * Gate pass & QR verification burst protection (`GET /api/admin/verify-pass`).
 * Enforces a tighter ceiling on read-only gate checks without throttling legitimate desk scanners.
 * Default: 120 req / 15 min per officer (`user:${id}`) in production (300 in local development).
 */
export const gateVerifyLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: () => ((process.env.NODE_ENV ?? 'development').trim() === 'development' ? 300 : 120),
  keyGenerator: resolveBookingRateLimitKey,
  message:
    'Too many gate pass verification requests in a short period. Please wait a moment and try again.',
});

/**
 * Staff Admin mutating action limiter (e.g., Officer PEN approvals, declines, revocations).
 * Keyed per authenticated officer (`user:${req.user.id}`) so desk admins never collide over office NAT.
 */
export const adminActionLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'booking',
  keyGenerator: resolveBookingRateLimitKey,
  mutatingOnly: true,
  message:
    'Too many administrative verification actions in a short period. Please wait a few minutes and try again.',
});

/**
 * Authenticated password change brute-force protection (`POST /api/auth/change-password`).
 * Keyed per authenticated user (`user:${req.user.id}`) with IP fallback.
 * Default: 10 req / 15 min in production (50 in local development).
 */
export const changePasswordLimiter = createJsonRateLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  tier: 'auth',
  keyGenerator: resolveBookingRateLimitKey,
  mutatingOnly: true,
  message:
    'Too many password change attempts for this account. Please wait 15 minutes before trying again.',
});

/**
 * Generous IP-level flood protection for Razorpay raw webhook ingestion
 * (`POST /api/payments/razorpay/webhook`) without throttling legitimate Razorpay retries.
 */
export const webhookLimiter = createJsonRateLimiter({
  windowMs: ONE_MINUTE_MS,
  limit: () => 300,
  keyGenerator: resolveIpRateLimitKey,
  message:
    'Too many webhook requests from this IP address. Please slow down and retry shortly.',
});
