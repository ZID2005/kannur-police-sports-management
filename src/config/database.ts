import { PrismaClient } from '@prisma/client';
import { AppError } from '../utils/AppError';
import { env } from './env';
import { inMemoryPrisma } from './inMemoryDb';

/**
 * Defense-in-depth: In addition to the PostgreSQL kernel trigger
 * `trg_audit_logs_block_update_delete`, this Prisma Client extension
 * blocks any ORM-level mutation or deletion on `auditLog`.
 */
function createRealPrisma(databaseUrl: string) {
  const basePrisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['error'],
  });

  return basePrisma.$extends({
    query: {
      user: {
        async update({ args, query }) {
          if (args.data && 'admin_receipt_no' in args.data && args.data.admin_receipt_no !== undefined) {
            throw new AppError(
              'SECURITY VIOLATION: admin_receipt_no is permanently locked to the member and cannot be modified or reassigned.',
              403,
              'ADMIN_RECEIPT_NO_LOCKED'
            );
          }
          return query(args);
        },
        async updateMany({ args, query }) {
          if (args.data && 'admin_receipt_no' in args.data && args.data.admin_receipt_no !== undefined) {
            throw new AppError(
              'SECURITY VIOLATION: admin_receipt_no is permanently locked to the member and cannot be modified or reassigned.',
              403,
              'ADMIN_RECEIPT_NO_LOCKED'
            );
          }
          return query(args);
        },
      },
      auditLog: {
        async update() {
          throw new AppError(
            'SECURITY VIOLATION: audit_logs is append-only; UPDATE is strictly prohibited.',
            403,
            'AUDIT_LOG_IMMUTABLE'
          );
        },
        async updateMany() {
          throw new AppError(
            'SECURITY VIOLATION: audit_logs is append-only; UPDATE is strictly prohibited.',
            403,
            'AUDIT_LOG_IMMUTABLE'
          );
        },
        async upsert() {
          throw new AppError(
            'SECURITY VIOLATION: audit_logs is append-only; UPSERT is strictly prohibited.',
            403,
            'AUDIT_LOG_IMMUTABLE'
          );
        },
        async delete() {
          throw new AppError(
            'SECURITY VIOLATION: audit_logs is append-only; DELETE is strictly prohibited.',
            403,
            'AUDIT_LOG_IMMUTABLE'
          );
        },
        async deleteMany() {
          throw new AppError(
            'SECURITY VIOLATION: audit_logs is append-only; DELETE is strictly prohibited.',
            403,
            'AUDIT_LOG_IMMUTABLE'
          );
        },
      },
    },
  });
}

export type DbClient = ReturnType<typeof createRealPrisma>;

const isTestEnv = env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test';
const explicitDatabaseUrl = (process.env.DATABASE_URL ?? env.DATABASE_URL ?? '').trim();

if (!isTestEnv) {
  if (!explicitDatabaseUrl) {
    throw new Error(
      '[KCP Sports DB] FATAL: DATABASE_URL is required when NODE_ENV !== "test". In-memory fallback is strictly disabled outside automated tests.'
    );
  }
  if (!/^postgres(ql)?:\/\//i.test(explicitDatabaseUrl)) {
    throw new Error(
      '[KCP Sports DB] FATAL: DATABASE_URL must be a valid PostgreSQL connection URI (e.g. postgresql://postgres:postgres@localhost:5432/kcp_sports).'
    );
  }
}

export const isUsingInMemoryDb = isTestEnv;

export const prisma: DbClient = isTestEnv
  ? (inMemoryPrisma as unknown as DbClient)
  : createRealPrisma(explicitDatabaseUrl);
