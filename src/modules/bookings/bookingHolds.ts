import {
  PaymentReferenceType,
  PaymentStatus,
  Prisma,
  SlotBookingStatus,
} from '@prisma/client';
import { prisma } from '../../config/database';

export const BOOKING_HOLD_DURATION_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Per-facility-date async lock queue to serialize concurrent reservation & settlement requests
 * alongside PostgreSQL Serializable transactions + advisory/row-level locks.
 */
const facilityDateLocks = new Map<string, Promise<void>>();

export async function withFacilityDateLock<T>(
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = facilityDateLocks.get(lockKey) ?? Promise.resolve();
  let releaseLock!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  facilityDateLocks.set(
    lockKey,
    previous.then(() => current)
  );

  await previous;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (facilityDateLocks.get(lockKey) === current) {
      facilityDateLocks.delete(lockKey);
    }
  }
}

export type HoldLockTxClient = Pick<
  typeof prisma,
  'authorityBlock' | 'slotBooking' | 'tariff'
> & {
  payment?: any;
  user?: any;
  $queryRaw?: any;
  $executeRaw?: any;
};

/**
 * Returns true if a booking is actively occupying slot capacity
 * (`CONFIRMED` or non-expired `PENDING_PAYMENT`).
 * Legacy/counter bookings with `holdExpiresAt == null` remain active until settled or cancelled.
 */
export function isBookingHoldActive(
  booking: { status?: string | null; holdExpiresAt?: Date | string | null },
  now: Date = new Date()
): boolean {
  if (!booking) return false;
  if (booking.status === SlotBookingStatus.CONFIRMED) return true;
  if (booking.status !== SlotBookingStatus.PENDING_PAYMENT) return false;
  if (booking.holdExpiresAt === null || booking.holdExpiresAt === undefined) return true;
  const expMs = new Date(booking.holdExpiresAt).getTime();
  return Number.isFinite(expMs) ? expMs > now.getTime() : true;
}

/**
 * Acquires PostgreSQL advisory transaction lock + row-level `FOR UPDATE` locks
 * for `(facilityId, bookingDate)` so concurrent reservation or late-settlement
 * requests serialize cleanly across processes.
 */
export async function acquireFacilityDateTxLocks(
  tx: { $queryRaw?: any; $executeRaw?: any },
  facilityId: string,
  bookingDateObj: Date,
  lockKey: string
): Promise<void> {
  if (typeof tx?.$executeRaw === 'function') {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${lockKey}))
    `;
  }
  if (typeof tx?.$queryRaw === 'function') {
    await tx.$queryRaw`
      SELECT id FROM facilities WHERE id = ${facilityId}::uuid FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT id FROM slot_bookings
      WHERE facility_id = ${facilityId}::uuid
        AND booking_date = ${bookingDateObj}::date
      FOR UPDATE
    `;
  }
}

/**
 * Runs a Prisma Serializable transaction with bounded automatic retries on
 * PostgreSQL serialization conflicts (`P2034` / `40001` / `40P01`).
 */
export async function runSerializableTx<T>(
  fn: (tx: typeof prisma) => Promise<T>
): Promise<T> {
  if (typeof (prisma as any).$transaction !== 'function') {
    return fn(prisma);
  }
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => fn(tx as unknown as typeof prisma), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error: any) {
      const isSerializationRetry =
        error?.code === 'P2034' ||
        error?.code === '40001' ||
        error?.code === '40P01';
      if (!isSerializationRetry || attempt >= maxAttempts) {
        throw error;
      }
    }
  }
  return fn(prisma);
}

/**
 * Sweeps any `PENDING_PAYMENT` bookings whose 10-minute `holdExpiresAt` has passed,
 * marking them `CANCELLED` (preserving existing enum compatibility) and releasing uncaptured
 * `PENDING_RECONCILIATION` payment drafts so the slot unlocks immediately.
 */
export async function releaseExpiredBookingHolds(
  dbClient: {
    slotBooking?: any;
    payment?: any;
  } = prisma,
  now: Date = new Date()
): Promise<{ expiredCount: number; expiredBookingIds: string[] }> {
  const bookingDelegate = dbClient?.slotBooking;
  if (!bookingDelegate || typeof bookingDelegate.findMany !== 'function') {
    return { expiredCount: 0, expiredBookingIds: [] };
  }

  const candidates: any[] = await bookingDelegate.findMany({
    where: {
      status: SlotBookingStatus.PENDING_PAYMENT,
      holdExpiresAt: {
        not: null,
        lte: now,
      },
    } as any,
    select: {
      id: true,
      holdExpiresAt: true,
    } as any,
  });

  const nowMs = now.getTime();
  const expiredIds = candidates
    .filter(
      (b) =>
        b &&
        b.holdExpiresAt !== null &&
        b.holdExpiresAt !== undefined &&
        new Date(b.holdExpiresAt).getTime() <= nowMs
    )
    .map((b) => String(b.id));

  if (expiredIds.length === 0) {
    return { expiredCount: 0, expiredBookingIds: [] };
  }

  if (typeof bookingDelegate.updateMany === 'function') {
    await bookingDelegate.updateMany({
      where: {
        id: { in: expiredIds },
        status: SlotBookingStatus.PENDING_PAYMENT,
      },
      data: {
        status: SlotBookingStatus.CANCELLED,
      },
    });
  } else if (typeof bookingDelegate.update === 'function') {
    for (const id of expiredIds) {
      await bookingDelegate.update({
        where: { id },
        data: { status: SlotBookingStatus.CANCELLED },
      });
    }
  }

  const paymentDelegate = dbClient?.payment ?? (prisma as any).payment;
  if (paymentDelegate && typeof paymentDelegate.updateMany === 'function') {
    await paymentDelegate.updateMany({
      where: {
        reference_type: PaymentReferenceType.SLOT_BOOKING,
        reference_id: { in: expiredIds },
        status: PaymentStatus.PENDING_RECONCILIATION,
        gatewayPaymentId: null,
      },
      data: {
        status: PaymentStatus.FAILED,
      },
    });
  } else if (
    paymentDelegate &&
    typeof paymentDelegate.findMany === 'function' &&
    typeof paymentDelegate.update === 'function'
  ) {
    for (const id of expiredIds) {
      const drafts: any[] = await paymentDelegate.findMany({
        where: {
          reference_type: PaymentReferenceType.SLOT_BOOKING,
          reference_id: id,
          status: PaymentStatus.PENDING_RECONCILIATION,
        },
      });
      for (const draft of drafts) {
        if (!draft.gatewayPaymentId) {
          await paymentDelegate.update({
            where: { id: draft.id },
            data: { status: PaymentStatus.FAILED },
          });
        }
      }
    }
  }

  return { expiredCount: expiredIds.length, expiredBookingIds: expiredIds };
}
