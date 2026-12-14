import dotenv from 'dotenv';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}

export const DEV_DEFAULT_JWT_SECRET =
  'kcp-on-premise-local-department-jwt-secret-key-2026-kannur-police';

const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4000',
  'http://127.0.0.1:4000',
  'http://localhost:3000',
];

const WEAK_JWT_SECRET_PATTERNS = [
  /replace[-_\s]?with/i,
  /change[-_\s]?me/i,
  /placeholder/i,
  /dev[-_\s]?secret/i,
  /test[-_\s]?secret/i,
  /example/i,
  /your[-_\s]?secret/i,
  /default[-_\s]?secret/i,
  /kcp-on-premise-local-department-jwt-secret/i,
];

const optionalPositiveInt = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string' && val.trim() === '') return undefined;
  return val;
}, z.coerce.number().int().positive().optional());

export const PROD_RATE_LIMIT_DEFAULTS = {
  auth: 10,
  reset: 5,
  booking: 30,
  api: 600,
} as const;

export const DEV_RATE_LIMIT_DEFAULTS = {
  auth: 50,
  reset: 25,
  booking: 120,
  api: 2000,
} as const;

export type RateLimitTier = keyof typeof PROD_RATE_LIMIT_DEFAULTS;

export interface ResolvedRateLimits {
  auth: number;
  reset: number;
  booking: number;
  api: number;
}

function parsePositiveIntEnv(value?: string): number | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Resolves effective 15-minute window rate-limit caps cleanly across environments:
 * - Production (`NODE_ENV === 'production'`) and automated tests (`NODE_ENV === 'test'`)
 *   keep strict defaults (`10 / 5 / 30 / 300`) unless explicitly overridden via env.
 * - Local development (`NODE_ENV === 'development'`) defaults to QA-friendly caps
 *   (`50 / 25 / 120 / 1000`) and cleanly respects any higher or lower `.env` overrides.
 */
export function resolveRateLimits(rawEnv: NodeJS.ProcessEnv = process.env): ResolvedRateLimits {
  const nodeEnv = (rawEnv.NODE_ENV ?? 'development').trim();
  const defaults =
    nodeEnv === 'development' ? DEV_RATE_LIMIT_DEFAULTS : PROD_RATE_LIMIT_DEFAULTS;

  return {
    auth: parsePositiveIntEnv(rawEnv.RATE_LIMIT_AUTH_MAX) ?? defaults.auth,
    reset: parsePositiveIntEnv(rawEnv.RATE_LIMIT_RESET_MAX) ?? defaults.reset,
    booking: parsePositiveIntEnv(rawEnv.RATE_LIMIT_BOOKING_MAX) ?? defaults.booking,
    api: parsePositiveIntEnv(rawEnv.RATE_LIMIT_API_MAX) ?? defaults.api,
  };
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('127.0.0.1'),
  TRUST_PROXY: z.string().optional(),
  DATABASE_URL: z
    .string()
    .optional()
    .transform((val) => (val ?? '').trim()),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters for on-premise security')
    .default(DEV_DEFAULT_JWT_SECRET),
  JWT_EXPIRES_IN: z.string().default('8h'),
  SESSION_COOKIE_NAME: z.string().default('kcp_session'),
  SESSION_COOKIE_SECURE: z
    .string()
    .optional()
    .transform((val) => {
      if (val === 'true') return true;
      if (val === 'false') return false;
      return process.env.NODE_ENV === 'production';
    }),
  ALLOWED_ORIGIN: z.string().optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  CORS_ORIGIN: z.string().optional(),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(10).max(14).default(12),
  // Optional Pluggable SMTP Configuration (zero external dependency when unset)
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_SECURE: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  APP_BASE_URL: z.string().default('http://localhost:5173'),
  // Optional Desk Helpline Defaults for Option B Recovery
  DESK_HELPLINE_PHONE: z
    .string()
    .default('0497-2763333 (Kannur City Police Sports Cell)'),
  DESK_HOURS: z
    .string()
    .default('Monday – Saturday, 09:30 AM – 05:00 PM IST (Sports Complex Office Desk)'),
  // Configurable Rate Limits (environment-aware defaults applied via resolveRateLimits)
  RATE_LIMIT_AUTH_MAX: optionalPositiveInt,
  RATE_LIMIT_RESET_MAX: optionalPositiveInt,
  RATE_LIMIT_BOOKING_MAX: optionalPositiveInt,
  RATE_LIMIT_API_MAX: optionalPositiveInt,
  // Payment Gateway Configuration (Mock vs Razorpay Standard Checkout)
  PAYMENT_PROVIDER: z.enum(['mock', 'razorpay']).optional().default('mock'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  // Feature Flags (dormant workflows locked off by default unless explicitly set to "true")
  ENABLE_BOOKING_REFUNDS: z
    .string()
    .optional()
    .transform((val) => {
      const normalized = (val ?? '').trim().toLowerCase();
      return normalized === 'true' || normalized === '1' || normalized === 'yes';
    }),
});

export function isBookingRefundsEnabled(rawEnv: NodeJS.ProcessEnv = process.env): boolean {
  const normalized = (rawEnv.ENABLE_BOOKING_REFUNDS ?? '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error('Invalid environment configuration:', parsedEnv.error.flatten().fieldErrors);
  process.exit(1);
}

const initialRateLimits = resolveRateLimits(process.env);

export const env = {
  ...parsedEnv.data,
  RATE_LIMIT_AUTH_MAX: parsedEnv.data.RATE_LIMIT_AUTH_MAX ?? initialRateLimits.auth,
  RATE_LIMIT_RESET_MAX: parsedEnv.data.RATE_LIMIT_RESET_MAX ?? initialRateLimits.reset,
  RATE_LIMIT_BOOKING_MAX: parsedEnv.data.RATE_LIMIT_BOOKING_MAX ?? initialRateLimits.booking,
  RATE_LIMIT_API_MAX: parsedEnv.data.RATE_LIMIT_API_MAX ?? initialRateLimits.api,
  get ENABLE_BOOKING_REFUNDS(): boolean {
    return isBookingRefundsEnabled(process.env);
  },
};

/**
 * Safely parses TRUST_PROXY environment configuration for Express `app.set('trust proxy', ...)`.
 * - `'0'`, `'false'`, or unset -> `false` (direct local `127.0.0.1` development; ignores X-Forwarded-For).
 * - `'1'`, `'2'`, etc. -> exact hop count (e.g. `1` behind Nginx in production).
 * - `'true'` -> normalized safely to `1` single hop (never permissive boolean `true`, which
 *   allows X-Forwarded-For spoofing and triggers express-rate-limit validation warnings).
 * - Named subnets / IPs (e.g. `'loopback'`) -> passed through cleanly.
 */
export function parseTrustProxy(value?: string): boolean | number | string {
  const raw = (value ?? '').trim();
  const lower = raw.toLowerCase();
  if (!raw || lower === 'false' || raw === '0') {
    return false;
  }
  if (lower === 'true') {
    return 1;
  }
  if (/^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    return hops > 0 ? hops : false;
  }
  return raw;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '127.0.0.1' ||
    normalized.startsWith('127.') ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1'
  );
}

/**
 * Parses an explicit CORS origin allowlist from `CORS_ALLOWED_ORIGINS` (or `CORS_ORIGIN` alias).
 * Never permits wildcard `*` when credentials are enabled.
 * Falls back safely to local development origins only in non-production environments.
 */
export function parseCorsAllowedOrigins(rawEnv: NodeJS.ProcessEnv = process.env): string[] {
  const rawList =
    (rawEnv.CORS_ALLOWED_ORIGINS ?? '').trim() || (rawEnv.CORS_ORIGIN ?? '').trim();
  const configuredList = rawList
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0 && origin !== '*' && !origin.includes('*'));

  if (configuredList.length > 0) {
    return Array.from(new Set(configuredList));
  }

  const nodeEnv = rawEnv.NODE_ENV ?? 'development';
  if (nodeEnv === 'production') {
    return [];
  }

  const legacyOrigin = (rawEnv.ALLOWED_ORIGIN ?? '').trim().replace(/\/+$/, '');
  const devOrigins = [...DEFAULT_DEV_CORS_ORIGINS];
  if (legacyOrigin && legacyOrigin !== '*' && !legacyOrigin.includes('*')) {
    devOrigins.unshift(legacyOrigin);
  }
  return Array.from(new Set(devOrigins));
}

function isLowEntropySecret(secret: string): boolean {
  const uniqueChars = new Set(secret.split('')).size;
  return uniqueChars < 8;
}

/**
 * Fail-fast production environment validator.
 * When `NODE_ENV === 'production'`, throws an Error if:
 * - `JWT_SECRET` is missing, < 32 chars, low-entropy, or uses a dev/placeholder value.
 * - `DATABASE_URL` is missing (blocking silent fallback to inMemoryDb.ts in production).
 * - `CORS_ALLOWED_ORIGINS` is empty or contains wildcard `*`.
 */
export function validateProductionEnv(rawEnv: NodeJS.ProcessEnv = process.env): {
  valid: true;
  corsAllowedOrigins: string[];
} {
  const nodeEnv = (rawEnv.NODE_ENV ?? 'development').trim();

  if (nodeEnv !== 'production') {
    return {
      valid: true,
      corsAllowedOrigins: parseCorsAllowedOrigins(rawEnv),
    };
  }

  const errors: string[] = [];

  // 1. JWT_SECRET validation
  const jwtSecret = (rawEnv.JWT_SECRET ?? '').trim();
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required in production.');
  } else if (jwtSecret.length < 32) {
    errors.push('JWT_SECRET must be at least 32 characters in production.');
  } else if (
    jwtSecret === DEV_DEFAULT_JWT_SECRET ||
    WEAK_JWT_SECRET_PATTERNS.some((pattern) => pattern.test(jwtSecret)) ||
    isLowEntropySecret(jwtSecret)
  ) {
    errors.push(
      'JWT_SECRET must not use a development, placeholder, or low-entropy value in production.'
    );
  }

  // 2. DATABASE_URL validation (block silent fallback to inMemoryDb in production)
  const databaseUrl = (rawEnv.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    errors.push(
      'DATABASE_URL is required in production (in-memory database fallback is strictly disabled).'
    );
  } else if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    errors.push('DATABASE_URL must be a valid PostgreSQL connection URI in production.');
  }

  // 3. CORS_ALLOWED_ORIGINS / CORS_ORIGIN validation (no empty list, no wildcard '*', no loopback hosts)
  const rawCors =
    (rawEnv.CORS_ALLOWED_ORIGINS ?? '').trim() || (rawEnv.CORS_ORIGIN ?? '').trim();
  const rawCorsEntries = rawCors
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (rawCorsEntries.length === 0) {
    errors.push(
      'CORS_ALLOWED_ORIGINS must be explicitly configured in production (comma-separated origins).'
    );
  } else if (rawCorsEntries.some((entry) => entry === '*' || entry.includes('*'))) {
    errors.push(
      "CORS_ALLOWED_ORIGINS must not contain wildcard '*' in production when credentials are enabled."
    );
  } else {
    const invalidOrigins: string[] = [];
    const loopbackOrigins: string[] = [];

    for (const entry of rawCorsEntries) {
      const normalized = entry.replace(/\/+$/, '');
      if (!/^https?:\/\/[^/\s]+$/i.test(normalized)) {
        invalidOrigins.push(entry);
        continue;
      }
      try {
        const parsed = new URL(normalized);
        if (
          (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
          !parsed.hostname ||
          parsed.username ||
          parsed.password ||
          parsed.pathname !== '/' ||
          parsed.search ||
          parsed.hash
        ) {
          invalidOrigins.push(entry);
          continue;
        }
        if (isLoopbackHostname(parsed.hostname)) {
          loopbackOrigins.push(entry);
        }
      } catch {
        invalidOrigins.push(entry);
      }
    }

    if (invalidOrigins.length > 0) {
      errors.push(
        `CORS_ALLOWED_ORIGINS contains invalid origin(s): ${invalidOrigins.join(', ')}. Use full http(s)://host[:port] values.`
      );
    }
    if (loopbackOrigins.length > 0) {
      errors.push(
        `CORS_ALLOWED_ORIGINS must not contain loopback/localhost origin(s) in production: ${loopbackOrigins.join(', ')}.`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `[Production Startup Blocked] Invalid production environment configuration:\n - ${errors.join('\n - ')}`
    );
  }

  return {
    valid: true,
    corsAllowedOrigins: parseCorsAllowedOrigins(rawEnv),
  };
}

export type ResolvedPaymentProvider = 'mock' | 'razorpay';

export interface PaymentProviderConfig {
  provider: ResolvedPaymentProvider;
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

/**
 * Resolves the active payment gateway provider dynamically from runtime environment variables.
 * Defaults cleanly to `"mock"` whenever `PAYMENT_PROVIDER !== "razorpay"` or when Razorpay API
 * credentials (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) are absent.
 */
export function resolvePaymentProviderConfig(
  rawEnv: NodeJS.ProcessEnv = process.env
): PaymentProviderConfig {
  const configured = (rawEnv.PAYMENT_PROVIDER ?? '').trim().toLowerCase();
  const keyId = (rawEnv.RAZORPAY_KEY_ID ?? '').trim();
  const keySecret = (rawEnv.RAZORPAY_KEY_SECRET ?? '').trim();
  const webhookSecret = (rawEnv.RAZORPAY_WEBHOOK_SECRET ?? '').trim();

  if (configured === 'razorpay' && keyId.length > 0 && keySecret.length > 0) {
    return {
      provider: 'razorpay',
      keyId,
      keySecret,
      webhookSecret,
    };
  }

  return {
    provider: 'mock',
    keyId: '',
    keySecret: '',
    webhookSecret,
  };
}
