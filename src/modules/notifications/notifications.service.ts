import { GovtVerificationStatus, PaymentStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { isBookingRefundsEnabled } from '../../config/env';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { formatDateOnly, formatDateToTime, formatEndDateToTime } from '../../utils/time';
import { normalizePaymentRefundStatus, RazorpayService } from '../payments/razorpay.service';

export type UserNotificationType =
  | 'REFUND_PROCESSED'
  | 'REFUND_INITIATED'
  | 'REFUND_FAILED'
  | 'PEN_APPROVED'
  | 'PEN_REJECTED'
  | 'BOOKING_CANCELLED_BY_ADMIN';

export interface UserNotificationItem {
  id: string;
  type: UserNotificationType;
  category: 'REFUND' | 'PEN_VERIFICATION' | 'BOOKING';
  title: string;
  message: string;
  amount: string | null;
  bookingCode: string | null;
  refundId: string | null;
  paymentId: string | null;
  refundStatus: string | null;
  timestamp: string;
  read: boolean;
  link: string;
}

const DIRECT_USER_AUDIT_CATEGORIES = [
  'BOOKING_REFUND_INITIATED',
  'BOOKING_REFUND_PROCESSED',
  'BOOKING_REFUND_FAILED',
  'BOOKING_CANCELLATION',
  'BOOKING_BLOCK_OVERRIDE',
  'GOVT_PEN_APPROVED',
  'GOVT_PEN_DECLINED',
  'GOVT_PEN_REVOKED',
];

const LEGACY_BLOCK_AUDIT_CATEGORIES = [
  'AUTHORITY_SLOT_BLOCK',
  'FACILITY_SLOT_BLOCKED',
];

function toIsoTimestamp(value: unknown, fallback: Date = new Date()): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return fallback.toISOString();
}

export class NotificationsService {
  /**
   * GET /api/notifications
   * Derives real-time user notifications from:
   *  - Payment refunds (REFUND_INITIATED / REFUND_PROCESSED / REFUND_FAILED with amount, booking code & rfnd_... ID)
   *  - Govt / Police PEN verification updates (APPROVED / DECLINED / REVOKED)
   *  - Admin booking cancellations & authority slot block overrides
   * Tracks read/unread state cleanly via persisted `User.notificationsReadAt`.
   */
  static async getUserNotifications(actor: AuthenticatedUser) {
    const bookingRefundsEnabled = isBookingRefundsEnabled();
    if (bookingRefundsEnabled) {
      await RazorpayService.reconcilePendingRefunds({ userId: actor.id }).catch(() => {});
    }

    const userRecord: any = await prisma.user.findUnique({
      where: { id: actor.id },
      select: {
        id: true,
        role: true,
        govtVerificationStatus: true,
        penNumber: true,
        govtDepartment: true,
        govtSubmittedAt: true,
        govtReviewedAt: true,
        govtReviewNote: true,
        notificationsReadAt: true,
        created_at: true,
      },
    });

    if (!userRecord) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    const paymentDelegate = (prisma as any).payment;
    const bookingDelegate = (prisma as any).slotBooking;
    const membershipDelegate = (prisma as any).membership;
    const auditLogDelegate = (prisma as any).auditLog;

    const [userPayments, userBookings, userMemberships]: [any[], any[], any[]] = await Promise.all([
      paymentDelegate && typeof paymentDelegate.findMany === 'function'
        ? paymentDelegate.findMany({
            where: { user_id: actor.id },
            orderBy: { created_at: 'desc' },
          })
        : Promise.resolve([]),
      bookingDelegate && typeof bookingDelegate.findMany === 'function'
        ? bookingDelegate.findMany({
            where: { user_id: actor.id },
            include: { facility: true },
            orderBy: { created_at: 'desc' },
          })
        : Promise.resolve([]),
      membershipDelegate && typeof membershipDelegate.findMany === 'function'
        ? membershipDelegate.findMany({
            where: { user_id: actor.id },
            include: { facility: true },
            orderBy: { created_at: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const ownedTargetRefs = new Set<string>([actor.id]);
    for (const b of userBookings) {
      if (b.booking_code) ownedTargetRefs.add(b.booking_code);
      if (b.id) ownedTargetRefs.add(b.id);
    }
    for (const m of userMemberships) {
      if (m.pass_code) ownedTargetRefs.add(m.pass_code);
      if (m.id) ownedTargetRefs.add(m.id);
    }
    for (const p of userPayments) {
      if (p.receipt_no) ownedTargetRefs.add(p.receipt_no);
      if (p.id) ownedTargetRefs.add(p.id);
    }

    const directAuditLogs: any[] =
      auditLogDelegate && typeof auditLogDelegate.findMany === 'function'
        ? await auditLogDelegate
            .findMany({
              where: {
                action_category: { in: DIRECT_USER_AUDIT_CATEGORIES },
                target_ref_id: { in: Array.from(ownedTargetRefs) },
              },
              orderBy: { created_at: 'desc' },
              take: 100,
            })
            .catch(() => [])
        : [];

    const coveredBookingCodes = new Set<string>();
    for (const log of directAuditLogs) {
      if (
        (log.action_category === 'BOOKING_BLOCK_OVERRIDE' ||
          log.action_category === 'BOOKING_CANCELLATION') &&
        typeof log.target_ref_id === 'string' &&
        log.target_ref_id.trim().length > 0
      ) {
        coveredBookingCodes.add(log.target_ref_id);
      }
    }

    const uncoveredCancelledCodes = Array.from(
      new Set(
        userBookings
          .filter(
            (b) =>
              b.status === 'CANCELLED' &&
              typeof b.booking_code === 'string' &&
              b.booking_code.trim().length > 0 &&
              !coveredBookingCodes.has(b.booking_code)
          )
          .map((b) => String(b.booking_code))
      )
    );

    const legacyBlockLogs: any[] =
      uncoveredCancelledCodes.length > 0 &&
      auditLogDelegate &&
      typeof auditLogDelegate.findMany === 'function'
        ? await auditLogDelegate
            .findMany({
              where: {
                action_category: { in: LEGACY_BLOCK_AUDIT_CATEGORIES },
                OR: uncoveredCancelledCodes.map((code) => ({
                  details: { path: ['overridden_bookings'], array_contains: [code] },
                })),
              },
              orderBy: { created_at: 'desc' },
              take: 50,
            })
            .catch(() => [])
        : [];

    const recentAuditLogs = [...directAuditLogs, ...legacyBlockLogs];

    const bookingById = new Map<string, any>();
    const bookingByCode = new Map<string, any>();
    for (const b of userBookings) {
      bookingById.set(b.id, b);
      if (b.booking_code) {
        bookingByCode.set(b.booking_code, b);
      }
    }

    const membershipById = new Map<string, any>();
    for (const m of userMemberships) {
      membershipById.set(m.id, m);
    }

    const readAtMs = userRecord.notificationsReadAt
      ? new Date(userRecord.notificationsReadAt).getTime()
      : null;

    const isReadTimestamp = (iso: string): boolean => {
      if (readAtMs === null || Number.isNaN(readAtMs)) return false;
      const itemMs = new Date(iso).getTime();
      return Number.isFinite(itemMs) && itemMs <= readAtMs;
    };

    const pushSlotBlockedNotification = (
      logId: string,
      createdAt: unknown,
      code: string,
      booking: any,
      seenEvents: Set<string>,
      seenCodes: Set<string>
    ): void => {
      if (seenCodes.has(code)) return;
      const dedupeKey = `block:${logId}:${code}`;
      if (seenEvents.has(dedupeKey)) return;
      seenEvents.add(dedupeKey);
      seenCodes.add(code);

      const timestamp = toIsoTimestamp(createdAt);
      const facilityName = booking.facility?.name ?? 'Sports Facility';
      const dateLabel = formatDateOnly(booking.booking_date);
      const slotRange = `${formatDateToTime(booking.start_time)}–${formatEndDateToTime(
        booking.end_time,
        booking.start_time
      )}`;
      rawItems.push({
        id: dedupeKey,
        type: 'BOOKING_CANCELLED_BY_ADMIN',
        category: 'BOOKING',
        title: 'Booking Cancelled (Slot Blocked)',
        message: `Booking ${code} (${facilityName} on ${dateLabel}, ${slotRange}): Your reserved slot was affected by an official department schedule update or maintenance block. Please contact the Sports Complex desk for assistance.`,
        amount: null,
        bookingCode: code,
        refundId: null,
        paymentId: null,
        refundStatus: null,
        timestamp,
        read: isReadTimestamp(timestamp),
        link: '/my-bookings',
      });
    };

    const rawItems: UserNotificationItem[] = [];

    // 1. Refund notifications (REFUND_INITIATED / REFUND_PROCESSED / REFUND_FAILED)
    if (bookingRefundsEnabled) {
      for (const p of userPayments) {
        let canonicalRefund = normalizePaymentRefundStatus(p.refundStatus);
        if (canonicalRefund === 'NONE') {
          if (p.status === PaymentStatus.REFUNDED) {
            canonicalRefund = 'REFUND_PROCESSED';
          } else if (p.gatewayRefundId) {
            canonicalRefund = 'REFUND_INITIATED';
          } else {
            continue;
          }
        }

        const linkedBooking =
        p.reference_type === 'SLOT_BOOKING' ? bookingById.get(p.reference_id) : null;
      const linkedMembership =
        p.reference_type === 'MEMBERSHIP' ? membershipById.get(p.reference_id) : null;

      const refCode: string | null =
        linkedBooking?.booking_code ?? linkedMembership?.pass_code ?? p.receipt_no ?? null;
      const facilityName: string | null =
        linkedBooking?.facility?.name ?? linkedMembership?.facility?.name ?? null;

      const numericAmount =
        p.refundedAmount !== null && p.refundedAmount !== undefined
          ? Number(p.refundedAmount)
          : Number(p.total_amount ?? 0);
      const formattedAmount = Number.isFinite(numericAmount) ? numericAmount.toFixed(2) : '0.00';

      const matchingRefundLogs = recentAuditLogs.filter((log) => {
        if (
          log.action_category !== 'BOOKING_REFUND_INITIATED' &&
          log.action_category !== 'BOOKING_REFUND_PROCESSED' &&
          log.action_category !== 'BOOKING_REFUND_FAILED'
        ) {
          return false;
        }
        const details = (log.details ?? {}) as Record<string, unknown>;
        return (
          details.payment_id === p.id ||
          (Boolean(p.gatewayRefundId) && details.gateway_refund_id === p.gatewayRefundId) ||
          (Boolean(refCode) && log.target_ref_id === refCode) ||
          (Boolean(p.receipt_no) && log.target_ref_id === p.receipt_no)
        );
      });

      const processedLog = matchingRefundLogs.find(
        (l) => l.action_category === 'BOOKING_REFUND_PROCESSED'
      );
      const initiatedLog = matchingRefundLogs.find(
        (l) => l.action_category === 'BOOKING_REFUND_INITIATED'
      );
      const failedLog = matchingRefundLogs.find(
        (l) => l.action_category === 'BOOKING_REFUND_FAILED'
      );

      let type: UserNotificationType = 'REFUND_INITIATED';
      let title = 'Refund Initiated';
      let message = `₹${formattedAmount} refund${refCode ? ` for ${refCode}` : ''}${facilityName ? ` (${facilityName})` : ''} has been initiated${p.gatewayRefundId ? ` (${p.gatewayRefundId})` : ''}.`;
      let timestamp = toIsoTimestamp(initiatedLog?.created_at ?? p.created_at);

      if (canonicalRefund === 'REFUND_PROCESSED') {
        type = 'REFUND_PROCESSED';
        title = 'Refund Processed';
        message = `₹${formattedAmount} refund${refCode ? ` for ${refCode}` : ''}${facilityName ? ` (${facilityName})` : ''} has been processed${p.gatewayRefundId ? ` (${p.gatewayRefundId})` : ''}.`;
        timestamp = toIsoTimestamp(
          p.refundedAt ?? processedLog?.created_at ?? initiatedLog?.created_at ?? p.created_at
        );
      } else if (canonicalRefund === 'REFUND_FAILED') {
        type = 'REFUND_FAILED';
        title = 'Refund Failed';
        message = `₹${formattedAmount} refund${refCode ? ` for ${refCode}` : ''} could not be completed${p.gatewayRefundId ? ` (${p.gatewayRefundId})` : ''}. Please contact the Sports Complex desk.`;
        timestamp = toIsoTimestamp(
          failedLog?.created_at ?? p.refundedAt ?? initiatedLog?.created_at ?? p.created_at
        );
      }

      rawItems.push({
        id: `refund:${p.id}:${canonicalRefund}`,
        type,
        category: 'REFUND',
        title,
        message,
        amount: formattedAmount,
        bookingCode: refCode,
        refundId: p.gatewayRefundId ?? null,
        paymentId: p.gatewayPaymentId ?? null,
        refundStatus: canonicalRefund,
        timestamp,
        read: isReadTimestamp(timestamp),
        link: '/my-bookings',
      });
      }
    }

    // 2. PEN verification status updates (APPROVED / DECLINED / REVOKED)
    const penAuditLogs = recentAuditLogs.filter(
      (log) =>
        (log.action_category === 'GOVT_PEN_APPROVED' ||
          log.action_category === 'GOVT_PEN_DECLINED' ||
          log.action_category === 'GOVT_PEN_REVOKED') &&
        (log.target_ref_id === actor.id || log.details?.target_user_id === actor.id)
    );
    const latestPenAudit = penAuditLogs[0] ?? null;

    if (userRecord.govtVerificationStatus === GovtVerificationStatus.APPROVED) {
      const approvedAudit = penAuditLogs.find(
        (l) => l.action_category === 'GOVT_PEN_APPROVED'
      );
      const timestamp = toIsoTimestamp(
        userRecord.govtReviewedAt ?? approvedAudit?.created_at ?? userRecord.created_at
      );
      const penTag = userRecord.penNumber ? `PEN ${userRecord.penNumber}` : 'Govt / Police PEN';
      const noteSuffix = userRecord.govtReviewNote
        ? ` Note: ${String(userRecord.govtReviewNote).trim()}`
        : '';
      rawItems.push({
        id: `pen:APPROVED:${timestamp}`,
        type: 'PEN_APPROVED',
        category: 'PEN_VERIFICATION',
        title: 'PEN Verification Approved',
        message: `Your ${penTag} verification has been approved by Sports Administration. Concessional Govt / Police tariffs are now enabled.${noteSuffix}`,
        amount: null,
        bookingCode: null,
        refundId: null,
        paymentId: null,
        refundStatus: null,
        timestamp,
        read: isReadTimestamp(timestamp),
        link: '/my-bookings',
      });
    } else if (userRecord.govtVerificationStatus === GovtVerificationStatus.DECLINED) {
      const declinedAudit = penAuditLogs.find(
        (l) =>
          l.action_category === 'GOVT_PEN_DECLINED' ||
          l.action_category === 'GOVT_PEN_REVOKED'
      );
      const timestamp = toIsoTimestamp(
        userRecord.govtReviewedAt ?? declinedAudit?.created_at ?? userRecord.created_at
      );
      const penTag = userRecord.penNumber ? `PEN ${userRecord.penNumber}` : 'Govt / Police PEN';
      const reasonSuffix = userRecord.govtReviewNote
        ? ` Reason: ${String(userRecord.govtReviewNote).trim()}`
        : ' Please review and resubmit your PEN details.';
      rawItems.push({
        id: `pen:REJECTED:${timestamp}`,
        type: 'PEN_REJECTED',
        category: 'PEN_VERIFICATION',
        title: 'PEN Verification Declined',
        message: `Your ${penTag} verification was not approved.${reasonSuffix}`,
        amount: null,
        bookingCode: null,
        refundId: null,
        paymentId: null,
        refundStatus: null,
        timestamp,
        read: isReadTimestamp(timestamp),
        link: '/account',
      });
    } else if (
      userRecord.govtVerificationStatus === GovtVerificationStatus.NONE &&
      latestPenAudit?.action_category === 'GOVT_PEN_REVOKED'
    ) {
      const timestamp = toIsoTimestamp(latestPenAudit.created_at);
      const reasonText =
        typeof latestPenAudit.details?.reason === 'string' && latestPenAudit.details.reason.trim()
          ? latestPenAudit.details.reason.trim()
          : 'Your Govt / Police verification was revoked by administration.';
      rawItems.push({
        id: `pen:REVOKED:${latestPenAudit.id}`,
        type: 'PEN_REJECTED',
        category: 'PEN_VERIFICATION',
        title: 'PEN Verification Revoked',
        message: reasonText,
        amount: null,
        bookingCode: null,
        refundId: null,
        paymentId: null,
        refundStatus: null,
        timestamp,
        read: isReadTimestamp(timestamp),
        link: '/account',
      });
    }

    // 3. Admin booking cancellations & authority slot blocks
    const seenAdminBookingEvents = new Set<string>();
    const seenBlockOverrideCodes = new Set<string>();
    for (const log of recentAuditLogs) {
      if (
        log.action_category === 'BOOKING_BLOCK_OVERRIDE' &&
        typeof log.target_ref_id === 'string' &&
        bookingByCode.has(log.target_ref_id)
      ) {
        const code = log.target_ref_id;
        pushSlotBlockedNotification(
          String(log.id),
          log.created_at,
          code,
          bookingByCode.get(code)!,
          seenAdminBookingEvents,
          seenBlockOverrideCodes
        );
      } else if (
        log.action_category === 'AUTHORITY_SLOT_BLOCK' ||
        log.action_category === 'FACILITY_SLOT_BLOCKED'
      ) {
        const overridden = Array.isArray(log.details?.overridden_bookings)
          ? (log.details.overridden_bookings as unknown[])
          : [];
        for (const rawCode of overridden) {
          if (typeof rawCode !== 'string') continue;
          const booking = bookingByCode.get(rawCode);
          if (!booking) continue;
          pushSlotBlockedNotification(
            String(log.id),
            log.created_at,
            rawCode,
            booking,
            seenAdminBookingEvents,
            seenBlockOverrideCodes
          );
        }
      } else if (
        log.action_category === 'BOOKING_CANCELLATION' &&
        log.officer_id !== actor.id &&
        typeof log.target_ref_id === 'string' &&
        bookingByCode.has(log.target_ref_id)
      ) {
        const code = log.target_ref_id;
        const booking = bookingByCode.get(code)!;
        const dedupeKey = `cancel:${log.id}:${code}`;
        if (seenAdminBookingEvents.has(dedupeKey)) continue;
        seenAdminBookingEvents.add(dedupeKey);

        const timestamp = toIsoTimestamp(log.created_at);
        const facilityName = booking.facility?.name ?? 'Sports Facility';
        const reason =
          typeof log.details?.reason === 'string' && log.details.reason.trim()
            ? log.details.reason.trim()
            : '';

        rawItems.push({
          id: dedupeKey,
          type: 'BOOKING_CANCELLED_BY_ADMIN',
          category: 'BOOKING',
          title: 'Booking Cancelled by Admin',
          message: `Booking ${code} (${facilityName}) was cancelled by Kannur City Police Administration.${reason ? ` Reason: ${reason}` : ''}`,
          amount: null,
          bookingCode: code,
          refundId: null,
          paymentId: null,
          refundStatus: null,
          timestamp,
          read: isReadTimestamp(timestamp),
          link: '/my-bookings',
        });
      }
    }

    const sorted = rawItems
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 30);

    const unreadCount = sorted.filter((item) => !item.read).length;

    return {
      unreadCount,
      lastReadAt: userRecord.notificationsReadAt
        ? toIsoTimestamp(userRecord.notificationsReadAt)
        : null,
      notifications: sorted,
    };
  }

  /**
   * POST /api/notifications/read-all
   * Persists `User.notificationsReadAt` to the current server timestamp so all current
   * notifications become marked as read across page reloads and devices.
   */
  static async markAllAsRead(actor: AuthenticatedUser) {
    const readAt = new Date();
    const updated: any = await prisma.user.update({
      where: { id: actor.id },
      data: { notificationsReadAt: readAt },
      select: {
        id: true,
        notificationsReadAt: true,
      },
    });

    const persistedReadAt = toIsoTimestamp(updated?.notificationsReadAt ?? readAt);
    return {
      readAt: persistedReadAt,
      unreadCount: 0,
    };
  }
}
