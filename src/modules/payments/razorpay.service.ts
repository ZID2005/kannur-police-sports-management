import crypto from 'crypto';
import {
  FacilityCode,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { isBookingRefundsEnabled } from '../../config/env';
import {
  getPaymentGateway,
  getPaymentProviderConfig,
  RazorpayPaymentProvider,
} from '../../services/payments';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import {
  buildMemberIdCardVerificationUrl,
  formatMembershipSessionSlot,
  signMemberIdCardQrToken,
} from '../../utils/idCardQr';
import {
  addCalendarMonthsUtc,
  computeOfficialRenewalPricing,
  computeRenewalValidityWindow,
  getOfficialRenewalPlanSpec,
  resolveMembershipRenewalMeta,
} from '../../utils/membershipRenewal';
import {
  buildPricingBreakdown,
  extractSavedGstMode,
  extractSavedPricingSnapshot,
  normalizeBookingLockMode,
  normalizeGstMode,
  round2,
  toPersistedPricingSnapshot,
} from '../../utils/pricingSnapshot';
import { generateUnifiedGstReceiptId } from '../../utils/sequenceIds';
import {
  doTimeRangesOverlap,
  formatDateOnly,
  formatDateToTime,
  formatEndDateToTime,
  getCurrentIstDateAndMinutes,
  getIstDayOfWeek,
  getTodayIstDateStr,
  parseDateOnly,
  timeToMinutes,
} from '../../utils/time';
import { resolveEffectiveUserCategory } from '../../utils/userAccess';
import {
  acquireFacilityDateTxLocks,
  isBookingHoldActive,
  releaseExpiredBookingHolds,
  runSerializableTx,
  withFacilityDateLock,
} from '../bookings/bookingHolds';
import { getConflictingPartitions } from '../facilities/facilities.service';
import {
  buildMembershipStatusTimeline,
  calculateMembershipFeeFromSnapshot,
  resolveOnlineSettlementQuote,
  sanitizePaymentForApi,
} from './paymentQuote';
import type { SettlePaymentInput, VerifyRazorpayPaymentInput } from './payments.schema';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export type CanonicalPaymentRefundStatus =
  | 'NONE'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED'
  | 'REFUND_FAILED';

export function normalizePaymentRefundStatus(
  rawStatus: string | null | undefined
): CanonicalPaymentRefundStatus {
  const normalized = String(rawStatus ?? '').trim().toUpperCase();
  if (!normalized || normalized === 'NONE') {
    return 'NONE';
  }
  if (normalized === 'PROCESSED' || normalized === 'REFUND_PROCESSED') {
    return 'REFUND_PROCESSED';
  }
  if (normalized === 'FAILED' || normalized === 'REFUND_FAILED') {
    return 'REFUND_FAILED';
  }
  return 'REFUND_INITIATED';
}

export interface BookingRefundPolicyResult {
  refundPercentage: 100 | 50;
  policyTier: 'FULL_REFUND_24H_PLUS' | 'PARTIAL_REFUND_50_PERCENT';
  refundAmountInr: number;
  refundPaise: number;
}

export function computeBookingCancellationRefundPolicy(
  msUntilStart: number,
  capturedAmountInr: number
): BookingRefundPolicyResult {
  const isFullRefund = msUntilStart >= TWENTY_FOUR_HOURS_MS;
  const refundPercentage: 100 | 50 = isFullRefund ? 100 : 50;
  const refundAmountInr = round2(Math.max(0, capturedAmountInr) * (refundPercentage / 100));
  return {
    refundPercentage,
    policyTier: isFullRefund ? 'FULL_REFUND_24H_PLUS' : 'PARTIAL_REFUND_50_PERCENT',
    refundAmountInr,
    refundPaise: Math.round(refundAmountInr * 100),
  };
}

function buildPendingOrderReceiptPlaceholder(): string {
  return `RZP-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function serializeBookingSettlementResponse(params: {
  payment: any;
  booking: any;
  paymentMode: PaymentMode;
  userCategory: UserCategory;
  gstMode: 'EXCLUSIVE' | 'INCLUSIVE';
  pricingBreakdown: any;
  pricingTierLabel: string | null;
}) {
  const {
    payment,
    booking,
    paymentMode,
    userCategory,
    gstMode,
    pricingBreakdown,
    pricingTierLabel,
  } = params;
  const securityDeposit = round2(Number(booking.security_deposit ?? payment.security_deposit ?? 0));
  const admissionFee = round2(Number(booking.admission_fee ?? payment.admission_fee ?? 0));
  const facilityCode = booking.facility?.code ?? FacilityCode.POLICE_TURF;
  const facilityName = booking.facility?.name ?? 'Sports Facility';
  const publicSafePayment = sanitizePaymentForApi(payment, {
    stripAdminFields: paymentMode !== PaymentMode.OFFICE_RECEIPT,
  });

  return {
    payment: {
      ...publicSafePayment,
      user_category: userCategory,
      gst_mode: gstMode,
      security_deposit: securityDeposit.toFixed(2),
      admission_fee: admissionFee.toFixed(2),
      pass_or_booking_code: booking.booking_code,
      facility_code: facilityCode,
      facility_name: facilityName,
      pricing_tier_label: pricingTierLabel,
      pricing_breakdown: pricingBreakdown,
    },
    receipt: {
      receipt_no: payment.receipt_no,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: booking.id,
      booking_or_pass_code: booking.booking_code,
      facility_code: facilityCode,
      facility_name: facilityName,
      status: booking.status,
      activity_mode: (booking as any).activity_mode ?? 'REGULAR',
      user_category: userCategory,
      gst_mode: gstMode,
      security_deposit: securityDeposit.toFixed(2),
      admission_fee: admissionFee.toFixed(2),
      payment_mode: paymentMode,
      gatewayProvider: payment.gatewayProvider ?? null,
      gatewayPaymentId: payment.gatewayPaymentId ?? null,
      gatewayOrderId: payment.gatewayOrderId ?? null,
      gatewayRefundId: payment.gatewayRefundId ?? null,
      refundStatus: normalizePaymentRefundStatus(payment.refundStatus),
      refundedAmount:
        payment.refundedAmount !== null && payment.refundedAmount !== undefined
          ? Number(payment.refundedAmount).toFixed(2)
          : null,
      refundedAt: payment.refundedAt ?? null,
      booking_date: formatDateOnly(booking.booking_date),
      start_time: formatDateToTime(booking.start_time),
      end_time: formatEndDateToTime(booking.end_time, booking.start_time),
      court_partition: booking.court_partition,
      pricing_tier_label: pricingTierLabel,
      pricing_breakdown: pricingBreakdown,
      issued_at: payment.created_at,
    },
    slot_booking: {
      ...booking,
      activity_mode: (booking as any).activity_mode ?? 'REGULAR',
      gst_mode: gstMode,
      security_deposit: securityDeposit.toFixed(2),
      admission_fee: admissionFee.toFixed(2),
      booking_date_formatted: formatDateOnly(booking.booking_date),
      start_time_formatted: formatDateToTime(booking.start_time),
      end_time_formatted: formatEndDateToTime(booking.end_time, booking.start_time),
      pricing_tier_label: pricingTierLabel,
      pricing_breakdown: pricingBreakdown,
    },
  };
}

function serializeMembershipSettlementResponse(params: {
  payment: any;
  membership: any;
  pricingBreakdown: any;
  userCategory: UserCategory;
  gstMode: 'EXCLUSIVE' | 'INCLUSIVE';
  planLabel?: string;
  renewalMeta?: {
    oldValidUntilStr: string | null;
    newValidUntilStr: string | null;
    durationMonths: number;
  } | null;
}) {
  const { payment, membership, pricingBreakdown, userCategory, gstMode, planLabel, renewalMeta } =
    params;
  const facilityCode = membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;
  const facilityName = membership.facility?.name ?? planLabel ?? 'Synthetic Athletic Track';
  const startFormatted = membership.start_date ? formatDateOnly(membership.start_date) : '';
  const endFormatted = membership.end_date ? formatDateOnly(membership.end_date) : '';
  const publicSafePayment = sanitizePaymentForApi(payment, { stripAdminFields: true });
  const freshMeta = resolveMembershipRenewalMeta({
    status: membership.status,
    end_date: membership.end_date,
  });
  const qrToken = signMemberIdCardQrToken({
    membershipId: membership.id,
    userId: membership.user_id,
    passCode: membership.pass_code,
  });
  const qrVerificationUrl = buildMemberIdCardVerificationUrl(qrToken);
  const fee = calculateMembershipFeeFromSnapshot(
    pricingBreakdown,
    membership.duration_months,
    gstMode
  );

  const receipt = {
    receipt_no: payment.receipt_no,
    reference_type: PaymentReferenceType.MEMBERSHIP,
    reference_id: membership.id,
    booking_or_pass_code: membership.pass_code,
    facility_code: facilityCode,
    facility_name: facilityName,
    status: membership.status,
    user_category: userCategory,
    gst_mode: gstMode,
    payment_mode: payment.payment_mode,
    gatewayProvider: payment.gatewayProvider ?? null,
    gatewayPaymentId: payment.gatewayPaymentId ?? null,
    gatewayOrderId: payment.gatewayOrderId ?? null,
    gatewayRefundId: payment.gatewayRefundId ?? null,
    refundStatus: normalizePaymentRefundStatus(payment.refundStatus),
    refundedAmount:
      payment.refundedAmount !== null && payment.refundedAmount !== undefined
        ? Number(payment.refundedAmount).toFixed(2)
        : null,
    refundedAt: payment.refundedAt ?? null,
    start_date: startFormatted,
    end_date: endFormatted,
    duration_months: membership.duration_months,
    session_window: membership.session_window,
    pricing_breakdown: pricingBreakdown,
    issued_at: new Date(payment.created_at ?? new Date()).toISOString(),
  };

  return {
    payment: {
      ...publicSafePayment,
      user_category: userCategory,
      gst_mode: gstMode,
      pass_or_booking_code: membership.pass_code,
      facility_code: facilityCode,
      facility_name: facilityName,
      pricing_breakdown: pricingBreakdown,
    },
    receipt,
    membership: {
      ...membership,
      id_card_saved_at: (membership as any).id_card_saved_at ?? null,
      full_name: membership.user?.full_name ?? 'Portal Member',
      photo_data_url: (membership.user as any)?.photo_data_url ?? null,
      plan_name: planLabel ?? facilityName,
      facility_name: facilityName,
      session_slot: formatMembershipSessionSlot(membership.session_window, facilityCode),
      valid_from: startFormatted,
      user_category: userCategory,
      gst_mode: gstMode,
      start_date_formatted: startFormatted,
      end_date_formatted: endFormatted,
      valid_until: freshMeta.valid_until,
      renewal_status: freshMeta.renewal_status,
      days_remaining: freshMeta.days_remaining,
      days_overdue: freshMeta.days_overdue,
      qr_token: qrToken,
      qr_verification_url: qrVerificationUrl,
      payment_locked: true,
      payment_unlocked: false,
      calculated_tariff: fee,
      pricing_breakdown: pricingBreakdown,
      status_timeline: buildMembershipStatusTimeline(membership),
    },
    ...(renewalMeta
      ? {
          renewal: {
            membership_id: membership.id,
            pass_code: membership.pass_code,
            plan_label: planLabel ?? facilityName,
            duration_months: renewalMeta.durationMonths,
            payment_method: 'ONLINE' as const,
            payment_method_label: 'Online Portal Payment',
            payment_receipt_no: payment.receipt_no,
            old_valid_until: renewalMeta.oldValidUntilStr,
            new_valid_until: renewalMeta.newValidUntilStr,
            renewal_status: freshMeta.renewal_status,
            days_remaining: freshMeta.days_remaining,
            pricing_breakdown: pricingBreakdown,
          },
        }
      : {}),
  };
}

export class RazorpayService {
  /**
   * Creates an authoritative server-priced Razorpay Order for an eligible SLOT_BOOKING or MEMBERSHIP
   * and persists a `PENDING_RECONCILIATION` payment record bound to `gatewayOrderId`.
   * Returns `{ requiresGateway: false }` cleanly when total is Rs 0 (waiver).
   */
  static async createOrderForSettleInput(
    actor: AuthenticatedUser,
    input: SettlePaymentInput
  ): Promise<
    | { requiresGateway: false }
    | {
        requiresGateway: true;
        payload: {
          provider: 'razorpay';
          keyId: string;
          orderId: string;
          amountPaise: number;
          currency: 'INR';
          paymentId: string;
          referenceType: PaymentReferenceType;
          referenceId: string;
          receipt: string;
          prefill: { name: string; email: string };
        };
      }
  > {
    const config = getPaymentProviderConfig();
    if (config.provider !== 'razorpay') {
      throw new AppError('Razorpay gateway is not active.', 400, 'RAZORPAY_NOT_ENABLED');
    }

    if (input.reference_type === PaymentReferenceType.SLOT_BOOKING) {
      await releaseExpiredBookingHolds();
    }

    const quote = await resolveOnlineSettlementQuote(prisma, {
      actor,
      paymentMode: PaymentMode.ONLINE_GATEWAY,
      input,
    });

    if (quote.totalAmount <= 0) {
      return { requiresGateway: false };
    }

    const amountPaise = Math.round(quote.totalAmount * 100);
    const referenceId =
      quote.referenceType === PaymentReferenceType.MEMBERSHIP
        ? quote.membership!.id
        : quote.booking!.id;
    const receiptCode =
      quote.referenceType === PaymentReferenceType.MEMBERSHIP
        ? quote.membership!.pass_code
        : quote.booking!.booking_code;
    const targetUser =
      quote.referenceType === PaymentReferenceType.MEMBERSHIP
        ? quote.membership!.user
        : quote.booking!.user;
    const planLabel =
      quote.referenceType === PaymentReferenceType.MEMBERSHIP
        ? getOfficialRenewalPlanSpec(quote.facilityCode, quote.membership!.duration_months, {
            respectExplicitDuration: true,
          }).planLabel
        : null;

    const gateway = getPaymentGateway();
    const order = await gateway.createOrder({
      amountPaise,
      currency: 'INR',
      receipt: receiptCode,
      notes: {
        reference_type: quote.referenceType,
        reference_id: referenceId,
        user_id: targetUser?.id ?? actor.id,
        pass_or_booking_code: receiptCode,
        ...(planLabel ? { plan_label: planLabel } : {}),
      },
    });

    const existingDraftWithoutOrder = await prisma.payment.findFirst({
      where: {
        reference_type: quote.referenceType,
        reference_id: referenceId,
        status: {
          in: [PaymentStatus.PENDING_RECONCILIATION, PaymentStatus.FAILED],
        },
        gatewayOrderId: null,
      },
      orderBy: { created_at: 'desc' },
    });

    const pendingData: Record<string, any> = {
      receipt_no: existingDraftWithoutOrder?.receipt_no ?? buildPendingOrderReceiptPlaceholder(),
      member_admin_receipt_no: (targetUser as any)?.admin_receipt_no ?? null,
      reference_type: quote.referenceType,
      reference_id: referenceId,
      user_id: targetUser?.id ?? actor.id,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      payment_channel: 'RAZORPAY',
      external_reference_no: null,
      notes: planLabel ? `${planLabel} — Online Checkout` : null,
      base_fee: quote.snapshotCols.base_fee,
      concession_discount: quote.snapshotCols.concession_discount,
      taxable_subtotal: quote.snapshotCols.taxable_subtotal,
      gst_rate: quote.snapshotCols.gst_rate,
      gst_mode: quote.snapshotCols.gst_mode,
      base_amount: quote.baseAmount.toFixed(2),
      gst_amount: quote.gstAmount.toFixed(2),
      security_deposit: quote.securityDeposit.toFixed(2),
      admission_fee: quote.admissionFee.toFixed(2),
      total_amount: quote.totalAmount.toFixed(2),
      total_paid: '0.00',
      status: PaymentStatus.PENDING_RECONCILIATION,
      gatewayProvider: 'RAZORPAY',
      gatewayOrderId: order.orderId,
      gatewayPaymentId: null,
      gatewaySignature: null,
      refundStatus: 'NONE',
      recorded_by_officer_id: null,
    };

    const pendingPayment = existingDraftWithoutOrder
      ? await prisma.payment.update({
          where: { id: existingDraftWithoutOrder.id },
          data: pendingData,
        })
      : await prisma.payment.create({
          data: pendingData as any,
        });

    return {
      requiresGateway: true,
      payload: {
        provider: 'razorpay',
        keyId: config.keyId,
        orderId: order.orderId,
        amountPaise: order.amountPaise,
        currency: 'INR',
        paymentId: pendingPayment.id,
        referenceType: quote.referenceType,
        referenceId,
        receipt: receiptCode,
        prefill: {
          name: targetUser?.full_name ?? actor.full_name,
          email: targetUser?.email ?? '',
        },
      },
    };
  }

  /**
   * Creates an authoritative Razorpay Order for an online membership renewal without extending
   * the membership dates until checkout verification or webhook capture completes.
   */
  static async createOrderForMembershipRenewal(params: {
    existing: any;
    targetUser: any;
    pricing: any;
    window: any;
    cleanNotes: string | null;
    internalAdminReceiptNo: string | null;
  }) {
    const { existing, targetUser, pricing, window, cleanNotes, internalAdminReceiptNo } = params;
    const config = getPaymentProviderConfig();
    if (config.provider !== 'razorpay') {
      throw new AppError('Razorpay gateway is not active.', 400, 'RAZORPAY_NOT_ENABLED');
    }

    const totalInr = round2(Number(pricing.pricing_breakdown.final_total_paid));
    const amountPaise = Math.round(totalInr * 100);
    const gateway = getPaymentGateway();
    const order = await gateway.createOrder({
      amountPaise,
      currency: 'INR',
      receipt: existing.pass_code,
      notes: {
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: existing.id,
        flow: 'MEMBERSHIP_RENEWAL',
        duration_months: String(window.renewalDurationMonths),
        pass_code: existing.pass_code,
      },
    });

    const snapshotCols = toPersistedPricingSnapshot(pricing.pricing_breakdown, pricing.gst_mode);

    const existingDraftWithoutOrder = await prisma.payment.findFirst({
      where: {
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: existing.id,
        status: {
          in: [PaymentStatus.PENDING_RECONCILIATION, PaymentStatus.FAILED],
        },
        gatewayOrderId: null,
      },
      orderBy: { created_at: 'desc' },
    });

    const pendingData: Record<string, any> = {
      receipt_no: existingDraftWithoutOrder?.receipt_no ?? buildPendingOrderReceiptPlaceholder(),
      member_admin_receipt_no: internalAdminReceiptNo,
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: existing.id,
      user_id: existing.user_id,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      payment_channel: 'RAZORPAY',
      external_reference_no: `RENEWAL_PLAN:${window.renewalDurationMonths}`,
      notes: cleanNotes ?? `${pricing.plan_label} — Online Renewal`,
      base_fee: snapshotCols.base_fee,
      concession_discount: snapshotCols.concession_discount,
      taxable_subtotal: snapshotCols.taxable_subtotal,
      gst_rate: snapshotCols.gst_rate,
      gst_mode: snapshotCols.gst_mode,
      base_amount: pricing.pricing_breakdown.taxable_subtotal,
      gst_amount: pricing.pricing_breakdown.gst_amount,
      security_deposit: '0.00',
      admission_fee: '0.00',
      total_amount: pricing.pricing_breakdown.final_total_paid,
      total_paid: '0.00',
      status: PaymentStatus.PENDING_RECONCILIATION,
      gatewayProvider: 'RAZORPAY',
      gatewayOrderId: order.orderId,
      gatewayPaymentId: null,
      gatewaySignature: null,
      refundStatus: 'NONE',
      recorded_by_officer_id: null,
    };

    const pendingPayment = existingDraftWithoutOrder
      ? await prisma.payment.update({
          where: { id: existingDraftWithoutOrder.id },
          data: pendingData,
        })
      : await prisma.payment.create({
          data: pendingData as any,
        });

    return {
      provider: 'razorpay' as const,
      keyId: config.keyId,
      orderId: order.orderId,
      amountPaise: order.amountPaise,
      currency: 'INR' as const,
      paymentId: pendingPayment.id,
      referenceType: PaymentReferenceType.MEMBERSHIP,
      referenceId: existing.id,
      receipt: existing.pass_code,
      prefill: {
        name: targetUser.full_name,
        email: targetUser.email ?? '',
      },
    };
  }

  /**
   * Idempotently marks a Razorpay order as SETTLED, activates/extends its booking or membership,
   * and mints the official GST receipt ID exactly once (safe under concurrent verify + webhook).
   */
  static async finalizeGatewayPaymentByOrderId(params: {
    orderId: string;
    paymentId: string;
    signature?: string | null;
  }): Promise<any | null> {
    const initialPaymentLookup = await prisma.payment.findUnique({
      where: { gatewayOrderId: params.orderId },
      select: {
        id: true,
        reference_type: true,
        reference_id: true,
      },
    });

    if (!initialPaymentLookup) {
      return null;
    }

    if (initialPaymentLookup.reference_type === PaymentReferenceType.SLOT_BOOKING) {
      const bookingMeta = await prisma.slotBooking.findUnique({
        where: { id: initialPaymentLookup.reference_id },
        select: {
          id: true,
          facility_id: true,
          booking_date: true,
        },
      });
      if (!bookingMeta) {
        throw new AppError('Referenced booking record not found.', 404, 'BOOKING_NOT_FOUND');
      }

      const lockKey = `${bookingMeta.facility_id}:${formatDateOnly(bookingMeta.booking_date)}`;

      const phaseOneResult = await withFacilityDateLock(lockKey, async () =>
        runSerializableTx(async (tx) => {
          const txNow = new Date();
          await acquireFacilityDateTxLocks(
            tx as any,
            bookingMeta.facility_id,
            bookingMeta.booking_date,
            lockKey
          );
          await releaseExpiredBookingHolds(tx as any, txNow);

          const payment = await tx.payment.findUnique({
            where: { gatewayOrderId: params.orderId },
            include: {
              user: {
                select: {
                  id: true,
                  admin_receipt_no: true,
                  username: true,
                  full_name: true,
                  email: true,
                  role: true,
                  govtVerificationStatus: true,
                  photo_data_url: true,
                },
              },
            },
          });
          if (!payment) {
            return { kind: 'NOT_FOUND' as const };
          }

          const booking = await tx.slotBooking.findUnique({
            where: { id: payment.reference_id },
            include: {
              facility: true,
              user: {
                select: {
                  id: true,
                  admin_receipt_no: true,
                  username: true,
                  full_name: true,
                  email: true,
                  role: true,
                  govtVerificationStatus: true,
                },
              },
            },
          });
          if (!booking) {
            throw new AppError('Referenced booking record not found.', 404, 'BOOKING_NOT_FOUND');
          }

          const userCategory = resolveEffectiveUserCategory(payment.user ?? booking.user);

          const gstMode = extractSavedGstMode(payment.gst_mode ? payment : booking);
          const pricingBreakdown =
            extractSavedPricingSnapshot(payment) ??
            extractSavedPricingSnapshot(booking) ??
            buildPricingBreakdown({
              taxableSubtotal: round2(Number(payment.base_amount)),
              standardPublicBase: null,
              gstRate: Number(payment.gst_rate ?? 18),
              gstMode,
              gstAmount: round2(Number(payment.gst_amount)),
              finalTotal: round2(Number(payment.total_amount)),
              userCategory,
              securityDeposit: round2(Number(payment.security_deposit ?? 0)),
            });

          const alreadySettled =
            payment.status === PaymentStatus.SETTLED || payment.status === PaymentStatus.REFUNDED;

          if (alreadySettled) {
            let cleanBooking: any = booking;
            if ((booking as any).holdExpiresAt !== null && (booking as any).holdExpiresAt !== undefined) {
              cleanBooking = await tx.slotBooking.update({
                where: { id: booking.id },
                data: { holdExpiresAt: null } as any,
                include: {
                  facility: true,
                  user: {
                    select: {
                      id: true,
                      username: true,
                      full_name: true,
                      role: true,
                    },
                  },
                },
              });
            }
            return {
              kind: 'SETTLED' as const,
              response: serializeBookingSettlementResponse({
                payment,
                booking: cleanBooking,
                paymentMode: payment.payment_mode,
                userCategory,
                gstMode,
                pricingBreakdown,
                pricingTierLabel: (cleanBooking as any).pricing_tier_label ?? null,
              }),
            };
          }

          const existingRefundStatus = normalizePaymentRefundStatus((payment as any).refundStatus);
          if (
            existingRefundStatus === 'REFUND_INITIATED' ||
            existingRefundStatus === 'REFUND_PROCESSED' ||
            Boolean((payment as any).gatewayRefundId)
          ) {
            const refundedAmt = round2(
              Number((payment as any).refundedAmount ?? payment.total_amount ?? 0)
            ).toFixed(2);
            const effectiveRefundStatus =
              existingRefundStatus !== 'NONE' ? existingRefundStatus : 'REFUND_INITIATED';
            return {
              kind: 'ALREADY_REFUNDED' as const,
              refundId: (payment as any).gatewayRefundId ?? null,
              refundStatus: effectiveRefundStatus,
              refundedAmount: refundedAmt,
              bookingCode: booking.booking_code,
              message: `Your 10-minute slot hold expired and the slot has already been booked by another user. Automatic refund ${(payment as any).gatewayRefundId ? `(${(payment as any).gatewayRefundId}) ` : ''}was already ${effectiveRefundStatus === 'REFUND_PROCESSED' ? 'processed' : 'initiated'}.`,
            };
          }

          // Guard against late-payment collision if this hold expired and another user took capacity,
          // an Admin authority block / weekly block now covers the slot, or the slot is now in the past (IST)
          const conflictingPartitions = getConflictingPartitions(booking.court_partition);
          const bookingDateStr = formatDateOnly(booking.booking_date);
          const bookingDayOfWeek = getIstDayOfWeek(bookingDateStr);
          const authorityBlockDelegate =
            (tx as any).authorityBlock ?? (prisma as any).authorityBlock;
          const weeklyBlockDelegate =
            (tx as any).facilityWeeklyBlock ?? (prisma as any).facilityWeeklyBlock;

          const [rawOtherBookings, activeAuthorityBlocks, activeWeeklyBlocks] = await Promise.all([
            tx.slotBooking.findMany({
              where: {
                facility_id: booking.facility_id,
                booking_date: booking.booking_date,
                status: {
                  in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT],
                },
                court_partition: { in: conflictingPartitions },
              },
            }),
            authorityBlockDelegate && typeof authorityBlockDelegate.findMany === 'function'
              ? (authorityBlockDelegate.findMany({
                  where: {
                    facility_id: booking.facility_id,
                    block_date: booking.booking_date,
                    is_active: true,
                    court_partition: { in: conflictingPartitions },
                  },
                }) as Promise<any[]>)
              : Promise.resolve([] as any[]),
            weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
              ? (weeklyBlockDelegate.findMany({
                  where: {
                    facility_id: booking.facility_id,
                    day_of_week: bookingDayOfWeek,
                    is_active: true,
                  },
                }) as Promise<any[]>)
              : Promise.resolve([] as any[]),
          ]);

          const overlappingActiveOthers = (rawOtherBookings as any[]).filter(
            (other) =>
              other.id !== booking.id &&
              (other as any).activity_mode !== 'TRACK_CHECKIN' &&
              doTimeRangesOverlap(booking.start_time, booking.end_time, other.start_time, other.end_time) &&
              isBookingHoldActive(other, txNow)
          );

          const bookingLockMode = normalizeBookingLockMode(
            (booking.facility as any)?.booking_lock_mode,
            booking.facility?.code
          );
          const facilitySlotCapacity = Math.max(
            1,
            Number(
              (booking.facility as any)?.slot_capacity ??
                (booking.facility as any)?.max_capacity_per_slot ??
                1
            ) || 1
          );
          const otherExclusive = overlappingActiveOthers.some(
            (other) =>
              (other as any).activity_mode === 'TOURNAMENT_HIRE' ||
              (other as any).activity_mode === 'ATHLETIC_MEET'
          );
          const isLateExclusive =
            (booking as any).activity_mode === 'ATHLETIC_MEET' ||
            (booking as any).activity_mode === 'TOURNAMENT_HIRE';

          const hasOtherSlotCollision =
            otherExclusive || isLateExclusive
              ? overlappingActiveOthers.length > 0
              : bookingLockMode === 'SHARED_CAPACITY' && !booking.facility?.is_partitionable
                ? overlappingActiveOthers.length >= facilitySlotCapacity
                : overlappingActiveOthers.length > 0;

          const hasAuthorityBlockCollision = activeAuthorityBlocks.some((blk) =>
            doTimeRangesOverlap(booking.start_time, booking.end_time, blk.start_time, blk.end_time)
          );
          const hasWeeklyBlockCollision = activeWeeklyBlocks.some((wb) =>
            doTimeRangesOverlap(booking.start_time, booking.end_time, wb.start_time, wb.end_time)
          );
          const { todayIst, nowIstMinutes } = getCurrentIstDateAndMinutes(txNow);
          const bookingStartMins = timeToMinutes(formatDateToTime(booking.start_time));
          const isSlotNowInPast =
            bookingDateStr < todayIst ||
            (bookingDateStr === todayIst && bookingStartMins <= nowIstMinutes);

          const hasCollision =
            hasOtherSlotCollision ||
            hasAuthorityBlockCollision ||
            hasWeeklyBlockCollision ||
            isSlotNowInPast;

          const bookingHoldExpiredOrClosed =
            booking.status === SlotBookingStatus.CANCELLED ||
            booking.status === SlotBookingStatus.REFUNDED ||
            (booking.status === SlotBookingStatus.PENDING_PAYMENT &&
              (booking as any).holdExpiresAt != null &&
              new Date((booking as any).holdExpiresAt).getTime() <= txNow.getTime());

          const wasManuallyCancelled =
            booking.status === SlotBookingStatus.CANCELLED &&
            (booking as any).holdExpiresAt == null;

          if (
            booking.status === SlotBookingStatus.REFUNDED ||
            wasManuallyCancelled ||
            (bookingHoldExpiredOrClosed && hasCollision)
          ) {
            if (booking.status !== SlotBookingStatus.CANCELLED && booking.status !== SlotBookingStatus.REFUNDED) {
              await tx.slotBooking.update({
                where: { id: booking.id },
                data: { status: SlotBookingStatus.CANCELLED },
              });
            }

            const refundAmountInr = round2(Number(payment.total_amount ?? 0));
            await tx.payment.update({
              where: { id: payment.id },
              data: {
                status: PaymentStatus.FAILED,
                payment_channel: 'RAZORPAY',
                external_reference_no: params.paymentId,
                gatewayProvider: 'RAZORPAY',
                gatewayPaymentId: params.paymentId,
                gatewaySignature: params.signature ?? payment.gatewaySignature ?? null,
                refundStatus: 'REFUND_INITIATED',
                refundedAmount: refundAmountInr.toFixed(2),
                notes:
                  'Late payment collision: 10-minute hold expired and slot was taken; automatic refund initiated.',
              } as any,
            });

            return {
              kind: 'NEEDS_COLLISION_REFUND' as const,
              paymentId: payment.id,
              refundAmountInr,
              refundPaise: Math.round(refundAmountInr * 100),
              bookingCode: booking.booking_code,
              bookingId: booking.id,
              userId: booking.user_id,
              facilityId: booking.facility_id,
            };
          }

          const existingByBookingCode = await tx.payment.findUnique({
            where: { receipt_no: booking.booking_code },
          });
          const receiptNo =
            !existingByBookingCode || existingByBookingCode.id === payment.id
              ? booking.booking_code
              : await generateUnifiedGstReceiptId(tx);

          const settledPayment = await tx.payment.update({
            where: { id: payment.id },
            data: {
              receipt_no: receiptNo,
              status: PaymentStatus.SETTLED,
              payment_channel: 'RAZORPAY',
              external_reference_no: params.paymentId,
              total_paid: payment.total_amount,
              gatewayProvider: 'RAZORPAY',
              gatewayPaymentId: params.paymentId,
              gatewaySignature: params.signature ?? payment.gatewaySignature ?? null,
            },
          });

          if (typeof (tx.payment as any).deleteMany === 'function') {
            await (tx.payment as any).deleteMany({
              where: {
                id: { not: settledPayment.id },
                reference_type: PaymentReferenceType.SLOT_BOOKING,
                reference_id: booking.id,
                status: PaymentStatus.PENDING_RECONCILIATION,
                gatewayPaymentId: null,
              },
            });
          }

          const admissionFee = round2(Number(payment.admission_fee ?? booking.admission_fee ?? 0));
          if (
            booking.facility?.code === FacilityCode.BADMINTON_COURT &&
            admissionFee > 0 &&
            typeof (tx.user as any)?.update === 'function'
          ) {
            await (tx.user as any)
              .update({
                where: { id: booking.user_id },
                data: { badminton_admission_paid: true },
              })
              .catch(() => {});
          }

          const confirmedBooking = await tx.slotBooking.update({
            where: { id: booking.id },
            data: {
              status: SlotBookingStatus.CONFIRMED,
              holdExpiresAt: null,
              base_fee: payment.base_fee ?? pricingBreakdown.base_fee,
              concession_discount:
                payment.concession_discount ?? pricingBreakdown.concession_discount,
              taxable_subtotal: payment.taxable_subtotal ?? pricingBreakdown.taxable_subtotal,
              gst_rate: payment.gst_rate ?? String(pricingBreakdown.gst_rate),
              gst_mode: gstMode,
              gst_amount: payment.gst_amount ?? pricingBreakdown.gst_amount,
              total_amount: payment.total_amount,
              total_paid: pricingBreakdown.final_total_paid,
            } as any,
            include: {
              facility: true,
              user: {
                select: {
                  id: true,
                  username: true,
                  full_name: true,
                  role: true,
                },
              },
            },
          });

          return {
            kind: 'SETTLED' as const,
            response: serializeBookingSettlementResponse({
              payment: settledPayment,
              booking: confirmedBooking,
              paymentMode: settledPayment.payment_mode,
              userCategory,
              gstMode,
              pricingBreakdown,
              pricingTierLabel: (confirmedBooking as any).pricing_tier_label ?? null,
            }),
          };
        })
      );

      if (phaseOneResult.kind === 'NOT_FOUND') {
        return null;
      }
      if (phaseOneResult.kind === 'SETTLED') {
        return phaseOneResult.response;
      }
      if (phaseOneResult.kind === 'ALREADY_REFUNDED') {
        return {
          collisionRefunded: true,
          refundId: phaseOneResult.refundId,
          refundStatus: phaseOneResult.refundStatus,
          refundedAmount: phaseOneResult.refundedAmount,
          bookingCode: phaseOneResult.bookingCode,
          message: phaseOneResult.message,
        };
      }

      // Execute Razorpay refund outside the DB transaction lock
      const gateway = getPaymentGateway();
      let refundResult: Awaited<ReturnType<typeof gateway.refundPayment>>;
      try {
        refundResult = await gateway.refundPayment({
          paymentId: params.paymentId,
          amountPaise: phaseOneResult.refundPaise,
          speed: 'normal',
          receipt: phaseOneResult.bookingCode,
          notes: {
            booking_code: phaseOneResult.bookingCode,
            reason: 'LATE_PAYMENT_HOLD_EXPIRED_COLLISION',
          },
        });
      } catch (refundError) {
        const rawErrMsg =
          refundError instanceof Error && refundError.message
            ? refundError.message
            : 'Gateway refund request failed';
        const sanitizedReason =
          rawErrMsg
            .replace(/https?:\/\/\S+/gi, '[redacted-url]')
            .replace(/rzp_(?:test|live)_[a-zA-Z0-9]+/gi, '[redacted]')
            .replace(/(?:bearer\s+\S+|secret\s*[:=]\s*\S+|token\s*[:=]\s*\S+|authorization\s*[:=]\s*\S+)/gi, '[redacted]')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180) || 'Gateway refund request failed';

        await prisma.payment.update({
          where: { id: phaseOneResult.paymentId },
          data: {
            refundStatus: 'REFUND_FAILED',
            notes: `Late payment collision auto-refund failed (${sanitizedReason}). Manual Sports Complex desk reconciliation required.`,
          } as any,
        });

        await recordAuditLog({
          officerId: phaseOneResult.userId,
          actionCategory: 'BOOKING_REFUND_FAILED',
          actionDescription: `Automatic full refund (INR ${phaseOneResult.refundAmountInr.toFixed(2)}, REFUND_FAILED) failed for late-captured booking '${phaseOneResult.bookingCode}' after hold expiry collision: ${sanitizedReason}`,
          targetRefId: phaseOneResult.bookingCode,
          details: {
            booking_id: phaseOneResult.bookingId,
            booking_code: phaseOneResult.bookingCode,
            payment_id: phaseOneResult.paymentId,
            gateway_payment_id: params.paymentId,
            refunded_amount: phaseOneResult.refundAmountInr.toFixed(2),
            refund_paise: phaseOneResult.refundPaise,
            refund_status: 'REFUND_FAILED',
            reason: 'LATE_PAYMENT_HOLD_EXPIRED_COLLISION',
            failure_reason: sanitizedReason,
          },
          ipAddress: '127.0.0.1',
        }).catch(() => {});

        return {
          collisionRefunded: true,
          refundId: null,
          refundStatus: 'REFUND_FAILED',
          refundedAmount: phaseOneResult.refundAmountInr.toFixed(2),
          bookingCode: phaseOneResult.bookingCode,
          message:
            'Your 10-minute slot hold expired and the slot has already been booked by another user. Automatic refund initiation could not be completed right now; our Sports Complex desk has been flagged to process your full refund manually.',
        };
      }

      const resolvedRefundStatus = normalizePaymentRefundStatus(
        refundResult.rawStatus ?? refundResult.status
      );
      const isProcessed = resolvedRefundStatus === 'REFUND_PROCESSED';
      const isFailed = resolvedRefundStatus === 'REFUND_FAILED';

      await prisma.payment.update({
        where: { id: phaseOneResult.paymentId },
        data: {
          gatewayRefundId: refundResult.refundId,
          refundedAmount: phaseOneResult.refundAmountInr.toFixed(2),
          refundStatus: resolvedRefundStatus,
          ...(isProcessed
            ? {
                refundedAt: new Date(),
                status: PaymentStatus.REFUNDED,
              }
            : {}),
        } as any,
      });

      await recordAuditLog({
        officerId: phaseOneResult.userId,
        actionCategory: isProcessed
          ? 'BOOKING_REFUND_PROCESSED'
          : isFailed
            ? 'BOOKING_REFUND_FAILED'
            : 'BOOKING_REFUND_INITIATED',
        actionDescription: `Automatic full refund (${refundResult.refundId}, INR ${phaseOneResult.refundAmountInr.toFixed(2)}, ${resolvedRefundStatus}) triggered for late-captured booking '${phaseOneResult.bookingCode}' after hold expiry collision.`,
        targetRefId: phaseOneResult.bookingCode,
        details: {
          booking_id: phaseOneResult.bookingId,
          booking_code: phaseOneResult.bookingCode,
          payment_id: phaseOneResult.paymentId,
          gateway_payment_id: params.paymentId,
          gateway_refund_id: refundResult.refundId,
          refunded_amount: phaseOneResult.refundAmountInr.toFixed(2),
          refund_paise: phaseOneResult.refundPaise,
          refund_status: resolvedRefundStatus,
          reason: 'LATE_PAYMENT_HOLD_EXPIRED_COLLISION',
        },
        ipAddress: '127.0.0.1',
      }).catch(() => {});

      return {
        collisionRefunded: true,
        refundId: refundResult.refundId,
        refundStatus: resolvedRefundStatus,
        refundedAmount: phaseOneResult.refundAmountInr.toFixed(2),
        bookingCode: phaseOneResult.bookingCode,
        message: `Your 10-minute slot hold expired and the slot has already been booked by another user. A full automatic refund (${refundResult.refundId}) has been ${isProcessed ? 'processed' : 'initiated'} to your original payment method.`,
      };
    }

    const runTx = async (tx: typeof prisma) => {
      const payment = await tx.payment.findUnique({
        where: { gatewayOrderId: params.orderId },
        include: {
          user: {
            select: {
              id: true,
              admin_receipt_no: true,
              username: true,
              full_name: true,
              email: true,
              role: true,
              govtVerificationStatus: true,
              photo_data_url: true,
            },
          },
        },
      });

      if (!payment) {
        return null;
      }

      const alreadySettled =
        payment.status === PaymentStatus.SETTLED || payment.status === PaymentStatus.REFUNDED;

      // ReferenceType === MEMBERSHIP
      const membership = await tx.membership.findUnique({
        where: { id: payment.reference_id },
        include: {
          facility: true,
          reviewed_by_officer: {
            select: { id: true, username: true, full_name: true },
          },
          user: {
            select: {
              id: true,
              admin_receipt_no: true,
              username: true,
              full_name: true,
              email: true,
              role: true,
              govtVerificationStatus: true,
              photo_data_url: true,
            },
          },
        },
      });
      if (!membership) {
        throw new AppError(
          'Referenced membership record not found.',
          404,
          'MEMBERSHIP_NOT_FOUND'
        );
      }

      const userCategory = resolveEffectiveUserCategory(payment.user ?? membership.user);
      const userRole =
        userCategory === UserCategory.GOVT_PERSONNEL
          ? UserRole.GOVT_PERSONNEL
          : UserRole.PUBLIC;

      const gstMode = normalizeGstMode(
        (payment as any).gst_mode ?? (membership.facility as any)?.gst_mode
      );
      const pricingBreakdown =
        extractSavedPricingSnapshot(payment) ??
        extractSavedPricingSnapshot(membership) ??
        buildPricingBreakdown({
          taxableSubtotal: round2(Number(payment.base_amount)),
          standardPublicBase: null,
          gstRate: Number(payment.gst_rate ?? 18),
          gstMode,
          gstAmount: round2(Number(payment.gst_amount)),
          finalTotal: round2(Number(payment.total_amount)),
          userCategory,
        });

      const extRef = String(payment.external_reference_no ?? '');
      const renewalMatch = /^RENEWAL_PLAN:(\d+)$/.exec(extRef);
      const isRenewal =
        Boolean(renewalMatch) ||
        membership.status === MembershipStatus.ACTIVE ||
        membership.status === MembershipStatus.EXPIRED;

      const membershipPlanSpec = getOfficialRenewalPlanSpec(
        membership.facility?.code,
        membership.duration_months,
        { respectExplicitDuration: true }
      );

      if (alreadySettled) {
        let repairedMembership = membership;
        if (
          membership.status === MembershipStatus.ACTIVE &&
          (!membership.start_date || !membership.end_date)
        ) {
          const fallbackAnchor = parseDateOnly(
            getTodayIstDateStr(payment.created_at ?? membership.created_at ?? new Date())
          );
          const repairedStart = membership.start_date ?? fallbackAnchor;
          const repairedEnd =
            membership.end_date ??
            addCalendarMonthsUtc(repairedStart, Math.max(1, membership.duration_months));
          repairedMembership = await tx.membership.update({
            where: { id: membership.id },
            data: {
              start_date: repairedStart,
              end_date: repairedEnd,
            },
            include: {
              facility: true,
              reviewed_by_officer: {
                select: { id: true, username: true, full_name: true },
              },
              user: {
                select: {
                  id: true,
                  admin_receipt_no: true,
                  username: true,
                  full_name: true,
                  email: true,
                  role: true,
                  govtVerificationStatus: true,
                  photo_data_url: true,
                },
              },
            },
          });
        }
        return serializeMembershipSettlementResponse({
          payment,
          membership: repairedMembership,
          pricingBreakdown,
          userCategory,
          gstMode,
          planLabel: membershipPlanSpec.planLabel,
        });
      }

      const officialReceiptNo = String(payment.receipt_no ?? '').startsWith('RZP-')
        ? await generateUnifiedGstReceiptId(tx)
        : payment.receipt_no;

      const settledPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          receipt_no: officialReceiptNo,
          status: PaymentStatus.SETTLED,
          payment_channel: 'RAZORPAY',
          external_reference_no: params.paymentId,
          total_paid: payment.total_amount,
          notes: payment.notes ?? `${membershipPlanSpec.planLabel} — Online Checkout`,
          gatewayProvider: 'RAZORPAY',
          gatewayPaymentId: params.paymentId,
          gatewaySignature: params.signature ?? payment.gatewaySignature ?? null,
        },
      });

      if (typeof (tx.payment as any).deleteMany === 'function') {
        await (tx.payment as any).deleteMany({
          where: {
            id: { not: settledPayment.id },
            reference_type: PaymentReferenceType.MEMBERSHIP,
            reference_id: membership.id,
            status: PaymentStatus.PENDING_RECONCILIATION,
            gatewayPaymentId: null,
          },
        });
      }

      if (!isRenewal && membership.status === MembershipStatus.APPROVED_UNPAID) {
        const settlementNow = new Date();
        const startDate = parseDateOnly(getTodayIstDateStr(settlementNow));
        const endDate = addCalendarMonthsUtc(startDate, membership.duration_months);

        const activatedMembership = await tx.membership.update({
          where: { id: membership.id },
          data: {
            start_date: startDate,
            end_date: endDate,
            status: MembershipStatus.ACTIVE,
            base_fee: payment.base_fee ?? pricingBreakdown.base_fee,
            concession_discount:
              payment.concession_discount ?? pricingBreakdown.concession_discount,
            taxable_subtotal: payment.taxable_subtotal ?? pricingBreakdown.taxable_subtotal,
            gst_rate: payment.gst_rate ?? String(pricingBreakdown.gst_rate),
            gst_mode: gstMode,
            gst_amount: payment.gst_amount ?? pricingBreakdown.gst_amount,
            total_paid: pricingBreakdown.final_total_paid,
          } as any,
          include: {
            facility: true,
            reviewed_by_officer: {
              select: { id: true, username: true, full_name: true },
            },
            user: {
              select: {
                id: true,
                username: true,
                full_name: true,
                email: true,
                role: true,
                photo_data_url: true,
              },
            },
          },
        });

        return serializeMembershipSettlementResponse({
          payment: settledPayment,
          membership: activatedMembership,
          pricingBreakdown,
          userCategory,
          gstMode,
          planLabel: membershipPlanSpec.planLabel,
        });
      }

      // Membership Renewal Flow
      const renewalMonths = renewalMatch
        ? Number.parseInt(renewalMatch[1], 10)
        : membership.duration_months;
      const facilityTariffs =
        typeof (tx as any).tariff?.findMany === 'function'
          ? await (tx as any).tariff.findMany({
              where: { facility_id: membership.facility_id, is_active: true },
            })
          : [];
      const pricing = computeOfficialRenewalPricing({
        facility: membership.facility,
        tariffs: facilityTariffs,
        userRole,
        isPoliceWaiver: Boolean((membership as any).is_police_waiver),
        durationMonths: membership.duration_months,
        explicitDurationMonths: renewalMonths === 1 || renewalMonths === 6 ? renewalMonths : null,
      });
      const window = computeRenewalValidityWindow({
        facilityCode: membership.facility?.code,
        durationMonths: membership.duration_months,
        explicitDurationMonths: renewalMonths === 1 || renewalMonths === 6 ? renewalMonths : null,
        status: membership.status,
        startDate: membership.start_date,
        endDate: membership.end_date,
      });

      const updatedMembership = await tx.membership.update({
        where: { id: membership.id },
        data: {
          status: MembershipStatus.ACTIVE,
          start_date: window.newStartDate,
          end_date: window.newEndDate,
          duration_months: window.renewalDurationMonths,
          base_fee: payment.base_fee ?? pricingBreakdown.base_fee,
          concession_discount:
            payment.concession_discount ?? pricingBreakdown.concession_discount,
          taxable_subtotal: payment.taxable_subtotal ?? pricingBreakdown.taxable_subtotal,
          gst_rate: payment.gst_rate ?? String(pricingBreakdown.gst_rate),
          gst_mode: gstMode,
          gst_amount: payment.gst_amount ?? pricingBreakdown.gst_amount,
          total_paid: pricingBreakdown.final_total_paid,
          officer_remarks:
            payment.notes && !String(payment.notes).includes('Online Renewal')
              ? `Renewed via Razorpay · ${payment.notes}`
              : 'Renewed online via Razorpay Checkout',
        } as any,
        include: {
          facility: true,
          reviewed_by_officer: {
            select: { id: true, username: true, full_name: true },
          },
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              email: true,
              role: true,
              photo_data_url: true,
            },
          },
        },
      });

      return serializeMembershipSettlementResponse({
        payment: settledPayment,
        membership: updatedMembership,
        pricingBreakdown,
        userCategory,
        gstMode,
        planLabel: pricing.plan_label,
        renewalMeta: {
          oldValidUntilStr: window.oldValidUntilStr,
          newValidUntilStr: window.newValidUntilStr,
          durationMonths: window.renewalDurationMonths,
        },
      });
    };

    if (typeof (prisma as any).$transaction === 'function') {
      return prisma.$transaction(async (tx) => runTx(tx as unknown as typeof prisma));
    }
    return runTx(prisma);
  }

  /**
   * POST /api/payments/razorpay/verify
   * Verifies Razorpay Checkout signature against the server-stored `gatewayOrderId`
   * using HMAC-SHA256 + timingSafeEqual, then settles idempotently.
   */
  static async verifyCheckoutAndSettle(
    actor: AuthenticatedUser,
    input: VerifyRazorpayPaymentInput
  ) {
    const storedPayment = await prisma.payment.findUnique({
      where: { gatewayOrderId: input.razorpay_order_id },
    });

    if (!storedPayment || !storedPayment.gatewayOrderId) {
      throw new AppError(
        `No pending gateway order matches '${input.razorpay_order_id}'.`,
        404,
        'PAYMENT_ORDER_NOT_FOUND'
      );
    }

    if (storedPayment.user_id !== actor.id && actor.role !== UserRole.STAFF_ADMIN) {
      throw new AppError(
        'You are not authorized to verify payment for another user’s order.',
        403,
        'FORBIDDEN_PAYMENT_ACCESS'
      );
    }

    const config = getPaymentProviderConfig();
    if (config.provider !== 'razorpay') {
      throw new AppError('Razorpay gateway is not enabled.', 400, 'RAZORPAY_NOT_ENABLED');
    }

    const gateway = getPaymentGateway();
    const isValid = gateway.verifyCheckoutSignature({
      orderId: storedPayment.gatewayOrderId,
      paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature,
    });

    if (!isValid) {
      throw new AppError(
        'Razorpay payment signature verification failed.',
        400,
        'INVALID_RAZORPAY_SIGNATURE'
      );
    }

    const finalized = await this.finalizeGatewayPaymentByOrderId({
      orderId: storedPayment.gatewayOrderId,
      paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature,
    });

    if (!finalized) {
      throw new AppError('Unable to finalize payment order.', 404, 'PAYMENT_ORDER_NOT_FOUND');
    }

    if ((finalized as any).collisionRefunded) {
      throw new AppError(
        (finalized as any).message ??
          'Your 10-minute slot hold expired and the slot was claimed by another user. An automatic refund has been initiated.',
        409,
        'HOLD_EXPIRED_SLOT_TAKEN',
        {
          refund_id: (finalized as any).refundId ?? null,
          refund_status: normalizePaymentRefundStatus(
            (finalized as any).refundStatus ?? 'REFUND_INITIATED'
          ),
          refunded_amount: (finalized as any).refundedAmount ?? null,
          booking_code: (finalized as any).bookingCode ?? null,
        }
      );
    }

    return finalized;
  }

  /**
   * POST /api/payments/razorpay/webhook
   * Verifies `X-Razorpay-Signature` over raw request bytes, deduplicates via `x-razorpay-event-id`
   * in `payment_webhook_events`, and reconciles payment/refund events idempotently.
   */
  static async handleWebhook(
    rawBody: Buffer,
    signatureHeader: string,
    eventIdHeader: string
  ) {
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      throw new AppError('Webhook body must be raw JSON bytes.', 400, 'INVALID_WEBHOOK_PAYLOAD');
    }

    const config = getPaymentProviderConfig();
    const verifier = new RazorpayPaymentProvider({
      keyId: config.keyId || 'webhook_verifier',
      keySecret: config.keySecret || 'webhook_verifier',
      webhookSecret: config.webhookSecret,
    });

    if (!verifier.verifyWebhookSignature(rawBody, signatureHeader)) {
      throw new AppError(
        'Invalid Razorpay webhook signature.',
        400,
        'INVALID_WEBHOOK_SIGNATURE'
      );
    }

    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError('Malformed Razorpay webhook JSON.', 400, 'INVALID_WEBHOOK_PAYLOAD');
    }

    const cleanEventId =
      eventIdHeader.trim() ||
      (typeof payload?.id === 'string' && payload.id.trim()) ||
      crypto.createHash('sha256').update(rawBody).digest('hex');

    const webhookDelegate = (prisma as any).paymentWebhookEvent;
    if (webhookDelegate && typeof webhookDelegate.findUnique === 'function') {
      const existingEvent = await webhookDelegate.findUnique({
        where: { eventId: cleanEventId },
      });
      if (existingEvent) {
        return {
          deduplicated: true,
          eventId: cleanEventId,
          eventType: existingEvent.eventType,
        };
      }
    }

    const eventType = String(payload?.event ?? 'unknown').trim();
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderEntity = payload?.payload?.order?.entity;
    const refundEntity = payload?.payload?.refund?.entity;

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const orderId =
        (typeof paymentEntity?.order_id === 'string' && paymentEntity.order_id.trim()) ||
        (typeof orderEntity?.id === 'string' && orderEntity.id.trim()) ||
        null;
      const paymentId =
        (typeof paymentEntity?.id === 'string' && paymentEntity.id.trim()) ||
        (typeof orderEntity?.id === 'string' && `ordpay_${orderEntity.id}`) ||
        null;

      if (orderId && paymentId) {
        await this.finalizeGatewayPaymentByOrderId({
          orderId,
          paymentId,
          signature: null,
        });
      }
    } else if (eventType === 'payment.failed') {
      const orderId =
        typeof paymentEntity?.order_id === 'string' ? paymentEntity.order_id.trim() : null;
      const paymentId =
        typeof paymentEntity?.id === 'string' ? paymentEntity.id.trim() : null;

      if (orderId) {
        const payment = await prisma.payment.findUnique({
          where: { gatewayOrderId: orderId },
        });
        if (payment && payment.status !== PaymentStatus.SETTLED && payment.status !== PaymentStatus.REFUNDED) {
          await prisma.payment.update({
            where: { id: payment.id },
            data: {
              status: PaymentStatus.FAILED,
              ...(paymentId && !payment.gatewayPaymentId ? { gatewayPaymentId: paymentId } : {}),
            },
          });
        }
      }
    } else if (
      eventType === 'refund.created' ||
      eventType === 'refund.processed' ||
      eventType === 'refund.failed'
    ) {
      const refundId =
        typeof refundEntity?.id === 'string' ? refundEntity.id.trim() : null;
      const gatewayPaymentId =
        typeof refundEntity?.payment_id === 'string' ? refundEntity.payment_id.trim() : null;

      let targetPayment: any = null;
      if (gatewayPaymentId) {
        targetPayment = await prisma.payment.findUnique({
          where: { gatewayPaymentId },
        });
      }
      if (!targetPayment && refundId) {
        targetPayment = await prisma.payment.findFirst({
          where: { gatewayRefundId: refundId },
        });
      }

      if (targetPayment) {
        const currentCanonical = normalizePaymentRefundStatus(targetPayment.refundStatus);
        const nextStatus: CanonicalPaymentRefundStatus =
          eventType === 'refund.processed'
            ? 'REFUND_PROCESSED'
            : eventType === 'refund.failed'
              ? 'REFUND_FAILED'
              : currentCanonical === 'REFUND_PROCESSED' || currentCanonical === 'REFUND_FAILED'
                ? currentCanonical
                : 'REFUND_INITIATED';
        const refundPaise = Number(refundEntity?.amount ?? 0);
        const refundedInrStr =
          Number.isFinite(refundPaise) && refundPaise > 0
            ? round2(refundPaise / 100).toFixed(2)
            : targetPayment.refundedAmount ?? null;
        const isFullRefund =
          refundedInrStr !== null &&
          Number(refundedInrStr) >= Number(targetPayment.total_amount ?? 0) - 0.01;

        await prisma.payment.update({
          where: { id: targetPayment.id },
          data: {
            ...(refundId ? { gatewayRefundId: refundId } : {}),
            ...(refundedInrStr !== null ? { refundedAmount: refundedInrStr } : {}),
            refundStatus: nextStatus,
            refundedAt:
              eventType === 'refund.processed'
                ? targetPayment.refundedAt ?? new Date()
                : targetPayment.refundedAt ?? null,
            ...(eventType === 'refund.processed' && isFullRefund
              ? { status: PaymentStatus.REFUNDED }
              : {}),
          },
        });

        if (eventType === 'refund.processed' || eventType === 'refund.failed') {
          await recordAuditLog({
            officerId: targetPayment.user_id,
            actionCategory:
              eventType === 'refund.processed'
                ? 'BOOKING_REFUND_PROCESSED'
                : 'BOOKING_REFUND_FAILED',
            actionDescription: `Razorpay webhook ${eventType} updated refund (${refundId ?? targetPayment.gatewayRefundId ?? 'N/A'}) to ${nextStatus}.`,
            targetRefId: targetPayment.receipt_no,
            details: {
              payment_id: targetPayment.id,
              gateway_payment_id: targetPayment.gatewayPaymentId ?? gatewayPaymentId,
              gateway_refund_id: refundId ?? targetPayment.gatewayRefundId ?? null,
              refunded_amount: refundedInrStr,
              refund_status: nextStatus,
              webhook_event: eventType,
            },
            ipAddress: '127.0.0.1',
          }).catch(() => {});
        }
      }
    }

    if (webhookDelegate && typeof webhookDelegate.create === 'function') {
      try {
        await webhookDelegate.create({
          data: {
            eventId: cleanEventId,
            provider: 'RAZORPAY',
            eventType,
          },
        });
      } catch {
        // Ignore unique race if an identical webhook event arrived concurrently
      }
    }

    return {
      deduplicated: false,
      eventId: cleanEventId,
      eventType,
    };
  }

  /**
   * Computes and executes full/partial policy refund when an eligible slot booking is cancelled.
   */
  static async processPolicyRefundForCancelledBooking(params: {
    booking: any;
    msUntilStart: number;
    actor: AuthenticatedUser;
    ipAddress: string;
  }): Promise<{
    refund_id: string | null;
    refund_amount: string;
    refund_percentage: number;
    refund_status: string;
    policy_tier: string;
  } | null> {
    const paymentDelegate = (prisma as any).payment;
    if (!paymentDelegate || typeof paymentDelegate.findMany !== 'function') {
      return null;
    }

    await RazorpayService.failUnpaidOrderDraftsForCancelledBooking(params.booking.id);

    const bookingPayments: any[] = await paymentDelegate.findMany({
      where: {
        reference_type: PaymentReferenceType.SLOT_BOOKING,
        reference_id: params.booking.id,
      },
      orderBy: { created_at: 'desc' },
    });

    const settledPayment = bookingPayments.find(
      (p) => p.status === PaymentStatus.SETTLED
    );
    if (!settledPayment) {
      return null;
    }

    const capturedInr = round2(Number(settledPayment.total_paid ?? settledPayment.total_amount ?? 0));
    if (capturedInr <= 0) {
      return null;
    }

    const policy = computeBookingCancellationRefundPolicy(params.msUntilStart, capturedInr);
    if (policy.refundPaise <= 0) {
      return null;
    }

    if (settledPayment.gatewayPaymentId) {
      const gateway = getPaymentGateway();
      const refundResult = await gateway.refundPayment({
        paymentId: settledPayment.gatewayPaymentId,
        amountPaise: policy.refundPaise,
        speed: 'normal',
        receipt: params.booking.booking_code,
        notes: {
          booking_code: params.booking.booking_code,
          policy_tier: policy.policyTier,
          refund_percentage: String(policy.refundPercentage),
        },
      });

      const resolvedRefundStatus = normalizePaymentRefundStatus(
        refundResult.rawStatus ?? refundResult.status
      );
      const isProcessed = resolvedRefundStatus === 'REFUND_PROCESSED';
      const isFailed = resolvedRefundStatus === 'REFUND_FAILED';
      const isProcessedFull = isProcessed && policy.refundPercentage === 100;

      await paymentDelegate.update({
        where: { id: settledPayment.id },
        data: {
          gatewayRefundId: refundResult.refundId,
          refundedAmount: policy.refundAmountInr.toFixed(2),
          refundStatus: resolvedRefundStatus,
          refundedAt: isProcessed ? new Date() : null,
          ...(isProcessedFull ? { status: PaymentStatus.REFUNDED } : {}),
        },
      });

      await recordAuditLog({
        officerId: params.actor.id,
        actionCategory: isProcessed
          ? 'BOOKING_REFUND_PROCESSED'
          : isFailed
            ? 'BOOKING_REFUND_FAILED'
            : 'BOOKING_REFUND_INITIATED',
        actionDescription: `Razorpay ${policy.refundPercentage}% refund (${refundResult.refundId}, INR ${policy.refundAmountInr.toFixed(2)}, status ${resolvedRefundStatus}) initiated for cancelled booking '${params.booking.booking_code}'.`,
        targetRefId: params.booking.booking_code,
        details: {
          booking_id: params.booking.id,
          booking_code: params.booking.booking_code,
          payment_id: settledPayment.id,
          gateway_payment_id: settledPayment.gatewayPaymentId,
          gateway_refund_id: refundResult.refundId,
          refunded_amount: policy.refundAmountInr.toFixed(2),
          refund_paise: policy.refundPaise,
          refund_percentage: policy.refundPercentage,
          refund_status: resolvedRefundStatus,
          policy_tier: policy.policyTier,
        },
        ipAddress: params.ipAddress,
      });

      return {
        refund_id: refundResult.refundId,
        refund_amount: policy.refundAmountInr.toFixed(2),
        refund_percentage: policy.refundPercentage,
        refund_status: resolvedRefundStatus,
        policy_tier: policy.policyTier,
      };
    }

    // Non-gateway (mock/offline) settled booking cancellation record
    await paymentDelegate.update({
      where: { id: settledPayment.id },
      data: {
        refundedAmount: policy.refundAmountInr.toFixed(2),
        refundStatus: 'REFUND_PROCESSED',
        refundedAt: new Date(),
        ...(policy.refundPercentage === 100 ? { status: PaymentStatus.REFUNDED } : {}),
      },
    });

    return {
      refund_id: null,
      refund_amount: policy.refundAmountInr.toFixed(2),
      refund_percentage: policy.refundPercentage,
      refund_status: 'REFUND_PROCESSED',
      policy_tier: policy.policyTier,
    };
  }

  /**
   * Fails any unpaid Razorpay checkout order drafts attached to a cancelled booking hold
   * without invoking any payment gateway refund call.
   */
  static async failUnpaidOrderDraftsForCancelledBooking(bookingId: string): Promise<void> {
    const paymentDelegate = (prisma as any).payment;
    if (!paymentDelegate || typeof paymentDelegate.findMany !== 'function') {
      return;
    }

    const drafts: any[] = await paymentDelegate.findMany({
      where: {
        reference_type: PaymentReferenceType.SLOT_BOOKING,
        reference_id: bookingId,
        status: PaymentStatus.PENDING_RECONCILIATION,
      },
    });

    for (const draft of drafts) {
      await paymentDelegate.update({
        where: { id: draft.id },
        data: { status: PaymentStatus.FAILED },
      });
    }
  }

  /**
   * Reconciles any existing `REFUND_INITIATED` (or legacy `PENDING`) payments that already
   * hold a `gatewayRefundId` by querying `gateway.fetchRefund` in Test/Live Razorpay mode.
   */
  static async reconcilePendingRefunds(options: { userId?: string } = {}): Promise<number> {
    if (!isBookingRefundsEnabled()) {
      return 0;
    }
    const config = getPaymentProviderConfig();
    if (config.provider !== 'razorpay') {
      return 0;
    }

    const paymentDelegate = (prisma as any).payment;
    if (!paymentDelegate || typeof paymentDelegate.findMany !== 'function') {
      return 0;
    }

    const candidates: any[] = await paymentDelegate.findMany({
      where: {
        ...(options.userId ? { user_id: options.userId } : {}),
        refundStatus: { in: ['REFUND_INITIATED', 'PENDING'] },
      },
      orderBy: { created_at: 'desc' },
    });

    const pendingWithRefundId = candidates.filter(
      (p) =>
        typeof p.gatewayRefundId === 'string' &&
        p.gatewayRefundId.trim().length > 0 &&
        typeof p.gatewayPaymentId === 'string' &&
        p.gatewayPaymentId.trim().length > 0
    );

    if (pendingWithRefundId.length === 0) {
      return 0;
    }

    const gateway = getPaymentGateway();
    if (typeof gateway.fetchRefund !== 'function') {
      return 0;
    }

    let updatedCount = 0;
    for (const p of pendingWithRefundId) {
      try {
        const fetched = await gateway.fetchRefund(p.gatewayPaymentId, p.gatewayRefundId);
        const nextStatus = normalizePaymentRefundStatus(fetched.rawStatus ?? fetched.status);
        if (nextStatus !== 'REFUND_PROCESSED' && nextStatus !== 'REFUND_FAILED') {
          continue;
        }

        const fetchedInr =
          Number.isFinite(fetched.amountPaise) && fetched.amountPaise > 0
            ? round2(fetched.amountPaise / 100).toFixed(2)
            : null;
        const resolvedRefundedAmount = p.refundedAmount ?? fetchedInr;
        const isFullRefund =
          resolvedRefundedAmount !== null &&
          resolvedRefundedAmount !== undefined &&
          Number(resolvedRefundedAmount) >= Number(p.total_amount ?? 0) - 0.01;

        await paymentDelegate.update({
          where: { id: p.id },
          data: {
            refundStatus: nextStatus,
            ...(resolvedRefundedAmount !== null && resolvedRefundedAmount !== undefined
              ? { refundedAmount: String(resolvedRefundedAmount) }
              : {}),
            ...(nextStatus === 'REFUND_PROCESSED'
              ? {
                  refundedAt: p.refundedAt ?? new Date(),
                  ...(isFullRefund ? { status: PaymentStatus.REFUNDED } : {}),
                }
              : {}),
          },
        });
        updatedCount += 1;
      } catch {
        // Ignore network errors or test mocks without payments.fetchRefund / refunds.fetch
      }
    }

    return updatedCount;
  }
}
