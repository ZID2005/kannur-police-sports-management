import {
  BookingType,
  CourtPartition,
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
import { getPaymentProviderConfig } from '../../services/payments';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import { addCalendarMonthsUtc } from '../../utils/membershipRenewal';
import { generateUnifiedGstReceiptId } from '../../utils/sequenceIds';
import { isVerifiedGovtUser, resolveEffectiveUserCategory } from '../../utils/userAccess';
import {
  buildPricingBreakdown,
  computeGstAmounts,
  computeSlotWindowBookingPricing,
  extractFacilityBaseTariffRates,
  extractSavedGstMode,
  extractSavedPricingSnapshot,
  normalizeGstMode,
  round2,
  toPersistedPricingSnapshot,
  type GstModeValue,
} from '../../utils/pricingSnapshot';
import {
  endTimeToMinutes,
  formatDateOnly,
  formatDateToTime,
  formatEndDateToTime,
  getTodayIstDateStr,
  parseDateOnly,
  timeToMinutes,
} from '../../utils/time';
import {
  OfficeReceiptInput,
  SettlePaymentInput,
} from './payments.schema';
import { sanitizePaymentForApi } from './paymentQuote';
import { normalizePaymentRefundStatus, RazorpayService } from './razorpay.service';
import { releaseExpiredBookingHolds } from '../bookings/bookingHolds';

type DbTxClient = Pick<
  typeof prisma,
  'membership' | 'slotBooking' | 'payment' | 'tariff' | 'user' | 'facility'
>;

/**
 * Generates the next consecutive GST-compliant receipt ID (`KCP-<FY>-000001+`, <= 16 chars).
 */
async function generateUniqueReceiptNo(tx: DbTxClient): Promise<string> {
  return generateUnifiedGstReceiptId(tx);
}

/**
 * Computes and validates `base_amount` (taxable subtotal), `gst_amount`, `security_deposit` (never taxed),
 * and `total_amount` (`total_amount = base_amount + gst_amount + security_deposit`) for both EXCLUSIVE and INCLUSIVE GST modes.
 */
function verifyAndResolveAmounts(
  expectedBase: number,
  expectedGst: number,
  expectedTotal: number,
  input: { base_amount?: number; gst_amount?: number; total_amount?: number },
  gstPercent = 18,
  gstMode: GstModeValue = 'EXCLUSIVE',
  expectedSecurityDeposit = 0
) {
  const securityDeposit = round2(Math.max(0, expectedSecurityDeposit));
  const resolvedBase =
    input.base_amount !== undefined
      ? Math.round(input.base_amount * 100) / 100
      : expectedBase;
  const resolvedGst =
    input.gst_amount !== undefined
      ? Math.round(input.gst_amount * 100) / 100
      : expectedGst;
  const resolvedTotal =
    input.total_amount !== undefined
      ? Math.round(input.total_amount * 100) / 100
      : expectedTotal;

  const computedTotalSum = Math.round((resolvedBase + resolvedGst + securityDeposit) * 100) / 100;

  if (gstMode === 'INCLUSIVE') {
    const rentInclGst = round2(Math.max(0, resolvedTotal - securityDeposit));
    const recomputed = computeGstAmounts(rentInclGst, gstPercent, 'INCLUSIVE');
    if (
      Math.abs(resolvedBase - recomputed.taxableSubtotal) > 0.01 ||
      Math.abs(resolvedGst - recomputed.gstAmount) > 0.01 ||
      Math.abs(resolvedTotal - computedTotalSum) > 0.01
    ) {
      throw new AppError(
        `Invalid inclusive GST calculation: total_amount (${resolvedTotal.toFixed(2)}) with ${gstPercent}% inclusive GST must split into taxable base_amount=${recomputed.taxableSubtotal.toFixed(2)} and gst_amount=${recomputed.gstAmount.toFixed(2)}${securityDeposit > 0 ? ` + security_deposit=${securityDeposit.toFixed(2)}` : ''}.`,
        400,
        'INVALID_GST_CALCULATION'
      );
    }
  } else {
    const computedGst = Math.round(resolvedBase * (gstPercent / 100) * 100) / 100;
    if (
      Math.abs(resolvedGst - computedGst) > 0.01 ||
      Math.abs(resolvedTotal - computedTotalSum) > 0.01
    ) {
      throw new AppError(
        `Invalid GST or total calculation: ${gstPercent}% GST on base_amount (${resolvedBase.toFixed(2)}) must equal ${computedGst.toFixed(2)}, and total_amount must equal base_amount + gst_amount${securityDeposit > 0 ? ' + security_deposit' : ''} (${computedTotalSum.toFixed(2)}).`,
        400,
        'INVALID_GST_CALCULATION'
      );
    }
  }

  if (
    Math.abs(resolvedBase - expectedBase) > 0.01 ||
    Math.abs(resolvedTotal - expectedTotal) > 0.01
  ) {
    throw new AppError(
      `Payment amount mismatch against official tariff. Expected base_amount=${expectedBase.toFixed(2)}, gst_amount=${expectedGst.toFixed(2)}, total_amount=${expectedTotal.toFixed(2)}.`,
      400,
      'PAYMENT_AMOUNT_MISMATCH'
    );
  }

  return {
    baseAmount: resolvedBase,
    gstAmount: resolvedGst,
    totalAmount: resolvedTotal,
  };
}

/**
 * Internal helper that executes a payment settlement and confirmation receipt issuance inside a Prisma transaction.
 */
async function executeSettlementTransaction(
  tx: DbTxClient,
  params: {
    actor: AuthenticatedUser;
    paymentMode: PaymentMode;
    recordedByOfficerId: string | null;
    input: {
      reference_type: PaymentReferenceType;
      reference_id?: string;
      pass_or_booking_code?: string;
      base_amount?: number;
      gst_amount?: number;
      total_amount?: number;
    };
  }
) {
  const { actor, paymentMode, recordedByOfficerId, input } = params;

  if (input.reference_type === PaymentReferenceType.MEMBERSHIP) {
    const membership = input.reference_id
      ? await tx.membership.findUnique({
          where: { id: input.reference_id },
          include: {
            facility: true,
            user: {
              select: {
                id: true,
                username: true,
                full_name: true,
                role: true,
                govtVerificationStatus: true,
              },
            },
          },
        })
      : await tx.membership.findUnique({
          where: { pass_code: input.pass_or_booking_code! },
          include: {
            facility: true,
            user: {
              select: {
                id: true,
                username: true,
                full_name: true,
                role: true,
                govtVerificationStatus: true,
              },
            },
          },
        });

    if (!membership) {
      throw new AppError(
        `Membership record '${input.reference_id ?? input.pass_or_booking_code}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    if (
      paymentMode === PaymentMode.ONLINE_GATEWAY &&
      membership.user_id !== actor.id &&
      actor.role !== UserRole.STAFF_ADMIN
    ) {
      throw new AppError(
        'You are not authorized to settle payment for another user’s membership.',
        403,
        'FORBIDDEN_PAYMENT_ACCESS'
      );
    }

    if (membership.status === MembershipStatus.ACTIVE) {
      throw new AppError(
        `Membership '${membership.pass_code}' is already settled and ACTIVE.`,
        409,
        'ALREADY_PAID'
      );
    }

    if (membership.status !== MembershipStatus.APPROVED_UNPAID) {
      throw new AppError(
        `Membership '${membership.pass_code}' is in '${membership.status}' status. Only 'APPROVED_UNPAID' memberships can be settled.`,
        400,
        'MEMBERSHIP_NOT_ELIGIBLE_FOR_PAYMENT'
      );
    }

    const existingSettled = await tx.payment.findFirst({
      where: {
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: membership.id,
        status: PaymentStatus.SETTLED,
      },
    });

    if (existingSettled) {
      throw new AppError(
        `A settled payment (${existingSettled.receipt_no}) already exists for membership '${membership.pass_code}'.`,
        409,
        'DUPLICATE_PAYMENT'
      );
    }

    const userCategory = resolveEffectiveUserCategory(membership.user);

    const isPoliceWaiver = Boolean((membership as any).is_police_waiver);
    if (
      isPoliceWaiver &&
      !isVerifiedGovtUser(membership.user) &&
      !membership.reviewed_by_officer_id &&
      !(paymentMode === PaymentMode.OFFICE_RECEIPT && actor.role === UserRole.STAFF_ADMIN)
    ) {
      throw new AppError(
        'Police fee waiver requires Admin verification and approval before activation.',
        403,
        'POLICE_WAIVER_APPROVAL_REQUIRED'
      );
    }
    const [sixMonthTariff, sixMonthPublicTariff, monthlyTariff, monthlyPublicTariff] =
      await Promise.all([
        membership.duration_months === 6
          ? tx.tariff
              .findUnique({
                where: {
                  uq_tariff_facility_category_type: {
                    facility_id: membership.facility_id,
                    user_category: userCategory,
                    booking_type: 'SIX_MONTH_PASS' as BookingType,
                  },
                },
              })
              .catch(() => null)
          : Promise.resolve(null),
        membership.duration_months === 6
          ? tx.tariff
              .findUnique({
                where: {
                  uq_tariff_facility_category_type: {
                    facility_id: membership.facility_id,
                    user_category: UserCategory.PUBLIC,
                    booking_type: 'SIX_MONTH_PASS' as BookingType,
                  },
                },
              })
              .catch(() => null)
          : Promise.resolve(null),
        tx.tariff.findUnique({
          where: {
            uq_tariff_facility_category_type: {
              facility_id: membership.facility_id,
              user_category: userCategory,
              booking_type: BookingType.MONTHLY_PASS,
            },
          },
        }),
        userCategory === UserCategory.GOVT_PERSONNEL
          ? tx.tariff.findUnique({
              where: {
                uq_tariff_facility_category_type: {
                  facility_id: membership.facility_id,
                  user_category: UserCategory.PUBLIC,
                  booking_type: BookingType.MONTHLY_PASS,
                },
              },
            })
          : Promise.resolve(null),
      ]);

    const useSixMonth = membership.duration_months === 6 && Boolean(sixMonthTariff);
    const tariff = useSixMonth ? sixMonthTariff : monthlyTariff;
    const publicTariff = useSixMonth ? (sixMonthPublicTariff ?? sixMonthTariff) : monthlyPublicTariff;

    const rawPrice = Number(
      tariff?.base_price !== undefined && tariff?.base_price !== null
        ? tariff.base_price
        : userCategory === UserCategory.GOVT_PERSONNEL
          ? 250
          : 500
    );
    const gstPercent = Number(
      tariff?.gst_percent !== undefined && tariff?.gst_percent !== null ? tariff.gst_percent : 18
    );
    const membershipGstMode = normalizeGstMode(
      (membership.facility as any)?.gst_mode ?? (membership as any).gst_mode
    );
    const expectedNetFee = isPoliceWaiver
      ? 0
      : useSixMonth
        ? round2(rawPrice)
        : round2(rawPrice * membership.duration_months);
    const {
      taxableSubtotal: expectedBase,
      gstAmount: expectedGst,
      totalPaid: expectedTotal,
    } = computeGstAmounts(expectedNetFee, gstPercent, membershipGstMode);

    const { baseAmount, gstAmount, totalAmount } = verifyAndResolveAmounts(
      expectedBase,
      expectedGst,
      expectedTotal,
      input,
      gstPercent,
      membershipGstMode
    );

    const rawStdPublic =
      publicTariff?.base_price !== undefined && publicTariff?.base_price !== null
        ? Number(publicTariff.base_price)
        : null;
    const standardPublicBase =
      rawStdPublic !== null
        ? useSixMonth
          ? round2(rawStdPublic)
          : round2(rawStdPublic * membership.duration_months)
        : null;
    const membershipPricingBreakdown = isPoliceWaiver
      ? {
          base_fee: (standardPublicBase ?? round2(rawPrice)).toFixed(2),
          concession_discount: (standardPublicBase ?? round2(rawPrice)).toFixed(2),
          concession_percent: (standardPublicBase ?? rawPrice) > 0 ? 100 : 0,
          taxable_subtotal: '0.00',
          gst_rate: round2(gstPercent),
          gst_amount: '0.00',
          final_total_paid: '0.00',
        }
      : buildPricingBreakdown({
          taxableSubtotal: baseAmount,
          standardPublicBase,
          gstRate: gstPercent,
          gstMode: membershipGstMode,
          gstAmount,
          finalTotal: totalAmount,
          userCategory,
        });
    const membershipSnapshotCols = toPersistedPricingSnapshot(
      membershipPricingBreakdown,
      membershipGstMode
    );

    const receiptNo = await generateUniqueReceiptNo(tx);
    const facilityCode = membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;

    const todayStr = getTodayIstDateStr();
    const startDate = parseDateOnly(todayStr);
    const endDate = addCalendarMonthsUtc(startDate, membership.duration_months);

    const existingPendingMembershipPayment =
      typeof (tx.payment as any).findFirst === 'function'
        ? await (tx.payment as any).findFirst({
            where: {
              reference_type: PaymentReferenceType.MEMBERSHIP,
              reference_id: membership.id,
              status: {
                in: [PaymentStatus.PENDING_RECONCILIATION, PaymentStatus.FAILED],
              },
            },
            orderBy: { created_at: 'desc' },
          })
        : null;

    const membershipPaymentPayload = {
      receipt_no: receiptNo,
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: membership.id,
      user_id: membership.user_id,
      payment_mode: paymentMode,
      base_fee: membershipSnapshotCols.base_fee,
      concession_discount: membershipSnapshotCols.concession_discount,
      taxable_subtotal: membershipSnapshotCols.taxable_subtotal,
      gst_rate: membershipSnapshotCols.gst_rate,
      gst_mode: membershipSnapshotCols.gst_mode,
      base_amount: baseAmount.toFixed(2),
      gst_amount: gstAmount.toFixed(2),
      total_amount: totalAmount.toFixed(2),
      total_paid: membershipSnapshotCols.total_paid,
      status: PaymentStatus.SETTLED,
      recorded_by_officer_id: recordedByOfficerId,
    };

    const createdPayment =
      existingPendingMembershipPayment && typeof (tx.payment as any).update === 'function'
        ? await (tx.payment as any).update({
            where: { id: existingPendingMembershipPayment.id },
            data: membershipPaymentPayload,
          })
        : await tx.payment.create({
            data: membershipPaymentPayload,
          });

    const activatedMembership = await tx.membership.update({
      where: { id: membership.id },
      data: {
        start_date: startDate,
        end_date: endDate,
        status: MembershipStatus.ACTIVE,
        base_fee: membershipSnapshotCols.base_fee,
        concession_discount: membershipSnapshotCols.concession_discount,
        taxable_subtotal: membershipSnapshotCols.taxable_subtotal,
        gst_rate: membershipSnapshotCols.gst_rate,
        gst_mode: membershipSnapshotCols.gst_mode,
        gst_amount: membershipSnapshotCols.gst_amount,
        total_paid: membershipSnapshotCols.total_paid,
      },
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

    const publicSafePayment = sanitizePaymentForApi(createdPayment, {
      stripAdminFields: paymentMode !== PaymentMode.OFFICE_RECEIPT,
    });

    return {
      payment: {
        ...publicSafePayment,
        ...(paymentMode === PaymentMode.OFFICE_RECEIPT
          ? { member_admin_receipt_no: createdPayment.member_admin_receipt_no ?? null }
          : {}),
        user_category: userCategory,
        gst_mode: membershipGstMode,
        pass_or_booking_code: activatedMembership.pass_code,
        facility_code: facilityCode,
        facility_name: activatedMembership.facility?.name ?? 'Synthetic Athletic Track',
        pricing_breakdown: membershipPricingBreakdown,
      },
      receipt: {
        receipt_no: createdPayment.receipt_no,
        reference_type: PaymentReferenceType.MEMBERSHIP,
        reference_id: activatedMembership.id,
        booking_or_pass_code: activatedMembership.pass_code,
        facility_code: facilityCode,
        facility_name: activatedMembership.facility?.name ?? 'Synthetic Athletic Track',
        status: activatedMembership.status,
        user_category: userCategory,
        gst_mode: membershipGstMode,
        payment_mode: paymentMode,
        start_date: formatDateOnly(startDate),
        end_date: formatDateOnly(endDate),
        duration_months: activatedMembership.duration_months,
        session_window: activatedMembership.session_window,
        pricing_breakdown: membershipPricingBreakdown,
        issued_at: createdPayment.created_at,
      },
      membership: {
        ...activatedMembership,
        gst_mode: membershipGstMode,
        start_date_formatted: formatDateOnly(startDate),
        end_date_formatted: formatDateOnly(endDate),
        pricing_breakdown: membershipPricingBreakdown,
      },
    };
  }

  // Reference Type === SLOT_BOOKING
  const booking = input.reference_id
    ? await tx.slotBooking.findUnique({
        where: { id: input.reference_id },
        include: {
          facility: true,
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              role: true,
              govtVerificationStatus: true,
            },
          },
        },
      })
    : await tx.slotBooking.findUnique({
        where: { booking_code: input.pass_or_booking_code! },
        include: {
          facility: true,
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              role: true,
              govtVerificationStatus: true,
            },
          },
        },
      });

  if (!booking) {
    throw new AppError(
      `Slot booking '${input.reference_id ?? input.pass_or_booking_code}' not found.`,
      404,
      'BOOKING_NOT_FOUND'
    );
  }

  if (
    paymentMode === PaymentMode.ONLINE_GATEWAY &&
    booking.user_id !== actor.id &&
    actor.role !== UserRole.STAFF_ADMIN
  ) {
    throw new AppError(
      'You are not authorized to settle payment for another user’s slot booking.',
      403,
      'FORBIDDEN_PAYMENT_ACCESS'
    );
  }

  if (booking.status === SlotBookingStatus.CONFIRMED) {
    throw new AppError(
      `Slot booking '${booking.booking_code}' is already settled and CONFIRMED.`,
      409,
      'ALREADY_PAID'
    );
  }

  if (booking.status !== SlotBookingStatus.PENDING_PAYMENT) {
    throw new AppError(
      `Slot booking '${booking.booking_code}' is in '${booking.status}' status. Only 'PENDING_PAYMENT' bookings can be settled.`,
      400,
      'BOOKING_NOT_ELIGIBLE_FOR_PAYMENT'
    );
  }

  const existingSettled = await tx.payment.findFirst({
    where: {
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: booking.id,
      status: PaymentStatus.SETTLED,
    },
  });

  if (existingSettled) {
    throw new AppError(
      `A settled payment (${existingSettled.receipt_no}) already exists for slot booking '${booking.booking_code}'.`,
      409,
      'DUPLICATE_PAYMENT'
    );
  }

  const userCategory = resolveEffectiveUserCategory(booking.user);
  const bookingType =
    booking.court_partition === CourtPartition.FULL
      ? BookingType.FULL_COURT
      : BookingType.HALF_COURT;

  const bookingDateFormatted = formatDateOnly(booking.booking_date);
  const savedBookingSnapshot = extractSavedPricingSnapshot(booking);

  let expectedBase: number;
  let expectedGst: number;
  let expectedTotal: number;
  let resolvedGstPercent = 18;
  let resolvedGstMode: GstModeValue = normalizeGstMode((booking.facility as any)?.gst_mode);
  let resolvedPricingTierLabel: string | null = (booking as any).pricing_tier_label ?? null;
  let prebuiltBreakdown = savedBookingSnapshot;

  if (savedBookingSnapshot) {
    // Honor the exact immutable pricing snapshot & gst_mode locked when POST /api/bookings/reserve ran
    expectedBase = round2(Number(savedBookingSnapshot.taxable_subtotal));
    expectedGst = round2(Number(savedBookingSnapshot.gst_amount));
    expectedTotal = round2(Number(savedBookingSnapshot.final_total_paid));
    resolvedGstPercent = savedBookingSnapshot.gst_rate;
    resolvedGstMode = extractSavedGstMode(booking);
  } else {
    const counterpartCategory =
      userCategory === UserCategory.GOVT_PERSONNEL
        ? UserCategory.PUBLIC
        : UserCategory.GOVT_PERSONNEL;

    const [tariff, counterpartTariff] = await Promise.all([
      tx.tariff.findUnique({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: booking.facility_id,
            user_category: userCategory,
            booking_type: bookingType,
          },
        },
      }),
      tx.tariff.findUnique({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: booking.facility_id,
            user_category: counterpartCategory,
            booking_type: bookingType,
          },
        },
      }),
    ]);

    const slotDelegate = (tx as any).facilitySlot ?? (prisma as any).facilitySlot;
    const managedSlotsForDate: any[] =
      slotDelegate && typeof slotDelegate.findMany === 'function'
        ? (
            (await slotDelegate.findMany({
              where: { facility_id: booking.facility_id },
            })) as any[]
          ).filter((s) => s.slot_date === null || s.slot_date === bookingDateFormatted)
        : [];

    if (tariff) {
      const baseRates = extractFacilityBaseTariffRates(
        (booking.facility ?? { is_partitionable: bookingType === BookingType.HALF_COURT }) as any,
        [tariff, counterpartTariff].filter(Boolean)
      );
      const computed = computeSlotWindowBookingPricing({
        managedSlots: managedSlotsForDate,
        bookingDateStr: bookingDateFormatted,
        startTime: booking.start_time,
        endTime: booking.end_time,
        baseRates,
        userCategory,
        bookingType,
      });

      expectedBase = computed.taxableSubtotal;
      expectedGst = computed.gstAmount;
      expectedTotal = computed.totalAmount;
      resolvedGstPercent = computed.gstRate;
      resolvedGstMode = computed.gstMode;
      resolvedPricingTierLabel = resolvedPricingTierLabel ?? computed.pricingTierLabel;
      prebuiltBreakdown = computed.pricingBreakdown;
    } else {
      expectedTotal = round2(Number(booking.total_amount));
      expectedBase = round2(expectedTotal / 1.18);
      expectedGst = round2(expectedTotal - expectedBase);
    }
  }

  const bookingSecurityDeposit = round2(Number((booking as any).security_deposit ?? 0));
  const bookingAdmissionFee = round2(Number((booking as any).admission_fee ?? 0));

  const { baseAmount, gstAmount, totalAmount } = verifyAndResolveAmounts(
    expectedBase,
    expectedGst,
    expectedTotal,
    input,
    resolvedGstPercent,
    resolvedGstMode,
    bookingSecurityDeposit
  );

  const bookingPricingBreakdown =
    prebuiltBreakdown ??
    buildPricingBreakdown({
      taxableSubtotal: baseAmount,
      standardPublicBase: null,
      gstRate: resolvedGstPercent,
      gstMode: resolvedGstMode,
      gstAmount,
      finalTotal: totalAmount,
      userCategory,
      securityDeposit: bookingSecurityDeposit,
    });
  const bookingSnapshotCols = toPersistedPricingSnapshot(
    bookingPricingBreakdown,
    resolvedGstMode
  );

  // Unified Booking & GST Receipt ID: assign the exact same ID (`booking_code === receipt_no`)
  let receiptNo = booking.booking_code;
  let existingPendingPaymentToSettle: any | null = null;

  const existingByReceipt = await tx.payment.findUnique({
    where: { receipt_no: receiptNo },
  });
  if (existingByReceipt) {
    if (
      existingByReceipt.reference_type === PaymentReferenceType.SLOT_BOOKING &&
      existingByReceipt.reference_id === booking.id &&
      existingByReceipt.status !== PaymentStatus.SETTLED
    ) {
      existingPendingPaymentToSettle = existingByReceipt;
    } else {
      // Defensive fallback only if an unrelated payment already owns that receipt number
      receiptNo = await generateUniqueReceiptNo(tx);
    }
  } else if (typeof (tx.payment as any).findFirst === 'function') {
    const draftPending = await (tx.payment as any).findFirst({
      where: {
        reference_type: PaymentReferenceType.SLOT_BOOKING,
        reference_id: booking.id,
        status: {
          in: [PaymentStatus.PENDING_RECONCILIATION, PaymentStatus.FAILED],
        },
      },
      orderBy: { created_at: 'desc' },
    });
    if (draftPending) {
      existingPendingPaymentToSettle = draftPending;
    }
  }

  const facilityCode = booking.facility?.code ?? FacilityCode.POLICE_TURF;

  const paymentData = {
    receipt_no: receiptNo,
    reference_type: PaymentReferenceType.SLOT_BOOKING,
    reference_id: booking.id,
    user_id: booking.user_id,
    payment_mode: paymentMode,
    base_fee: bookingSnapshotCols.base_fee,
    concession_discount: bookingSnapshotCols.concession_discount,
    taxable_subtotal: bookingSnapshotCols.taxable_subtotal,
    gst_rate: bookingSnapshotCols.gst_rate,
    gst_mode: bookingSnapshotCols.gst_mode,
    base_amount: baseAmount.toFixed(2),
    gst_amount: gstAmount.toFixed(2),
    security_deposit: bookingSecurityDeposit.toFixed(2),
    admission_fee: bookingAdmissionFee.toFixed(2),
    total_amount: totalAmount.toFixed(2),
    total_paid: bookingSnapshotCols.total_paid,
    status: PaymentStatus.SETTLED,
    recorded_by_officer_id: recordedByOfficerId,
  } as any;

  const createdPayment =
    existingPendingPaymentToSettle && typeof (tx.payment as any).update === 'function'
      ? await (tx.payment as any).update({
          where: { id: existingPendingPaymentToSettle.id },
          data: paymentData,
        })
      : await tx.payment.create({
          data: paymentData,
        });

  // Persist one-time Badminton admission payment flag so subsequent monthly renewals never double-charge
  if (
    facilityCode === FacilityCode.BADMINTON_COURT &&
    bookingAdmissionFee > 0 &&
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
      pricing_tier_label: resolvedPricingTierLabel,
      base_fee: bookingSnapshotCols.base_fee,
      concession_discount: bookingSnapshotCols.concession_discount,
      taxable_subtotal: bookingSnapshotCols.taxable_subtotal,
      gst_rate: bookingSnapshotCols.gst_rate,
      gst_mode: bookingSnapshotCols.gst_mode,
      gst_amount: bookingSnapshotCols.gst_amount,
      security_deposit: bookingSecurityDeposit.toFixed(2),
      admission_fee: bookingAdmissionFee.toFixed(2),
      total_amount: totalAmount.toFixed(2),
      total_paid: bookingSnapshotCols.total_paid,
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

  const publicSafeBookingPayment = sanitizePaymentForApi(createdPayment, {
    stripAdminFields: paymentMode !== PaymentMode.OFFICE_RECEIPT,
  });

  return {
    payment: {
      ...publicSafeBookingPayment,
      ...(paymentMode === PaymentMode.OFFICE_RECEIPT
        ? { member_admin_receipt_no: createdPayment.member_admin_receipt_no ?? null }
        : {}),
      user_category: userCategory,
      gst_mode: resolvedGstMode,
      security_deposit: bookingSecurityDeposit.toFixed(2),
      admission_fee: bookingAdmissionFee.toFixed(2),
      pass_or_booking_code: confirmedBooking.booking_code,
      facility_code: facilityCode,
      facility_name: confirmedBooking.facility?.name ?? 'Sports Facility',
      pricing_tier_label: resolvedPricingTierLabel,
      pricing_breakdown: bookingPricingBreakdown,
    },
    receipt: {
      receipt_no: createdPayment.receipt_no,
      reference_type: PaymentReferenceType.SLOT_BOOKING,
      reference_id: confirmedBooking.id,
      booking_or_pass_code: confirmedBooking.booking_code,
      facility_code: facilityCode,
      facility_name: confirmedBooking.facility?.name ?? 'Sports Facility',
      status: confirmedBooking.status,
      activity_mode: (confirmedBooking as any).activity_mode ?? 'REGULAR',
      user_category: userCategory,
      gst_mode: resolvedGstMode,
      security_deposit: bookingSecurityDeposit.toFixed(2),
      admission_fee: bookingAdmissionFee.toFixed(2),
      payment_mode: paymentMode,
      booking_date: formatDateOnly(confirmedBooking.booking_date),
      start_time: formatDateToTime(confirmedBooking.start_time),
      end_time: formatEndDateToTime(confirmedBooking.end_time, confirmedBooking.start_time),
      court_partition: confirmedBooking.court_partition,
      pricing_tier_label: resolvedPricingTierLabel,
      pricing_breakdown: bookingPricingBreakdown,
      issued_at: createdPayment.created_at,
    },
    slot_booking: {
      ...confirmedBooking,
      activity_mode: (confirmedBooking as any).activity_mode ?? 'REGULAR',
      gst_mode: resolvedGstMode,
      security_deposit: bookingSecurityDeposit.toFixed(2),
      admission_fee: bookingAdmissionFee.toFixed(2),
      booking_date_formatted: formatDateOnly(confirmedBooking.booking_date),
      start_time_formatted: formatDateToTime(confirmedBooking.start_time),
      end_time_formatted: formatEndDateToTime(
        confirmedBooking.end_time,
        confirmedBooking.start_time
      ),
      pricing_tier_label: resolvedPricingTierLabel,
      pricing_breakdown: bookingPricingBreakdown,
    },
  };
}

/**
 * Enriches a list of Payment records with their referenced Membership or SlotBooking metadata
 * and structured pricing breakdown.
 */
async function enrichPaymentRecords(
  payments: any[],
  options: {
    userRoleOverride?: UserRole;
    userCategoryOverride?: UserCategory;
    stripAdminFields?: boolean;
    stripRefundFields?: boolean;
  } = {}
) {
  const stripRefundFields = options.stripRefundFields ?? !isBookingRefundsEnabled();
  return Promise.all(
    payments.map(async (p) => {
      const sanitizedPayment = {
        ...sanitizePaymentForApi(p, { stripAdminFields: options.stripAdminFields }),
        gatewayProvider: p.gatewayProvider ?? null,
        gatewayOrderId: p.gatewayOrderId ?? null,
        gatewayPaymentId: p.gatewayPaymentId ?? null,
        gatewayRefundId: stripRefundFields ? null : (p.gatewayRefundId ?? null),
        refundedAmount:
          !stripRefundFields && p.refundedAmount !== null && p.refundedAmount !== undefined
            ? Number(p.refundedAmount).toFixed(2)
            : null,
        refundStatus: stripRefundFields ? null : normalizePaymentRefundStatus(p.refundStatus),
        refundedAt: stripRefundFields ? null : (p.refundedAt ?? null),
      };
      const userCategory =
        options.userCategoryOverride ??
        (options.userRoleOverride
          ? options.userRoleOverride === UserRole.GOVT_PERSONNEL
            ? UserCategory.GOVT_PERSONNEL
            : UserCategory.PUBLIC
          : resolveEffectiveUserCategory(sanitizedPayment.user));

      const taxableSubtotal = round2(Number(p.base_amount ?? 0));
      const gstAmount = round2(Number(p.gst_amount ?? 0));
      const finalTotalPaid = round2(Number(p.total_amount ?? 0));
      const paymentSnapshot = extractSavedPricingSnapshot(p);

      if (p.reference_type === PaymentReferenceType.MEMBERSHIP) {
        const membership = await prisma.membership.findUnique({
          where: { id: p.reference_id },
          include: { facility: true },
        });

        let pricingBreakdown =
          paymentSnapshot ?? extractSavedPricingSnapshot(membership);

        if (!pricingBreakdown) {
          const publicTariff =
            membership && userCategory === UserCategory.GOVT_PERSONNEL
              ? await prisma.tariff.findUnique({
                  where: {
                    uq_tariff_facility_category_type: {
                      facility_id: membership.facility_id,
                      user_category: UserCategory.PUBLIC,
                      booking_type: BookingType.MONTHLY_PASS,
                    },
                  },
                })
              : null;
          const months = Math.max(1, Number(membership?.duration_months ?? 1));
          const standardPublicBase = publicTariff
            ? round2(Number(publicTariff.base_price) * months)
            : null;
          const inferredGstRate =
            taxableSubtotal > 0 ? round2((gstAmount / taxableSubtotal) * 100) : 18;

          pricingBreakdown = buildPricingBreakdown({
            taxableSubtotal,
            standardPublicBase,
            gstRate: inferredGstRate,
            gstAmount,
            finalTotal: finalTotalPaid,
            userCategory,
          });
        }

        const savedGstMode = extractSavedGstMode(
          sanitizedPayment.gst_mode ? sanitizedPayment : membership
        );
        const paymentNotes = typeof sanitizedPayment.notes === 'string' ? sanitizedPayment.notes : '';
        const facCode = membership?.facility?.code ?? null;
        let resolvedDurationMonths = Math.max(1, Number(membership?.duration_months ?? 1));
        if (/\b1[-\s]?Month\b/i.test(paymentNotes)) {
          resolvedDurationMonths = 1;
        } else if (/\b6[-\s]?Month\b/i.test(paymentNotes)) {
          resolvedDurationMonths = 6;
        } else if (facCode === FacilityCode.SYNTHETIC_TRACK && taxableSubtotal > 0) {
          // Infer historical payment duration cleanly even if the membership row was later renewed on another plan
          const monthlyReference = userCategory === UserCategory.GOVT_PERSONNEL ? 250 : 333.33;
          const sixMonthReference = userCategory === UserCategory.GOVT_PERSONNEL ? 1500 : 2000;
          if (Math.abs(taxableSubtotal - monthlyReference) <= 5) {
            resolvedDurationMonths = 1;
          } else if (Math.abs(taxableSubtotal - sixMonthReference) <= 5) {
            resolvedDurationMonths = 6;
          }
        }
        const resolvedPlanLabel =
          facCode === FacilityCode.BADMINTON_COURT
            ? 'Monthly Indoor Badminton Batch'
            : facCode === FacilityCode.SYNTHETIC_TRACK
              ? resolvedDurationMonths === 1
                ? '1-Month Synthetic Track Pass'
                : `${resolvedDurationMonths}-Month Synthetic Track Pass`
              : `${resolvedDurationMonths}-Month Sports Pass`;

        const baseRecord: Record<string, any> = {
          ...sanitizedPayment,
          user_category: userCategory,
          gst_mode: savedGstMode,
          pass_or_booking_code: membership?.pass_code ?? null,
          facility_code: facCode,
          facility_name: membership?.facility?.name ?? null,
          plan_label: resolvedPlanLabel,
          pricing_breakdown: pricingBreakdown,
          reference_details: membership
            ? {
                pass_code: membership.pass_code,
                plan_label: resolvedPlanLabel,
                duration_months: resolvedDurationMonths,
                session_window: membership.session_window,
                status: membership.status,
                start_date: membership.start_date
                  ? formatDateOnly(membership.start_date)
                  : null,
                end_date: membership.end_date ? formatDateOnly(membership.end_date) : null,
              }
            : null,
        };
        return baseRecord;
      }

      const booking = await prisma.slotBooking.findUnique({
        where: { id: p.reference_id },
        include: { facility: true },
      });

      let pricingBreakdown = paymentSnapshot ?? extractSavedPricingSnapshot(booking);

      if (!pricingBreakdown) {
        const bookingType =
          booking?.court_partition === CourtPartition.FULL
            ? BookingType.FULL_COURT
            : BookingType.HALF_COURT;
        const publicTariff =
          booking && userCategory === UserCategory.GOVT_PERSONNEL
            ? await prisma.tariff.findUnique({
                where: {
                  uq_tariff_facility_category_type: {
                    facility_id: booking.facility_id,
                    user_category: UserCategory.PUBLIC,
                    booking_type: bookingType,
                  },
                },
              })
            : null;
        const hours = booking
          ? Math.max(
              1,
              (() => {
                const bStart = timeToMinutes(formatDateToTime(booking.start_time));
                const bEnd = endTimeToMinutes(
                  formatEndDateToTime(booking.end_time, booking.start_time),
                  bStart
                );
                return (bEnd - bStart) / 60;
              })()
            )
          : 1;
        const standardPublicBase = publicTariff
          ? round2(Number(publicTariff.base_price) * hours)
          : null;
        const inferredGstRate =
          taxableSubtotal > 0 ? round2((gstAmount / taxableSubtotal) * 100) : 18;

        pricingBreakdown = buildPricingBreakdown({
          taxableSubtotal,
          standardPublicBase,
          gstRate: inferredGstRate,
          gstAmount,
          finalTotal: finalTotalPaid,
          userCategory,
        });
      }

      const savedGstMode = extractSavedGstMode(
        sanitizedPayment.gst_mode ? sanitizedPayment : booking
      );
      const baseRecord: Record<string, any> = {
        ...sanitizedPayment,
        user_category: userCategory,
        gst_mode: savedGstMode,
        pass_or_booking_code: booking?.booking_code ?? null,
        facility_code: booking?.facility?.code ?? null,
        facility_name: booking?.facility?.name ?? null,
        pricing_tier_label: (booking as any)?.pricing_tier_label ?? null,
        pricing_breakdown: pricingBreakdown,
        reference_details: booking
          ? {
              booking_code: booking.booking_code,
              booking_date: formatDateOnly(booking.booking_date),
              start_time: formatDateToTime(booking.start_time),
              end_time: formatEndDateToTime(booking.end_time, booking.start_time),
              court_partition: booking.court_partition,
              pricing_tier_label: (booking as any).pricing_tier_label ?? null,
              status: booking.status,
            }
          : null,
      };
      return baseRecord;
    })
  );
}

export class PaymentsService {
  /**
   * POST /api/payments/settle
   * Settles an eligible MEMBERSHIP (APPROVED_UNPAID) or SLOT_BOOKING (PENDING_PAYMENT)
   * via ONLINE_GATEWAY inside a Prisma transaction and issues a structured booking confirmation receipt.
   */
  static async settleOnlinePayment(user: AuthenticatedUser, input: SettlePaymentInput) {
    if (input.reference_type === PaymentReferenceType.SLOT_BOOKING) {
      await releaseExpiredBookingHolds();
    }

    if (getPaymentProviderConfig().provider === 'razorpay') {
      const gatewayResult = await RazorpayService.createOrderForSettleInput(user, input);
      if (gatewayResult.requiresGateway) {
        return gatewayResult.payload;
      }
    }

    const runTx = async (tx: DbTxClient) =>
      executeSettlementTransaction(tx, {
        actor: user,
        paymentMode: PaymentMode.ONLINE_GATEWAY,
        recordedByOfficerId: null,
        input,
      });

    if (typeof (prisma as any).$transaction === 'function') {
      return prisma.$transaction(async (tx) => runTx(tx));
    }
    return runTx(prisma);
  }

  /**
   * POST /api/admin/payments/office-receipt (`STAFF_ADMIN` only)
   * Records an offline/treasury challan payment (`OFFICE_RECEIPT`), activates the corresponding
   * Membership or Slot Booking, and writes an immutable entry to `audit_logs`.
   */
  static async recordOfficeReceipt(
    officer: AuthenticatedUser,
    input: OfficeReceiptInput,
    ipAddress: string
  ) {
    if (input.reference_type === PaymentReferenceType.SLOT_BOOKING) {
      await releaseExpiredBookingHolds();
    }

    const runTx = async (tx: DbTxClient) =>
      executeSettlementTransaction(tx, {
        actor: officer,
        paymentMode: PaymentMode.OFFICE_RECEIPT,
        recordedByOfficerId: officer.id,
        input,
      });

    const result =
      typeof (prisma as any).$transaction === 'function'
        ? await prisma.$transaction(async (tx) => runTx(tx))
        : await runTx(prisma);

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'OFFICE_RECEIPT_PAYMENT',
      actionDescription: `Officer '${officer.username}' recorded OFFICE_RECEIPT '${result.payment.receipt_no}' (INR ${result.payment.total_amount}) for ${input.reference_type} '${result.receipt.booking_or_pass_code}'.`,
      targetRefId: result.payment.receipt_no,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'PAYMENT',
        payment_id: result.payment.id,
        receipt_no: result.payment.receipt_no,
        payment_mode: PaymentMode.OFFICE_RECEIPT,
        reference_type: result.payment.reference_type,
        reference_id: result.payment.reference_id,
        pass_or_booking_code: result.receipt.booking_or_pass_code,
        facility_code: result.receipt.facility_code,
        user_id: result.payment.user_id,
        base_fee: result.receipt.pricing_breakdown.base_fee,
        concession_discount: result.receipt.pricing_breakdown.concession_discount,
        taxable_subtotal: result.receipt.pricing_breakdown.taxable_subtotal,
        gst_rate: result.receipt.pricing_breakdown.gst_rate,
        gst_mode: result.receipt.gst_mode,
        base_amount: String(result.payment.base_amount),
        gst_amount: String(result.payment.gst_amount),
        total_amount: String(result.payment.total_amount),
        total_paid: result.receipt.pricing_breakdown.final_total_paid,
        treasury_challan_no: input.treasury_challan_no ?? null,
        remarks: input.remarks ?? null,
        reason:
          input.remarks ??
          (input.treasury_challan_no
            ? `Treasury challan ${input.treasury_challan_no} verified and settled.`
            : 'Offline office payment receipt recorded and settled.'),
      },
      ipAddress,
    });

    return result;
  }

  /**
   * GET /api/payments/my
   * Returns the logged-in user's receipt history with pass/booking details.
   */
  static async getMyPayments(user: AuthenticatedUser) {
    if (isBookingRefundsEnabled()) {
      await RazorpayService.reconcilePendingRefunds({ userId: user.id }).catch(() => {});
    }

    const payments = await prisma.payment.findMany({
      where: { user_id: user.id },
      include: {
        recorded_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    const visiblePayments = payments.filter(
      (p) =>
        !(
          p.status === PaymentStatus.PENDING_RECONCILIATION &&
          typeof p.receipt_no === 'string' &&
          p.receipt_no.startsWith('RZP-')
        )
    );

    const enriched = await enrichPaymentRecords(visiblePayments, {
      userCategoryOverride: resolveEffectiveUserCategory(user),
      stripAdminFields: true,
      stripRefundFields: !isBookingRefundsEnabled(),
    });
    return { payments: enriched };
  }
}
