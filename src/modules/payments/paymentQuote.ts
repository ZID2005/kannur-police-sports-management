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
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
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
  type PricingBreakdownSnapshot,
} from '../../utils/pricingSnapshot';
import { formatDateOnly } from '../../utils/time';
import {
  isVerifiedGovtUser,
  resolveEffectiveUserCategory,
} from '../../utils/userAccess';

export type PaymentQuoteTxClient = Pick<
  typeof prisma,
  'membership' | 'slotBooking' | 'payment' | 'tariff' | 'user' | 'facility'
>;

export function sanitizePaymentForApi<T extends Record<string, any>>(
  payment: T,
  options: { stripAdminFields?: boolean } = {}
): T {
  const copy: Record<string, any> = { ...payment };
  delete copy.gatewaySignature;
  if (options.stripAdminFields) {
    delete copy.member_admin_receipt_no;
    delete copy.admin_receipt_no;
    if (copy.user && typeof copy.user === 'object') {
      copy.user = { ...copy.user };
      delete copy.user.admin_receipt_no;
    }
  }
  return copy as T;
}

export function calculateMembershipFeeFromSnapshot(
  snapshot: PricingBreakdownSnapshot,
  durationMonths: number,
  gstMode: GstModeValue = 'EXCLUSIVE'
) {
  const safeMonths = Math.max(1, durationMonths);
  const mode = normalizeGstMode(gstMode);
  const netTotal =
    mode === 'INCLUSIVE'
      ? round2(Number(snapshot.final_total_paid))
      : round2(Number(snapshot.taxable_subtotal));
  const monthlyBasePrice = round2(netTotal / safeMonths);
  return {
    monthly_base_price: monthlyBasePrice.toFixed(2),
    duration_months: safeMonths,
    base_amount: snapshot.taxable_subtotal,
    gst_percent: Number(snapshot.gst_rate).toFixed(2),
    gst_mode: mode,
    gst_amount: snapshot.gst_amount,
    total_amount: snapshot.final_total_paid,
  };
}

export function buildMembershipStatusTimeline(membership: {
  created_at: Date;
  status: MembershipStatus;
  reviewed_by_officer_id: string | null;
  officer_remarks: string | null;
  start_date: Date | null;
  end_date: Date | null;
}) {
  return [
    {
      stage: 'APPLICATION_SUBMITTED',
      completed: true,
      timestamp: membership.created_at,
      description: 'Application submitted for officer verification.',
    },
    {
      stage: 'OFFICER_VERIFICATION',
      completed:
        membership.status !== MembershipStatus.PENDING_APPROVAL ||
        Boolean(membership.officer_remarks),
      status: membership.status,
      officer_remarks: membership.officer_remarks,
      description:
        membership.status === MembershipStatus.PENDING_APPROVAL
          ? membership.officer_remarks
            ? `Revision requested by officer: ${membership.officer_remarks}`
            : 'Awaiting review by Kannur City Police Sports Administration.'
          : `Reviewed with status: ${membership.status}`,
    },
    {
      stage: 'PAYMENT_UNLOCK',
      completed:
        membership.status === MembershipStatus.APPROVED_UNPAID ||
        membership.status === MembershipStatus.ACTIVE,
      payment_locked:
        membership.status !== MembershipStatus.APPROVED_UNPAID &&
        membership.status !== MembershipStatus.ACTIVE,
      description:
        membership.status === MembershipStatus.APPROVED_UNPAID
          ? 'Approved by officer. Payment is unlocked and awaiting settlement.'
          : membership.status === MembershipStatus.ACTIVE
            ? 'Payment settled and pass activated.'
            : 'Payment remains locked until officer approval.',
    },
  ];
}

export function verifyAndResolveAmounts(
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

export async function resolveOnlineSettlementQuote(
  tx: PaymentQuoteTxClient,
  params: {
    actor: AuthenticatedUser;
    paymentMode: PaymentMode;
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
  const { actor, paymentMode, input } = params;

  if (input.reference_type === PaymentReferenceType.MEMBERSHIP) {
    const membership = input.reference_id
      ? await tx.membership.findUnique({
          where: { id: input.reference_id },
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
        })
      : await tx.membership.findUnique({
          where: { pass_code: input.pass_or_booking_code! },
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
      !membership.reviewed_by_officer_id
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
    const publicTariff = useSixMonth
      ? sixMonthPublicTariff ?? sixMonthTariff
      : monthlyPublicTariff;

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
    const pricingBreakdown = isPoliceWaiver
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
    const snapshotCols = toPersistedPricingSnapshot(pricingBreakdown, membershipGstMode);

    return {
      referenceType: PaymentReferenceType.MEMBERSHIP,
      membership,
      booking: null,
      facilityCode: membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK,
      userCategory,
      gstMode: membershipGstMode,
      pricingTierLabel: null as string | null,
      securityDeposit: 0,
      admissionFee: 0,
      baseAmount,
      gstAmount,
      totalAmount,
      pricingBreakdown,
      snapshotCols,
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
              admin_receipt_no: true,
              username: true,
              full_name: true,
              email: true,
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

  return {
    referenceType: PaymentReferenceType.SLOT_BOOKING,
    membership: null,
    booking,
    facilityCode: booking.facility?.code ?? FacilityCode.POLICE_TURF,
    userCategory,
    gstMode: resolvedGstMode,
    pricingTierLabel: resolvedPricingTierLabel,
    securityDeposit: bookingSecurityDeposit,
    admissionFee: bookingAdmissionFee,
    baseAmount,
    gstAmount,
    totalAmount,
    pricingBreakdown: bookingPricingBreakdown,
    snapshotCols: bookingSnapshotCols,
  };
}
