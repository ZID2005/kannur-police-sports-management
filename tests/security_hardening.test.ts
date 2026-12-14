import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';

let activeMockDb = createInMemoryPrisma();

vi.mock('../src/config/database', () => ({
  get prisma() {
    return activeMockDb;
  },
  isUsingInMemoryDb: true,
}));

import app from '../src/app';
import {
  DEV_DEFAULT_JWT_SECRET,
  DEV_RATE_LIMIT_DEFAULTS,
  PROD_RATE_LIMIT_DEFAULTS,
  parseTrustProxy,
  resolveRateLimits,
  validateProductionEnv,
} from '../src/config/env';
import {
  authLimiter,
  generalApiLimiter,
  resolveBookingRateLimitKey,
  resolveIpRateLimitKey,
} from '../src/middleware/rateLimit';
import { setMailTransportForTest } from '../src/utils/mailer';
import { isStrongPassword } from '../src/utils/password';

function extractCookieToken(setCookieHeaders: string[] | string | undefined): string {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
      ? [setCookieHeaders]
      : [];
  for (const header of list) {
    const match = header.match(/kcp_session=([^;]+)/);
    if (match) return match[1];
  }
  return '';
}

async function loginWith(username: string, password: string) {
  return request(app).post('/api/auth/login').send({ username, password });
}

describe('Production Security Hardening, Dual Password Recovery & On-Premise Readiness', () => {
  const originalEnvSnapshot = {
    CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_SECURE: process.env.SMTP_SECURE,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    SMTP_FROM: process.env.SMTP_FROM,
    APP_BASE_URL: process.env.APP_BASE_URL,
    DESK_HELPLINE_PHONE: process.env.DESK_HELPLINE_PHONE,
    DESK_HOURS: process.env.DESK_HOURS,
    RATE_LIMIT_AUTH_MAX: process.env.RATE_LIMIT_AUTH_MAX,
    RATE_LIMIT_RESET_MAX: process.env.RATE_LIMIT_RESET_MAX,
    RATE_LIMIT_BOOKING_MAX: process.env.RATE_LIMIT_BOOKING_MAX,
    RATE_LIMIT_API_MAX: process.env.RATE_LIMIT_API_MAX,
  };

  beforeEach(() => {
    activeMockDb = createInMemoryPrisma();
    setMailTransportForTest(null);
    delete process.env.CORS_ALLOWED_ORIGINS;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_SECURE;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_FROM;
    delete process.env.APP_BASE_URL;
    delete process.env.DESK_HELPLINE_PHONE;
    delete process.env.DESK_HOURS;
    delete process.env.RATE_LIMIT_AUTH_MAX;
    delete process.env.RATE_LIMIT_RESET_MAX;
    delete process.env.RATE_LIMIT_BOOKING_MAX;
    delete process.env.RATE_LIMIT_API_MAX;
  });

  afterEach(() => {
    setMailTransportForTest(null);
    for (const [key, val] of Object.entries(originalEnvSnapshot)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });

  describe('1. Helmet Security Headers, Strict CORS, Payload Limits & Clean Health Check', () => {
    it('sets production Helmet security headers, hides X-Powered-By, and serves sanitized /api/health', async () => {
      const res = await request(app).get('/api/health');

      expect(res.status).toBe(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(res.headers['content-security-policy']).toBeDefined();
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");

      // Health payload reports service + DB status cleanly without leaking secrets or connection strings
      expect(res.body.success).toBe(true);
      expect(res.body.status).toBe('ok');
      expect(res.body.database).toBe('in_memory');
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('postgresql://');
      expect(serialized).not.toContain('JWT_SECRET');
    });

    it('enforces explicit CORS allowlist with credentials and rejects unauthorized origins cleanly', async () => {
      process.env.CORS_ALLOWED_ORIGINS =
        'https://sports.kannurpolice.kerala.gov.in,http://localhost:5173';

      const allowedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://sports.kannurpolice.kerala.gov.in');
      expect(allowedRes.status).toBe(200);
      expect(allowedRes.headers['access-control-allow-origin']).toBe(
        'https://sports.kannurpolice.kerala.gov.in'
      );
      expect(allowedRes.headers['access-control-allow-credentials']).toBe('true');

      const blockedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://malicious-attacker.example.com');
      expect(blockedRes.status).toBe(403);
      expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
      expect(blockedRes.body.errorCode).toBe('CORS_ORIGIN_NOT_ALLOWED');
    });

    it('rejects oversized JSON request bodies exceeding the 100kb limit with HTTP 413', async () => {
      const hugePayload = { username: 'priya_mohan', password: 'A'.repeat(120 * 1024) };
      const res = await request(app).post('/api/auth/login').send(hugePayload);
      expect(res.status).toBe(413);
      expect(res.body.errorCode).toBe('PAYLOAD_TOO_LARGE');
    });
  });

  describe('2. Rate Limiting & Brute-Force Protection (HTTP 429 + Retry-After)', () => {
    it('enforces authLimiter on /api/auth/login returning HTTP 429 with Retry-After after 10 burst requests', async () => {
      const testBucket = `auth-burst-${Date.now()}`;

      for (let i = 0; i < 10; i += 1) {
        const res = await request(app)
          .post('/api/auth/login')
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-key', testBucket)
          .send({ username: 'unknown_user', password: 'WrongPassword1' });
        expect(res.status).toBe(401);
      }

      const throttled = await request(app)
        .post('/api/auth/login')
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-key', testBucket)
        .send({ username: 'unknown_user', password: 'WrongPassword1' });

      expect(throttled.status).toBe(429);
      expect(throttled.headers['retry-after']).toBeDefined();
      expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
      expect(throttled.body.success).toBe(false);
      expect(throttled.body.errorCode).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('enforces passwordResetLimiter on /api/auth/forgot-password returning HTTP 429 after 5 burst requests', async () => {
      process.env.SMTP_HOST = 'smtp.kannurpolice.local';
      process.env.SMTP_FROM = 'sports-noreply@kannurpolice.kerala.gov.in';
      setMailTransportForTest({ sendMail: vi.fn().mockResolvedValue({ messageId: 'ok' }) });

      const testBucket = `forgot-burst-${Date.now()}`;

      for (let i = 0; i < 5; i += 1) {
        const res = await request(app)
          .post('/api/auth/forgot-password')
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-key', testBucket)
          .send({ email: 'nobody@example.org' });
        expect(res.status).toBe(200);
      }

      const throttled = await request(app)
        .post('/api/auth/forgot-password')
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-key', testBucket)
        .send({ email: 'nobody@example.org' });

      expect(throttled.status).toBe(429);
      expect(throttled.headers['retry-after']).toBeDefined();
      expect(throttled.body.errorCode).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('never triggers booking/checkout 429 on repeated GET slot availability, facility, my-bookings, or receipt fetches', async () => {
      const loginRes = await loginWith('priya_mohan', 'PriyaSports@2026!');
      expect(loginRes.status).toBe(200);
      const priyaCookie = loginRes.headers['set-cookie'];

      const ipBucket = `get-browse-${Date.now()}`;
      const userScope = `get-browse-user-${Date.now()}`;
      const browseDates = [
        '2026-12-15',
        '2026-12-16',
        '2026-12-17',
        '2026-12-18',
        '2026-12-19',
        '2026-12-20',
      ];

      // 36+ consecutive GET requests across slot browsing, summaries, bookings, memberships, and receipts
      // (exceeding RATE_LIMIT_BOOKING_MAX=30) must ALL pass under generalApiLimiter (600) and never 429
      for (let i = 0; i < 36; i += 1) {
        const date = browseDates[i % browseDates.length];
        const slotRes = await request(app)
          .get(`/api/facilities/POLICE_TURF/slots?date=${date}`)
          .set('Cookie', priyaCookie)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-key', ipBucket)
          .set('x-rate-limit-test-scope', userScope);
        expect(slotRes.status).toBe(200);
        expect(slotRes.headers['ratelimit-limit']).toBe('600');
      }

      const readEndpoints = [
        '/api/facilities',
        '/api/facilities/POLICE_TURF/availability-summary?start_date=2026-12-15&days=7',
        '/api/bookings/my',
        '/api/memberships/my',
        '/api/payments/my',
      ];
      for (const endpoint of readEndpoints) {
        const res = await request(app)
          .get(endpoint)
          .set('Cookie', priyaCookie)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-key', ipBucket)
          .set('x-rate-limit-test-scope', userScope);
        expect(res.status).toBe(200);
        expect(res.headers['ratelimit-limit']).toBe('600');
      }

      // Confirm zero booking/checkout quota was consumed by any of the 41 read-only GET calls above
      const firstReserve = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', priyaCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-key', ipBucket)
        .set('x-rate-limit-test-scope', userScope)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: '2026-12-15',
          start_time: '16:00',
          duration_hours: 1,
          court_partition: 'FULL',
        });

      expect(firstReserve.status).toBe(201);
      expect(firstReserve.headers['ratelimit-limit']).toBe('30');
      expect(firstReserve.headers['ratelimit-remaining']).toBe('29');
    });

    it('enforces dedicated gateVerifyLimiter (120 req/15m in production) on GET /api/admin/verify-pass', async () => {
      const adminLogin = await loginWith('insp_rajeev', 'KcpAdmin@2026!');
      expect(adminLogin.status).toBe(200);
      const adminCookie = adminLogin.headers['set-cookie'];

      const res = await request(app)
        .get('/api/admin/verify-pass?qr=KCP-TEST-GATE-TOKEN')
        .set('Cookie', adminCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-key', `gate-ip-${Date.now()}`)
        .set('x-rate-limit-test-scope', `gate-user-${Date.now()}`);

      expect(res.status).not.toBe(429);
      expect(res.headers['ratelimit-limit']).toBe('120');
      expect(res.headers['ratelimit-remaining']).toBe('119');
    });

    it('enforces dedicated changePasswordLimiter (10 req/15m per user), adminActionLimiter on user/receipt mutations, and webhookLimiter (300/1m) without leaking static 100 KB size copy in 413', async () => {
      const adminRes = await loginWith('insp_rajeev', 'KcpAdmin@2026!');
      const memberRes = await loginWith('priya_mohan', 'PriyaSports@2026!');
      const otherMemberRes = await loginWith('arjun_menon', 'ArjunSports@2026!');
      expect(adminRes.status).toBe(200);
      expect(memberRes.status).toBe(200);
      expect(otherMemberRes.status).toBe(200);

      const adminCookie = adminRes.headers['set-cookie'];
      const memberCookie = memberRes.headers['set-cookie'];
      const otherCookie = otherMemberRes.headers['set-cookie'];
      const scope = `chg-pw-scope-${Date.now()}`;

      // 1. changePasswordLimiter allows 10/15m per authenticated user and blocks 11th
      for (let i = 0; i < 10; i += 1) {
        const res = await request(app)
          .post('/api/auth/change-password')
          .set('Cookie', memberCookie)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', scope)
          .send({
            current_password: 'WrongCurrentPassword!',
            new_password: 'NewStrongPass@2027!',
          });
        expect(res.status).toBe(400);
        expect(res.body.errorCode).toBe('INVALID_CURRENT_PASSWORD');
        expect(res.headers['ratelimit-limit']).toBe('10');
      }

      const throttledChange = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', memberCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-scope', scope)
        .send({
          current_password: 'WrongCurrentPassword!',
          new_password: 'NewStrongPass@2027!',
        });
      expect(throttledChange.status).toBe(429);
      expect(throttledChange.headers['retry-after']).toBeDefined();
      expect(throttledChange.body.errorCode).toBe('RATE_LIMIT_EXCEEDED');

      // Other user on same IP retains full changePasswordLimiter quota
      const otherChange = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', otherCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-scope', scope)
        .send({
          current_password: 'WrongCurrentPassword!',
          new_password: 'NewStrongPass@2027!',
        });
      expect(otherChange.status).toBe(400);
      expect(otherChange.body.errorCode).toBe('INVALID_CURRENT_PASSWORD');
      expect(otherChange.headers['ratelimit-limit']).toBe('10');
      expect(otherChange.headers['ratelimit-remaining']).toBe('9');

      // 2. adminActionLimiter covers user moderation, admin password reset, and office receipt mutations
      const dummyId = '00000000-0000-4000-8000-000000000099';
      const adminScope = `admin-act-${Date.now()}`;
      const statusRes = await request(app)
        .patch(`/api/admin/users/${dummyId}/status`)
        .set('Cookie', adminCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-scope', adminScope)
        .send({ account_status: 'SUSPENDED', reason: 'Quota check' });
      expect(statusRes.headers['ratelimit-limit']).toBe('30');

      const resetRes = await request(app)
        .post(`/api/admin/users/${dummyId}/reset-password`)
        .set('Cookie', adminCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-scope', adminScope)
        .send({ reason: 'Quota check' });
      expect(resetRes.headers['ratelimit-limit']).toBe('30');

      const receiptRes = await request(app)
        .post('/api/admin/payments/office-receipt')
        .set('Cookie', adminCookie)
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-scope', adminScope)
        .send({ reference_type: 'SLOT_BOOKING', reference_id: dummyId });
      expect(receiptRes.headers['ratelimit-limit']).toBe('30');

      // 3. webhookLimiter enforces 300/min ceiling per IP
      const webhookRes = await request(app)
        .post('/api/payments/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-enable-rate-limit-test', 'true')
        .set('x-rate-limit-test-key', `wh-ip-${Date.now()}`)
        .send(JSON.stringify({ event: 'payment.captured' }));
      expect(webhookRes.headers['ratelimit-limit']).toBe('300');
      expect(webhookRes.headers['ratelimit-remaining']).toBe('299');

      // 4. Generic 413 message does not hardcode "(100 KB)"
      const hugePayload = { username: 'priya_mohan', password: 'A'.repeat(120 * 1024) };
      const tooLargeRes = await request(app).post('/api/auth/login').send(hugePayload);
      expect(tooLargeRes.status).toBe(413);
      expect(tooLargeRes.body.errorCode).toBe('PAYLOAD_TOO_LARGE');
      expect(tooLargeRes.body.message).not.toContain('100 KB');
    });

    it('throttles genuine POST booking/checkout bursts per authenticated user without blocking another user sharing the same IP', async () => {
      const previousTrustProxy = app.get('trust proxy');
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        // Simulate single Nginx reverse proxy hop in production (`TRUST_PROXY=1`)
        app.set('trust proxy', parseTrustProxy('1'));

        const priyaLogin = await loginWith('priya_mohan', 'PriyaSports@2026!');
        const arjunLogin = await loginWith('arjun_menon', 'ArjunSports@2026!');
        expect(priyaLogin.status).toBe(200);
        expect(arjunLogin.status).toBe(200);

        const priyaCookie = priyaLogin.headers['set-cookie'];
        const arjunCookie = arjunLogin.headers['set-cookie'];
        const sharedComplexIp = '203.0.113.77';
        const testScope = `shared-nat-${Date.now()}`;

        // User A bursts 30 mutating POST /api/bookings/reserve requests from shared Sports Complex Wi-Fi IP
        for (let i = 0; i < 30; i += 1) {
          const res = await request(app)
            .post('/api/bookings/reserve')
            .set('Cookie', priyaCookie)
            .set('X-Forwarded-For', sharedComplexIp)
            .set('x-enable-rate-limit-test', 'true')
            .set('x-rate-limit-test-scope', testScope)
            .send({
              facility_code: 'POLICE_TURF',
              booking_date: '2026-12-16',
              start_time: '16:00',
              duration_hours: 1,
              court_partition: 'FULL',
            });
          expect(res.status).not.toBe(429);
        }

        // User A's 31st mutating booking request is strictly blocked with 429 + RateLimit-* + Retry-After
        const priyaThrottled = await request(app)
          .post('/api/bookings/reserve')
          .set('Cookie', priyaCookie)
          .set('X-Forwarded-For', sharedComplexIp)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', testScope)
          .send({
            facility_code: 'POLICE_TURF',
            booking_date: '2026-12-16',
            start_time: '17:00',
            duration_hours: 1,
            court_partition: 'FULL',
          });

        expect(priyaThrottled.status).toBe(429);
        expect(priyaThrottled.headers['ratelimit-limit']).toBe('30');
        expect(priyaThrottled.headers['ratelimit-remaining']).toBe('0');
        expect(priyaThrottled.headers['retry-after']).toBeDefined();
        expect(Number(priyaThrottled.headers['retry-after'])).toBeGreaterThan(0);
        expect(priyaThrottled.body.success).toBe(false);
        expect(priyaThrottled.body.errorCode).toBe('RATE_LIMIT_EXCEEDED');
        expect(priyaThrottled.body.retryAfterSeconds).toBeGreaterThan(0);

        // User A's POST /api/payments/settle shares the per-user checkout limiter -> 429,
        // while User A's read-only GET /api/payments/my still returns 200 cleanly
        const priyaSettleThrottled = await request(app)
          .post('/api/payments/settle')
          .set('Cookie', priyaCookie)
          .set('X-Forwarded-For', sharedComplexIp)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', testScope)
          .send({ reference_type: 'SLOT_BOOKING', reference_id: '00000000-0000-4000-8000-000000000001' });
        expect(priyaSettleThrottled.status).toBe(429);

        const priyaReceiptsGet = await request(app)
          .get('/api/payments/my')
          .set('Cookie', priyaCookie)
          .set('X-Forwarded-For', sharedComplexIp)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', testScope);
        expect(priyaReceiptsGet.status).toBe(200);

        // User B on the EXACT SAME shared Wi-Fi / Office NAT IP is NOT locked out (keyed by user:<id>)
        const arjunBooking = await request(app)
          .post('/api/bookings/reserve')
          .set('Cookie', arjunCookie)
          .set('X-Forwarded-For', sharedComplexIp)
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', testScope)
          .send({
            facility_code: 'POLICE_TURF',
            booking_date: '2026-12-17',
            start_time: '16:00',
            duration_hours: 1,
            court_partition: 'FULL',
          });
        expect(arjunBooking.status).toBe(201);
        expect(arjunBooking.headers['ratelimit-limit']).toBe('30');
        expect(arjunBooking.headers['ratelimit-remaining']).toBe('29');

        // Confirm zero express-rate-limit validation warnings/errors were emitted
        const allLogged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].map((args) =>
          args.map(String).join(' ')
        );
        expect(allLogged.some((msg) => msg.includes('ERR_ERL_') || msg.includes('WRN_ERL_'))).toBe(
          false
        );
      } finally {
        app.set('trust proxy', previousTrustProxy);
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('handles TRUST_PROXY=0 (local dev) vs TRUST_PROXY=1 (Nginx), user/IP key fallback, and dev vs prod rate-limit env defaults cleanly', async () => {
      // 1. parseTrustProxy covers local 127.0.0.1 dev (`0`) and Nginx production (`1`) safely
      expect(parseTrustProxy(undefined)).toBe(false);
      expect(parseTrustProxy('')).toBe(false);
      expect(parseTrustProxy('0')).toBe(false);
      expect(parseTrustProxy('false')).toBe(false);
      expect(parseTrustProxy('1')).toBe(1);
      expect(parseTrustProxy('true')).toBe(1); // Safe single hop, never permissive boolean `true`
      expect(parseTrustProxy('2')).toBe(2);
      expect(parseTrustProxy('loopback')).toBe('loopback');

      // 2. Environment-aware rate-limit defaults preserve strict production caps & respect higher dev .env overrides
      expect(PROD_RATE_LIMIT_DEFAULTS.api).toBe(600);
      expect(DEV_RATE_LIMIT_DEFAULTS.api).toBe(2000);
      expect(resolveRateLimits({ NODE_ENV: 'production' })).toEqual(PROD_RATE_LIMIT_DEFAULTS);
      expect(resolveRateLimits({ NODE_ENV: 'development' })).toEqual(DEV_RATE_LIMIT_DEFAULTS);
      expect(
        resolveRateLimits({
          NODE_ENV: 'development',
          RATE_LIMIT_BOOKING_MAX: '250',
          RATE_LIMIT_API_MAX: '2000',
        })
      ).toEqual({
        auth: DEV_RATE_LIMIT_DEFAULTS.auth,
        reset: DEV_RATE_LIMIT_DEFAULTS.reset,
        booking: 250,
        api: 2000,
      });

      // 3. Key generators: authenticated booking requests use `user:<id>`; unauthenticated falls back to normalized IP
      const mockAuthReq = {
        user: { id: 'user-abc-123' },
        ip: '::ffff:203.0.113.50',
        headers: {},
        socket: { remoteAddress: '::ffff:203.0.113.50' },
      } as any;
      const mockAnonReq = {
        ip: '::ffff:127.0.0.1',
        headers: {},
        socket: { remoteAddress: '::ffff:127.0.0.1' },
      } as any;

      expect(resolveBookingRateLimitKey(mockAuthReq)).toBe('user:user-abc-123');
      expect(resolveBookingRateLimitKey(mockAnonReq)).toBe('ip:127.0.0.1');
      expect(resolveIpRateLimitKey(mockAnonReq)).toBe('127.0.0.1');

      // 4. Local dev mode (`TRUST_PROXY=0`) ignores spoofed X-Forwarded-For without express-rate-limit warnings
      //    and dynamically respects configured RATE_LIMIT_BOOKING_MAX overrides with RateLimit-* + Retry-After
      const previousTrustProxy = app.get('trust proxy');
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        app.set('trust proxy', parseTrustProxy('0'));
        process.env.RATE_LIMIT_BOOKING_MAX = '3';

        const priyaLogin = await loginWith('priya_mohan', 'PriyaSports@2026!');
        const priyaCookie = priyaLogin.headers['set-cookie'];
        const scope = `dynamic-override-${Date.now()}`;

        for (let i = 0; i < 3; i += 1) {
          const res = await request(app)
            .post('/api/bookings/reserve')
            .set('Cookie', priyaCookie)
            .set('X-Forwarded-For', `198.51.100.${i + 10}`)
            .set('x-enable-rate-limit-test', 'true')
            .set('x-rate-limit-test-scope', scope)
            .send({
              facility_code: 'POLICE_TURF',
              booking_date: '2026-12-18',
              start_time: '16:00',
              duration_hours: 1,
              court_partition: 'FULL',
            });
          expect(res.status).not.toBe(429);
          expect(res.headers['ratelimit-limit']).toBe('3');
        }

        const fourth = await request(app)
          .post('/api/bookings/reserve')
          .set('Cookie', priyaCookie)
          .set('X-Forwarded-For', '198.51.100.99')
          .set('x-enable-rate-limit-test', 'true')
          .set('x-rate-limit-test-scope', scope)
          .send({
            facility_code: 'POLICE_TURF',
            booking_date: '2026-12-18',
            start_time: '17:00',
            duration_hours: 1,
            court_partition: 'FULL',
          });
        expect(fourth.status).toBe(429);
        expect(fourth.headers['ratelimit-limit']).toBe('3');
        expect(fourth.headers['retry-after']).toBeDefined();
        expect(fourth.body.errorCode).toBe('RATE_LIMIT_EXCEEDED');

        // 5. Verify IP-keyed authLimiter with TRUST_PROXY=0 (ignores spoofed XFF) vs TRUST_PROXY=1 (reads Nginx XFF)
        process.env.RATE_LIMIT_AUTH_MAX = '2';
        await authLimiter.resetKey('127.0.0.1');
        await generalApiLimiter.resetKey('127.0.0.1');

        // With TRUST_PROXY=0, rotating spoofed X-Forwarded-For headers still bucket to 127.0.0.1 -> 3rd gets 429
        for (let i = 0; i < 2; i += 1) {
          const res = await request(app)
            .post('/api/auth/login')
            .set('X-Forwarded-For', `198.51.100.${i + 1}`)
            .set('x-enable-rate-limit-test', 'true')
            .send({ username: 'unknown_user', password: 'WrongPassword1' });
          expect(res.status).toBe(401);
        }
        const blockedLocalSpoof = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '198.51.100.99')
          .set('x-enable-rate-limit-test', 'true')
          .send({ username: 'unknown_user', password: 'WrongPassword1' });
        expect(blockedLocalSpoof.status).toBe(429);

        // With TRUST_PROXY=1 (Nginx), distinct forwarded client IPs get isolated buckets
        app.set('trust proxy', parseTrustProxy('1'));
        const nginxClientA = `198.51.100.151`;
        const nginxClientB = `198.51.100.152`;
        await authLimiter.resetKey(nginxClientA);
        await authLimiter.resetKey(nginxClientB);

        for (let i = 0; i < 2; i += 1) {
          const res = await request(app)
            .post('/api/auth/login')
            .set('X-Forwarded-For', nginxClientA)
            .set('x-enable-rate-limit-test', 'true')
            .send({ username: 'unknown_user', password: 'WrongPassword1' });
          expect(res.status).toBe(401);
        }
        const blockedClientA = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nginxClientA)
          .set('x-enable-rate-limit-test', 'true')
          .send({ username: 'unknown_user', password: 'WrongPassword1' });
        expect(blockedClientA.status).toBe(429);

        const allowedClientB = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nginxClientB)
          .set('x-enable-rate-limit-test', 'true')
          .send({ username: 'unknown_user', password: 'WrongPassword1' });
        expect(allowedClientB.status).toBe(401);

        const allLogged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].map((args) =>
          args.map(String).join(' ')
        );
        expect(allLogged.some((msg) => msg.includes('ERR_ERL_') || msg.includes('WRN_ERL_'))).toBe(
          false
        );
      } finally {
        await authLimiter.resetKey('127.0.0.1');
        await generalApiLimiter.resetKey('127.0.0.1');
        app.set('trust proxy', previousTrustProxy);
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });
  });

  describe('3. HttpOnly Cookie Sessions, Bearer Compatibility & Instant Server-Side Logout Revocation', () => {
    it('issues HttpOnly SameSite=Lax cookie on login, accepts Bearer token, and immediately revokes prior tokens on logout', async () => {
      const loginRes = await loginWith('priya_mohan', 'PriyaSports@2026!');
      expect(loginRes.status).toBe(200);

      const cookies = loginRes.headers['set-cookie'];
      expect(cookies).toBeDefined();
      const cookieHeader = Array.isArray(cookies) ? cookies[0] : cookies;
      expect(cookieHeader).toContain('kcp_session=');
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('SameSite=Lax');

      const rawJwt = extractCookieToken(cookies);
      expect(rawJwt.split('.').length).toBe(3);

      // Confirm Bearer token fallback works alongside HttpOnly cookie
      const meBearerBefore = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${rawJwt}`);
      expect(meBearerBefore.status).toBe(200);
      expect(meBearerBefore.body.data.user.username).toBe('priya_mohan');

      // Server-side logout increments token_version and clears cookie
      const logoutRes = await request(app).post('/api/auth/logout').set('Cookie', cookies);
      expect(logoutRes.status).toBe(200);

      // Previously captured HttpOnly cookie is immediately rejected (401 SESSION_REVOKED)
      const replayCookieRes = await request(app).get('/api/auth/me').set('Cookie', cookies);
      expect(replayCookieRes.status).toBe(401);
      expect(replayCookieRes.body.errorCode).toBe('SESSION_REVOKED');

      // Previously captured Bearer JWT is ALSO immediately rejected (401 SESSION_REVOKED)
      const replayBearerRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${rawJwt}`);
      expect(replayBearerRes.status).toBe(401);
      expect(replayBearerRes.body.errorCode).toBe('SESSION_REVOKED');
    });
  });

  describe('4. Strong Password Policy, Uniform Generic Login Error & Zero Secret Leaks', () => {
    it('rejects weak passwords on registration (length, uppercase, lowercase, number)', async () => {
      const weakPasswords = ['Short1A', 'alllowercase123', 'ALLUPPERCASE123', 'NoNumbersHere!'];

      for (let i = 0; i < weakPasswords.length; i += 1) {
        const res = await request(app)
          .post('/api/auth/register')
          .send({
            username: `weak_user_${i}`,
            full_name: `Weak Test User ${i}`,
            password: weakPasswords[i],
            role: 'PUBLIC',
          });
        expect(res.status).toBe(400);
        expect(res.body.errorCode).toBe('VALIDATION_ERROR');
      }
    });

    it('returns one uniform generic login error ("Invalid email or password") and never leaks password_hash', async () => {
      const unknownUserRes = await loginWith('nonexistent_account', 'SomePass123!');
      const wrongPassRes = await loginWith('priya_mohan', 'WrongPassword123!');

      expect(unknownUserRes.status).toBe(401);
      expect(wrongPassRes.status).toBe(401);
      expect(unknownUserRes.body.message).toBe('Invalid email or password');
      expect(wrongPassRes.body.message).toBe('Invalid email or password');
      expect(unknownUserRes.body.errorCode).toBe('INVALID_CREDENTIALS');
      expect(wrongPassRes.body.errorCode).toBe('INVALID_CREDENTIALS');

      // Confirm salted bcrypt hash cost >= 10 in storage and zero leakage in API responses
      const regRes = await request(app).post('/api/auth/register').send({
        username: 'secure_runner',
        full_name: 'Secure Runner',
        email: 'secure.runner@example.org',
        password: 'StrongPass2026!',
        role: 'PUBLIC',
      });
      expect(regRes.status).toBe(201);
      expect(JSON.stringify(regRes.body)).not.toContain('password_hash');
      expect(JSON.stringify(regRes.body)).not.toContain('token_hash');

      const stored = await activeMockDb.user.findUnique({ where: { username: 'secure_runner' } });
      expect(stored.password_hash).toMatch(/^\$2[aby]\$(1[0-9]|2[0-9])\$/);
    });
  });

  describe('5. Admin-Only Desk Password Reset, Mandatory Password Replacement & Immutable Audit Log', () => {
    it('enforces STAFF_ADMIN RBAC, issues one-time temp password, revokes prior sessions, blocks booking until password changed, and writes immutable Audit Log', async () => {
      const priya = await activeMockDb.user.findUnique({ where: { username: 'priya_mohan' } });
      expect(priya).toBeTruthy();

      // 1. Member signs in and obtains an active session
      const priyaOldLogin = await loginWith('priya_mohan', 'PriyaSports@2026!');
      expect(priyaOldLogin.status).toBe(200);
      const priyaOldCookie = priyaOldLogin.headers['set-cookie'];

      // 2. Non-admin (PUBLIC) cannot call desk reset -> 403
      const nonAdminReset = await request(app)
        .post(`/api/admin/users/${priya.id}/reset-password`)
        .set('Cookie', priyaOldCookie)
        .send({});
      expect(nonAdminReset.status).toBe(403);
      expect(nonAdminReset.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

      // 3. Unauthenticated cannot call desk reset -> 401
      const unauthReset = await request(app)
        .post(`/api/admin/users/${priya.id}/reset-password`)
        .send({});
      expect(unauthReset.status).toBe(401);

      // 4. STAFF_ADMIN performs Desk Password Reset
      const adminLogin = await loginWith('insp_rajeev', 'KcpAdmin@2026!');
      expect(adminLogin.status).toBe(200);
      const adminCookie = adminLogin.headers['set-cookie'];

      const resetRes = await request(app)
        .post(`/api/admin/users/${priya.id}/reset-password`)
        .set('Cookie', adminCookie)
        .send({ reason: 'Member verified in person at Kannur Sports Cell counter' });

      expect(resetRes.status).toBe(200);
      expect(resetRes.body.data.user.must_change_password).toBe(true);
      expect(resetRes.body.data.user.password_hash).toBeUndefined();

      const tempPassword: string = resetRes.body.data.temporary_password;
      expect(tempPassword).toMatch(/^KCP-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
      expect(isStrongPassword(tempPassword)).toBe(true);

      // 5. Old member session is immediately revoked (401 SESSION_REVOKED)
      const oldSessionMe = await request(app).get('/api/auth/me').set('Cookie', priyaOldCookie);
      expect(oldSessionMe.status).toBe(401);
      expect(oldSessionMe.body.errorCode).toBe('SESSION_REVOKED');

      // 6. Member signs in with temporary password -> must_change_password === true
      const tempLogin = await loginWith('priya_mohan', tempPassword);
      expect(tempLogin.status).toBe(200);
      expect(tempLogin.body.data.user.must_change_password).toBe(true);
      const tempCookie = tempLogin.headers['set-cookie'];

      // 7. Booking action is blocked while must_change_password === true (403 PASSWORD_CHANGE_REQUIRED)
      const blockedReserve = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', tempCookie)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: '2026-12-15',
          start_time: '16:00',
          duration_hours: 1,
          court_partition: 'FULL',
        });
      expect(blockedReserve.status).toBe(403);
      expect(blockedReserve.body.errorCode).toBe('PASSWORD_CHANGE_REQUIRED');

      // 8. Member replaces password via /api/auth/change-password
      const changeRes = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', tempCookie)
        .send({
          current_password: tempPassword,
          new_password: 'PriyaNewStrong@2027',
        });
      expect(changeRes.status).toBe(200);
      expect(changeRes.body.data.user.must_change_password).toBe(false);
      expect(changeRes.body.data.user.password_hash).toBeUndefined();

      const freshCookie = changeRes.headers['set-cookie'];
      expect(freshCookie).toBeDefined();

      // Old pre-change cookie is revoked
      const staleAfterChange = await request(app).get('/api/auth/me').set('Cookie', tempCookie);
      expect(staleAfterChange.status).toBe(401);

      // Fresh cookie works and booking is now permitted
      const unblockedReserve = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', freshCookie)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: '2026-12-15',
          start_time: '16:00',
          duration_hours: 1,
          court_partition: 'FULL',
        });
      expect(unblockedReserve.status).toBe(201);

      // 9. Verify immutable ADMIN_PASSWORD_RESET entry in Audit Log (and temp password is NOT logged)
      const auditRes = await request(app)
        .get('/api/admin/audit-logs?action_category=ADMIN_PASSWORD_RESET')
        .set('Cookie', adminCookie);
      expect(auditRes.status).toBe(200);
      expect(auditRes.body.data.audit_logs.length).toBe(1);
      const auditEntry = auditRes.body.data.audit_logs[0];
      expect(auditEntry.action_category).toBe('ADMIN_PASSWORD_RESET');
      expect(auditEntry.target_ref_id).toBe(priya.id);
      expect(JSON.stringify(auditEntry)).not.toContain(tempPassword);
    });
  });

  describe('6. Pluggable SMTP Self-Service Forgot Password & Single-Use Reset Tokens', () => {
    it('handles unconfigured SMTP gracefully via /recovery-config and 503 on /forgot-password', async () => {
      const cfgRes = await request(app).get('/api/auth/recovery-config');
      expect(cfgRes.status).toBe(200);
      expect(cfgRes.body.smtp_enabled).toBe(false);
      expect(cfgRes.body.data.smtp_enabled).toBe(false);
      expect(cfgRes.body.data.desk_phone).toBeTruthy();
      expect(cfgRes.body.data.desk_hours).toBeTruthy();

      const forgotRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'priya.mohan@example.org' });
      expect(forgotRes.status).toBe(503);
      expect(forgotRes.body.errorCode).toBe('SMTP_NOT_CONFIGURED');
      expect(forgotRes.body.message).toContain('Office Desk');
    });

    it('sends single-use SHA-256 hashed 15-min reset link when SMTP is configured, prevents enumeration, rejects expiry & replay', async () => {
      process.env.SMTP_HOST = 'smtp.kannurpolice.local';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_FROM = 'sports-noreply@kannurpolice.kerala.gov.in';
      process.env.APP_BASE_URL = 'https://sports.kannurpolice.kerala.gov.in';

      const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'mock-msg-1' });
      setMailTransportForTest({ sendMail: sendMailMock });

      const cfgRes = await request(app).get('/api/auth/recovery-config');
      expect(cfgRes.status).toBe(200);
      expect(cfgRes.body.smtp_enabled).toBe(true);

      // 1. Unknown email gets identical generic HTTP 200 and sends zero emails
      const unknownForgot = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'does.not.exist@example.org' });
      expect(unknownForgot.status).toBe(200);
      expect(unknownForgot.body.message).toBe(
        'If an account exists with this email, a password reset link has been sent.'
      );
      expect(sendMailMock).not.toHaveBeenCalled();

      // 2. Active member login before reset (to confirm old session is revoked after reset)
      const oldLogin = await loginWith('priya_mohan', 'PriyaSports@2026!');
      const oldCookie = oldLogin.headers['set-cookie'];

      // 3. Known email gets the exact same generic HTTP 200 (never exposes token in response)
      const knownForgot = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'priya.mohan@example.org' });
      expect(knownForgot.status).toBe(200);
      expect(knownForgot.body.message).toBe(unknownForgot.body.message);
      expect(JSON.stringify(knownForgot.body)).not.toContain('token');

      expect(sendMailMock).toHaveBeenCalledTimes(1);
      const sentMail = sendMailMock.mock.calls[0][0];
      expect(sentMail.from).toBe('sports-noreply@kannurpolice.kerala.gov.in');
      expect(sentMail.to).toBe('priya.mohan@example.org');

      const tokenMatch = String(sentMail.text).match(
        /https:\/\/sports\.kannurpolice\.kerala\.gov\.in\/reset-password\?token=([a-f0-9]{64})/
      );
      expect(tokenMatch).not.toBeNull();
      const rawToken = tokenMatch![1];

      // 4. Verify ONLY SHA-256 hash is stored in PasswordResetToken with ~15 min TTL
      const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const storedTokens = await activeMockDb.passwordResetToken.findMany({});
      expect(storedTokens.length).toBe(1);
      expect(storedTokens[0].token_hash).toBe(expectedHash);
      expect(storedTokens[0].token_hash).not.toBe(rawToken);
      expect(storedTokens[0].used_at).toBeNull();

      const ttlMs =
        new Date(storedTokens[0].expires_at).getTime() -
        new Date(storedTokens[0].created_at).getTime();
      expect(ttlMs).toBeGreaterThanOrEqual(14 * 60 * 1000);
      expect(ttlMs).toBeLessThanOrEqual(16 * 60 * 1000);

      // 5. Simulate an expired token and assert rejection
      await activeMockDb.passwordResetToken.update({
        where: { id: storedTokens[0].id },
        data: { expires_at: new Date(Date.now() - 60_000) },
      });
      const expiredAttempt = await request(app).post('/api/auth/reset-password').send({
        token: rawToken,
        new_password: 'ResetStrong@2027',
      });
      expect(expiredAttempt.status).toBe(400);
      expect(expiredAttempt.body.errorCode).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');

      // 6. Request a fresh token and complete reset cleanly
      const secondForgot = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'priya.mohan@example.org' });
      expect(secondForgot.status).toBe(200);
      expect(sendMailMock).toHaveBeenCalledTimes(2);
      const secondTokenMatch = String(sendMailMock.mock.calls[1][0].text).match(
        /token=([a-f0-9]{64})/
      );
      const freshRawToken = secondTokenMatch![1];

      const resetRes = await request(app).post('/api/auth/reset-password').send({
        token: freshRawToken,
        new_password: 'ResetStrong@2027',
      });
      expect(resetRes.status).toBe(200);
      expect(JSON.stringify(resetRes.body)).not.toContain('password_hash');
      expect(JSON.stringify(resetRes.body)).not.toContain('token_hash');

      // 7. Replay of already-used token is strictly rejected
      const replayRes = await request(app).post('/api/auth/reset-password').send({
        token: freshRawToken,
        new_password: 'AnotherStrong@2027',
      });
      expect(replayRes.status).toBe(400);
      expect(replayRes.body.errorCode).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');

      // 8. Old session cookie was revoked by token_version increment; new password logs in
      const staleSession = await request(app).get('/api/auth/me').set('Cookie', oldCookie);
      expect(staleSession.status).toBe(401);

      const newLogin = await loginWith('priya.mohan@example.org', 'ResetStrong@2027');
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.data.user.username).toBe('priya_mohan');
      expect(newLogin.body.data.user.must_change_password).toBe(false);
    });
  });

  describe('7. Fail-Fast Production Environment Validator (validateProductionEnv)', () => {
    const validProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      JWT_SECRET: '9c84a7b3e1f2d5094c6e71a8b20f4e93c71a5d2e8f6b4a90c1d3e5f7a8b9c0d1',
      DATABASE_URL:
        'postgresql://kcp_app_user:StrongLocalPass2026!@127.0.0.1:5432/kcp_sports_db?schema=public',
      CORS_ALLOWED_ORIGINS: 'https://sports.kannurpolice.kerala.gov.in',
    };

    it('passes on a valid production configuration and skips strict checks in development/test', () => {
      const result = validateProductionEnv(validProdEnv);
      expect(result.valid).toBe(true);
      expect(result.corsAllowedOrigins).toEqual(['https://sports.kannurpolice.kerala.gov.in']);

      expect(() => validateProductionEnv({ NODE_ENV: 'development' })).not.toThrow();
      expect(() => validateProductionEnv({ NODE_ENV: 'test' })).not.toThrow();
    });

    it('fails fast in production on missing, short, or dev/placeholder JWT_SECRET', () => {
      expect(() =>
        validateProductionEnv({ ...validProdEnv, JWT_SECRET: '' })
      ).toThrow(/JWT_SECRET/);

      expect(() =>
        validateProductionEnv({ ...validProdEnv, JWT_SECRET: 'too-short-secret' })
      ).toThrow(/at least 32 characters/);

      expect(() =>
        validateProductionEnv({ ...validProdEnv, JWT_SECRET: DEV_DEFAULT_JWT_SECRET })
      ).toThrow(/placeholder|development/i);

      expect(() =>
        validateProductionEnv({
          ...validProdEnv,
          JWT_SECRET: 'replace-with-64-byte-cryptographically-random-hex-secret-on-premise',
        })
      ).toThrow(/placeholder|development/i);
    });

    it('fails fast in production when DATABASE_URL is missing (blocking silent inMemoryDb fallback)', () => {
      expect(() =>
        validateProductionEnv({ ...validProdEnv, DATABASE_URL: '' })
      ).toThrow(/DATABASE_URL/);
    });

    it('fails fast in production when CORS_ALLOWED_ORIGINS is empty or uses wildcard *', () => {
      expect(() =>
        validateProductionEnv({ ...validProdEnv, CORS_ALLOWED_ORIGINS: '' })
      ).toThrow(/CORS_ALLOWED_ORIGINS/);

      expect(() =>
        validateProductionEnv({ ...validProdEnv, CORS_ALLOWED_ORIGINS: '*' })
      ).toThrow(/wildcard '\*'/);

      expect(() =>
        validateProductionEnv({
          ...validProdEnv,
          CORS_ALLOWED_ORIGINS: 'https://sports.kannurpolice.kerala.gov.in,*',
        })
      ).toThrow(/wildcard '\*'/);
    });

    it('rejects loopback/localhost origins in production and supports CORS_ORIGIN alias under identical rules', () => {
      const badOrigins = [
        'http://localhost',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://0.0.0.0:4000',
        'http://[::1]:5173',
        'https://sub.localhost',
        'https://sports.kannurpolice.kerala.gov.in,http://localhost:5173',
      ];
      for (const origin of badOrigins) {
        expect(() =>
          validateProductionEnv({ ...validProdEnv, CORS_ALLOWED_ORIGINS: origin })
        ).toThrow(/loopback|localhost/i);
      }

      const aliasEnv: NodeJS.ProcessEnv = {
        NODE_ENV: validProdEnv.NODE_ENV,
        JWT_SECRET: validProdEnv.JWT_SECRET,
        DATABASE_URL: validProdEnv.DATABASE_URL,
        CORS_ORIGIN: 'https://sports.kannurpolice.kerala.gov.in',
      };
      expect(validateProductionEnv(aliasEnv).corsAllowedOrigins).toEqual([
        'https://sports.kannurpolice.kerala.gov.in',
      ]);

      expect(() =>
        validateProductionEnv({ ...aliasEnv, CORS_ORIGIN: 'http://127.0.0.1:5173' })
      ).toThrow(/loopback|localhost/i);
    });

    it('enforces atomic single-use resetPassword under concurrency and prunes expired >24h reset tokens', async () => {
      process.env.SMTP_HOST = 'smtp.kannurpolice.local';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_FROM = 'sports-noreply@kannurpolice.kerala.gov.in';
      process.env.APP_BASE_URL = 'https://sports.kannurpolice.kerala.gov.in';

      const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'concurrent-reset-1' });
      setMailTransportForTest({ sendMail: sendMailMock });

      const priya = await activeMockDb.user.findUnique({ where: { username: 'priya_mohan' } });
      expect(priya).toBeTruthy();

      // Seed one >24h expired token (should be pruned) and one 10-minute expired token (should stay)
      const staleOld = await activeMockDb.passwordResetToken.create({
        data: {
          user_id: priya.id,
          token_hash: crypto.createHash('sha256').update('stale-old-25h').digest('hex'),
          expires_at: new Date(Date.now() - 25 * 60 * 60 * 1000),
        },
      });
      const recentExpired = await activeMockDb.passwordResetToken.create({
        data: {
          user_id: priya.id,
          token_hash: crypto.createHash('sha256').update('recent-10m').digest('hex'),
          expires_at: new Date(Date.now() - 10 * 60 * 1000),
        },
      });

      const forgotRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'priya.mohan@example.org' });
      expect(forgotRes.status).toBe(200);

      expect(
        await activeMockDb.passwordResetToken.findUnique({ where: { id: staleOld.id } })
      ).toBeNull();
      expect(
        await activeMockDb.passwordResetToken.findUnique({ where: { id: recentExpired.id } })
      ).not.toBeNull();

      const tokenMatch = String(sendMailMock.mock.calls[0][0].text).match(/token=([a-f0-9]{64})/);
      const rawToken = tokenMatch![1];

      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/auth/reset-password')
          .send({ token: rawToken, new_password: 'ConcurrentPass1@2027' }),
        request(app)
          .post('/api/auth/reset-password')
          .send({ token: rawToken, new_password: 'ConcurrentPass2@2027' }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 400]);
      const failed = resA.status === 400 ? resA : resB;
      expect(failed.body.errorCode).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');
    });

    it('rejects unsafe URL schemes and oversized login/password/search/bulk-slot inputs with HTTP 400', async () => {
      const adminCookie = (await loginWith('insp_rajeev', 'KcpAdmin@2026!')).headers['set-cookie'];
      const priyaCookie = (await loginWith('priya_mohan', 'PriyaSports@2026!')).headers['set-cookie'];

      // 1. Unsafe / over-length profile_photo_url on register
      for (const badUrl of [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        `https://example.org/${'a'.repeat(500)}.png`,
      ]) {
        const regBad = await request(app).post('/api/auth/register').send({
          full_name: 'Bad Url User',
          email: `bad_${Date.now()}@example.org`,
          username: `bad_${Math.random().toString(36).slice(2, 8)}`,
          password: 'ValidPass@2026!',
          role: 'PUBLIC',
          profile_photo_url: badUrl,
        });
        expect(regBad.status).toBe(400);
      }

      // 2. Unsafe govt_service_proof_url on membership apply
      for (const badProofUrl of ['javascript:alert(1)', 'data:image/svg+xml,<svg></svg>']) {
        const proofBad = await request(app)
          .post('/api/memberships/apply')
          .set('Cookie', priyaCookie)
          .send({
            duration_months: 1,
            session_window: 'MORNING',
            govt_service_proof_url: badProofUrl,
          });
        expect(proofBad.status).toBe(400);
      }

      // 3. Oversized login identifier/password and change-password current_password
      const longPassLogin = await request(app)
        .post('/api/auth/login')
        .send({ identifier: 'priya_mohan', password: 'A'.repeat(129) });
      expect(longPassLogin.status).toBe(400);

      const longIdLogin = await request(app)
        .post('/api/auth/login')
        .send({ identifier: 'a'.repeat(151), password: 'Password@123' });
      expect(longIdLogin.status).toBe(400);

      const longCurrentPw = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', priyaCookie)
        .send({ current_password: 'A'.repeat(129), new_password: 'NewStrongPass@2027!' });
      expect(longCurrentPw.status).toBe(400);

      // 4. Oversized admin membership search query
      const longSearch = await request(app)
        .get(`/api/admin/memberships?search=${'x'.repeat(101)}`)
        .set('Cookie', adminCookie);
      expect(longSearch.status).toBe(400);

      // 5. Over-limit bulk slot pricing UUID array (> 200 items)
      const tooManySlotIds = Array.from(
        { length: 201 },
        (_, idx) => `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`
      );
      const bulkOver = await request(app)
        .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
        .set('Cookie', adminCookie)
        .send({ slot_ids: tooManySlotIds, reset_to_base: true });
      expect(bulkOver.status).toBe(400);
    });
  });

  describe('8. Cookie-Only Account Switch Desk Reset, Email Registration, Unified Identifier Login & SMTP Recovery', () => {
    it('completes full cookie-only flow: member registers with email + username -> member logs out -> admin logs in via cookie -> admin desk-resets member without Bearer header -> member logs in with EMAIL + temp password -> mandatory password change succeeds', async () => {
      // Single supertest cookie-jar agent simulating one browser session switching accounts
      const browserAgent = request.agent(app);

      // 1. Citizen registers with email (mixed case to test normalization) + username
      const registerRes = await browserAgent.post('/api/auth/register').send({
        full_name: 'Nikhil Varma',
        email: '  Nikhil.Varma@KannurRunners.ORG ',
        username: 'nikhil_varma',
        password: 'NikhilInit@2026',
        role: 'PUBLIC',
      });

      expect(registerRes.status).toBe(201);
      expect(registerRes.body.data.user.email).toBe('nikhil.varma@kannurrunners.org');
      expect(registerRes.body.data.user.username).toBe('nikhil_varma');
      const memberId: string = registerRes.body.data.user.id;
      const memberRegCookie = registerRes.headers['set-cookie'];
      expect(memberRegCookie).toBeDefined();

      // Confirm live session via /api/auth/me using only the browser cookie jar
      const memberMeRes = await browserAgent.get('/api/auth/me');
      expect(memberMeRes.status).toBe(200);
      expect(memberMeRes.body.data.user.id).toBe(memberId);
      expect(memberMeRes.body.data.user.email).toBe('nikhil.varma@kannurrunners.org');

      // 2. Member logs out -> cookie cleared & token_version incremented server-side
      const logoutRes = await browserAgent.post('/api/auth/logout');
      expect(logoutRes.status).toBe(200);

      const storedAfterLogout = await activeMockDb.user.findUnique({ where: { id: memberId } });
      expect(storedAfterLogout.token_version).toBe(1);

      // Replaying old member cookie fails with 401 SESSION_REVOKED
      const staleMemberMe = await request(app).get('/api/auth/me').set('Cookie', memberRegCookie);
      expect(staleMemberMe.status).toBe(401);
      expect(staleMemberMe.body.errorCode).toBe('SESSION_REVOKED');

      // Browser jar now has no valid session -> /api/auth/me returns 401
      const jarAfterLogout = await browserAgent.get('/api/auth/me');
      expect(jarAfterLogout.status).toBe(401);

      // 3. STAFF_ADMIN logs in via cookie on the exact same browser agent (using `identifier` field)
      const adminLoginRes = await browserAgent.post('/api/auth/login').send({
        identifier: 'insp_rajeev',
        password: 'KcpAdmin@2026!',
      });
      expect(adminLoginRes.status).toBe(200);
      expect(adminLoginRes.body.data.user.role).toBe('STAFF_ADMIN');
      expect(adminLoginRes.headers['set-cookie']).toBeDefined();

      // Admin session verifies cleanly via /api/auth/me (cookie only)
      const adminMeRes = await browserAgent.get('/api/auth/me');
      expect(adminMeRes.status).toBe(200);
      expect(adminMeRes.body.data.user.role).toBe('STAFF_ADMIN');

      // 4. Admin calls POST /api/admin/users/:userId/reset-password using ONLY HttpOnly kcp_session cookie (NO Authorization header)
      const deskResetRes = await browserAgent
        .post(`/api/admin/users/${memberId}/reset-password`)
        .send({ reason: 'Member verified in person at Sports Complex Desk' });

      expect(deskResetRes.status).toBe(200);
      expect(deskResetRes.body.success).toBe(true);
      expect(deskResetRes.body.data.user.id).toBe(memberId);
      expect(deskResetRes.body.data.user.email).toBe('nikhil.varma@kannurrunners.org');
      expect(deskResetRes.body.data.user.must_change_password).toBe(true);

      const tempPassword: string = deskResetRes.body.data.temporary_password;
      expect(tempPassword).toMatch(/^KCP-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
      expect(isStrongPassword(tempPassword)).toBe(true);

      // 5. Admin logs out, then member logs in using their EMAIL (mixed case) + temporary password
      await browserAgent.post('/api/auth/logout');

      const memberTempLogin = await browserAgent.post('/api/auth/login').send({
        identifier: 'NIKHIL.VARMA@KANNURRUNNERS.ORG',
        password: tempPassword,
      });
      expect(memberTempLogin.status).toBe(200);
      expect(memberTempLogin.body.data.user.id).toBe(memberId);
      expect(memberTempLogin.body.data.user.must_change_password).toBe(true);

      // 6. Mandatory password change via cookie succeeds and clears must_change_password
      const changeRes = await browserAgent.post('/api/auth/change-password').send({
        current_password: tempPassword,
        new_password: 'NikhilFresh@2027',
      });
      expect(changeRes.status).toBe(200);
      expect(changeRes.body.data.user.must_change_password).toBe(false);
      const refreshedCookie = changeRes.headers['set-cookie'];
      expect(refreshedCookie).toBeDefined();

      // Verify fresh session cookie works on /api/auth/me
      const postChangeMe = await browserAgent.get('/api/auth/me');
      expect(postChangeMe.status).toBe(200);
      expect(postChangeMe.body.data.user.must_change_password).toBe(false);

      // 7. Logout clears cookie and revokes the post-change session server-side
      const postChangeLogout = await browserAgent.post('/api/auth/logout');
      expect(postChangeLogout.status).toBe(200);

      const jarAfterPostChangeLogout = await browserAgent.get('/api/auth/me');
      expect(jarAfterPostChangeLogout.status).toBe(401);

      const replayPostChangeCookie = await request(app)
        .get('/api/auth/me')
        .set('Cookie', refreshedCookie);
      expect(replayPostChangeCookie.status).toBe(401);
      expect(replayPostChangeCookie.body.errorCode).toBe('SESSION_REVOKED');

      // 8. Old temporary password is rejected with HTTP 401
      const oldTempLoginAttempt = await browserAgent.post('/api/auth/login').send({
        identifier: 'nikhil_varma',
        password: tempPassword,
      });
      expect(oldTempLoginAttempt.status).toBe(401);
      expect(oldTempLoginAttempt.body.errorCode).toBe('INVALID_CREDENTIALS');

      // 9. Re-login with USERNAME + NEW password succeeds and passes /api/auth/me on refresh
      const usernameNewLogin = await browserAgent.post('/api/auth/login').send({
        identifier: 'nikhil_varma',
        password: 'NikhilFresh@2027',
      });
      expect(usernameNewLogin.status).toBe(200);
      expect(usernameNewLogin.body.data.user.id).toBe(memberId);
      expect(usernameNewLogin.body.data.user.must_change_password).toBe(false);

      const usernameRefreshMe = await browserAgent.get('/api/auth/me');
      expect(usernameRefreshMe.status).toBe(200);
      expect(usernameRefreshMe.body.data.user.id).toBe(memberId);
      expect(usernameRefreshMe.body.data.user.must_change_password).toBe(false);

      // 10. Logout and re-login with EMAIL + NEW password succeeds and passes /api/auth/me on refresh
      await browserAgent.post('/api/auth/logout');

      const emailNewLogin = await browserAgent.post('/api/auth/login').send({
        identifier: 'NIKHIL.VARMA@KANNURRUNNERS.ORG',
        password: 'NikhilFresh@2027',
      });
      expect(emailNewLogin.status).toBe(200);
      expect(emailNewLogin.body.data.user.id).toBe(memberId);
      expect(emailNewLogin.body.data.user.must_change_password).toBe(false);

      const emailRefreshMe = await browserAgent.get('/api/auth/me');
      expect(emailRefreshMe.status).toBe(200);
      expect(emailRefreshMe.body.data.user.id).toBe(memberId);
      expect(emailRefreshMe.body.data.user.must_change_password).toBe(false);
    });

    it('rejects duplicate email registration with HTTP 409 EMAIL_ALREADY_EXISTS and supports unified login via Email (case-insensitive) and Username', async () => {
      const firstReg = await request(app).post('/api/auth/register').send({
        full_name: 'Meera Krishnan',
        email: 'Meera.Krishnan@Example.COM',
        username: 'meera.krishnan',
        password: 'MeeraPass@2026',
        role: 'PUBLIC',
      });
      expect(firstReg.status).toBe(201);
      expect(firstReg.body.data.user.email).toBe('meera.krishnan@example.com');

      // Duplicate email (different casing) returns clean HTTP 409 EMAIL_ALREADY_EXISTS
      const dupEmailReg = await request(app).post('/api/auth/register').send({
        full_name: 'Meera K Second',
        email: 'MEERA.KRISHNAN@example.com',
        username: 'meera_second',
        password: 'MeeraPass@2026',
        role: 'PUBLIC',
      });
      expect(dupEmailReg.status).toBe(409);
      expect(dupEmailReg.body.errorCode).toBe('EMAIL_ALREADY_EXISTS');

      // Login via case-insensitive Email using `identifier`
      const loginByEmail = await request(app).post('/api/auth/login').send({
        identifier: 'MEERA.KRISHNAN@EXAMPLE.COM',
        password: 'MeeraPass@2026',
      });
      expect(loginByEmail.status).toBe(200);
      expect(loginByEmail.body.data.user.username).toBe('meera.krishnan');
      expect(loginByEmail.body.data.user.email).toBe('meera.krishnan@example.com');

      // Login via Username using `identifier` (including leading @ handle)
      const loginByUsername = await request(app).post('/api/auth/login').send({
        identifier: 'meera.krishnan',
        password: 'MeeraPass@2026',
      });
      expect(loginByUsername.status).toBe(200);
      expect(loginByUsername.body.data.user.id).toBe(loginByEmail.body.data.user.id);

      const loginByAtHandle = await request(app).post('/api/auth/login').send({
        identifier: '@Meera.Krishnan',
        password: 'MeeraPass@2026',
      });
      expect(loginByAtHandle.status).toBe(200);
      expect(loginByAtHandle.body.data.user.id).toBe(loginByEmail.body.data.user.id);

      // Profile email update enforces uniqueness (409) when attempting to claim another user's email
      const cookie = loginByUsername.headers['set-cookie'];
      const conflictPatch = await request(app)
        .patch('/api/auth/profile')
        .set('Cookie', cookie)
        .send({ email: 'priya.mohan@example.org' });
      expect(conflictPatch.status).toBe(409);
      expect(conflictPatch.body.errorCode).toBe('EMAIL_ALREADY_EXISTS');

      // Updating own email to a new unique email succeeds and immediately enables login with new email
      const okPatch = await request(app)
        .patch('/api/auth/profile')
        .set('Cookie', cookie)
        .send({ email: '  Meera.Updated@Example.COM  ' });
      expect(okPatch.status).toBe(200);
      expect(okPatch.body.data.user.email).toBe('meera.updated@example.com');

      const loginNewEmail = await request(app).post('/api/auth/login').send({
        identifier: 'meera.updated@example.com',
        password: 'MeeraPass@2026',
      });
      expect(loginNewEmail.status).toBe(200);
      expect(loginNewEmail.body.data.user.username).toBe('meera.krishnan');
    });

    it('resolves a newly registered member by email in SMTP Forgot Password and delivers reset link to that exact email', async () => {
      process.env.SMTP_HOST = 'smtp.kannurpolice.local';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_FROM = 'sports-noreply@kannurpolice.kerala.gov.in';
      process.env.APP_BASE_URL = 'https://sports.kannurpolice.kerala.gov.in';

      const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'new-member-reset-1' });
      setMailTransportForTest({ sendMail: sendMailMock });

      const regRes = await request(app).post('/api/auth/register').send({
        full_name: 'Rohan Dev',
        email: 'Rohan.Dev@KannurAthletics.IN',
        username: 'rohan_dev',
        password: 'RohanInit@2026',
        role: 'PUBLIC',
      });
      expect(regRes.status).toBe(201);
      expect(regRes.body.data.user.email).toBe('rohan.dev@kannurathletics.in');

      const forgotRes = await request(app).post('/api/auth/forgot-password').send({
        email: '  ROHAN.DEV@KANNURATHLETICS.IN ',
      });
      expect(forgotRes.status).toBe(200);
      expect(sendMailMock).toHaveBeenCalledTimes(1);

      const deliveredMail = sendMailMock.mock.calls[0][0];
      expect(deliveredMail.to).toBe('rohan.dev@kannurathletics.in');
      expect(String(deliveredMail.text)).toContain(
        'https://sports.kannurpolice.kerala.gov.in/reset-password?token='
      );

      // Extract single-use token, reset password, and verify sign-in with email + new password
      const tokenMatch = String(deliveredMail.text).match(/token=([a-f0-9]{64})/);
      expect(tokenMatch).not.toBeNull();

      const resetRes = await request(app).post('/api/auth/reset-password').send({
        token: tokenMatch![1],
        new_password: 'RohanRecovered@2027',
      });
      expect(resetRes.status).toBe(200);

      const emailLoginAfterReset = await request(app).post('/api/auth/login').send({
        identifier: 'rohan.dev@kannurathletics.in',
        password: 'RohanRecovered@2027',
      });
      expect(emailLoginAfterReset.status).toBe(200);
      expect(emailLoginAfterReset.body.data.user.username).toBe('rohan_dev');
    });
  });
});
