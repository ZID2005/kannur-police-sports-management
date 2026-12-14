import fs from 'fs';
import path from 'path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env, parseCorsAllowedOrigins, parseTrustProxy } from './config/env';
import { isUsingInMemoryDb, prisma } from './config/database';
import { enforceComplianceConstraints } from './middleware/validate.middleware';
import { globalErrorHandler, notFoundHandler } from './middleware/error.middleware';
import { generalApiLimiter, webhookLimiter } from './middleware/rateLimit';
import { AppError } from './utils/AppError';
import authRouter from './modules/auth/auth.routes';
import usersRouter from './modules/users/users.routes';
import facilitiesRouter from './modules/facilities/facilities.routes';
import membershipsRouter from './modules/memberships/memberships.routes';
import bookingsRouter from './modules/bookings/bookings.routes';
import paymentsRouter from './modules/payments/payments.routes';
import { PaymentsController } from './modules/payments/payments.controller';
import adminRouter from './modules/admin/admin.routes';
import notificationsRouter from './modules/notifications/notifications.routes';

const app = express();

// 0. Hide framework signature & configure reverse proxy trust safely for local dev (0) & Nginx (1)
app.disable('x-powered-by');
const trustProxy = parseTrustProxy(env.TRUST_PROXY);
app.set('trust proxy', trustProxy);

const frontendDistDir = fs.existsSync(path.resolve(__dirname, '..', 'frontend', 'dist'))
  ? path.resolve(__dirname, '..', 'frontend', 'dist')
  : path.resolve(process.cwd(), 'frontend', 'dist');
const frontendIndexPath = path.join(frontendDistDir, 'index.html');

// 1. Production-Hardened HTTP Security Headers (Helmet)
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://*.basemaps.cartocdn.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        connectSrc: [
          "'self'",
          'https://api.razorpay.com',
          'https://lumberjack.razorpay.com',
          'https://*.basemaps.cartocdn.com',
        ],
        workerSrc: ["'self'", 'blob:'],
        upgradeInsecureRequests: null,
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    noSniff: true,
    xPoweredBy: false,
    crossOriginEmbedderPolicy: false,
  })
);

// 2. Strict Explicit-Allowlist CORS with HttpOnly Cookie Support (never wildcard '*')
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin / non-browser requests with no Origin header (e.g., health probes, curl, tests)
      if (!origin) {
        return callback(null, true);
      }

      const normalizedOrigin = origin.trim().replace(/\/+$/, '');
      const allowedOrigins = parseCorsAllowedOrigins(process.env);
      if (allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }

      return callback(
        new AppError(
          `CORS policy violation: Origin '${origin}' is not authorized to access this service.`,
          403,
          'CORS_ORIGIN_NOT_ALLOWED'
        )
      );
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  })
);

// 2b. Razorpay Raw-Body Webhook (MUST be mounted BEFORE express.json() & compliance body inspection
//     so raw request bytes are preserved for X-Razorpay-Signature HMAC verification)
app.post(
  '/api/payments/razorpay/webhook',
  webhookLimiter,
  express.raw({ type: 'application/json', limit: '256kb' }),
  PaymentsController.handleRazorpayWebhook
);

// 3. Strict Request Body Size Limits & Cookie Parser
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(cookieParser());

// 4. General API Rate Limiter (covers all read-only GET browsing & API routes; skips /api/health & default test mode)
app.use('/api', generalApiLimiter);

// 5. Strict Proposal Compliance Guard:
//    Blocks any request payload or query containing mobile numbers, SMS/OTP, or Government ID numbers.
app.use(enforceComplianceConstraints);

// 6. Health Check Endpoint (On-Premise Linux Systemd / Docker / Nginx Probe)
//    Reports service + DB status cleanly without ever leaking secrets or connection strings.
app.get('/api/health', async (_req, res) => {
  try {
    const usingInMemory = Boolean(isUsingInMemoryDb) || !process.env.DATABASE_URL?.trim();
    if (!usingInMemory && typeof (prisma as any).$queryRaw === 'function') {
      await (prisma as any).$queryRaw`SELECT 1`;
    }
    res.status(200).json({
      success: true,
      status: 'ok',
      service: 'Kannur City Police Sports Facilities Management System',
      database: usingInMemory ? 'in_memory' : 'connected',
      deploymentMode: 'ON_PREMISE_LINUX',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[Health Check DB Error]:', error);
    res.status(503).json({
      success: false,
      status: 'degraded',
      service: 'Kannur City Police Sports Facilities Management System',
      database: 'unavailable',
      deploymentMode: 'ON_PREMISE_LINUX',
      timestamp: new Date().toISOString(),
    });
  }
});

// 6b. Public Feature Flags Endpoint (zero auth required; syncs UI with server .env flags)
app.get('/api/config/features', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    bookingRefundsEnabled: env.ENABLE_BOOKING_REFUNDS,
  });
});

// 7. API Routes: Authentication, Session Management, User Self-Service & Dual Password Recovery
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);

// 8. API Routes: Facilities, Memberships, Bookings, Payments & Officer Admin Controls
app.use('/api/facilities', facilitiesRouter);
app.use('/api/memberships', membershipsRouter);
app.use('/api/bookings', bookingsRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/admin', adminRouter);

// 9. Unified Frontend Static Bundle & SPA Fallback (when frontend/dist exists)
if (fs.existsSync(frontendIndexPath)) {
  app.use(express.static(frontendDistDir));
  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return next();
    }
    res.sendFile(frontendIndexPath);
  });
}

// 10. 404 & Sanitized Centralized Error Handling
app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
