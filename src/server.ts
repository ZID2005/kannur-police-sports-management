import app from './app';
import { env, validateProductionEnv } from './config/env';
import { isUsingInMemoryDb, prisma } from './config/database';
import { releaseExpiredBookingHolds } from './modules/bookings/bookingHolds';

async function startServer() {
  // Fail fast in production if required security/database/CORS variables are weak or missing
  validateProductionEnv(process.env);

  if (isUsingInMemoryDb) {
    console.log('[KCP Sports Server] Database: inMemoryDb (test)');
  } else {
    try {
      await (prisma as any).$connect?.();
      await (prisma as any).$queryRaw`SELECT 1`;
      console.log('[KCP Sports Server] Database: PostgreSQL (Prisma)');
    } catch (error) {
      console.error(
        '[KCP Sports Server] FATAL: PostgreSQL is unreachable at DATABASE_URL. Startup aborted:',
        error
      );
      process.exit(1);
    }
  }

  let holdSweepInterval: NodeJS.Timeout | undefined;
  if (env.NODE_ENV !== 'test') {
    void releaseExpiredBookingHolds().catch((err) => {
      console.error('[Hold Expiry Initial Sweep Error]:', err);
    });
    holdSweepInterval = setInterval(() => {
      void releaseExpiredBookingHolds().catch((err) => {
        console.error('[Hold Expiry Sweep Error]:', err);
      });
    }, 60_000);
    holdSweepInterval.unref?.();
  }

  const server = app.listen(env.PORT, env.HOST, () => {
    console.log(
      `[KCP Sports Server] Running in ${env.NODE_ENV} mode on http://${env.HOST}:${env.PORT}`
    );
  });

  async function gracefulShutdown(signal: string) {
    console.log(`[KCP Sports Server] Received ${signal}. Closing HTTP server and DB pool...`);
    if (holdSweepInterval) {
      clearInterval(holdSweepInterval);
    }
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

void startServer();
