import {
  BookingType,
  FacilityCode,
  MembershipStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import {
  buildPricingBreakdown,
  computeGstAmounts,
  normalizeGstMode,
  round2,
  type GstModeValue,
  type PricingBreakdownSnapshot,
} from './pricingSnapshot';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from './time';

export type MembershipRenewalStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'RENEWAL_NEEDED';
export type OnSitePaymentMethod = 'UPI_ONSITE' | 'CASH';

export const EXPIRING_SOON_WINDOW_DAYS = 5;
const MS_PER_DAY = 86_400_000;

export interface ComputedRenewalStatus {
  renewal_status: MembershipRenewalStatus;
  days_remaining: number;
  days_overdue: number;
  valid_until: string;
  today_ist: string;
}

export interface ResolvedMembershipRenewalMeta {
  renewal_status: MembershipRenewalStatus | null;
  days_remaining: number | null;
  days_overdue: number;
  valid_until: string | null;
  today_ist: string;
}

/**
 * Adds whole calendar months to a UTC midnight date with end-of-month clamping
 * (e.g. Aug 31 + 6 months -> Feb 28/29 instead of rolling into March).
 */
export function addCalendarMonthsUtc(baseDate: Date, monthsToAdd: number): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();

  const totalMonths = year * 12 + month + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);

  return new Date(Date.UTC(targetYear, targetMonth, clampedDay));
}

function isUtcDateOnly(date: Date): boolean {
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

/**
 * Computes IST-aware subscription renewal status (`Asia/Kolkata`, UTC+05:30):
 * - `RENEWAL_NEEDED`: subscription has expired (`nowIst > validUntil`)
 * - `EXPIRING_SOON`: still active (`nowIst <= validUntil`) AND 0 to 5 days remaining
 * - `ACTIVE`: still active with > 5 days remaining
 */
export function computeMembershipRenewalStatus(
  validUntil: Date | string,
  nowIst: Date | string = new Date()
): ComputedRenewalStatus {
  const todayIstStr =
    typeof nowIst === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nowIst.trim())
      ? nowIst.trim()
      : getTodayIstDateStr(typeof nowIst === 'string' ? new Date(nowIst) : nowIst);

  const isDateOnlyInput =
    (typeof validUntil === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(validUntil.trim())) ||
    (validUntil instanceof Date && isUtcDateOnly(validUntil));

  if (isDateOnlyInput) {
    const validUntilStr =
      typeof validUntil === 'string' ? validUntil.trim() : formatDateOnly(validUntil);
    const diffDays = Math.round(
      (parseDateOnly(validUntilStr).getTime() - parseDateOnly(todayIstStr).getTime()) / MS_PER_DAY
    );

    if (diffDays < 0) {
      return {
        renewal_status: 'RENEWAL_NEEDED',
        days_remaining: 0,
        days_overdue: Math.abs(diffDays),
        valid_until: validUntilStr,
        today_ist: todayIstStr,
      };
    }

    if (diffDays <= EXPIRING_SOON_WINDOW_DAYS) {
      return {
        renewal_status: 'EXPIRING_SOON',
        days_remaining: diffDays,
        days_overdue: 0,
        valid_until: validUntilStr,
        today_ist: todayIstStr,
      };
    }

    return {
      renewal_status: 'ACTIVE',
      days_remaining: diffDays,
      days_overdue: 0,
      valid_until: validUntilStr,
      today_ist: todayIstStr,
    };
  }

  // Exact timestamp comparison (e.g., ISO timestamp with +05:30 offset)
  const validUntilDate = typeof validUntil === 'string' ? new Date(validUntil) : validUntil;
  const nowDate =
    typeof nowIst === 'string'
      ? /^\d{4}-\d{2}-\d{2}$/.test(nowIst.trim())
        ? new Date(`${nowIst.trim()}T12:00:00+05:30`)
        : new Date(nowIst)
      : nowIst;

  const remainingMs = validUntilDate.getTime() - nowDate.getTime();
  const validUntilStr = getTodayIstDateStr(validUntilDate);

  if (remainingMs < 0) {
    return {
      renewal_status: 'RENEWAL_NEEDED',
      days_remaining: 0,
      days_overdue: Math.max(1, Math.ceil(Math.abs(remainingMs) / MS_PER_DAY)),
      valid_until: validUntilStr,
      today_ist: todayIstStr,
    };
  }

  if (remainingMs <= EXPIRING_SOON_WINDOW_DAYS * MS_PER_DAY) {
    return {
      renewal_status: 'EXPIRING_SOON',
      days_remaining: Math.floor(remainingMs / MS_PER_DAY),
      days_overdue: 0,
      valid_until: validUntilStr,
      today_ist: todayIstStr,
    };
  }

  return {
    renewal_status: 'ACTIVE',
    days_remaining: Math.ceil(remainingMs / MS_PER_DAY),
    days_overdue: 0,
    valid_until: validUntilStr,
    today_ist: todayIstStr,
  };
}

/**
 * Resolves consistent IST renewal metadata for any persisted Membership record.
 */
export function resolveMembershipRenewalMeta(
  membership: { status: MembershipStatus; end_date: Date | string | null },
  nowIst: Date | string = new Date()
): ResolvedMembershipRenewalMeta {
  const todayIstStr =
    typeof nowIst === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nowIst.trim())
      ? nowIst.trim()
      : getTodayIstDateStr(typeof nowIst === 'string' ? new Date(nowIst) : nowIst);

  const rawEnd = membership.end_date;
  const normalizedEndDate =
    rawEnd instanceof Date ? rawEnd : typeof rawEnd === 'string' && rawEnd ? new Date(rawEnd) : null;

  if (membership.status === MembershipStatus.EXPIRED) {
    if (normalizedEndDate) {
      const computed = computeMembershipRenewalStatus(normalizedEndDate, nowIst);
      return {
        renewal_status: 'RENEWAL_NEEDED',
        days_remaining: 0,
        days_overdue: Math.max(1, computed.days_overdue),
        valid_until: computed.valid_until,
        today_ist: computed.today_ist,
      };
    }
    return {
      renewal_status: 'RENEWAL_NEEDED',
      days_remaining: 0,
      days_overdue: 1,
      valid_until: null,
      today_ist: todayIstStr,
    };
  }

  if (membership.status === MembershipStatus.ACTIVE && normalizedEndDate) {
    return computeMembershipRenewalStatus(normalizedEndDate, nowIst);
  }

  return {
    renewal_status: null,
    days_remaining: null,
    days_overdue: 0,
    valid_until: normalizedEndDate ? formatDateOnly(normalizedEndDate) : null,
    today_ist: todayIstStr,
  };
}

export function getOfficialRenewalPlanSpec(
  facilityCode?: string | null,
  durationMonths?: number | null,
  options: { respectExplicitDuration?: boolean } = {}
) {
  if (facilityCode === FacilityCode.SYNTHETIC_TRACK) {
    if (options.respectExplicitDuration && durationMonths === 1) {
      return {
        renewalDurationMonths: 1,
        planLabel: '1-Month Synthetic Track Pass',
        shortPlanLabel: 'Synthetic Track (1 Mo)',
      };
    }
    return {
      renewalDurationMonths: 6,
      planLabel: '6-Month Synthetic Track Pass',
      shortPlanLabel: 'Synthetic Track (6 Mo)',
    };
  }
  if (facilityCode === FacilityCode.BADMINTON_COURT) {
    return {
      renewalDurationMonths: 1,
      planLabel: 'Monthly Indoor Badminton Batch',
      shortPlanLabel: 'Indoor Badminton Batch (1 Mo)',
    };
  }
  const months = Math.max(1, Number(durationMonths || 1));
  return {
    renewalDurationMonths: months,
    planLabel: `${months}-Month Sports Pass`,
    shortPlanLabel: `Sports Pass (${months} Mo)`,
  };
}

/**
 * Calculates the next renewal start/end dates strictly in IST:
 * - If already expired (`RENEWAL_NEEDED`): extend forward from today IST.
 * - If renewing early (`EXPIRING_SOON` / `ACTIVE`): extend from existing `valid_until` so remaining days are preserved.
 */
export function computeRenewalValidityWindow(params: {
  facilityCode?: string | null;
  durationMonths?: number | null;
  explicitDurationMonths?: number | null;
  status: MembershipStatus;
  startDate?: Date | null;
  endDate?: Date | null;
  nowIst?: Date;
}) {
  const now = params.nowIst ?? new Date();
  const todayIstStr = getTodayIstDateStr(now);
  const todayIstDate = parseDateOnly(todayIstStr);
  const spec = getOfficialRenewalPlanSpec(
    params.facilityCode,
    params.explicitDurationMonths ?? params.durationMonths,
    { respectExplicitDuration: params.explicitDurationMonths != null }
  );

  const renewalMeta = resolveMembershipRenewalMeta(
    { status: params.status, end_date: params.endDate ?? null },
    now
  );

  const isExpiredRenewal =
    params.status === MembershipStatus.EXPIRED ||
    !params.endDate ||
    renewalMeta.renewal_status === 'RENEWAL_NEEDED';

  const anchorDate = isExpiredRenewal ? todayIstDate : params.endDate!;
  const newStartDate = isExpiredRenewal ? todayIstDate : (params.startDate ?? todayIstDate);
  const newEndDate = addCalendarMonthsUtc(anchorDate, spec.renewalDurationMonths);

  return {
    ...spec,
    todayIstStr,
    isExpiredRenewal,
    oldValidUntilStr: params.endDate ? formatDateOnly(params.endDate) : null,
    newStartDate,
    newEndDate,
    newStartDateStr: formatDateOnly(newStartDate),
    newValidUntilStr: formatDateOnly(newEndDate),
  };
}

export interface OfficialRenewalPricingResult {
  facility_code: string;
  plan_label: string;
  duration_months: number;
  user_category: UserCategory;
  gst_mode: GstModeValue;
  is_police_waiver: boolean;
  admission_fee: string;
  pricing_breakdown: PricingBreakdownSnapshot;
}

/**
 * Calculates official Kannur City Police District Order renewal fee + GST:
 * - Synthetic Track (DO No. 704/2025/KC): ₹2,000 + 18% GST Public / ₹1,500 + 18% GST Other Govt / ₹0 Police Waiver
 * - Indoor Badminton Monthly Batch (DO No. 734/2026/KC): ₹1,000 Public / ₹600 Govt (incl. 18% GST) — strictly NO duplicate admission fee
 */
export function computeOfficialRenewalPricing(params: {
  facility: { code: string; gst_mode?: unknown } | null | undefined;
  tariffs: Array<{
    facility_id?: string;
    user_category: UserCategory;
    booking_type: string;
    base_price: unknown;
    gst_percent?: unknown;
    is_active?: boolean;
  }>;
  userRole: UserRole;
  isPoliceWaiver?: boolean;
  durationMonths?: number | null;
  explicitDurationMonths?: number | null;
}): OfficialRenewalPricingResult {
  const facilityCode = params.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;
  const spec = getOfficialRenewalPlanSpec(
    facilityCode,
    params.explicitDurationMonths ?? params.durationMonths,
    { respectExplicitDuration: params.explicitDurationMonths != null }
  );
  const userCategory =
    params.userRole === UserRole.GOVT_PERSONNEL
      ? UserCategory.GOVT_PERSONNEL
      : UserCategory.PUBLIC;
  const activeTariffs = (params.tariffs ?? []).filter((t) => t.is_active !== false);

  const findTariff = (cat: UserCategory, type: string) =>
    activeTariffs.find((t) => t.user_category === cat && String(t.booking_type) === type) ?? null;

  if (facilityCode === FacilityCode.SYNTHETIC_TRACK) {
    const gstMode = normalizeGstMode(params.facility?.gst_mode ?? 'EXCLUSIVE');
    const preferMonthly = spec.renewalDurationMonths === 1;
    const userTariff = preferMonthly
      ? (findTariff(userCategory, BookingType.MONTHLY_PASS) ??
          findTariff(userCategory, 'SIX_MONTH_PASS'))
      : (findTariff(userCategory, 'SIX_MONTH_PASS') ??
          findTariff(userCategory, BookingType.MONTHLY_PASS));
    const pubTariff = preferMonthly
      ? (findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS) ??
          findTariff(UserCategory.PUBLIC, 'SIX_MONTH_PASS'))
      : (findTariff(UserCategory.PUBLIC, 'SIX_MONTH_PASS') ??
          findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS));

    const gstPercent = Number(userTariff?.gst_percent ?? pubTariff?.gst_percent ?? 18);
    const isSixMonth =
      !preferMonthly && (!userTariff || String(userTariff.booking_type) === 'SIX_MONTH_PASS');
    const isPubSixMonth =
      !preferMonthly && (!pubTariff || String(pubTariff.booking_type) === 'SIX_MONTH_PASS');

    const stdPublicNet = pubTariff
      ? preferMonthly
        ? String(pubTariff.booking_type) === 'SIX_MONTH_PASS'
          ? round2(Number(pubTariff.base_price) / 6)
          : round2(Number(pubTariff.base_price))
        : isPubSixMonth
          ? round2(Number(pubTariff.base_price))
          : round2(Number(pubTariff.base_price) * spec.renewalDurationMonths)
      : preferMonthly
        ? 333.33
        : 2000;

    if (params.isPoliceWaiver) {
      return {
        facility_code: facilityCode,
        plan_label: spec.planLabel,
        duration_months: spec.renewalDurationMonths,
        user_category: userCategory,
        gst_mode: gstMode,
        is_police_waiver: true,
        admission_fee: '0.00',
        pricing_breakdown: {
          base_fee: stdPublicNet.toFixed(2),
          concession_discount: stdPublicNet.toFixed(2),
          concession_percent: stdPublicNet > 0 ? 100 : 0,
          taxable_subtotal: '0.00',
          gst_rate: round2(gstPercent),
          gst_amount: '0.00',
          final_total_paid: '0.00',
        },
      };
    }

    const userNet = userTariff
      ? preferMonthly
        ? String(userTariff.booking_type) === 'SIX_MONTH_PASS'
          ? round2(Number(userTariff.base_price) / 6)
          : round2(Number(userTariff.base_price))
        : isSixMonth
          ? round2(Number(userTariff.base_price))
          : round2(Number(userTariff.base_price) * spec.renewalDurationMonths)
      : preferMonthly
        ? userCategory === UserCategory.GOVT_PERSONNEL
          ? 250
          : 333.33
        : userCategory === UserCategory.GOVT_PERSONNEL
          ? 1500
          : 2000;

    const { taxableSubtotal, gstAmount, totalPaid } = computeGstAmounts(
      userNet,
      gstPercent,
      gstMode
    );

    return {
      facility_code: facilityCode,
      plan_label: spec.planLabel,
      duration_months: spec.renewalDurationMonths,
      user_category: userCategory,
      gst_mode: gstMode,
      is_police_waiver: false,
      admission_fee: '0.00',
      pricing_breakdown: buildPricingBreakdown({
        taxableSubtotal,
        standardPublicBase: stdPublicNet,
        gstRate: gstPercent,
        gstMode,
        gstAmount,
        finalTotal: totalPaid,
        userCategory,
      }),
    };
  }

  if (facilityCode === FacilityCode.BADMINTON_COURT) {
    // DO No. 734/2026/KC: Monthly Batch ₹1,000 Public / ₹600 Govt (INCLUSIVE of 18% GST)
    // Strictly ZERO one-time admission fee on renewal!
    const gstMode = normalizeGstMode(params.facility?.gst_mode ?? 'INCLUSIVE');
    const userTariff = findTariff(userCategory, BookingType.MONTHLY_PASS);
    const pubTariff = findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS);

    const gstPercent = Number(userTariff?.gst_percent ?? pubTariff?.gst_percent ?? 18);
    const stdPublicTotal = pubTariff ? round2(Number(pubTariff.base_price)) : 1000;
    const userTotal = userTariff
      ? round2(Number(userTariff.base_price))
      : userCategory === UserCategory.GOVT_PERSONNEL
        ? 600
        : 1000;

    const { taxableSubtotal, gstAmount, totalPaid } = computeGstAmounts(
      userTotal,
      gstPercent,
      gstMode
    );

    return {
      facility_code: facilityCode,
      plan_label: spec.planLabel,
      duration_months: spec.renewalDurationMonths,
      user_category: userCategory,
      gst_mode: gstMode,
      is_police_waiver: false,
      admission_fee: '0.00',
      pricing_breakdown: buildPricingBreakdown({
        taxableSubtotal,
        standardPublicBase: stdPublicTotal,
        gstRate: gstPercent,
        gstMode,
        gstAmount,
        finalTotal: totalPaid,
        userCategory,
      }),
    };
  }

  // Fallback for any other facility
  const gstMode = normalizeGstMode(params.facility?.gst_mode ?? 'EXCLUSIVE');
  const userTariff =
    findTariff(userCategory, BookingType.MONTHLY_PASS) ??
    findTariff(userCategory, BookingType.FULL_COURT);
  const pubTariff =
    findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS) ??
    findTariff(UserCategory.PUBLIC, BookingType.FULL_COURT);
  const gstPercent = Number(userTariff?.gst_percent ?? 18);
  const userNet = round2(Number(userTariff?.base_price ?? 500) * spec.renewalDurationMonths);
  const stdPublicNet = pubTariff
    ? round2(Number(pubTariff.base_price) * spec.renewalDurationMonths)
    : userNet;
  const { taxableSubtotal, gstAmount, totalPaid } = computeGstAmounts(
    userNet,
    gstPercent,
    gstMode
  );

  return {
    facility_code: facilityCode,
    plan_label: spec.planLabel,
    duration_months: spec.renewalDurationMonths,
    user_category: userCategory,
    gst_mode: gstMode,
    is_police_waiver: false,
    admission_fee: '0.00',
    pricing_breakdown: buildPricingBreakdown({
      taxableSubtotal,
      standardPublicBase: stdPublicNet,
      gstRate: gstPercent,
      gstMode,
      gstAmount,
      finalTotal: totalPaid,
      userCategory,
    }),
  };
}

/**
 * Selects the primary membership for renewal status tracking on a member profile or directory row:
 * prioritizes RENEWAL_NEEDED -> EXPIRING_SOON (soonest) -> ACTIVE (latest) -> any other pass.
 */
export function selectPrimaryMembershipForRenewal<
  T extends {
    status: MembershipStatus;
    end_date: Date | string | null;
    created_at?: Date | string;
  },
>(userMemberships: T[], nowIst: Date = new Date()): (T & { _renewal: ResolvedMembershipRenewalMeta }) | null {
  if (!userMemberships || userMemberships.length === 0) return null;

  const annotated = userMemberships.map((m) => ({
    ...m,
    _renewal: resolveMembershipRenewalMeta(m, nowIst),
  }));

  const priorityRank = (status: MembershipRenewalStatus | null): number => {
    if (status === 'RENEWAL_NEEDED') return 0;
    if (status === 'EXPIRING_SOON') return 1;
    if (status === 'ACTIVE') return 2;
    return 3;
  };

  annotated.sort((a, b) => {
    const rankCmp = priorityRank(a._renewal.renewal_status) - priorityRank(b._renewal.renewal_status);
    if (rankCmp !== 0) return rankCmp;
    if (a._renewal.renewal_status === 'EXPIRING_SOON' && b._renewal.renewal_status === 'EXPIRING_SOON') {
      return (a._renewal.days_remaining ?? 0) - (b._renewal.days_remaining ?? 0);
    }
    const aEnd = a.end_date ? new Date(a.end_date).getTime() : 0;
    const bEnd = b.end_date ? new Date(b.end_date).getTime() : 0;
    if (aEnd !== bEnd) return bEnd - aEnd;
    const aCreated = a.created_at ? new Date(a.created_at).getTime() : 0;
    const bCreated = b.created_at ? new Date(b.created_at).getTime() : 0;
    return bCreated - aCreated;
  });

  return annotated[0] ?? null;
}

export function formatOnSitePaymentMethodLabel(method: OnSitePaymentMethod | string | null | undefined): string {
  if (method === 'UPI_ONSITE') return 'Department UPI (On-Site QR)';
  if (method === 'CASH') return 'Cash (Counter)';
  return 'Office Receipt';
}
