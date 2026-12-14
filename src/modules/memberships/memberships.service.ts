import {
  BookingType,
  FacilityCode,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { getPaymentProviderConfig } from '../../services/payments';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import {
  generateSequentialMembershipPassCode,
  generateUnifiedGstReceiptId,
} from '../../utils/sequenceIds';
import { formatDateOnly } from '../../utils/time';
import {
  isVerifiedGovtUser,
  resolveEffectiveUserCategory,
} from '../../utils/userAccess';
import {
  computeOfficialRenewalPricing,
  computeRenewalValidityWindow,
  getOfficialRenewalPlanSpec,
  resolveMembershipRenewalMeta,
} from '../../utils/membershipRenewal';
import {
  buildMemberIdCardVerificationUrl,
  formatMembershipSessionSlot,
  signMemberIdCardQrToken,
} from '../../utils/idCardQr';
import {
  buildPricingBreakdown,
  computeGstAmounts,
  extractSavedGstMode,
  extractSavedPricingSnapshot,
  normalizeGstMode,
  round2,
  toPersistedPricingSnapshot,
  type GstModeValue,
  type PricingBreakdownSnapshot,
} from '../../utils/pricingSnapshot';
import {
  AdminMembershipFilterQuery,
  ApplyMembershipInput,
  RenewMyMembershipInput,
  ReviewMembershipInput,
  UpdateMembershipPeriodInput,
} from './memberships.schema';
import { RazorpayService } from '../payments/razorpay.service';

const SYNTHETIC_TRACK_DEFAULT_CAP = 300;

/**
 * Generates the next consecutive Membership Pass ID (`KCP-MEM-000001`, `KCP-MEM-000002`, ...).
 * Remains permanently attached to the member's 3D Lanyard ID Card across renewals.
 */
async function generateUniquePassCode(): Promise<string> {
  return generateSequentialMembershipPassCode(prisma);
}

/**
 * Computes the tariff breakdown (`base_price * duration_months` with EXCLUSIVE or INCLUSIVE GST)
 * for a Synthetic Track membership.
 */
function calculateMembershipFee(
  basePriceDecimal: unknown,
  gstPercentDecimal: unknown,
  durationMonths: number,
  gstMode: GstModeValue = 'EXCLUSIVE'
) {
  const monthlyBasePrice = Number(basePriceDecimal ?? 500);
  const gstPercent = Number(gstPercentDecimal ?? 18);
  const netFeeTotal = round2(monthlyBasePrice * durationMonths);
  const mode = normalizeGstMode(gstMode);
  const { taxableSubtotal, gstAmount, totalPaid } = computeGstAmounts(
    netFeeTotal,
    gstPercent,
    mode
  );

  return {
    monthly_base_price: monthlyBasePrice.toFixed(2),
    duration_months: durationMonths,
    base_amount: taxableSubtotal.toFixed(2),
    gst_percent: gstPercent.toFixed(2),
    gst_mode: mode,
    gst_amount: gstAmount.toFixed(2),
    total_amount: totalPaid.toFixed(2),
  };
}

function calculateMembershipFeeFromSnapshot(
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

function buildMembershipPricingFromTariffs(params: {
  tariff: { base_price?: unknown; gst_percent?: unknown; booking_type?: string } | null;
  publicTariff: { base_price?: unknown; gst_percent?: unknown; booking_type?: string } | null;
  userCategory: UserCategory;
  durationMonths: number;
  gstMode?: GstModeValue;
  isPoliceWaiver?: boolean;
}) {
  const gstMode = normalizeGstMode(params.gstMode);
  const isSixMonthPackage =
    params.durationMonths === 6 && params.tariff?.booking_type === 'SIX_MONTH_PASS';
  const isPublicSixMonthPackage =
    params.durationMonths === 6 && params.publicTariff?.booking_type === 'SIX_MONTH_PASS';

  const gstPercent = Number(
    params.tariff?.gst_percent !== undefined && params.tariff?.gst_percent !== null
      ? params.tariff.gst_percent
      : 18
  );

  const rawTariffPrice =
    params.tariff?.base_price !== undefined && params.tariff?.base_price !== null
      ? Number(params.tariff.base_price)
      : params.userCategory === UserCategory.GOVT_PERSONNEL
        ? 250
        : 500;

  const rawPublicPrice =
    params.publicTariff?.base_price !== undefined && params.publicTariff?.base_price !== null
      ? Number(params.publicTariff.base_price)
      : null;

  const standardPublicBase =
    rawPublicPrice !== null
      ? isPublicSixMonthPackage
        ? round2(rawPublicPrice)
        : round2(rawPublicPrice * params.durationMonths)
      : isSixMonthPackage
        ? round2(rawTariffPrice)
        : round2(rawTariffPrice * params.durationMonths);

  if (params.isPoliceWaiver) {
    const fee = {
      monthly_base_price: '0.00',
      duration_months: params.durationMonths,
      base_amount: '0.00',
      gst_percent: gstPercent.toFixed(2),
      gst_mode: gstMode,
      gst_amount: '0.00',
      total_amount: '0.00',
    };
    const pricingBreakdown: PricingBreakdownSnapshot = {
      base_fee: standardPublicBase.toFixed(2),
      concession_discount: standardPublicBase.toFixed(2),
      concession_percent: standardPublicBase > 0 ? 100 : 0,
      taxable_subtotal: '0.00',
      gst_rate: round2(gstPercent),
      gst_amount: '0.00',
      final_total_paid: '0.00',
    };
    return { fee, pricingBreakdown, gstMode };
  }

  const netFeeTotal = isSixMonthPackage
    ? round2(rawTariffPrice)
    : round2(rawTariffPrice * params.durationMonths);
  const { taxableSubtotal, gstAmount, totalPaid } = computeGstAmounts(
    netFeeTotal,
    gstPercent,
    gstMode
  );
  const monthlyEquivalent = round2(netFeeTotal / Math.max(1, params.durationMonths));

  const fee = {
    monthly_base_price: monthlyEquivalent.toFixed(2),
    duration_months: params.durationMonths,
    base_amount: taxableSubtotal.toFixed(2),
    gst_percent: gstPercent.toFixed(2),
    gst_mode: gstMode,
    gst_amount: gstAmount.toFixed(2),
    total_amount: totalPaid.toFixed(2),
  };

  const pricingBreakdown = buildPricingBreakdown({
    taxableSubtotal,
    standardPublicBase:
      rawPublicPrice !== null ? standardPublicBase : null,
    gstRate: gstPercent,
    gstMode,
    gstAmount,
    finalTotal: totalPaid,
    userCategory: params.userCategory,
  });

  return { fee, pricingBreakdown, gstMode };
}

async function resolveMembershipTariffsForDuration(
  facilityId: string,
  userCategory: UserCategory,
  durationMonths: number
) {
  const lookup = (cat: UserCategory, type: BookingType) =>
    prisma.tariff
      .findUnique({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: facilityId,
            user_category: cat,
            booking_type: type,
          },
        },
      })
      .catch(() => null);

  if (durationMonths === 6) {
    const [sixMonthUser, sixMonthPub] = await Promise.all([
      lookup(userCategory, 'SIX_MONTH_PASS' as BookingType),
      lookup(UserCategory.PUBLIC, 'SIX_MONTH_PASS' as BookingType),
    ]);
    if (sixMonthUser) {
      return {
        tariff: sixMonthUser,
        publicTariff: sixMonthPub ?? (userCategory === UserCategory.PUBLIC ? sixMonthUser : null),
      };
    }
  }

  const [monthlyUser, monthlyPub] = await Promise.all([
    lookup(userCategory, BookingType.MONTHLY_PASS),
    userCategory === UserCategory.GOVT_PERSONNEL
      ? lookup(UserCategory.PUBLIC, BookingType.MONTHLY_PASS)
      : Promise.resolve(null),
  ]);
  return {
    tariff: monthlyUser,
    publicTariff: monthlyPub ?? (userCategory === UserCategory.PUBLIC ? monthlyUser : null),
  };
}

/**
 * Builds a structured status timeline for a membership dossier.
 */
function buildStatusTimeline(membership: {
  status: MembershipStatus;
  created_at: Date;
  reviewed_by_officer_id: string | null;
  officer_remarks: string | null;
  start_date: Date | null;
  end_date: Date | null;
}) {
  const steps = [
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

  return steps;
}

export class MembershipsService {
  /**
   * POST /api/memberships/apply
   * Applies for a Synthetic Track membership (1 to 6 months).
   */
  static async applyForMembership(user: AuthenticatedUser, input: ApplyMembershipInput) {
    if (user.role !== UserRole.PUBLIC && user.role !== UserRole.GOVT_PERSONNEL) {
      throw new AppError(
        "Only 'PUBLIC' and 'GOVT_PERSONNEL' users can apply for Synthetic Track memberships.",
        403,
        'INELIGIBLE_ROLE_FOR_MEMBERSHIP'
      );
    }

    if (
      !input.instant_checkout &&
      user.role === UserRole.GOVT_PERSONNEL &&
      !input.govt_service_proof_url
    ) {
      throw new AppError(
        'Government personnel applicants must provide a valid govt_service_proof_url document link for concession verification.',
        400,
        'GOVT_SERVICE_PROOF_REQUIRED'
      );
    }

    const facility = await prisma.facility.findUnique({
      where: { code: FacilityCode.SYNTHETIC_TRACK },
    });

    if (!facility) {
      throw new AppError(
        'Synthetic Track facility record not found.',
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const opStatus = (facility as any).operational_status ?? 'ACTIVE';
    if (opStatus !== 'ACTIVE') {
      throw new AppError(
        `Facility '${facility.name}' is currently ${opStatus === 'MAINTENANCE' ? 'under maintenance' : 'closed'} and unavailable for new memberships.`,
        409,
        'FACILITY_UNAVAILABLE'
      );
    }

    // 1. Prevent duplicate open applications (PENDING_APPROVAL, APPROVED_UNPAID, or ACTIVE) for the same user
    const existingOpenMembership = await prisma.membership.findFirst({
      where: {
        user_id: user.id,
        facility_id: facility.id,
        status: {
          in: [
            MembershipStatus.PENDING_APPROVAL,
            MembershipStatus.APPROVED_UNPAID,
            MembershipStatus.ACTIVE,
          ],
        },
      },
    });

    if (existingOpenMembership) {
      throw new AppError(
        `You already have an open Synthetic Track membership application or active pass (${existingOpenMembership.pass_code} — status: ${existingOpenMembership.status}).`,
        409,
        'DUPLICATE_OPEN_MEMBERSHIP'
      );
    }

    // 2. Check active capacity: count memberships with status IN ('ACTIVE', 'APPROVED_UNPAID')
    const memberCap = facility.monthly_member_cap ?? SYNTHETIC_TRACK_DEFAULT_CAP;
    const activeOrApprovedCount = await prisma.membership.count({
      where: {
        facility_id: facility.id,
        status: {
          in: [MembershipStatus.ACTIVE, MembershipStatus.APPROVED_UNPAID],
        },
      },
    });

    if (activeOrApprovedCount >= memberCap) {
      throw new AppError(
        `Synthetic Track monthly membership capacity (${memberCap} active/approved members) has been reached. Applications are currently paused.`,
        409,
        'CAPACITY_FULL'
      );
    }

    // 3. Lookup tariff for user category (prefer official 6-Month Pass tariff when duration = 6)
    const isGovtVerified = isVerifiedGovtUser(user);
    const userCategory = resolveEffectiveUserCategory(user);
    const isPoliceWaiver = Boolean(input.is_police_waiver);
    const requiresAdminWaiverReview = isPoliceWaiver && !isGovtVerified;
    const effectiveInstantCheckout =
      Boolean(input.instant_checkout) && !requiresAdminWaiverReview;

    const { tariff, publicTariff } = await resolveMembershipTariffsForDuration(
      facility.id,
      userCategory,
      input.duration_months
    );

    const passCode = await generateUniquePassCode();
    const initialStatus = effectiveInstantCheckout
      ? MembershipStatus.APPROVED_UNPAID
      : MembershipStatus.PENDING_APPROVAL;

    // Persist any submitted benign onboarding fields onto the member's persistent User profile
    const userOnboardingPatch: Record<string, unknown> = {};
    if (input.gender !== undefined) userOnboardingPatch.gender = input.gender;
    if (input.date_of_birth !== undefined) userOnboardingPatch.date_of_birth = input.date_of_birth;
    if (input.parent_name !== undefined) userOnboardingPatch.parent_name = input.parent_name;
    if (input.present_address !== undefined) {
      userOnboardingPatch.present_address = input.present_address;
    }
    if (input.city_locality !== undefined) userOnboardingPatch.city_locality = input.city_locality;
    if (input.pin_code !== undefined) userOnboardingPatch.pin_code = input.pin_code;
    if (input.permanent_address !== undefined) {
      userOnboardingPatch.permanent_address = input.permanent_address;
    }
    if (input.designation !== undefined) userOnboardingPatch.designation = input.designation;
    if (input.office_address !== undefined) {
      userOnboardingPatch.office_address = input.office_address;
    }
    if (input.track_purpose !== undefined) userOnboardingPatch.track_purpose = input.track_purpose;
    if (input.is_registered_sportsperson !== undefined) {
      userOnboardingPatch.is_registered_sportsperson = input.is_registered_sportsperson;
      if (input.is_registered_sportsperson === false) {
        userOnboardingPatch.sport_discipline = null;
        userOnboardingPatch.association_details = null;
      }
    }
    if (input.sport_discipline !== undefined && input.is_registered_sportsperson !== false) {
      userOnboardingPatch.sport_discipline = input.sport_discipline;
    }
    if (input.association_details !== undefined && input.is_registered_sportsperson !== false) {
      userOnboardingPatch.association_details = input.association_details;
    }

    if (Object.keys(userOnboardingPatch).length > 0) {
      await prisma.user.update({
        where: { id: user.id },
        data: userOnboardingPatch,
      });
    }

    const facilityGstMode = normalizeGstMode((facility as any).gst_mode);
    const { fee: feeCalculation, pricingBreakdown } = buildMembershipPricingFromTariffs({
      tariff,
      publicTariff,
      userCategory,
      durationMonths: input.duration_months,
      gstMode: facilityGstMode,
      isPoliceWaiver,
    });
    const snapshotCols = toPersistedPricingSnapshot(pricingBreakdown, facilityGstMode);

    const createdMembership = await prisma.membership.create({
      data: {
        pass_code: passCode,
        user_id: user.id,
        facility_id: facility.id,
        duration_months: input.duration_months,
        session_window: input.session_window,
        govt_service_proof_url: input.govt_service_proof_url ?? null,
        track_purpose: input.track_purpose ?? null,
        is_registered_sportsperson: input.is_registered_sportsperson ?? false,
        sport_discipline:
          input.is_registered_sportsperson === false ? null : (input.sport_discipline ?? null),
        association_details:
          input.is_registered_sportsperson === false ? null : (input.association_details ?? null),
        declaration_accepted: input.declaration_accepted ?? false,
        is_police_waiver: isPoliceWaiver,
        status: initialStatus,
        base_fee: snapshotCols.base_fee,
        concession_discount: snapshotCols.concession_discount,
        taxable_subtotal: snapshotCols.taxable_subtotal,
        gst_rate: snapshotCols.gst_rate,
        gst_mode: snapshotCols.gst_mode,
        gst_amount: snapshotCols.gst_amount,
        total_paid: null,
        id_card_saved_at: null,
      } as any,
      include: {
        facility: true,
        user: {
          select: {
            id: true,
            username: true,
            full_name: true,
            email: true,
            role: true,
            gender: true,
            date_of_birth: true,
            parent_name: true,
            present_address: true,
            city_locality: true,
            pin_code: true,
            permanent_address: true,
            designation: true,
            office_address: true,
            track_purpose: true,
            is_registered_sportsperson: true,
            sport_discipline: true,
            association_details: true,
          },
        },
      },
    });

    const createdRenewalMeta = resolveMembershipRenewalMeta({
      status: createdMembership.status,
      end_date: createdMembership.end_date,
    });

    return {
      requires_admin_verification: requiresAdminWaiverReview,
      membership: {
        ...createdMembership,
        valid_until: createdRenewalMeta.valid_until,
        renewal_status: createdRenewalMeta.renewal_status,
        days_remaining: createdRenewalMeta.days_remaining,
        days_overdue: createdRenewalMeta.days_overdue,
        gst_mode: facilityGstMode,
        payment_locked: !effectiveInstantCheckout,
        payment_unlocked: effectiveInstantCheckout,
        requires_admin_verification: requiresAdminWaiverReview,
        calculated_tariff: feeCalculation,
        pricing_breakdown: pricingBreakdown,
        status_timeline: buildStatusTimeline(createdMembership),
      },
    };
  }

  /**
   * GET /api/memberships/my
   * Returns the logged-in user's memberships, status timeline, and calculated tariff fee.
   */
  static async getMyMemberships(user: AuthenticatedUser) {
    const userCategory = resolveEffectiveUserCategory(user);

    const memberships = await prisma.membership.findMany({
      where: { user_id: user.id },
      include: {
        facility: true,
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    // Fetch linked settled payments when delegate exists (safe for minimal unit test mocks)
    const settledPaymentByMembershipId = new Map<string, any>();
    const paymentDelegate = (prisma as any).payment;
    if (paymentDelegate && typeof paymentDelegate.findMany === 'function') {
      const userPayments: any[] = await paymentDelegate.findMany({
        where: {
          user_id: user.id,
          reference_type: PaymentReferenceType.MEMBERSHIP,
          status: PaymentStatus.SETTLED,
        },
        orderBy: { created_at: 'desc' },
      });
      for (const p of userPayments) {
        if (!settledPaymentByMembershipId.has(p.reference_id)) {
          settledPaymentByMembershipId.set(p.reference_id, p);
        }
      }
    }

    const allActiveTariffs: any[] =
      typeof (prisma as any).tariff?.findMany === 'function'
        ? await prisma.tariff.findMany({ where: { is_active: true } })
        : [];

    // Fetch owner's display name & optional photo_data_url strictly WITHOUT admin_receipt_no
    const ownerProfile =
      typeof (prisma as any).user?.findUnique === 'function'
        ? await prisma.user.findUnique({
            where: { id: user.id },
            select: {
              id: true,
              full_name: true,
              photo_data_url: true,
            },
          })
        : null;
    const ownerFullName = ownerProfile?.full_name ?? user.full_name;
    const ownerPhotoDataUrl = (ownerProfile as any)?.photo_data_url ?? null;

    const enriched = await Promise.all(
      memberships.map(async (m) => {
        const settledPayment = settledPaymentByMembershipId.get(m.id) ?? null;

        // Historical immutability: settled / ACTIVE memberships render their saved
        // transaction snapshot rather than recalculating against current Tariff rows.
        const savedSnapshot =
          m.status === MembershipStatus.ACTIVE || Boolean(settledPayment)
            ? extractSavedPricingSnapshot(settledPayment) ?? extractSavedPricingSnapshot(m)
            : null;

        let fee: ReturnType<typeof calculateMembershipFee>;
        let pricingBreakdown: PricingBreakdownSnapshot;
        let resolvedGstMode: GstModeValue;

        if (savedSnapshot) {
          resolvedGstMode = extractSavedGstMode(settledPayment ?? m);
          pricingBreakdown = savedSnapshot;
          fee = calculateMembershipFeeFromSnapshot(
            savedSnapshot,
            m.duration_months,
            resolvedGstMode
          );
        } else {
          resolvedGstMode = normalizeGstMode((m.facility as any)?.gst_mode ?? (m as any).gst_mode);
          const { tariff, publicTariff } = await resolveMembershipTariffsForDuration(
            m.facility_id,
            userCategory,
            m.duration_months
          );

          const computed = buildMembershipPricingFromTariffs({
            tariff,
            publicTariff,
            userCategory,
            durationMonths: m.duration_months,
            gstMode: resolvedGstMode,
            isPoliceWaiver: Boolean((m as any).is_police_waiver),
          });
          fee = computed.fee;
          pricingBreakdown = computed.pricingBreakdown;
        }

        const renewalMeta = resolveMembershipRenewalMeta({
          status: m.status,
          end_date: m.end_date,
        });

        const planSpec = getOfficialRenewalPlanSpec(m.facility?.code, m.duration_months);
        const isEligibleForIdCard =
          m.status === MembershipStatus.ACTIVE || m.status === MembershipStatus.EXPIRED;
        const qrToken = isEligibleForIdCard
          ? signMemberIdCardQrToken({
              membershipId: m.id,
              userId: m.user_id,
              passCode: m.pass_code,
            })
          : null;
        const qrVerificationUrl = qrToken ? buildMemberIdCardVerificationUrl(qrToken) : null;
        const validFrom = m.start_date ? formatDateOnly(new Date(m.start_date)) : null;

        let renewalFeePreview: Record<string, unknown> | null = null;
        if (m.status === MembershipStatus.ACTIVE || m.status === MembershipStatus.EXPIRED) {
          const facTariffs = allActiveTariffs.filter((t) => t.facility_id === m.facility_id);
          const pricing = computeOfficialRenewalPricing({
            facility: m.facility,
            tariffs: facTariffs,
            userRole: user.role,
            isPoliceWaiver: Boolean((m as any).is_police_waiver),
            durationMonths: m.duration_months,
          });
          const window = computeRenewalValidityWindow({
            facilityCode: m.facility?.code,
            durationMonths: m.duration_months,
            status: m.status,
            startDate: m.start_date,
            endDate: m.end_date,
          });
          renewalFeePreview = {
            plan_label: pricing.plan_label,
            duration_months: pricing.duration_months,
            facility_code: pricing.facility_code,
            gst_mode: pricing.gst_mode,
            is_police_waiver: pricing.is_police_waiver,
            admission_fee: pricing.admission_fee,
            pricing_breakdown: pricing.pricing_breakdown,
            current_valid_until: window.oldValidUntilStr,
            projected_valid_until: window.newValidUntilStr,
          };
        }

        return {
          ...m,
          id_card_saved_at: (m as any).id_card_saved_at ?? null,
          full_name: ownerFullName,
          photo_data_url: ownerPhotoDataUrl,
          plan_name: planSpec.planLabel,
          facility_name: m.facility?.name ?? planSpec.planLabel,
          session_slot: formatMembershipSessionSlot(m.session_window, m.facility?.code),
          valid_from: validFrom,
          user_category: userCategory,
          gst_mode: resolvedGstMode,
          valid_until: renewalMeta.valid_until,
          renewal_status: renewalMeta.renewal_status,
          days_remaining: renewalMeta.days_remaining,
          days_overdue: renewalMeta.days_overdue,
          qr_token: qrToken,
          qr_verification_url: qrVerificationUrl,
          payment_locked: m.status !== MembershipStatus.APPROVED_UNPAID,
          payment_unlocked: m.status === MembershipStatus.APPROVED_UNPAID,
          calculated_tariff: fee,
          pricing_breakdown: pricingBreakdown,
          renewal_fee_preview: renewalFeePreview,
          status_timeline: buildStatusTimeline(m),
        };
      })
    );

    return { memberships: enriched };
  }

  /**
   * Builds the canonical Member ID Card + Gate QR payload shared by the member portal
   * (`GET /api/memberships/:membershipId/id-card`) and admin preview (`GET /api/admin/users/:userId/id-card`).
   */
  static async buildMemberIdCardPayload(
    existing: any,
    fallbackUser?: {
      id?: string;
      full_name?: string | null;
      role?: UserRole | string;
      photo_data_url?: string | null;
    }
  ) {
    const renewalMeta = resolveMembershipRenewalMeta({
      status: existing.status,
      end_date: existing.end_date,
    });
    const planSpec = getOfficialRenewalPlanSpec(
      existing.facility?.code,
      existing.duration_months
    );
    const qrToken = signMemberIdCardQrToken({
      membershipId: existing.id,
      userId: existing.user_id,
      passCode: existing.pass_code,
    });
    const qrVerificationUrl = buildMemberIdCardVerificationUrl(qrToken);
    const validFrom = existing.start_date ? formatDateOnly(new Date(existing.start_date)) : null;

    let renewalFeePreview: Record<string, unknown> | null = null;
    if (
      existing.status === MembershipStatus.ACTIVE ||
      existing.status === MembershipStatus.EXPIRED
    ) {
      const facTariffs =
        typeof (prisma as any).tariff?.findMany === 'function'
          ? await prisma.tariff.findMany({
              where: { facility_id: existing.facility_id, is_active: true },
            })
          : [];
      const pricing = computeOfficialRenewalPricing({
        facility: existing.facility,
        tariffs: facTariffs,
        userRole: existing.user?.role ?? fallbackUser?.role ?? UserRole.PUBLIC,
        isPoliceWaiver: Boolean((existing as any).is_police_waiver),
        durationMonths: existing.duration_months,
      });
      const window = computeRenewalValidityWindow({
        facilityCode: existing.facility?.code,
        durationMonths: existing.duration_months,
        status: existing.status,
        startDate: existing.start_date,
        endDate: existing.end_date,
      });
      renewalFeePreview = {
        plan_label: pricing.plan_label,
        duration_months: pricing.duration_months,
        facility_code: pricing.facility_code,
        gst_mode: pricing.gst_mode,
        is_police_waiver: pricing.is_police_waiver,
        admission_fee: pricing.admission_fee,
        pricing_breakdown: pricing.pricing_breakdown,
        current_valid_until: window.oldValidUntilStr,
        projected_valid_until: window.newValidUntilStr,
      };
    }

    return {
      id: existing.id,
      membership_id: existing.id,
      pass_code: existing.pass_code,
      full_name: existing.user?.full_name ?? fallbackUser?.full_name ?? '',
      photo_data_url:
        (existing.user as any)?.photo_data_url ?? fallbackUser?.photo_data_url ?? null,
      facility_code: existing.facility?.code ?? FacilityCode.SYNTHETIC_TRACK,
      facility_name: existing.facility?.name ?? planSpec.planLabel,
      plan_name: planSpec.planLabel,
      duration_months: existing.duration_months,
      session_window: existing.session_window,
      session_slot: formatMembershipSessionSlot(
        existing.session_window,
        existing.facility?.code
      ),
      status: existing.status,
      is_police_waiver: Boolean((existing as any).is_police_waiver),
      start_date: existing.start_date,
      end_date: existing.end_date,
      valid_from: validFrom,
      valid_until: renewalMeta.valid_until,
      renewal_status: renewalMeta.renewal_status,
      days_remaining: renewalMeta.days_remaining,
      days_overdue: renewalMeta.days_overdue,
      id_card_saved_at: (existing as any).id_card_saved_at ?? null,
      renewal_fee_preview: renewalFeePreview,
      qr_token: qrToken,
      qr_verification_url: qrVerificationUrl,
      facility: existing.facility
        ? {
            id: existing.facility.id,
            code: existing.facility.code,
            name: existing.facility.name,
          }
        : undefined,
    };
  }

  /**
   * Resolves a user's official Member ID Card data (primary eligible card + all eligible cards)
   * alongside user identity/PEN verification status for administrator retrieval.
   * Throws 404 if the user does not exist; returns a clear `eligible: false` structure when no
   * `ACTIVE` or `EXPIRED` pass exists yet.
   */
  static async getUserIdCardData(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        role: true,
        account_status: true,
        admin_receipt_no: true,
        govtVerificationStatus: true,
        penNumber: true,
        govtDepartment: true,
        designation: true,
        photo_data_url: true,
        created_at: true,
      },
    });

    if (!user) {
      throw new AppError(`User '${userId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    const userMemberships = await prisma.membership.findMany({
      where: { user_id: user.id },
      include: { facility: true },
      orderBy: { created_at: 'desc' },
    });

    const eligibleMemberships = userMemberships.filter(
      (m) => m.status === MembershipStatus.ACTIVE || m.status === MembershipStatus.EXPIRED
    );
    const latestMembership = userMemberships[0] ?? null;
    const isGovtVerified =
      user.role === UserRole.GOVT_PERSONNEL &&
      (user as any).govtVerificationStatus === 'APPROVED';

    const userSummary = {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      email: user.email ?? null,
      role: user.role,
      account_status: (user as any).account_status ?? 'ACTIVE',
      admin_receipt_no: (user as any).admin_receipt_no ?? null,
      govt_verification_status: (user as any).govtVerificationStatus ?? 'NONE',
      is_govt_verified: isGovtVerified,
      pen_number: (user as any).penNumber ?? null,
      govt_department: (user as any).govtDepartment ?? null,
      designation: (user as any).designation ?? null,
      photo_data_url: (user as any).photo_data_url ?? null,
    };

    if (eligibleMemberships.length === 0) {
      let reason = 'NO_MEMBERSHIP';
      let message =
        'This user does not have an activated Synthetic Track membership pass yet. An official Member ID Card is issued once a membership is activated.';
      if (latestMembership) {
        if (latestMembership.status === MembershipStatus.PENDING_APPROVAL) {
          reason = 'PENDING_APPROVAL';
          message =
            'This user’s Synthetic Track membership application is awaiting admin approval. Approve and activate the pass before issuing an ID card.';
        } else if (latestMembership.status === MembershipStatus.APPROVED_UNPAID) {
          reason = 'APPROVED_UNPAID';
          message =
            'This user’s membership is approved and awaiting payment completion. Complete online or on-site payment to activate their pass and ID card.';
        } else if (latestMembership.status === MembershipStatus.SUSPENDED) {
          reason = 'MEMBERSHIP_SUSPENDED';
          message =
            'This user’s membership pass is currently suspended, so no official Member ID Card can be issued.';
        } else if (latestMembership.status === MembershipStatus.REJECTED) {
          reason = 'MEMBERSHIP_REJECTED';
          message =
            'This user’s latest membership application was rejected, so no active Member ID Card is available.';
        }
      }

      return {
        eligible: false,
        reason,
        message,
        latest_membership_status: latestMembership?.status ?? null,
        latest_pass_code: latestMembership?.pass_code ?? null,
        user: userSummary,
        id_card: null,
        membership: null,
        all_id_cards: [],
      };
    }

    const sortedEligible = [...eligibleMemberships].sort((a, b) => {
      const rank = (s: string) => (s === MembershipStatus.ACTIVE ? 0 : 1);
      const diff = rank(a.status) - rank(b.status);
      if (diff !== 0) return diff;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    const allIdCards = await Promise.all(
      sortedEligible.map((m) =>
        MembershipsService.buildMemberIdCardPayload({ ...m, user }, user)
      )
    );
    const primaryCard = allIdCards[0];

    return {
      eligible: true,
      reason: null,
      message: null,
      latest_membership_status: primaryCard.status,
      latest_pass_code: primaryCard.pass_code,
      user: userSummary,
      id_card: primaryCard,
      membership: primaryCard,
      all_id_cards: allIdCards,
    };
  }

  /**
   * GET /api/memberships/:membershipId/id-card
   * Returns the authenticated member owner's live ID card metadata + signed QR verification URL.
   * Strictly enforces ownership (HTTP 403 for non-owners) and NEVER exposes `admin_receipt_no`.
   */
  static async getMemberIdCard(membershipId: string, user: AuthenticatedUser) {
    const existing = await prisma.membership.findUnique({
      where: { id: membershipId },
      include: {
        facility: true,
        user: {
          select: {
            id: true,
            username: true,
            full_name: true,
            role: true,
            photo_data_url: true,
          },
        },
      },
    });

    if (!existing) {
      throw new AppError(
        `Membership '${membershipId}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    if (existing.user_id !== user.id) {
      throw new AppError(
        'You are not authorized to access another member’s ID card.',
        403,
        'FORBIDDEN_MEMBERSHIP_ACCESS'
      );
    }

    if (
      existing.status !== MembershipStatus.ACTIVE &&
      existing.status !== MembershipStatus.EXPIRED
    ) {
      throw new AppError(
        'Member ID Card and Gate QR code are only issued once your membership is active.',
        403,
        'ID_CARD_NOT_ISSUED'
      );
    }

    const idCardPayload = await MembershipsService.buildMemberIdCardPayload(existing, user);

    return {
      id_card: idCardPayload,
      membership: idCardPayload,
    };
  }

  /**
   * POST /api/memberships/:membershipId/id-card-saved
   * Strict ownership check (403 for other users). Sets `id_card_saved_at = new Date()`
   * on the membership and returns the updated membership state so the mandatory Save ID Card gate unlocks.
   */
  static async markIdCardSaved(membershipId: string, user: AuthenticatedUser) {
    const existing = await prisma.membership.findUnique({
      where: { id: membershipId },
      select: {
        id: true,
        user_id: true,
        pass_code: true,
      },
    });

    if (!existing) {
      throw new AppError(
        `Membership '${membershipId}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    if (existing.user_id !== user.id) {
      throw new AppError(
        'You are not authorized to save another member’s ID card.',
        403,
        'FORBIDDEN_MEMBERSHIP_ACCESS'
      );
    }

    const savedAt = new Date();
    await prisma.membership.update({
      where: { id: existing.id },
      data: { id_card_saved_at: savedAt } as any,
    });

    const cardResult = await MembershipsService.getMemberIdCard(existing.id, user);

    // Compute remaining pending save (normally null now)
    const remainingMemberships = await prisma.membership.findMany({
      where: { user_id: user.id },
      orderBy: { created_at: 'desc' },
    });
    const nextPendingRecord = remainingMemberships.find(
      (m: any) =>
        (m.status === MembershipStatus.ACTIVE || m.status === MembershipStatus.EXPIRED) &&
        (m.id_card_saved_at === null || m.id_card_saved_at === undefined)
    );

    return {
      ...cardResult,
      id_card_saved_at: savedAt.toISOString(),
      pending_id_card_save: nextPendingRecord
        ? {
            membership_id: nextPendingRecord.id,
            pass_code: nextPendingRecord.pass_code,
          }
        : null,
    };
  }

  /**
   * POST /api/memberships/:membershipId/renew
   * Direct self-service online renewal for an existing member's own subscription:
   * - Strictly verifies ownership (`existing.user_id === user.id`)
   * - Updates the EXISTING membership row in place (zero duplicate rows / pass codes / receipt numbers)
   * - Reuses shared IST renewal validity & official District Order tariff helpers
   * - Creates a SETTLED online Payment row linked internally to `user.admin_receipt_no` for Admin Revenue
   * - NEVER returns `admin_receipt_no` or `member_admin_receipt_no` to the citizen response payload
   */
  static async renewMyMembershipOnline(
    membershipId: string,
    user: AuthenticatedUser,
    input: RenewMyMembershipInput = {}
  ) {
    if (user.role !== UserRole.PUBLIC && user.role !== UserRole.GOVT_PERSONNEL) {
      throw new AppError(
        "Only 'PUBLIC' and 'GOVT_PERSONNEL' members can renew subscriptions via the member portal.",
        403,
        'INELIGIBLE_ROLE_FOR_MEMBERSHIP'
      );
    }

    if (getPaymentProviderConfig().provider === 'razorpay') {
      const existing = await prisma.membership.findUnique({
        where: { id: membershipId },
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
              account_status: true,
              photo_data_url: true,
            },
          },
        },
      });

      if (!existing) {
        throw new AppError(
          `Membership '${membershipId}' not found.`,
          404,
          'MEMBERSHIP_NOT_FOUND'
        );
      }

      if (existing.user_id !== user.id) {
        throw new AppError(
          'You are not authorized to renew another member’s subscription.',
          403,
          'FORBIDDEN_MEMBERSHIP_ACCESS'
        );
      }

      if (
        existing.status !== MembershipStatus.ACTIVE &&
        existing.status !== MembershipStatus.EXPIRED
      ) {
        throw new AppError(
          `Membership '${existing.pass_code}' in '${existing.status}' state cannot be renewed online. Only ACTIVE or EXPIRED subscriptions are eligible.`,
          400,
          'MEMBERSHIP_NOT_ELIGIBLE_FOR_RENEWAL'
        );
      }

      const opStatus = (existing.facility as any)?.operational_status ?? 'ACTIVE';
      if (opStatus !== 'ACTIVE') {
        throw new AppError(
          `Facility '${existing.facility?.name ?? 'Sports Facility'}' is currently ${
            opStatus === 'MAINTENANCE' ? 'under maintenance' : 'closed'
          } and unavailable for online renewal.`,
          409,
          'FACILITY_UNAVAILABLE'
        );
      }

      const targetUser = existing.user;
      if (!targetUser) {
        throw new AppError('Associated member account not found.', 404, 'USER_NOT_FOUND');
      }

      const internalAdminReceiptNo: string | null =
        typeof (targetUser as any).admin_receipt_no === 'string' &&
        (targetUser as any).admin_receipt_no.trim()
          ? (targetUser as any).admin_receipt_no.trim()
          : null;

      const facilityTariffs =
        typeof (prisma as any).tariff?.findMany === 'function'
          ? await (prisma as any).tariff.findMany({
              where: { facility_id: existing.facility_id, is_active: true },
            })
          : [];

      const requestedDurationMonths =
        existing.facility?.code === FacilityCode.SYNTHETIC_TRACK &&
        (input?.duration_months === 1 || input?.duration_months === 6)
          ? input.duration_months
          : null;

      const pricing = computeOfficialRenewalPricing({
        facility: existing.facility,
        tariffs: facilityTariffs,
        userRole: targetUser.role,
        isPoliceWaiver: Boolean((existing as any).is_police_waiver),
        durationMonths: existing.duration_months,
        explicitDurationMonths: requestedDurationMonths,
      });

      if (Number(pricing.pricing_breakdown.final_total_paid) > 0) {
        const window = computeRenewalValidityWindow({
          facilityCode: existing.facility?.code,
          durationMonths: existing.duration_months,
          explicitDurationMonths: requestedDurationMonths,
          status: existing.status,
          startDate: existing.start_date,
          endDate: existing.end_date,
        });

        return RazorpayService.createOrderForMembershipRenewal({
          existing,
          targetUser,
          pricing,
          window,
          cleanNotes: input?.notes?.trim() || null,
          internalAdminReceiptNo,
        });
      }
    }

    const runTx = async (tx: any) => {
      const existing = await tx.membership.findUnique({
        where: { id: membershipId },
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
              account_status: true,
              photo_data_url: true,
            },
          },
        },
      });

      if (!existing) {
        throw new AppError(
          `Membership '${membershipId}' not found.`,
          404,
          'MEMBERSHIP_NOT_FOUND'
        );
      }

      if (existing.user_id !== user.id) {
        throw new AppError(
          'You are not authorized to renew another member’s subscription.',
          403,
          'FORBIDDEN_MEMBERSHIP_ACCESS'
        );
      }

      if (
        existing.status !== MembershipStatus.ACTIVE &&
        existing.status !== MembershipStatus.EXPIRED
      ) {
        throw new AppError(
          `Membership '${existing.pass_code}' in '${existing.status}' state cannot be renewed online. Only ACTIVE or EXPIRED subscriptions are eligible.`,
          400,
          'MEMBERSHIP_NOT_ELIGIBLE_FOR_RENEWAL'
        );
      }

      const opStatus = (existing.facility as any)?.operational_status ?? 'ACTIVE';
      if (opStatus !== 'ACTIVE') {
        throw new AppError(
          `Facility '${existing.facility?.name ?? 'Sports Facility'}' is currently ${
            opStatus === 'MAINTENANCE' ? 'under maintenance' : 'closed'
          } and unavailable for online renewal.`,
          409,
          'FACILITY_UNAVAILABLE'
        );
      }

      const targetUser = existing.user;
      if (!targetUser) {
        throw new AppError('Associated member account not found.', 404, 'USER_NOT_FOUND');
      }

      // Read internally ONLY to persist linkage on the Admin payment ledger; NEVER exposed in member response
      const internalAdminReceiptNo: string | null =
        typeof (targetUser as any).admin_receipt_no === 'string' &&
        (targetUser as any).admin_receipt_no.trim()
          ? (targetUser as any).admin_receipt_no.trim()
          : null;

      const facilityTariffs =
        typeof tx.tariff?.findMany === 'function'
          ? await tx.tariff.findMany({
              where: { facility_id: existing.facility_id, is_active: true },
            })
          : [];

      const requestedDurationMonths =
        existing.facility?.code === FacilityCode.SYNTHETIC_TRACK &&
        (input?.duration_months === 1 || input?.duration_months === 6)
          ? input.duration_months
          : null;

      const pricing = computeOfficialRenewalPricing({
        facility: existing.facility,
        tariffs: facilityTariffs,
        userRole: targetUser.role,
        isPoliceWaiver: Boolean((existing as any).is_police_waiver),
        durationMonths: existing.duration_months,
        explicitDurationMonths: requestedDurationMonths,
      });

      const window = computeRenewalValidityWindow({
        facilityCode: existing.facility?.code,
        durationMonths: existing.duration_months,
        explicitDurationMonths: requestedDurationMonths,
        status: existing.status,
        startDate: existing.start_date,
        endDate: existing.end_date,
      });

      const snapshotCols = toPersistedPricingSnapshot(
        pricing.pricing_breakdown,
        pricing.gst_mode
      );

      const paymentReceiptNo = await generateUnifiedGstReceiptId(tx);

      const cleanNotes = input?.notes?.trim() || null;

      const createdPayment = await tx.payment.create({
        data: {
          receipt_no: paymentReceiptNo,
          member_admin_receipt_no: internalAdminReceiptNo,
          reference_type: PaymentReferenceType.MEMBERSHIP,
          reference_id: existing.id,
          user_id: existing.user_id,
          payment_mode: PaymentMode.ONLINE_GATEWAY,
          payment_channel: 'ONLINE',
          external_reference_no: null,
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
          total_paid: snapshotCols.total_paid,
          status: PaymentStatus.SETTLED,
          recorded_by_officer_id: null,
        },
      });

      const updatedMembership = await tx.membership.update({
        where: { id: existing.id },
        data: {
          status: MembershipStatus.ACTIVE,
          start_date: window.newStartDate,
          end_date: window.newEndDate,
          duration_months: window.renewalDurationMonths,
          base_fee: snapshotCols.base_fee,
          concession_discount: snapshotCols.concession_discount,
          taxable_subtotal: snapshotCols.taxable_subtotal,
          gst_rate: snapshotCols.gst_rate,
          gst_mode: snapshotCols.gst_mode,
          gst_amount: snapshotCols.gst_amount,
          total_paid: snapshotCols.total_paid,
          officer_remarks: cleanNotes
            ? `Renewed online by member · ${cleanNotes}`
            : 'Renewed online via Kannur City Police Sports Portal',
        },
        include: {
          facility: true,
          reviewed_by_officer: {
            select: {
              id: true,
              username: true,
              full_name: true,
            },
          },
        },
      });

      return {
        pricing,
        window,
        createdPayment,
        updatedMembership,
        ownerFullName: targetUser.full_name,
        ownerPhotoDataUrl: (targetUser as any).photo_data_url ?? null,
      };
    };

    const txResult =
      typeof (prisma as any).$transaction === 'function'
        ? await prisma.$transaction(async (tx) => runTx(tx))
        : await runTx(prisma);

    const {
      pricing,
      window,
      createdPayment,
      updatedMembership,
      ownerFullName,
      ownerPhotoDataUrl,
    } = txResult;

    const freshRenewalMeta = resolveMembershipRenewalMeta({
      status: updatedMembership.status,
      end_date: updatedMembership.end_date,
    });
    const qrToken = signMemberIdCardQrToken({
      membershipId: updatedMembership.id,
      userId: updatedMembership.user_id,
      passCode: updatedMembership.pass_code,
    });
    const qrVerificationUrl = buildMemberIdCardVerificationUrl(qrToken);

    // Strict Admin-Only Receipt Boundary: strip member_admin_receipt_no before returning to member
    const { member_admin_receipt_no: _omittedAdminReceipt, ...publicSafePayment } =
      createdPayment as Record<string, any>;

    const facilityName = updatedMembership.facility?.name ?? pricing.plan_label;
    const fee = calculateMembershipFeeFromSnapshot(
      pricing.pricing_breakdown,
      updatedMembership.duration_months,
      pricing.gst_mode
    );

    const startFormatted = updatedMembership.start_date
      ? formatDateOnly(updatedMembership.start_date)
      : window.newStartDateStr;
    const endFormatted = updatedMembership.end_date
      ? formatDateOnly(updatedMembership.end_date)
      : window.newValidUntilStr;

    const receipt = {
      receipt_no: createdPayment.receipt_no,
      reference_type: PaymentReferenceType.MEMBERSHIP,
      reference_id: updatedMembership.id,
      booking_or_pass_code: updatedMembership.pass_code,
      facility_code: pricing.facility_code,
      facility_name: facilityName,
      status: MembershipStatus.ACTIVE,
      user_category: pricing.user_category,
      gst_mode: pricing.gst_mode,
      payment_mode: PaymentMode.ONLINE_GATEWAY,
      start_date: startFormatted,
      end_date: endFormatted,
      duration_months: updatedMembership.duration_months,
      session_window: updatedMembership.session_window,
      pricing_breakdown: pricing.pricing_breakdown,
      issued_at: new Date(createdPayment.created_at ?? new Date()).toISOString(),
    };

    return {
      membership: {
        ...updatedMembership,
        id_card_saved_at: (updatedMembership as any).id_card_saved_at ?? null,
        full_name: ownerFullName ?? user.full_name,
        photo_data_url: ownerPhotoDataUrl ?? null,
        plan_name: pricing.plan_label,
        facility_name: facilityName,
        session_slot: formatMembershipSessionSlot(
          updatedMembership.session_window,
          pricing.facility_code
        ),
        valid_from: startFormatted,
        user_category: pricing.user_category,
        gst_mode: pricing.gst_mode,
        start_date_formatted: startFormatted,
        end_date_formatted: endFormatted,
        valid_until: freshRenewalMeta.valid_until,
        renewal_status: freshRenewalMeta.renewal_status,
        days_remaining: freshRenewalMeta.days_remaining,
        days_overdue: freshRenewalMeta.days_overdue,
        qr_token: qrToken,
        qr_verification_url: qrVerificationUrl,
        payment_locked: true,
        payment_unlocked: false,
        calculated_tariff: fee,
        pricing_breakdown: pricing.pricing_breakdown,
        status_timeline: buildStatusTimeline(updatedMembership),
      },
      payment: {
        ...publicSafePayment,
        user_category: pricing.user_category,
        gst_mode: pricing.gst_mode,
        pass_or_booking_code: updatedMembership.pass_code,
        facility_code: pricing.facility_code,
        facility_name: facilityName,
        pricing_breakdown: pricing.pricing_breakdown,
      },
      receipt,
      renewal: {
        membership_id: updatedMembership.id,
        pass_code: updatedMembership.pass_code,
        plan_label: pricing.plan_label,
        duration_months: window.renewalDurationMonths,
        payment_method: 'ONLINE' as const,
        payment_method_label: 'Online Portal Payment',
        payment_receipt_no: createdPayment.receipt_no,
        old_valid_until: window.oldValidUntilStr,
        new_valid_until: window.newValidUntilStr,
        renewal_status: freshRenewalMeta.renewal_status,
        days_remaining: freshRenewalMeta.days_remaining,
        pricing_breakdown: pricing.pricing_breakdown,
      },
    };
  }

  /**
   * PATCH /api/memberships/:id/period
   * Allows the applicant to update duration_months and/or session_window
   * while the membership is PENDING_APPROVAL or APPROVED_UNPAID (before payment settlement).
   */
  static async updateMembershipPeriod(
    membershipId: string,
    user: AuthenticatedUser,
    input: UpdateMembershipPeriodInput
  ) {
    const membership = await prisma.membership.findUnique({
      where: { id: membershipId },
      include: {
        facility: true,
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
    });

    if (!membership) {
      throw new AppError(
        `Membership application '${membershipId}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    if (membership.user_id !== user.id) {
      throw new AppError(
        'You are not authorized to modify another user’s membership application.',
        403,
        'FORBIDDEN_MEMBERSHIP_ACCESS'
      );
    }

    if (
      membership.status !== MembershipStatus.PENDING_APPROVAL &&
      membership.status !== MembershipStatus.APPROVED_UNPAID
    ) {
      throw new AppError(
        `Membership period cannot be changed once status is '${membership.status}'.`,
        400,
        'MEMBERSHIP_PERIOD_LOCKED'
      );
    }

    const nextDuration = input.duration_months ?? membership.duration_months;
    const userCategory = resolveEffectiveUserCategory(user);

    const { tariff, publicTariff } = await resolveMembershipTariffsForDuration(
      membership.facility_id,
      userCategory,
      nextDuration
    );

    const facilityGstMode = normalizeGstMode((membership.facility as any)?.gst_mode);
    const { fee: feeCalculation, pricingBreakdown } = buildMembershipPricingFromTariffs({
      tariff,
      publicTariff,
      userCategory,
      durationMonths: nextDuration,
      gstMode: facilityGstMode,
      isPoliceWaiver: Boolean((membership as any).is_police_waiver),
    });
    const snapshotCols = toPersistedPricingSnapshot(pricingBreakdown, facilityGstMode);

    const updatedMembership = await prisma.membership.update({
      where: { id: membership.id },
      data: {
        ...(input.duration_months !== undefined ? { duration_months: input.duration_months } : {}),
        ...(input.session_window !== undefined ? { session_window: input.session_window } : {}),
        base_fee: snapshotCols.base_fee,
        concession_discount: snapshotCols.concession_discount,
        taxable_subtotal: snapshotCols.taxable_subtotal,
        gst_rate: snapshotCols.gst_rate,
        gst_mode: snapshotCols.gst_mode,
        gst_amount: snapshotCols.gst_amount,
      },
      include: {
        facility: true,
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
    });

    return {
      membership: {
        ...updatedMembership,
        payment_locked: updatedMembership.status !== MembershipStatus.APPROVED_UNPAID,
        payment_unlocked: updatedMembership.status === MembershipStatus.APPROVED_UNPAID,
        calculated_tariff: feeCalculation,
        pricing_breakdown: pricingBreakdown,
        status_timeline: buildStatusTimeline(updatedMembership),
      },
    };
  }

  /**
   * GET /api/admin/memberships (`STAFF_ADMIN` only)
   * Filterable dossier queue with applicant profile, service proof URL, and status.
   */
  static async listAdminMemberships(filters: AdminMembershipFilterQuery) {
    const allMemberships = await prisma.membership.findMany({
      where: {
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.session_window ? { session_window: filters.session_window } : {}),
      },
      include: {
        user: {
          select: {
            id: true,
            admin_receipt_no: true,
            username: true,
            full_name: true,
            email: true,
            role: true,
            account_status: true,
            profile_photo_url: true,
            gender: true,
            date_of_birth: true,
            parent_name: true,
            present_address: true,
            city_locality: true,
            pin_code: true,
            permanent_address: true,
            designation: true,
            office_address: true,
            track_purpose: true,
            is_registered_sportsperson: true,
            sport_discipline: true,
            association_details: true,
          },
        },
        facility: true,
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    const allTariffs =
      typeof (prisma as any).tariff?.findMany === 'function'
        ? await prisma.tariff.findMany({ where: { is_active: true } })
        : [];

    const enrichedAll = allMemberships.map((m) => {
      const renewalMeta = resolveMembershipRenewalMeta({
        status: m.status,
        end_date: m.end_date,
      });
      const facTariffs = allTariffs.filter((t: any) => t.facility_id === m.facility_id);
      const pricing = computeOfficialRenewalPricing({
        facility: m.facility,
        tariffs: facTariffs,
        userRole: m.user?.role ?? UserRole.PUBLIC,
        isPoliceWaiver: Boolean((m as any).is_police_waiver),
        durationMonths: m.duration_months,
      });
      const window = computeRenewalValidityWindow({
        facilityCode: m.facility?.code,
        durationMonths: m.duration_months,
        status: m.status,
        startDate: m.start_date,
        endDate: m.end_date,
      });

      return {
        ...m,
        admin_receipt_no: (m.user as any)?.admin_receipt_no ?? null,
        valid_until: renewalMeta.valid_until,
        renewal_status: renewalMeta.renewal_status,
        days_remaining: renewalMeta.days_remaining,
        days_overdue: renewalMeta.days_overdue,
        renewal_fee_preview: {
          plan_label: pricing.plan_label,
          duration_months: pricing.duration_months,
          facility_code: pricing.facility_code,
          gst_mode: pricing.gst_mode,
          is_police_waiver: pricing.is_police_waiver,
          admission_fee: pricing.admission_fee,
          pricing_breakdown: pricing.pricing_breakdown,
          current_valid_until: window.oldValidUntilStr,
          projected_valid_until: window.newValidUntilStr,
        },
      };
    });

    // Apply role, renewal_status & text search filters cleanly (compatible with both SQL and in-memory test stores)
    const filtered = enrichedAll.filter((m) => {
      if (filters.role && m.user?.role !== filters.role) {
        return false;
      }
      if (filters.renewal_status && m.renewal_status !== filters.renewal_status) {
        return false;
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        const matchesCode = m.pass_code.toLowerCase().includes(q);
        const matchesUsername = m.user?.username.toLowerCase().includes(q) ?? false;
        const matchesName = m.user?.full_name.toLowerCase().includes(q) ?? false;
        const matchesReceipt = String(m.admin_receipt_no ?? '').toLowerCase().includes(q);
        if (!matchesCode && !matchesUsername && !matchesName && !matchesReceipt) {
          return false;
        }
      }
      return true;
    });

    const facility = await prisma.facility.findUnique({
      where: { code: FacilityCode.SYNTHETIC_TRACK },
    });

    const activeCount = facility
      ? await prisma.membership.count({
          where: {
            facility_id: facility.id,
            status: {
              in: [MembershipStatus.ACTIVE, MembershipStatus.APPROVED_UNPAID],
            },
          },
        })
      : 0;

    const memberCap = facility?.monthly_member_cap ?? SYNTHETIC_TRACK_DEFAULT_CAP;

    return {
      capacity: {
        active_and_approved_count: activeCount,
        monthly_member_cap: memberCap,
        remaining_slots: Math.max(0, memberCap - activeCount),
      },
      memberships: filtered,
    };
  }

  /**
   * GET /api/admin/memberships/:id (`STAFF_ADMIN` only)
   * Returns a single membership dossier with applicant profile and service proof URL.
   */
  static async getAdminMembershipById(membershipId: string) {
    const membership = await prisma.membership.findUnique({
      where: { id: membershipId },
      include: {
        user: {
          select: {
            id: true,
            admin_receipt_no: true,
            username: true,
            full_name: true,
            email: true,
            role: true,
            account_status: true,
            profile_photo_url: true,
            gender: true,
            date_of_birth: true,
            parent_name: true,
            present_address: true,
            city_locality: true,
            pin_code: true,
            permanent_address: true,
            designation: true,
            office_address: true,
            track_purpose: true,
            is_registered_sportsperson: true,
            sport_discipline: true,
            association_details: true,
          },
        },
        facility: true,
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
    });

    if (!membership) {
      throw new AppError(
        `Membership dossier '${membershipId}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    const userCategory =
      membership.user?.role === UserRole.GOVT_PERSONNEL
        ? UserCategory.GOVT_PERSONNEL
        : UserCategory.PUBLIC;

    let settledPayment: any = null;
    const paymentDelegate = (prisma as any).payment;
    if (paymentDelegate && typeof paymentDelegate.findFirst === 'function') {
      settledPayment = await paymentDelegate.findFirst({
        where: {
          reference_type: PaymentReferenceType.MEMBERSHIP,
          reference_id: membership.id,
          status: PaymentStatus.SETTLED,
        },
      });
    }

    const savedSnapshot =
      membership.status === MembershipStatus.ACTIVE || Boolean(settledPayment)
        ? extractSavedPricingSnapshot(settledPayment) ?? extractSavedPricingSnapshot(membership)
        : null;

    let calculatedTariff: ReturnType<typeof calculateMembershipFee>;
    let pricingBreakdown: PricingBreakdownSnapshot;
    let resolvedGstMode: GstModeValue;

    if (savedSnapshot) {
      resolvedGstMode = extractSavedGstMode(settledPayment ?? membership);
      pricingBreakdown = savedSnapshot;
      calculatedTariff = calculateMembershipFeeFromSnapshot(
        savedSnapshot,
        membership.duration_months,
        resolvedGstMode
      );
    } else {
      resolvedGstMode = normalizeGstMode(
        (membership.facility as any)?.gst_mode ?? (membership as any).gst_mode
      );
      const [tariff, publicTariff] = await Promise.all([
        prisma.tariff.findUnique({
          where: {
            uq_tariff_facility_category_type: {
              facility_id: membership.facility_id,
              user_category: userCategory,
              booking_type: BookingType.MONTHLY_PASS,
            },
          },
        }),
        userCategory === UserCategory.GOVT_PERSONNEL
          ? prisma.tariff.findUnique({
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
      const computed = buildMembershipPricingFromTariffs({
        tariff,
        publicTariff,
        userCategory,
        durationMonths: membership.duration_months,
        gstMode: resolvedGstMode,
      });
      calculatedTariff = computed.fee;
      pricingBreakdown = computed.pricingBreakdown;
    }

    const renewalMeta = resolveMembershipRenewalMeta({
      status: membership.status,
      end_date: membership.end_date,
    });
    const facTariffs =
      typeof (prisma as any).tariff?.findMany === 'function'
        ? await prisma.tariff.findMany({
            where: { facility_id: membership.facility_id, is_active: true },
          })
        : [];
    const renewalPricing = computeOfficialRenewalPricing({
      facility: membership.facility,
      tariffs: facTariffs,
      userRole: membership.user?.role ?? UserRole.PUBLIC,
      isPoliceWaiver: Boolean((membership as any).is_police_waiver),
      durationMonths: membership.duration_months,
    });
    const renewalWindow = computeRenewalValidityWindow({
      facilityCode: membership.facility?.code,
      durationMonths: membership.duration_months,
      status: membership.status,
      startDate: membership.start_date,
      endDate: membership.end_date,
    });

    return {
      membership: {
        ...membership,
        admin_receipt_no: (membership.user as any)?.admin_receipt_no ?? null,
        valid_until: renewalMeta.valid_until,
        renewal_status: renewalMeta.renewal_status,
        days_remaining: renewalMeta.days_remaining,
        days_overdue: renewalMeta.days_overdue,
        renewal_fee_preview: {
          plan_label: renewalPricing.plan_label,
          duration_months: renewalPricing.duration_months,
          facility_code: renewalPricing.facility_code,
          gst_mode: renewalPricing.gst_mode,
          is_police_waiver: renewalPricing.is_police_waiver,
          admission_fee: renewalPricing.admission_fee,
          pricing_breakdown: renewalPricing.pricing_breakdown,
          current_valid_until: renewalWindow.oldValidUntilStr,
          projected_valid_until: renewalWindow.newValidUntilStr,
        },
        gst_mode: resolvedGstMode,
        calculated_tariff: calculatedTariff,
        pricing_breakdown: pricingBreakdown,
        status_timeline: buildStatusTimeline(membership),
      },
    };
  }

  /**
   * POST /api/admin/memberships/:id/review (`STAFF_ADMIN` only)
   * Actions: APPROVE, REJECT, REQUEST_REVISION, SUSPEND.
   * Requires non-empty officer_remarks and writes an immutable entry to `audit_logs`.
   */
  static async reviewMembership(
    membershipId: string,
    officer: AuthenticatedUser,
    input: ReviewMembershipInput,
    ipAddress: string
  ) {
    const membership = await prisma.membership.findUnique({
      where: { id: membershipId },
      include: {
        facility: true,
      },
    });

    if (!membership) {
      throw new AppError(
        `Membership application '${membershipId}' not found.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    const previousStatus = membership.status;
    let nextStatus: MembershipStatus;

    switch (input.action) {
      case 'APPROVE': {
        if (membership.status !== MembershipStatus.PENDING_APPROVAL) {
          throw new AppError(
            `Cannot APPROVE membership in '${membership.status}' state. Only 'PENDING_APPROVAL' applications can be approved.`,
            400,
            'INVALID_MEMBERSHIP_TRANSITION'
          );
        }

        // Re-verify 300-member capacity before unlocking APPROVED_UNPAID
        const memberCap =
          membership.facility?.monthly_member_cap ?? SYNTHETIC_TRACK_DEFAULT_CAP;
        const activeOrApprovedCount = await prisma.membership.count({
          where: {
            facility_id: membership.facility_id,
            status: {
              in: [MembershipStatus.ACTIVE, MembershipStatus.APPROVED_UNPAID],
            },
          },
        });

        if (activeOrApprovedCount >= memberCap) {
          throw new AppError(
            `Cannot approve membership: Synthetic Track capacity of ${memberCap} active/approved members is full.`,
            409,
            'CAPACITY_FULL'
          );
        }

        nextStatus = MembershipStatus.APPROVED_UNPAID;
        break;
      }

      case 'REJECT': {
        if (
          membership.status !== MembershipStatus.PENDING_APPROVAL &&
          membership.status !== MembershipStatus.APPROVED_UNPAID
        ) {
          throw new AppError(
            `Cannot REJECT membership in '${membership.status}' state.`,
            400,
            'INVALID_MEMBERSHIP_TRANSITION'
          );
        }
        nextStatus = MembershipStatus.REJECTED;
        break;
      }

      case 'REQUEST_REVISION': {
        if (membership.status !== MembershipStatus.PENDING_APPROVAL) {
          throw new AppError(
            `Cannot REQUEST_REVISION for membership in '${membership.status}' state.`,
            400,
            'INVALID_MEMBERSHIP_TRANSITION'
          );
        }
        nextStatus = MembershipStatus.PENDING_APPROVAL;
        break;
      }

      case 'SUSPEND': {
        if (membership.status === MembershipStatus.REJECTED) {
          throw new AppError(
            `Cannot SUSPEND a rejected membership application.`,
            400,
            'INVALID_MEMBERSHIP_TRANSITION'
          );
        }
        nextStatus = MembershipStatus.SUSPENDED;
        break;
      }
    }

    const updatedMembership = await prisma.membership.update({
      where: { id: membership.id },
      data: {
        status: nextStatus,
        reviewed_by_officer_id: officer.id,
        officer_remarks: input.officer_remarks,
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
        reviewed_by_officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'MEMBERSHIP_REVIEW',
      actionDescription: `Officer '${officer.username}' executed '${input.action}' on Synthetic Track membership '${membership.pass_code}' (${previousStatus} -> ${nextStatus}). Remarks: ${input.officer_remarks}`,
      targetRefId: membership.pass_code,
      details: {
        membership_id: membership.id,
        pass_code: membership.pass_code,
        applicant_user_id: membership.user_id,
        action: input.action,
        previous_status: previousStatus,
        new_status: nextStatus,
        officer_remarks: input.officer_remarks,
      },
      ipAddress,
    });

    return {
      membership: {
        ...updatedMembership,
        payment_unlocked: updatedMembership.status === MembershipStatus.APPROVED_UNPAID,
        status_timeline: buildStatusTimeline(updatedMembership),
      },
    };
  }
}
