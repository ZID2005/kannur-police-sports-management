import crypto from 'crypto';
import {
  AccountStatus,
  BookingType,
  CourtPartition,
  FacilityCode,
  GovtVerificationStatus,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  Prisma,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { isBookingRefundsEnabled } from '../../config/env';
import type {
  FacilityBookingMode,
  FacilityOperationalStatus,
  FacilitySlotRecord,
  ManagedSlotStatus,
} from '../../config/inMemoryDb';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import { generateTemporaryPassword, hashPassword } from '../../utils/password';
import { generateUnifiedGstReceiptId } from '../../utils/sequenceIds';
import {
  computeOfficialRenewalPricing,
  computeRenewalValidityWindow,
  formatOnSitePaymentMethodLabel,
  getOfficialRenewalPlanSpec,
  resolveMembershipRenewalMeta,
  selectPrimaryMembershipForRenewal,
} from '../../utils/membershipRenewal';
import {
  formatMembershipSessionSlot,
  isCompactIdCardQrSignatureValid,
  verifyMemberIdCardQrToken,
} from '../../utils/idCardQr';
import {
  buildPricingBreakdown,
  computeGstAmounts,
  extractFacilityBaseTariffRates,
  extractSavedGstMode,
  extractSavedPricingSnapshot,
  normalizeBookingLockMode,
  normalizeGstMode,
  parseNullableRate,
  resolveEffectiveSlotPricing,
  round2,
  toPersistedPricingSnapshot,
  type GstModeValue,
  type ResolvedSlotPricing,
} from '../../utils/pricingSnapshot';
import {
  calculateAgeYearsIst,
  DAY_OF_WEEK_LABELS,
  doTimeRangesOverlap,
  endTimeToMinutes,
  formatDateOnly,
  formatDateToTime,
  formatEndDateToTime,
  getCurrentIstDateAndMinutes,
  getIstDayOfWeek,
  getTodayIstDateStr,
  isIstWeekend,
  minutesToTime,
  normalizeEndTimeString,
  parseDateOnly,
  parseTimeToDate,
  timeToMinutes,
} from '../../utils/time';
import { getConflictingPartitions } from '../facilities/facilities.service';
import { isBookingHoldActive, releaseExpiredBookingHolds } from '../bookings/bookingHolds';
import { MembershipsService } from '../memberships/memberships.service';
import { normalizePaymentRefundStatus, RazorpayService } from '../payments/razorpay.service';
import {
  AdminApprovalsQuery,
  AdminAuditLogsQuery,
  AdminBookingsQuery,
  AdminFacilitiesQuery,
  AdminMembersQuery,
  AdminPaymentsQuery,
  AdminVerifyPassQuery,
  ApproveOfficerInput,
  BulkUpdateSlotPricingInput,
  CreateAuthorityBlockInput,
  CreateFacilityInput,
  CreateFacilitySlotInput,
  CreateWeeklyBlockInput,
  DeclineOfficerInput,
  FinancialReportQuery,
  RenewMembershipOnSiteInput,
  RevokeOfficerInput,
  ToggleSlotBlockInput,
  UpdateFacilityInput,
  UpdateFacilitySlotInput,
  UpdateFacilityStatusInput,
  UpdateFacilityTariffsInput,
  UpdateUserStatusInput,
  UpdateWeeklyBlockInput,
} from './admin.schema';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getFacilityDefaultsByCode(code: string) {
  switch (code) {
    case FacilityCode.SYNTHETIC_TRACK:
      return {
        category: 'Athletic Track',
        court_count: 8,
        court_unit_label: 'Lanes',
        max_capacity_per_slot: 40,
        booking_mode: 'MONTHLY_MEMBERSHIP_ONLY' as FacilityBookingMode,
        description:
          '400m 8-lane synthetic athletic track at Kannur City Police Parade Ground (DO No. 704/2025/KC). 6-month shared pass access across morning (05:30–09:00) and evening (18:00–21:00) windows.',
      };
    case FacilityCode.FOOTBALL_GROUND:
      return {
        category: 'Outdoor Grass Pitch',
        court_count: 1,
        court_unit_label: 'Full Pitch',
        max_capacity_per_slot: 1,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        description:
          'Kannur Police Parade & Natural Turf Football Ground (DO No. 704/2025/KC). Hourly football ground hire (06:00–22:00), shared synthetic walking/running track, and full-day athletic meet hire (09:00–18:00).',
      };
    case FacilityCode.POLICE_TURF:
      return {
        category: 'Floodlit Artificial Turf',
        court_count: 2,
        court_unit_label: 'Half Courts',
        max_capacity_per_slot: 2,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        description:
          'Kannur City Police Floodlit Artificial Turf (06:00–24:00) with weekday/weekend rates supporting full-turf or dual independent half-court sessions.',
      };
    case FacilityCode.BADMINTON_COURT:
      return {
        category: 'Indoor Court Complex',
        court_count: 2,
        court_unit_label: 'Courts',
        max_capacity_per_slot: 10,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        description:
          'Indoor Badminton Court (DO No. 734/2026/KC): Court 1 reserved exclusively & free for Police Personnel/Staff; Court 2 allotted for Public/Govt 90-minute monthly batches (10 cap, min 8 to activate) and off-slot Tournament Hire.',
      };
    default:
      return {
        category: 'Sports Facility',
        court_count: 1,
        court_unit_label: 'Courts',
        max_capacity_per_slot: 1,
        booking_mode: 'HOURLY_SLOTS' as FacilityBookingMode,
        description: 'Kannur City Police managed sports facility.',
      };
  }
}

function getFacilityOperationalStatus(fac: any): FacilityOperationalStatus {
  const status = fac?.operational_status;
  if (status === 'MAINTENANCE' || status === 'CLOSED') return status;
  return 'ACTIVE';
}

function inferBlockType(block: any): 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT' {
  if (block?.block_type === 'BLOCKED_MAINTENANCE' || block?.block_type === 'RESERVED_DEPARTMENT') {
    return block.block_type;
  }
  const reason = String(block?.internal_reason ?? '').toLowerCase();
  if (
    reason.includes('maint') ||
    reason.includes('resurfac') ||
    reason.includes('repair') ||
    reason.includes('clean') ||
    reason.includes('brush') ||
    reason.includes('polish') ||
    reason.includes('inspection')
  ) {
    return 'BLOCKED_MAINTENANCE';
  }
  return 'RESERVED_DEPARTMENT';
}

function generateFacilityCodeFromName(name: string): string {
  const cleaned = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return cleaned.length >= 3 ? cleaned : `FACILITY_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function getManagedSlotDelegate() {
  return (prisma as any).facilitySlot ?? null;
}

function getWeeklyBlockDelegate() {
  return (prisma as any).facilityWeeklyBlock ?? null;
}

function formatWeeklyBlock(wb: any) {
  const dow = Number(wb.day_of_week);
  return {
    id: wb.id,
    facility_id: wb.facility_id,
    day_of_week: dow,
    day_label: DAY_OF_WEEK_LABELS[dow] ?? `Day ${dow}`,
    start_time: formatDateToTime(wb.start_time),
    end_time: formatEndDateToTime(wb.end_time, wb.start_time),
    public_label: wb.public_label,
    is_active: Boolean(wb.is_active),
    created_at: wb.created_at,
    updated_at: wb.updated_at,
  };
}

async function getSlotsForFacilityOnDate(facility: any, dateStr: string): Promise<FacilitySlotRecord[]> {
  const slotDelegate = getManagedSlotDelegate();
  if (slotDelegate && typeof slotDelegate.findMany === 'function') {
    const allFacilitySlots: FacilitySlotRecord[] = await slotDelegate.findMany({
      where: { facility_id: facility.id },
      orderBy: { start_time: 'asc' },
    });

    const applicable = allFacilitySlots.filter(
      (s) => s.slot_date === null || s.slot_date === dateStr
    );

    applicable.sort((a, b) => {
      const cmp =
        timeToMinutes(formatDateToTime(a.start_time)) -
        timeToMinutes(formatDateToTime(b.start_time));
      if (cmp !== 0) return cmp;
      return (a.slot_date ? 1 : 0) - (b.slot_date ? 1 : 0);
    });

    return applicable;
  }

  // Fallback when running without managed facility_slots table (e.g., mocked Prisma tests)
  const defaults = getFacilityDefaultsByCode(facility.code);
  const startMins = timeToMinutes(formatDateToTime(facility.operating_start));
  const endMins = endTimeToMinutes(
    formatEndDateToTime(facility.operating_end, facility.operating_start),
    startMins
  );
  const step = facility.slot_duration_mins || 60;
  const maxCap = facility.max_capacity_per_slot ?? defaults.max_capacity_per_slot;
  const generated: FacilitySlotRecord[] = [];
  const now = new Date();

  for (let current = startMins; current + step <= endMins; current += step) {
    const startStr = minutesToTime(current);
    const endStr = minutesToTime(current + step);
    generated.push({
      id: `${facility.id}-${startStr}`,
      facility_id: facility.id,
      slot_date: null,
      start_time: parseTimeToDate(startStr),
      end_time: parseTimeToDate(endStr),
      max_capacity: maxCap,
      status: 'OPEN',
      block_reason: null,
      court_partition: CourtPartition.FULL,
      pricing_tier_label: null,
      public_rate_override: null,
      govt_rate_override: null,
      half_court_public_override: null,
      half_court_govt_override: null,
      weekend_public_rate_override: null,
      weekend_govt_rate_override: null,
      weekend_half_court_public_override: null,
      weekend_half_court_govt_override: null,
      restricted_to_role: null,
      min_batch_members: null,
      created_at: now,
      updated_at: now,
    });
  }

  return generated;
}

async function findFacilityByIdOrCode(idOrCode: string): Promise<any | null> {
  const db = prisma as any;
  if (UUID_REGEX.test(idOrCode)) {
    const byId = await db.facility.findUnique({
      where: { id: idOrCode },
      include: { tariffs: true },
    });
    if (byId) return byId;
  }
  const byCode = await db.facility.findUnique({
    where: { code: idOrCode },
    include: { tariffs: true },
  });
  if (byCode) return byCode;

  const all: any[] = await db.facility.findMany({ include: { tariffs: true } });
  return all.find((f) => f.id === idOrCode || f.code === idOrCode) ?? null;
}

const BOOKING_TYPE_ORDER: Record<string, number> = {
  SIX_MONTH_PASS: 0,
  MONTHLY_PASS: 1,
  FULL_COURT: 2,
  HALF_COURT: 3,
  ATHLETIC_MEET: 4,
  ADMISSION_FEE: 5,
  TOURNAMENT_HIRE: 6,
};

const USER_CATEGORY_ORDER: Record<string, number> = {
  PUBLIC: 0,
  GOVT_PERSONNEL: 1,
};

function formatStructuredTariffRows(
  tariffsList: any[],
  gstMode: GstModeValue = 'EXCLUSIVE'
) {
  const mode = normalizeGstMode(gstMode);
  return [...(tariffsList ?? [])]
    .sort((a, b) => {
      const typeCmp =
        (BOOKING_TYPE_ORDER[String(a.booking_type)] ?? 9) -
        (BOOKING_TYPE_ORDER[String(b.booking_type)] ?? 9);
      if (typeCmp !== 0) return typeCmp;
      return (
        (USER_CATEGORY_ORDER[String(a.user_category)] ?? 9) -
        (USER_CATEGORY_ORDER[String(b.user_category)] ?? 9)
      );
    })
    .map((t) => {
      const basePrice = round2(Number(t.base_price ?? 0));
      const gstPercent = round2(
        Number(t.gst_percent !== undefined && t.gst_percent !== null ? t.gst_percent : 18)
      );
      const { taxableSubtotal, gstAmount, totalPaid: totalPrice } = computeGstAmounts(
        basePrice,
        gstPercent,
        mode
      );
      return {
        id: t.id,
        facility_id: t.facility_id,
        user_category: t.user_category as UserCategory,
        booking_type: t.booking_type as BookingType,
        base_price: basePrice,
        base_price_formatted: basePrice.toFixed(2),
        taxable_subtotal: taxableSubtotal,
        gst_percent: gstPercent,
        gst_percent_formatted: gstPercent.toFixed(2),
        gst_mode: mode,
        gst_amount: gstAmount,
        total_price: totalPrice,
        is_active: t.is_active !== false,
      };
    });
}

function formatFacilityPricing(facility: any, tariffsList: any[]) {
  const defaults = getFacilityDefaultsByCode(facility.code);
  const bookingMode: FacilityBookingMode = facility.booking_mode ?? defaults.booking_mode;
  const primaryType =
    bookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
      ? BookingType.MONTHLY_PASS
      : BookingType.FULL_COURT;

  const activeTariffs = (tariffsList ?? []).filter((t) => t.is_active !== false);
  const findTariff = (cat: UserCategory, type: BookingType): any | null =>
    activeTariffs.find((t) => t.user_category === cat && t.booking_type === type) ?? null;

  const findRate = (cat: UserCategory, type: BookingType): number | null => {
    const found = findTariff(cat, type);
    return found ? round2(Number(found.base_price)) : null;
  };

  const publicPrimaryTariff =
    (bookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
      ? findTariff(UserCategory.PUBLIC, 'SIX_MONTH_PASS' as BookingType)
      : null) ??
    findTariff(UserCategory.PUBLIC, primaryType) ??
    findTariff(UserCategory.PUBLIC, BookingType.FULL_COURT) ??
    findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS);
  const govtPrimaryTariff =
    (bookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
      ? findTariff(UserCategory.GOVT_PERSONNEL, 'SIX_MONTH_PASS' as BookingType)
      : null) ??
    findTariff(UserCategory.GOVT_PERSONNEL, primaryType) ??
    findTariff(UserCategory.GOVT_PERSONNEL, BookingType.FULL_COURT) ??
    findTariff(UserCategory.GOVT_PERSONNEL, BookingType.MONTHLY_PASS);

  const publicPrimary = publicPrimaryTariff ? round2(Number(publicPrimaryTariff.base_price)) : 0;
  const govtPrimary = govtPrimaryTariff ? round2(Number(govtPrimaryTariff.base_price)) : 0;

  const halfPublic = facility.is_partitionable
    ? findRate(UserCategory.PUBLIC, BookingType.HALF_COURT)
    : null;
  const halfGovt = facility.is_partitionable
    ? findRate(UserCategory.GOVT_PERSONNEL, BookingType.HALF_COURT)
    : null;

  const primarySample = publicPrimaryTariff ?? govtPrimaryTariff ?? activeTariffs[0];
  const gstPercent =
    primarySample && primarySample.gst_percent !== undefined && primarySample.gst_percent !== null
      ? round2(Number(primarySample.gst_percent))
      : 18;

  const halfSample = facility.is_partitionable
    ? findTariff(UserCategory.PUBLIC, BookingType.HALF_COURT) ??
    findTariff(UserCategory.GOVT_PERSONNEL, BookingType.HALF_COURT)
    : null;
  const halfCourtGstPercent =
    halfSample && halfSample.gst_percent !== undefined && halfSample.gst_percent !== null
      ? round2(Number(halfSample.gst_percent))
      : null;

  return {
    unit:
      bookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
        ? findTariff(UserCategory.PUBLIC, 'SIX_MONTH_PASS' as BookingType)
          ? ('per_6_months' as const)
          : ('per_month' as const)
        : facility.slot_duration_mins === 90
          ? ('per_slot' as const)
          : ('per_hour' as const),
    gst_percent: gstPercent,
    gst_mode: normalizeGstMode(facility.gst_mode),
    public_rate: publicPrimary,
    govt_rate: govtPrimary,
    half_court_public_rate: halfPublic,
    half_court_govt_rate: halfGovt,
    half_court_gst_percent: halfCourtGstPercent,
    monthly_public_rate: findRate(UserCategory.PUBLIC, BookingType.MONTHLY_PASS),
    monthly_govt_rate: findRate(UserCategory.GOVT_PERSONNEL, BookingType.MONTHLY_PASS),
    six_month_public_rate: findRate(UserCategory.PUBLIC, 'SIX_MONTH_PASS' as BookingType),
    six_month_govt_rate: findRate(UserCategory.GOVT_PERSONNEL, 'SIX_MONTH_PASS' as BookingType),
    athletic_meet_public_rate: findRate(UserCategory.PUBLIC, 'ATHLETIC_MEET' as BookingType),
    athletic_meet_govt_rate: findRate(UserCategory.GOVT_PERSONNEL, 'ATHLETIC_MEET' as BookingType),
    admission_fee_public_rate: findRate(UserCategory.PUBLIC, 'ADMISSION_FEE' as BookingType),
    admission_fee_govt_rate: findRate(UserCategory.GOVT_PERSONNEL, 'ADMISSION_FEE' as BookingType),
    tournament_public_rate: findRate(UserCategory.PUBLIC, 'TOURNAMENT_HIRE' as BookingType),
    tournament_govt_rate: findRate(UserCategory.GOVT_PERSONNEL, 'TOURNAMENT_HIRE' as BookingType),
  };
}

interface TariffRowDiff {
  tariff_id: string;
  booking_type: BookingType;
  user_category: UserCategory;
  old_base_price: number | null;
  new_base_price: number;
  old_gst_percent: number | null;
  new_gst_percent: number;
  old_is_active: boolean | null;
  new_is_active: boolean;
}

interface TariffTierDiff {
  booking_type: BookingType;
  old_public_rate: number | null;
  new_public_rate: number | null;
  old_govt_rate: number | null;
  new_govt_rate: number | null;
  old_gst_percent: number | null;
  new_gst_percent: number | null;
}

function buildTariffDiffs(
  beforeRows: ReturnType<typeof formatStructuredTariffRows>,
  afterRows: ReturnType<typeof formatStructuredTariffRows>,
  touchedKeys: Set<string>
): { changes: TariffRowDiff[]; tierDiffs: TariffTierDiff[]; summaryText: string } {
  const beforeMap = new Map<string, (typeof beforeRows)[number]>();
  for (const r of beforeRows) {
    beforeMap.set(`${r.user_category}|${r.booking_type}`, r);
  }
  const afterMap = new Map<string, (typeof afterRows)[number]>();
  for (const r of afterRows) {
    afterMap.set(`${r.user_category}|${r.booking_type}`, r);
  }

  const changes: TariffRowDiff[] = [];
  const changedBookingTypes = new Set<BookingType>();

  for (const key of touchedKeys) {
    const prev = beforeMap.get(key) ?? null;
    const next = afterMap.get(key);
    if (!next) continue;

    const baseChanged = prev === null || prev.base_price !== next.base_price;
    const gstChanged = prev === null || prev.gst_percent !== next.gst_percent;
    const activeChanged = prev === null || prev.is_active !== next.is_active;

    if (baseChanged || gstChanged || activeChanged) {
      changes.push({
        tariff_id: next.id,
        booking_type: next.booking_type,
        user_category: next.user_category,
        old_base_price: prev ? prev.base_price : null,
        new_base_price: next.base_price,
        old_gst_percent: prev ? prev.gst_percent : null,
        new_gst_percent: next.gst_percent,
        old_is_active: prev ? prev.is_active : null,
        new_is_active: next.is_active,
      });
      changedBookingTypes.add(next.booking_type);
    }
  }

  const orderedTypes = Array.from(changedBookingTypes).sort(
    (a, b) => (BOOKING_TYPE_ORDER[a] ?? 9) - (BOOKING_TYPE_ORDER[b] ?? 9)
  );

  const tierDiffs: TariffTierDiff[] = orderedTypes.map((bookingType) => {
    const prevPub = beforeMap.get(`${UserCategory.PUBLIC}|${bookingType}`) ?? null;
    const nextPub = afterMap.get(`${UserCategory.PUBLIC}|${bookingType}`) ?? null;
    const prevGov = beforeMap.get(`${UserCategory.GOVT_PERSONNEL}|${bookingType}`) ?? null;
    const nextGov = afterMap.get(`${UserCategory.GOVT_PERSONNEL}|${bookingType}`) ?? null;

    return {
      booking_type: bookingType,
      old_public_rate: prevPub ? prevPub.base_price : null,
      new_public_rate: nextPub ? nextPub.base_price : null,
      old_govt_rate: prevGov ? prevGov.base_price : null,
      new_govt_rate: nextGov ? nextGov.base_price : null,
      old_gst_percent: prevPub?.gst_percent ?? prevGov?.gst_percent ?? null,
      new_gst_percent: nextPub?.gst_percent ?? nextGov?.gst_percent ?? null,
    };
  });

  const summaryParts = tierDiffs.map((td) => {
    const segs: string[] = [];
    if (td.old_public_rate !== td.new_public_rate && td.new_public_rate !== null) {
      segs.push(
        `Public ₹${td.old_public_rate ?? 0} → ₹${td.new_public_rate}`
      );
    }
    if (td.old_govt_rate !== td.new_govt_rate && td.new_govt_rate !== null) {
      segs.push(
        `Govt ₹${td.old_govt_rate ?? 0} → ₹${td.new_govt_rate}`
      );
    }
    if (td.old_gst_percent !== td.new_gst_percent && td.new_gst_percent !== null) {
      segs.push(
        `GST ${td.old_gst_percent ?? 18}% → ${td.new_gst_percent}%`
      );
    }
    const label =
      td.booking_type === ('SIX_MONTH_PASS' as BookingType)
        ? '6-Month Track Pass'
        : td.booking_type === BookingType.MONTHLY_PASS
          ? 'Monthly Pass'
          : td.booking_type === BookingType.HALF_COURT
            ? 'Half Court'
            : td.booking_type === ('ATHLETIC_MEET' as BookingType)
              ? 'Athletic Meet (Full Day)'
              : td.booking_type === ('ADMISSION_FEE' as BookingType)
                ? 'One-Time Admission Fee'
                : td.booking_type === ('TOURNAMENT_HIRE' as BookingType)
                  ? 'Tournament Hire'
                  : 'Full Court';
    return `${label}: ${segs.join(', ') || 'Updated'}`;
  });

  return {
    changes,
    tierDiffs,
    summaryText: summaryParts.join(' | ') || 'Tariff schedule verified',
  };
}

function buildEnrichedFacilitySlot(
  slot: FacilitySlotRecord,
  facility: any,
  dateBookings: any[],
  dateBlocks: any[],
  dateStr?: string,
  weeklyBlocksForDay: any[] = []
) {
  const matchingBookings = dateBookings.filter(
    (b) =>
      (b as any).activity_mode !== 'TRACK_CHECKIN' &&
      doTimeRangesOverlap(slot.start_time, slot.end_time, b.start_time, b.end_time)
  );
  const matchingBlocks = dateBlocks.filter((blk) =>
    doTimeRangesOverlap(slot.start_time, slot.end_time, blk.start_time, blk.end_time)
  );
  const matchingWeeklyBlock = weeklyBlocksForDay.find(
    (wb) =>
      wb.is_active !== false &&
      doTimeRangesOverlap(slot.start_time, slot.end_time, wb.start_time, wb.end_time)
  );

  const bookedCount = facility.is_partitionable
    ? Math.min(
      slot.max_capacity,
      matchingBookings.reduce(
        (sum, b) => sum + (b.court_partition === CourtPartition.FULL ? slot.max_capacity : 1),
        0
      )
    )
    : matchingBookings.length;

  let effectiveStatus: 'OPEN' | 'FULL' | 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT' = 'OPEN';
  let effectiveBlockReason: string | null = null;
  let effectiveBlockId: string | null = null;

  if (matchingBlocks.length > 0) {
    effectiveStatus = inferBlockType(matchingBlocks[0]);
    effectiveBlockReason = matchingBlocks[0].internal_reason ?? null;
    effectiveBlockId = matchingBlocks[0].id;
  } else if (matchingWeeklyBlock) {
    effectiveStatus = 'RESERVED_DEPARTMENT';
    effectiveBlockReason = matchingWeeklyBlock.public_label;
  } else if (
    slot.status === 'BLOCKED_MAINTENANCE' ||
    slot.status === 'RESERVED_DEPARTMENT'
  ) {
    effectiveStatus = slot.status;
    effectiveBlockReason = slot.block_reason ?? null;
  } else if (bookedCount >= slot.max_capacity) {
    effectiveStatus = 'FULL';
  }

  const baseRates = extractFacilityBaseTariffRates(facility, facility.tariffs ?? []);
  const resolvedPricing = resolveEffectiveSlotPricing(
    slot,
    baseRates,
    dateStr ? { dateStr } : undefined
  );

  return {
    id: slot.id,
    facility_id: slot.facility_id,
    slot_date: slot.slot_date,
    start_time: formatDateToTime(slot.start_time),
    end_time: formatEndDateToTime(slot.end_time, slot.start_time),
    max_capacity: slot.max_capacity,
    booked_count: bookedCount,
    active_bookings_count: matchingBookings.length,
    status: effectiveStatus,
    base_status: slot.status,
    block_reason: effectiveBlockReason,
    block_id: effectiveBlockId,
    is_weekly_block: Boolean(matchingWeeklyBlock),
    weekly_block_id: matchingWeeklyBlock?.id ?? null,
    weekly_block_label: matchingWeeklyBlock?.public_label ?? null,
    court_partition: slot.court_partition,
    restricted_to_role: (slot as any).restricted_to_role ?? null,
    min_batch_members: (slot as any).min_batch_members ?? null,
    ...resolvedPricing,
    bookings: matchingBookings.map((b) => ({
      id: b.id,
      booking_code: b.booking_code,
      member_name: b.user?.full_name ?? b.user?.username ?? 'Portal Member',
      member_username: b.user?.username ?? 'member',
      court_partition: b.court_partition,
      status: b.status,
    })),
  };
}

async function formatFacilityWithSchedule(
  facility: any,
  dateStr: string,
  allDateBookings: any[],
  allDateBlocks: any[]
) {
  const defaults = getFacilityDefaultsByCode(facility.code);
  const gstMode = normalizeGstMode(facility.gst_mode);
  const bookingLockMode = normalizeBookingLockMode(facility.booking_lock_mode, facility.code);
  const slotCapacity =
    facility.slot_capacity ?? facility.max_capacity_per_slot ?? defaults.max_capacity_per_slot;
  const facBookings = allDateBookings.filter((b) => b.facility_id === facility.id);
  const facBlocks = allDateBlocks.filter((blk) => blk.facility_id === facility.id);

  const weeklyBlockDelegate = getWeeklyBlockDelegate();
  const allWeeklyBlocks: any[] =
    weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
      ? await weeklyBlockDelegate.findMany({
        where: { facility_id: facility.id },
      })
      : [];
  const dayOfWeek = getIstDayOfWeek(dateStr);
  const activeWeeklyBlocksForDay = allWeeklyBlocks.filter(
    (wb) => wb.is_active !== false && Number(wb.day_of_week) === dayOfWeek
  );

  const rawSlots = await getSlotsForFacilityOnDate(facility, dateStr);
  const slots = rawSlots.map((slot) =>
    buildEnrichedFacilitySlot(
      slot,
      facility,
      facBookings,
      facBlocks,
      dateStr,
      activeWeeklyBlocksForDay
    )
  );

  const openSlots = slots.filter((s) => s.status === 'OPEN').length;
  const fullSlots = slots.filter((s) => s.status === 'FULL').length;
  const blockedSlots = slots.filter(
    (s) => s.status === 'BLOCKED_MAINTENANCE' || s.status === 'RESERVED_DEPARTMENT'
  ).length;
  const occupiedSlots = slots.filter(
    (s) =>
      s.booked_count > 0 ||
      s.status === 'BLOCKED_MAINTENANCE' ||
      s.status === 'RESERVED_DEPARTMENT'
  ).length;
  const utilizationRate =
    slots.length > 0 ? Math.round((occupiedSlots / slots.length) * 100) : 0;

  return {
    id: facility.id,
    code: facility.code,
    name: facility.name,
    category: facility.category ?? defaults.category,
    court_count: facility.court_count ?? defaults.court_count,
    court_unit_label: facility.court_unit_label ?? defaults.court_unit_label,
    operational_status: getFacilityOperationalStatus(facility),
    max_capacity_per_slot: facility.max_capacity_per_slot ?? defaults.max_capacity_per_slot,
    slot_capacity: slotCapacity,
    gst_mode: gstMode,
    booking_lock_mode: bookingLockMode,
    operating_start: formatDateToTime(facility.operating_start),
    operating_end: formatEndDateToTime(facility.operating_end, facility.operating_start),
    slot_duration_mins: facility.slot_duration_mins ?? 60,
    daily_user_hour_cap: facility.daily_user_hour_cap ?? 2,
    monthly_member_cap: facility.monthly_member_cap ?? null,
    is_partitionable: Boolean(facility.is_partitionable),
    booking_mode: (facility.booking_mode ?? defaults.booking_mode) as FacilityBookingMode,
    description: facility.description ?? defaults.description,
    pricing: formatFacilityPricing(facility, facility.tariffs ?? []),
    tariffs: formatStructuredTariffRows(facility.tariffs ?? [], gstMode),
    weekly_blocks: allWeeklyBlocks.map(formatWeeklyBlock),
    is_weekend_date: isIstWeekend(dateStr),
    stats: {
      total_slots: slots.length,
      open_slots: openSlots,
      full_slots: fullSlots,
      blocked_slots: blockedSlots,
      active_bookings_count: facBookings.length,
      occupied_slots: occupiedSlots,
      utilization_rate: utilizationRate,
    },
    slots,
  };
}

/**
 * Escapes a value for RFC-4180 CSV output.
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  let str = raw;
  // Neutralize spreadsheet CSV formula injection on non-numeric strings
  if (typeof value !== 'number' && !/^\d+(\.\d+)?$/.test(raw.trim())) {
    const trimmed = raw.trimStart();
    if (/^[=+\-@\t\r]/.test(raw) || /^[=+\-@\t\r]/.test(trimmed)) {
      str = `'${raw}`;
    }
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function computeMonthlySettledRevenue(
  settledPayments: Array<{ created_at: Date | string; total_amount: unknown }>
): number {
  const currentIstYearMonth = getCurrentIstDateAndMinutes().todayIst.slice(0, 7);

  return round2(
    settledPayments
      .filter((p) => {
        const dt = new Date(p.created_at);
        if (Number.isNaN(dt.getTime())) {
          return false;
        }
        return getCurrentIstDateAndMinutes(dt).todayIst.slice(0, 7) === currentIstYearMonth;
      })
      .reduce((sum, p) => sum + Number(p.total_amount ?? 0), 0)
  );
}

type AuditEntityType = 'FACILITY' | 'SLOT' | 'PAYMENT' | 'USER' | 'SYSTEM';

function resolveAuditEntityType(
  actionCategory: string,
  details?: Record<string, unknown> | null
): AuditEntityType {
  const explicit = String(details?.target_entity ?? '').toUpperCase();
  if (
    explicit === 'FACILITY' ||
    explicit === 'SLOT' ||
    explicit === 'PAYMENT' ||
    explicit === 'USER' ||
    explicit === 'SYSTEM'
  ) {
    return explicit;
  }

  const cat = actionCategory.toUpperCase();
  if (
    cat.startsWith('FACILITY_SLOT_') ||
    cat.startsWith('FACILITY_WEEKLY_BLOCK_') ||
    cat.startsWith('AUTHORITY_SLOT_') ||
    cat.startsWith('SLOT_PRICING') ||
    cat.includes('BOOKING')
  ) {
    return 'SLOT';
  }
  if (cat.startsWith('FACILITY_')) {
    return 'FACILITY';
  }
  if (cat.includes('PAYMENT') || cat.includes('RECEIPT') || cat === 'ADMIN_MEMBERSHIP_RENEWED') {
    return 'PAYMENT';
  }
  if (
    cat.includes('USER_STATUS') ||
    cat === 'OFFICER_AUTH' ||
    cat === 'ADMIN_PASSWORD_RESET' ||
    cat.startsWith('GOVT_PEN_') ||
    cat === 'GOVT_PEN_APPROVED' ||
    cat === 'GOVT_PEN_DECLINED' ||
    cat === 'GOVT_PEN_REVOKED' ||
    cat === 'MEMBERSHIP_REVIEW'
  ) {
    return 'USER';
  }
  return 'SYSTEM';
}

function matchesAuditActionCategoryFilter(logActionCategory: string, filter: string): boolean {
  const normalizedFilter = filter.trim().toUpperCase();
  if (!normalizedFilter || normalizedFilter === 'ALL') return true;
  const cat = logActionCategory.toUpperCase();

  switch (normalizedFilter) {
    case 'FACILITIES':
      return (
        cat.startsWith('FACILITY_') &&
        !cat.startsWith('FACILITY_SLOT_') &&
        !cat.startsWith('FACILITY_WEEKLY_BLOCK_')
      );
    case 'SLOTS':
      return (
        cat.startsWith('FACILITY_SLOT_') ||
        cat.startsWith('FACILITY_WEEKLY_BLOCK_') ||
        cat.startsWith('AUTHORITY_SLOT_') ||
        cat.startsWith('SLOT_PRICING') ||
        cat.includes('BOOKING')
      );
    case 'PAYMENTS':
      return cat.includes('PAYMENT') || cat.includes('RECEIPT') || cat === 'ADMIN_MEMBERSHIP_RENEWED';
    case 'ACCOUNTS':
      return (
        cat.includes('USER_STATUS') ||
        cat === 'OFFICER_AUTH' ||
        cat === 'ADMIN_PASSWORD_RESET' ||
        cat.startsWith('GOVT_PEN_') ||
        cat === 'GOVT_PEN_APPROVED' ||
        cat === 'GOVT_PEN_DECLINED' ||
        cat === 'GOVT_PEN_REVOKED' ||
        cat === 'MEMBERSHIP_REVIEW'
      );
    default:
      return cat === normalizedFilter;
  }
}

function extractAuditReason(log: any): string {
  const d = (log.details ?? {}) as Record<string, unknown>;
  const candidates = [
    d.revision_reason,
    d.reason,
    d.internal_reason,
    d.ban_reason,
    d.remarks,
    d.block_reason,
    d.officer_remarks,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }

  if (d.previous_status && d.new_status) {
    return `Status changed from ${String(d.previous_status)} to ${String(d.new_status)}`;
  }
  if (Array.isArray(d.updated_fields) && d.updated_fields.length > 0) {
    return `Updated fields: ${(d.updated_fields as string[]).join(', ')}`;
  }
  if (d.start_time && d.end_time) {
    return `Slot window ${String(d.start_time)}-${String(d.end_time)}${d.max_capacity ? ` (capacity ${String(d.max_capacity)})` : ''
      }`;
  }

  return log.action_description;
}

function extractAuditTargetLabel(log: any, entityType: AuditEntityType): string {
  const d = (log.details ?? {}) as Record<string, unknown>;
  if (entityType === 'FACILITY') {
    return String(d.facility_name ?? d.facility_code ?? d.code ?? log.target_ref_id ?? 'Facility');
  }
  if (entityType === 'SLOT') {
    const facLabel = String(d.facility_name ?? d.facility_code ?? 'Sports Facility');
    if (Array.isArray(d.affected_slot_windows) && d.affected_slot_windows.length > 1) {
      return `${facLabel} (${d.affected_slot_windows.length} slots)`;
    }
    const singleWindow =
      Array.isArray(d.affected_slot_windows) && d.affected_slot_windows.length === 1
        ? String(d.affected_slot_windows[0])
        : d.start_time && d.end_time
          ? `${String(d.start_time)}–${String(d.end_time)}`
          : '';
    const dateStr = d.date || d.block_date || d.slot_date;
    return [facLabel, singleWindow, dateStr ? `(${String(dateStr)})` : '']
      .filter(Boolean)
      .join(' ');
  }
  if (entityType === 'PAYMENT') {
    const receipt = String(
      d.payment_receipt_no ?? d.receipt_no ?? d.admin_receipt_no ?? log.target_ref_id ?? 'Payment'
    );
    const refCode = d.pass_or_booking_code
      ? `• ${String(d.pass_or_booking_code)}`
      : d.pass_code
        ? `• ${String(d.pass_code)}`
        : '';
    return `${receipt} ${refCode}`.trim();
  }
  if (entityType === 'USER') {
    return d.username ? `@${String(d.username)}` : String(log.target_ref_id ?? 'Account');
  }
  return String(log.target_ref_id ?? 'System');
}

const STANDARD_PUBLIC_UNIT_RATES: Record<string, number> = {
  [`${FacilityCode.SYNTHETIC_TRACK}|${BookingType.MONTHLY_PASS}`]: 500,
  [`${FacilityCode.FOOTBALL_GROUND}|${BookingType.FULL_COURT}`]: 2000,
  [`${FacilityCode.POLICE_TURF}|${BookingType.FULL_COURT}`]: 1400,
  [`${FacilityCode.POLICE_TURF}|${BookingType.HALF_COURT}`]: 800,
  [`${FacilityCode.BADMINTON_COURT}|${BookingType.FULL_COURT}`]: 400,
  [`${FacilityCode.BADMINTON_COURT}|${BookingType.MONTHLY_PASS}`]: 1000,
};

export class AdminService {
  /**
   * POST /api/admin/slots/block (`STAFF_ADMIN` only)
   * Creates an `authority_blocks` record. Checks for conflicts with existing `CONFIRMED`
   * bookings unless `force_override` is explicitly true, and writes to `audit_logs`.
   */
  static async createAuthorityBlock(
    officer: AuthenticatedUser,
    input: CreateAuthorityBlockInput,
    ipAddress: string
  ) {
    const facility = await prisma.facility.findUnique({
      where: { code: input.facility_code },
    });

    if (!facility) {
      throw new AppError(
        `Facility '${input.facility_code}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const requestedPartition = input.court_partition ?? CourtPartition.FULL;
    if (!facility.is_partitionable && requestedPartition !== CourtPartition.FULL) {
      throw new AppError(
        `Facility '${facility.code}' is not partitionable; authority blocks must use 'FULL'.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    const blockDateObj = parseDateOnly(input.block_date);
    const startMins = timeToMinutes(input.start_time);
    const slotDurationMins = facility.slot_duration_mins || 60;
    const rawEndTimeStr = input.end_time ?? minutesToTime(startMins + slotDurationMins);
    const endMins = endTimeToMinutes(rawEndTimeStr, startMins);
    const resolvedEndTimeStr = normalizeEndTimeString(rawEndTimeStr, input.start_time);

    if (endMins <= startMins) {
      throw new AppError(
        'Authority block end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }

    const opStartStr = formatDateToTime(facility.operating_start);
    const opEndStr = formatEndDateToTime(facility.operating_end, facility.operating_start);
    const opStartMins = timeToMinutes(opStartStr);
    const opEndMins = endTimeToMinutes(opEndStr, opStartMins);

    if (startMins < opStartMins || endMins > opEndMins) {
      throw new AppError(
        `Authority block (${input.start_time} - ${resolvedEndTimeStr}) is outside operating hours (${opStartStr} - ${opEndStr}).`,
        400,
        'OUTSIDE_OPERATING_HOURS'
      );
    }

    const startTimeDate = parseTimeToDate(input.start_time);
    const endTimeDate = parseTimeToDate(resolvedEndTimeStr);
    const conflictingPartitions = getConflictingPartitions(requestedPartition);

    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);

    // Check for conflicting CONFIRMED bookings (and active PENDING_PAYMENT holds)
    const existingBookings = await prisma.slotBooking.findMany({
      where: {
        facility_id: facility.id,
        booking_date: blockDateObj,
        status: {
          in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT],
        },
        court_partition: { in: conflictingPartitions },
      },
    });

    const overlappingBookings = existingBookings.filter(
      (b) =>
        (b as any).activity_mode !== 'TRACK_CHECKIN' &&
        isBookingHoldActive(b, now) &&
        doTimeRangesOverlap(startTimeDate, endTimeDate, b.start_time, b.end_time)
    );

    const overlappingConfirmed = overlappingBookings.filter(
      (b) => b.status === SlotBookingStatus.CONFIRMED
    );

    if (overlappingConfirmed.length > 0 && !input.force_override) {
      throw new AppError(
        `Cannot block slot: ${overlappingConfirmed.length} CONFIRMED booking(s) exist in the requested window (${overlappingConfirmed.map((b) => b.booking_code).join(', ')}). Pass 'force_override: true' to override confirmed citizen bookings.`,
        409,
        'CONFIRMED_BOOKING_CONFLICT',
        {
          conflicting_bookings: overlappingConfirmed.map((b) => ({
            id: b.id,
            booking_code: b.booking_code,
            court_partition: b.court_partition,
            start_time: formatDateToTime(b.start_time),
            end_time: formatEndDateToTime(b.end_time, b.start_time),
            status: b.status,
          })),
        }
      );
    }

    // If force_override is true (or there are PENDING_PAYMENT bookings), cancel overlapping bookings
    const overriddenBookingCodes: string[] = [];
    for (const conflictBooking of overlappingBookings) {
      await prisma.slotBooking.update({
        where: { id: conflictBooking.id },
        data: { status: SlotBookingStatus.CANCELLED, holdExpiresAt: null } as any,
      });
      await RazorpayService.failUnpaidOrderDraftsForCancelledBooking(conflictBooking.id);
      overriddenBookingCodes.push(conflictBooking.booking_code);
    }

    const createdBlock = await prisma.authorityBlock.create({
      data: {
        facility_id: facility.id,
        block_date: blockDateObj,
        start_time: startTimeDate,
        end_time: endTimeDate,
        court_partition: requestedPartition,
        internal_reason: input.internal_reason,
        created_by_officer_id: officer.id,
        is_active: true,
      },
      include: {
        facility: true,
        created_by_officer: {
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
      actionCategory: 'AUTHORITY_SLOT_BLOCK',
      actionDescription: `Officer '${officer.username}' blocked ${facility.code} (${requestedPartition}) on ${input.block_date} from ${input.start_time} to ${resolvedEndTimeStr}. Internal reason: ${input.internal_reason}`,
      targetRefId: createdBlock.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        block_id: createdBlock.id,
        facility_code: facility.code,
        facility_name: facility.name,
        block_date: input.block_date,
        start_time: input.start_time,
        end_time: resolvedEndTimeStr,
        court_partition: requestedPartition,
        block_type: inferBlockType(createdBlock),
        internal_reason: input.internal_reason,
        reason: input.internal_reason,
        force_override: input.force_override,
        overridden_bookings: overriddenBookingCodes,
      },
      ipAddress,
    });

    for (const conflictBooking of overlappingBookings) {
      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'BOOKING_BLOCK_OVERRIDE',
        actionDescription: `Booking '${conflictBooking.booking_code}' on '${facility.name}' (${input.block_date}) was cancelled due to an official authority slot block.`,
        targetRefId: conflictBooking.booking_code,
        details: {
          officer_username: officer.username,
          officer_role: officer.role,
          target_entity: 'SLOT',
          booking_id: conflictBooking.id,
          booking_code: conflictBooking.booking_code,
          block_id: createdBlock.id,
          facility_code: facility.code,
          facility_name: facility.name,
          block_date: input.block_date,
          overridden_bookings: [conflictBooking.booking_code],
        },
        ipAddress,
      });
    }

    return {
      authority_block: {
        ...createdBlock,
        block_date_formatted: formatDateOnly(createdBlock.block_date),
        start_time_formatted: formatDateToTime(createdBlock.start_time),
        end_time_formatted: formatEndDateToTime(createdBlock.end_time, createdBlock.start_time),
        overridden_bookings: overriddenBookingCodes,
      },
    };
  }

  /**
   * DELETE /api/admin/slots/block/:id (`STAFF_ADMIN` only)
   * Deactivates an `authority_blocks` record (`is_active = false`) and logs to `audit_logs`.
   */
  static async deactivateAuthorityBlock(
    blockId: string,
    officer: AuthenticatedUser,
    ipAddress: string
  ) {
    const existingBlock = await prisma.authorityBlock.findUnique({
      where: { id: blockId },
      include: {
        facility: true,
      },
    });

    if (!existingBlock) {
      throw new AppError(
        `Authority block '${blockId}' not found.`,
        404,
        'AUTHORITY_BLOCK_NOT_FOUND'
      );
    }

    if (!existingBlock.is_active) {
      throw new AppError(
        `Authority block '${blockId}' is already inactive.`,
        400,
        'AUTHORITY_BLOCK_ALREADY_INACTIVE'
      );
    }

    const updatedBlock = await prisma.authorityBlock.update({
      where: { id: existingBlock.id },
      data: { is_active: false },
      include: {
        facility: true,
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'AUTHORITY_SLOT_UNBLOCK',
      actionDescription: `Officer '${officer.username}' deactivated authority block '${existingBlock.id}' on ${existingBlock.facility?.code ?? existingBlock.facility_id} (${existingBlock.court_partition}).`,
      targetRefId: existingBlock.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        block_id: existingBlock.id,
        facility_id: existingBlock.facility_id,
        facility_code: existingBlock.facility?.code ?? null,
        facility_name: existingBlock.facility?.name ?? null,
        block_date: formatDateOnly(existingBlock.block_date),
        start_time: formatDateToTime(existingBlock.start_time),
        end_time: formatEndDateToTime(existingBlock.end_time, existingBlock.start_time),
        court_partition: existingBlock.court_partition,
        internal_reason: existingBlock.internal_reason,
        reason: `Deactivated block: ${existingBlock.internal_reason}`,
      },
      ipAddress,
    });

    return {
      authority_block: {
        ...updatedBlock,
        block_date_formatted: formatDateOnly(updatedBlock.block_date),
        start_time_formatted: formatDateToTime(updatedBlock.start_time),
        end_time_formatted: formatEndDateToTime(updatedBlock.end_time, updatedBlock.start_time),
      },
    };
  }

  /**
   * PATCH /api/admin/users/:id/status (`STAFF_ADMIN` only)
   * Updates a user's `account_status` (`ACTIVE`, `SUSPENDED`, `BANNED`) with a mandatory `ban_reason`
   * and writes an immutable entry to `audit_logs`.
   */
  static async updateUserAccountStatus(
    targetUserId: string,
    officer: AuthenticatedUser,
    input: UpdateUserStatusInput,
    ipAddress: string
  ) {
    if (targetUserId === officer.id && input.account_status !== AccountStatus.ACTIVE) {
      throw new AppError(
        'Officers cannot suspend or ban their own administrative account.',
        400,
        'SELF_MODERATION_NOT_ALLOWED'
      );
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new AppError(`User '${targetUserId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    const previousStatus = targetUser.account_status;

    const updatedUser = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        account_status: input.account_status,
        ban_reason: input.ban_reason,
      },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        role: true,
        account_status: true,
        ban_reason: true,
        profile_photo_url: true,
        created_at: true,
        updated_at: true,
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'USER_STATUS_MODERATION',
      actionDescription: `Officer '${officer.username}' updated account status of user '${targetUser.username}' from '${previousStatus}' to '${input.account_status}'. Reason: ${input.ban_reason}`,
      targetRefId: targetUser.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'USER',
        target_user_id: targetUser.id,
        username: targetUser.username,
        previous_status: previousStatus,
        new_status: input.account_status,
        ban_reason: input.ban_reason,
        reason: input.ban_reason,
      },
      ipAddress,
    });

    return { user: updatedUser };
  }

  /**
   * POST /api/admin/users/:userId/reset-password (`STAFF_ADMIN` only)
   * Generates a one-time cryptographically random temporary password (KCP-XXXX-XXXX),
   * stores only its bcrypt hash, forces password change on next login, revokes all prior
   * sessions via `token_version += 1`, and appends an immutable `ADMIN_PASSWORD_RESET` audit log.
   */
  static async resetUserPassword(
    targetUserId: string,
    officer: AuthenticatedUser,
    ipAddress: string,
    reason?: string
  ) {
    if (targetUserId === officer.id) {
      throw new AppError(
        'Officers cannot perform a desk password reset on their own active account. Use Change Password instead.',
        400,
        'SELF_PASSWORD_RESET_NOT_ALLOWED'
      );
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new AppError(`User '${targetUserId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const nextTokenVersion = Number(targetUser.token_version ?? 0) + 1;

    const updatedUser = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        password_hash: passwordHash,
        must_change_password: true,
        token_version: nextTokenVersion,
      },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        role: true,
        account_status: true,
        profile_photo_url: true,
        must_change_password: true,
        created_at: true,
        updated_at: true,
      },
    });

    // Invalidate any unused self-service reset tokens for this user
    const resetTokenDelegate = (prisma as any).passwordResetToken;
    if (resetTokenDelegate && typeof resetTokenDelegate.updateMany === 'function') {
      await resetTokenDelegate.updateMany({
        where: { user_id: targetUser.id, used_at: null },
        data: { used_at: new Date() },
      });
    }

    const auditReason =
      reason?.trim() ||
      'Verified member identity at Kannur City Police Sports Complex Office Desk and issued one-time temporary password.';

    // Immutable audit record — NEVER includes the plaintext temporary password
    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'ADMIN_PASSWORD_RESET',
      actionDescription: `Officer '${officer.username}' performed an Admin Desk Password Reset for user '${targetUser.username}', revoked active sessions, and enforced mandatory password change on next login.`,
      targetRefId: targetUser.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'USER',
        target_user_id: targetUser.id,
        username: targetUser.username,
        must_change_password: true,
        sessions_revoked: true,
        reason: auditReason,
      },
      ipAddress,
    });

    return {
      user: updatedUser,
      temporary_password: temporaryPassword,
    };
  }

  /**
   * GET /api/admin/audit-logs (`STAFF_ADMIN` only)
   * Paginated, filterable query of the immutable `audit_logs` ledger (supports `?format=csv` export).
   */
  static async listAuditLogs(query: AdminAuditLogsQuery) {
    const allAuditLogs = await prisma.auditLog.findMany({
      where: {
        ...(query.officer_id ? { officer_id: query.officer_id } : {}),
        ...(query.target_ref_id ? { target_ref_id: query.target_ref_id } : {}),
      },
      include: {
        officer: {
          select: {
            id: true,
            username: true,
            full_name: true,
            role: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    const enrichedAll = allAuditLogs.map((log: any) => {
      const detailsObj =
        log.details && typeof log.details === 'object'
          ? (log.details as Record<string, unknown>)
          : {};
      const targetEntity = resolveAuditEntityType(log.action_category, detailsObj);
      const officerUsername =
        log.officer?.username ??
        (typeof detailsObj.officer_username === 'string'
          ? detailsObj.officer_username
          : 'system');
      const officerRole =
        log.officer?.role ??
        (typeof detailsObj.officer_role === 'string'
          ? detailsObj.officer_role
          : UserRole.STAFF_ADMIN);
      const reason = extractAuditReason(log);
      const targetEntityLabel = extractAuditTargetLabel(log, targetEntity);

      return {
        ...log,
        timestamp: new Date(log.created_at).toISOString(),
        officer_username: officerUsername,
        officer_role: officerRole,
        target_entity: targetEntity,
        target_entity_label: targetEntityLabel,
        reason,
      };
    });

    const fromTimestamp = query.from_date
      ? new Date(`${query.from_date}T00:00:00.000+05:30`).getTime()
      : null;
    const toTimestamp = query.to_date
      ? new Date(`${query.to_date}T23:59:59.999+05:30`).getTime()
      : null;

    const filtered = enrichedAll.filter((log) => {
      if (
        query.action_category &&
        !matchesAuditActionCategoryFilter(log.action_category, query.action_category)
      ) {
        return false;
      }

      if (query.entity_type && log.target_entity !== query.entity_type) {
        return false;
      }

      const createdMs = new Date(log.created_at).getTime();
      if (fromTimestamp !== null && createdMs < fromTimestamp) return false;
      if (toTimestamp !== null && createdMs > toTimestamp) return false;

      if (query.search) {
        const q = query.search.toLowerCase();
        const matchesDesc = log.action_description.toLowerCase().includes(q);
        const matchesCat = log.action_category.toLowerCase().includes(q);
        const matchesRef = (log.target_ref_id ?? '').toLowerCase().includes(q);
        const matchesOfficer =
          (log.officer?.username ?? '').toLowerCase().includes(q) ||
          (log.officer?.full_name ?? '').toLowerCase().includes(q) ||
          log.officer_username.toLowerCase().includes(q);
        const matchesReason = log.reason.toLowerCase().includes(q);
        const matchesTarget = log.target_entity_label.toLowerCase().includes(q);
        if (
          !matchesDesc &&
          !matchesCat &&
          !matchesRef &&
          !matchesOfficer &&
          !matchesReason &&
          !matchesTarget
        ) {
          return false;
        }
      }
      return true;
    });

    if (query.format === 'csv') {
      const headers = [
        'id',
        'created_at',
        'officer_id',
        'officer_username',
        'action_category',
        'target_ref_id',
        'action_description',
        'ip_address',
        'details_json',
      ];
      const rows = filtered.map((l) =>
        [
          escapeCsvCell(l.id),
          escapeCsvCell(new Date(l.created_at).toISOString()),
          escapeCsvCell(l.officer_id),
          escapeCsvCell(l.officer?.username ?? l.officer_username ?? ''),
          escapeCsvCell(l.action_category),
          escapeCsvCell(l.target_ref_id ?? ''),
          escapeCsvCell(l.action_description),
          escapeCsvCell(l.ip_address),
          escapeCsvCell(l.details),
        ].join(',')
      );

      return {
        format: 'csv' as const,
        csv: [headers.join(','), ...rows].join('\n'),
      };
    }

    const officersMap = new Map<
      string,
      { id: string; username: string; full_name: string; role: string }
    >();
    for (const log of enrichedAll) {
      if (log.officer?.id && !officersMap.has(log.officer.id)) {
        officersMap.set(log.officer.id, {
          id: log.officer.id,
          username: log.officer.username,
          full_name: log.officer.full_name,
          role: log.officer.role,
        });
      }
    }

    const summary = {
      total_events: enrichedAll.length,
      filtered_events: filtered.length,
      facility_actions_count: enrichedAll.filter((l) =>
        matchesAuditActionCategoryFilter(l.action_category, 'FACILITIES')
      ).length,
      slot_actions_count: enrichedAll.filter((l) =>
        matchesAuditActionCategoryFilter(l.action_category, 'SLOTS')
      ).length,
      payment_actions_count: enrichedAll.filter((l) =>
        matchesAuditActionCategoryFilter(l.action_category, 'PAYMENTS')
      ).length,
      account_actions_count: enrichedAll.filter((l) =>
        matchesAuditActionCategoryFilter(l.action_category, 'ACCOUNTS')
      ).length,
      officers: Array.from(officersMap.values()),
    };

    const totalRecords = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / query.limit));
    const offset = (query.page - 1) * query.limit;
    const paginated = filtered.slice(offset, offset + query.limit);

    return {
      format: 'json' as const,
      summary,
      pagination: {
        page: query.page,
        limit: query.limit,
        total_records: totalRecords,
        total_pages: totalPages,
      },
      audit_logs: paginated,
    };
  }

  /**
   * GET /api/admin/payments (`STAFF_ADMIN` only)
   * Filterable admin financial ledger with structured pricing breakdown
   * (Base Fee, Govt/Police Concession Discount, Taxable Subtotal, GST, Final Total Paid),
   * live KPI aggregation synced with Dashboard monthly revenue, and optional CSV export.
   */
  static async listPayments(query: AdminPaymentsQuery) {
    const bookingRefundsEnabled = isBookingRefundsEnabled();
    if (bookingRefundsEnabled) {
      await RazorpayService.reconcilePendingRefunds().catch(() => {});
    }

    const allPayments = await prisma.payment.findMany({
      where: {
        ...(query.payment_mode ? { payment_mode: query.payment_mode } : {}),
        ...(query.reference_type ? { reference_type: query.reference_type } : {}),
        ...(query.status ? { status: query.status } : {}),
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
          },
        },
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

    // Compute global monthly settled revenue using the shared helper so Dashboard & Payments stay synced
    const allSettledForDashboardSync =
      query.payment_mode || query.reference_type || query.status
        ? await prisma.payment.findMany({
          where: { status: PaymentStatus.SETTLED },
        })
        : allPayments.filter((p) => p.status === PaymentStatus.SETTLED);
    const syncedMonthlyRevenue = computeMonthlySettledRevenue(allSettledForDashboardSync);

    // Local cache for tariff lookups (supports both Prisma & minimal mocked tests that only implement findUnique)
    const tariffCache = new Map<string, any | null>();
    const lookupTariff = async (
      facilityId: string | null,
      userCategory: UserCategory,
      bookingType: BookingType
    ) => {
      if (!facilityId) return null;
      const cacheKey = `${facilityId}|${userCategory}|${bookingType}`;
      if (tariffCache.has(cacheKey)) {
        return tariffCache.get(cacheKey);
      }
      const found = await prisma.tariff.findUnique({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: facilityId,
            user_category: userCategory,
            booking_type: bookingType,
          },
        },
      });
      tariffCache.set(cacheKey, found ?? null);
      return found ?? null;
    };

    const enrichedPayments = await Promise.all(
      allPayments.map(async (p: any) => {
        const userCategory =
          p.user?.role === UserRole.GOVT_PERSONNEL
            ? UserCategory.GOVT_PERSONNEL
            : UserCategory.PUBLIC;

        let facilityId: string | null = null;
        let facilityCode: string | null = null;
        let facilityName: string | null = null;
        let passOrBookingCode: string | null = null;
        let bookingType: BookingType = BookingType.FULL_COURT;
        let units = 1;
        let referenceDetails: Record<string, unknown> | null = null;

        let referenceRecord: any = null;

        if (p.reference_type === PaymentReferenceType.MEMBERSHIP) {
          bookingType = BookingType.MONTHLY_PASS;
          const membership = await prisma.membership.findUnique({
            where: { id: p.reference_id },
            include: { facility: true },
          });
          referenceRecord = membership;
          if (membership) {
            facilityId = membership.facility_id;
            facilityCode = membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;
            facilityName = membership.facility?.name ?? 'Synthetic Athletic Track';
            passOrBookingCode = membership.pass_code;
            units = Math.max(1, Number(membership.duration_months ?? 1));
            referenceDetails = {
              pass_code: membership.pass_code,
              duration_months: membership.duration_months,
              session_window: membership.session_window,
              status: membership.status,
              start_date: membership.start_date ? formatDateOnly(membership.start_date) : null,
              end_date: membership.end_date ? formatDateOnly(membership.end_date) : null,
            };
          }
        } else {
          const booking = await prisma.slotBooking.findUnique({
            where: { id: p.reference_id },
            include: { facility: true },
          });
          referenceRecord = booking;
          if (booking) {
            facilityId = booking.facility_id;
            facilityCode = booking.facility?.code ?? FacilityCode.POLICE_TURF;
            facilityName = booking.facility?.name ?? 'Sports Facility';
            passOrBookingCode = booking.booking_code;
            bookingType =
              booking.court_partition === CourtPartition.FULL
                ? BookingType.FULL_COURT
                : BookingType.HALF_COURT;
            const sMins = timeToMinutes(formatDateToTime(booking.start_time));
            const eMins = endTimeToMinutes(
              formatEndDateToTime(booking.end_time, booking.start_time),
              sMins
            );
            units = Math.max(1, (eMins - sMins) / 60);
            referenceDetails = {
              booking_code: booking.booking_code,
              booking_date: formatDateOnly(booking.booking_date),
              start_time: formatDateToTime(booking.start_time),
              end_time: formatEndDateToTime(booking.end_time, booking.start_time),
              court_partition: booking.court_partition,
              pricing_tier_label: (booking as any).pricing_tier_label ?? null,
              status: booking.status,
            };
          }
        }

        const taxableSubtotal = round2(Number(p.base_amount ?? 0));
        const gstAmount = round2(Number(p.gst_amount ?? 0));
        const finalTotalPaid = round2(Number(p.total_amount ?? 0));

        // Historical immutability: always render saved transaction pricing snapshot
        // rather than dynamically recalculating against current Tariff table rows.
        let pricingBreakdown =
          extractSavedPricingSnapshot(p) ?? extractSavedPricingSnapshot(referenceRecord);

        if (!pricingBreakdown) {
          const publicTariff =
            userCategory === UserCategory.GOVT_PERSONNEL
              ? await lookupTariff(facilityId, UserCategory.PUBLIC, bookingType)
              : null;

          const inferredGstRate =
            taxableSubtotal > 0 ? round2((gstAmount / taxableSubtotal) * 100) : 18;

          let standardPublicBase: number | null = null;
          if (userCategory === UserCategory.GOVT_PERSONNEL) {
            if (publicTariff) {
              standardPublicBase = round2(Number(publicTariff.base_price) * units);
            } else if (facilityCode) {
              const fallbackUnit =
                STANDARD_PUBLIC_UNIT_RATES[`${facilityCode}|${bookingType}`];
              if (fallbackUnit !== undefined) {
                standardPublicBase = round2(fallbackUnit * units);
              }
            }
          }

          pricingBreakdown = buildPricingBreakdown({
            taxableSubtotal,
            standardPublicBase,
            gstRate: inferredGstRate,
            gstAmount,
            finalTotal: finalTotalPaid,
            userCategory,
          });
        }

        const savedGstMode = extractSavedGstMode(p.gst_mode ? p : referenceRecord);

        const cleanAdminPayment = { ...p };
        delete (cleanAdminPayment as any).gatewaySignature;

        return {
          ...cleanAdminPayment,
          member_admin_receipt_no:
            p.member_admin_receipt_no ?? (p.user as any)?.admin_receipt_no ?? null,
          payment_channel: p.payment_channel ?? null,
          external_reference_no: p.external_reference_no ?? null,
          notes: p.notes ?? null,
          gatewayProvider: p.gatewayProvider ?? null,
          gatewayOrderId: p.gatewayOrderId ?? null,
          gatewayPaymentId: p.gatewayPaymentId ?? null,
          gatewayRefundId: bookingRefundsEnabled ? p.gatewayRefundId ?? null : null,
          refundedAmount:
            bookingRefundsEnabled && p.refundedAmount !== null && p.refundedAmount !== undefined
              ? Number(p.refundedAmount).toFixed(2)
              : null,
          refundStatus: bookingRefundsEnabled
            ? normalizePaymentRefundStatus(p.refundStatus)
            : null,
          refundedAt: bookingRefundsEnabled ? p.refundedAt ?? null : null,
          base_amount: taxableSubtotal.toFixed(2),
          gst_amount: gstAmount.toFixed(2),
          total_amount: finalTotalPaid.toFixed(2),
          gst_mode: savedGstMode,
          user_category: userCategory,
          pass_or_booking_code: passOrBookingCode,
          facility_code: facilityCode,
          facility_name: facilityName,
          reference_details: referenceDetails,
          pricing_breakdown: pricingBreakdown,
        };
      })
    );

    const fromTimestamp = query.from_date
      ? new Date(`${query.from_date}T00:00:00.000+05:30`).getTime()
      : null;
    const toTimestamp = query.to_date
      ? new Date(`${query.to_date}T23:59:59.999+05:30`).getTime()
      : null;

    const filtered = enrichedPayments.filter((p) => {
      if (query.facility_code && p.facility_code !== query.facility_code) {
        return false;
      }
      if (query.user_category && p.user_category !== query.user_category) {
        return false;
      }
      if (fromTimestamp !== null && new Date(p.created_at).getTime() < fromTimestamp) {
        return false;
      }
      if (toTimestamp !== null && new Date(p.created_at).getTime() > toTimestamp) {
        return false;
      }
      if (query.search) {
        const q = query.search.toLowerCase();
        const matchesReceipt = String(p.receipt_no ?? '').toLowerCase().includes(q);
        const matchesAdminReceipt = String(p.member_admin_receipt_no ?? '').toLowerCase().includes(q);
        const matchesExternalRef = String(p.external_reference_no ?? '').toLowerCase().includes(q);
        const matchesGatewayOrder = String(p.gatewayOrderId ?? '').toLowerCase().includes(q);
        const matchesGatewayPay = String(p.gatewayPaymentId ?? '').toLowerCase().includes(q);
        const matchesGatewayRefund =
          bookingRefundsEnabled && String(p.gatewayRefundId ?? '').toLowerCase().includes(q);
        const matchesCode = String(p.pass_or_booking_code ?? '').toLowerCase().includes(q);
        const matchesUser =
          String(p.user?.username ?? '').toLowerCase().includes(q) ||
          String(p.user?.full_name ?? '').toLowerCase().includes(q);
        const matchesFacility =
          String(p.facility_name ?? '').toLowerCase().includes(q) ||
          String(p.facility_code ?? '').toLowerCase().includes(q);
        if (
          !matchesReceipt &&
          !matchesAdminReceipt &&
          !matchesExternalRef &&
          !matchesGatewayOrder &&
          !matchesGatewayPay &&
          !matchesGatewayRefund &&
          !matchesCode &&
          !matchesUser &&
          !matchesFacility
        ) {
          return false;
        }
      }
      return true;
    });

    if (query.format === 'csv') {
      const headers = [
        'receipt_no',
        'booking_or_pass_ref',
        'created_at',
        'member_name',
        'member_username',
        'user_category',
        'facility_code',
        'facility_name',
        'reference_type',
        'payment_mode',
        'gateway_provider',
        'gateway_payment_id',
        ...(bookingRefundsEnabled
          ? ['gateway_refund_id', 'refund_status', 'refunded_amount']
          : []),
        'base_fee',
        'concession_discount',
        'taxable_subtotal',
        'gst_rate_percent',
        'gst_amount',
        'final_total_paid',
        'quoted_total',
        'status',
      ];
      const rows = filtered.map((p) => {
        const isUnsettledDraft =
          p.status === PaymentStatus.FAILED || p.status === PaymentStatus.PENDING_RECONCILIATION;
        const settledTotalForCsv = isUnsettledDraft
          ? '0.00'
          : p.pricing_breakdown.final_total_paid;
        const quotedTotalForCsv = p.pricing_breakdown.final_total_paid;

        return [
          escapeCsvCell(p.receipt_no),
          escapeCsvCell(p.pass_or_booking_code ?? p.reference_id),
          escapeCsvCell(new Date(p.created_at).toISOString()),
          escapeCsvCell(p.user?.full_name ?? ''),
          escapeCsvCell(p.user?.username ?? ''),
          escapeCsvCell(p.user_category),
          escapeCsvCell(p.facility_code ?? ''),
          escapeCsvCell(p.facility_name ?? ''),
          escapeCsvCell(p.reference_type),
          escapeCsvCell(p.payment_mode),
          escapeCsvCell(p.gatewayProvider ?? ''),
          escapeCsvCell(p.gatewayPaymentId ?? ''),
          ...(bookingRefundsEnabled
            ? [
                escapeCsvCell(p.gatewayRefundId ?? ''),
                escapeCsvCell(p.refundStatus ?? 'NONE'),
                escapeCsvCell(p.refundedAmount ?? ''),
              ]
            : []),
          escapeCsvCell(p.pricing_breakdown.base_fee),
          escapeCsvCell(p.pricing_breakdown.concession_discount),
          escapeCsvCell(p.pricing_breakdown.taxable_subtotal),
          escapeCsvCell(p.pricing_breakdown.gst_rate),
          escapeCsvCell(p.pricing_breakdown.gst_amount),
          escapeCsvCell(settledTotalForCsv),
          escapeCsvCell(quotedTotalForCsv),
          escapeCsvCell(p.status),
        ].join(',');
      });

      return {
        format: 'csv' as const,
        csv: [headers.join(','), ...rows].join('\n'),
      };
    }

    const settledOnly = filtered.filter((p) => p.status === PaymentStatus.SETTLED);
    const pendingOnly = filtered.filter(
      (p) => p.status === PaymentStatus.PENDING_RECONCILIATION
    );
    const failedOrRefundedOnly = filtered.filter(
      (p) => p.status === PaymentStatus.FAILED || p.status === PaymentStatus.REFUNDED
    );

    const sumBreakdown = (
      items: typeof filtered,
      selector: (item: (typeof filtered)[number]) => number
    ) => round2(items.reduce((acc, item) => acc + selector(item), 0)).toFixed(2);

    const concessionTransactionsCount = settledOnly.filter(
      (p) => Number(p.pricing_breakdown.concession_discount) > 0
    ).length;

    const totalTaxableSubtotal = sumBreakdown(settledOnly, (p) =>
      Number(p.pricing_breakdown.taxable_subtotal)
    );
    const totalGstCollected = sumBreakdown(settledOnly, (p) =>
      Number(p.pricing_breakdown.gst_amount)
    );
    const totalRevenue = sumBreakdown(settledOnly, (p) =>
      Number(p.pricing_breakdown.final_total_paid)
    );

    const summary = {
      total_transactions: settledOnly.length,
      total_records: filtered.length,
      completed_transactions_count: settledOnly.length,
      pending_transactions_count: pendingOnly.length,
      failed_or_refunded_count: failedOrRefundedOnly.length,
      pending_amount: sumBreakdown(pendingOnly, (p) =>
        Number(p.pricing_breakdown.final_total_paid)
      ),
      total_gross_base_fee: sumBreakdown(settledOnly, (p) =>
        Number(p.pricing_breakdown.base_fee)
      ),
      total_concessions_applied: sumBreakdown(settledOnly, (p) =>
        Number(p.pricing_breakdown.concession_discount)
      ),
      concession_transactions_count: concessionTransactionsCount,
      total_base_amount: totalTaxableSubtotal,
      total_taxable_subtotal: totalTaxableSubtotal,
      total_gst_amount: totalGstCollected,
      gst_collected: totalGstCollected,
      total_revenue: totalRevenue,
      online_gateway_revenue: sumBreakdown(
        settledOnly.filter((p) => p.payment_mode === PaymentMode.ONLINE_GATEWAY),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      office_receipt_revenue: sumBreakdown(
        settledOnly.filter((p) => p.payment_mode === PaymentMode.OFFICE_RECEIPT),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      membership_revenue: sumBreakdown(
        settledOnly.filter((p) => p.reference_type === PaymentReferenceType.MEMBERSHIP),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      slot_booking_revenue: sumBreakdown(
        settledOnly.filter((p) => p.reference_type === PaymentReferenceType.SLOT_BOOKING),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      public_revenue: sumBreakdown(
        settledOnly.filter((p) => p.user_category === UserCategory.PUBLIC),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      govt_revenue: sumBreakdown(
        settledOnly.filter((p) => p.user_category === UserCategory.GOVT_PERSONNEL),
        (p) => Number(p.pricing_breakdown.final_total_paid)
      ),
      monthly_revenue: syncedMonthlyRevenue.toFixed(2),
    };

    let availableFacilities: Array<{ code: string; name: string }> = [];
    if (typeof (prisma.facility as any).findMany === 'function') {
      const facs = await prisma.facility.findMany({ orderBy: { name: 'asc' } });
      availableFacilities = facs.map((f: any) => ({
        code: String(f.code),
        name: String(f.name),
      }));
    } else {
      const seen = new Map<string, string>();
      for (const p of enrichedPayments) {
        if (p.facility_code && !seen.has(p.facility_code)) {
          seen.set(p.facility_code, p.facility_name ?? p.facility_code);
        }
      }
      availableFacilities = Array.from(seen.entries()).map(([code, name]) => ({
        code,
        name,
      }));
    }

    return {
      format: 'json' as const,
      summary,
      facilities: availableFacilities,
      payments: filtered,
    };
  }

  /**
   * GET /api/admin/reports/financial (`STAFF_ADMIN` only)
   * Aggregated revenue report grouped by facility, payment mode (`ONLINE_GATEWAY` vs `OFFICE_RECEIPT`),
   * and user category (`PUBLIC` vs `GOVT_PERSONNEL`) (supports `?format=csv` export).
   */
  static async getFinancialReport(query: FinancialReportQuery) {
    const settledPayments = await prisma.payment.findMany({
      where: {
        status: PaymentStatus.SETTLED,
        ...(query.payment_mode ? { payment_mode: query.payment_mode } : {}),
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            full_name: true,
            role: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    const fromTimestamp = query.from_date
      ? new Date(`${query.from_date}T00:00:00.000+05:30`).getTime()
      : null;
    const toTimestamp = query.to_date
      ? new Date(`${query.to_date}T23:59:59.999+05:30`).getTime()
      : null;

    // Resolve facility and user_category for each settled payment
    const resolvedItems: Array<{
      id: string;
      receipt_no: string;
      created_at: Date;
      reference_type: PaymentReferenceType;
      pass_or_booking_code: string;
      facility_code: FacilityCode;
      facility_name: string;
      payment_mode: PaymentMode;
      user_category: UserCategory;
      base_amount: number;
      gst_amount: number;
      total_amount: number;
      status: PaymentStatus;
    }> = [];

    for (const p of settledPayments) {
      const createdMs = new Date(p.created_at).getTime();
      if (fromTimestamp !== null && createdMs < fromTimestamp) continue;
      if (toTimestamp !== null && createdMs > toTimestamp) continue;

      const userCategory =
        p.user?.role === UserRole.GOVT_PERSONNEL
          ? UserCategory.GOVT_PERSONNEL
          : UserCategory.PUBLIC;

      if (query.user_category && userCategory !== query.user_category) {
        continue;
      }

      let facilityCode: FacilityCode = FacilityCode.SYNTHETIC_TRACK;
      let facilityName = 'Kannur City Police Sports Facility';
      let passOrBookingCode = p.reference_id;

      if (p.reference_type === PaymentReferenceType.MEMBERSHIP) {
        const m = await prisma.membership.findUnique({
          where: { id: p.reference_id },
          include: { facility: true },
        });
        if (m) {
          passOrBookingCode = m.pass_code;
          facilityCode = m.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;
          facilityName = m.facility?.name ?? facilityName;
        }
      } else {
        const b = await prisma.slotBooking.findUnique({
          where: { id: p.reference_id },
          include: { facility: true },
        });
        if (b) {
          passOrBookingCode = b.booking_code;
          facilityCode = b.facility?.code ?? FacilityCode.POLICE_TURF;
          facilityName = b.facility?.name ?? facilityName;
        }
      }

      if (query.facility_code && facilityCode !== query.facility_code) {
        continue;
      }

      resolvedItems.push({
        id: p.id,
        receipt_no: p.receipt_no,
        created_at: p.created_at,
        reference_type: p.reference_type,
        pass_or_booking_code: passOrBookingCode,
        facility_code: facilityCode,
        facility_name: facilityName,
        payment_mode: p.payment_mode,
        user_category: userCategory,
        base_amount: Number(p.base_amount),
        gst_amount: Number(p.gst_amount),
        total_amount: Number(p.total_amount),
        status: p.status,
      });
    }

    const aggregateGroup = (items: typeof resolvedItems) => {
      const base =
        Math.round(items.reduce((sum, i) => sum + i.base_amount, 0) * 100) / 100;
      const gst =
        Math.round(items.reduce((sum, i) => sum + i.gst_amount, 0) * 100) / 100;
      const total =
        Math.round(items.reduce((sum, i) => sum + i.total_amount, 0) * 100) / 100;
      return {
        transaction_count: items.length,
        base_amount: base.toFixed(2),
        gst_amount: gst.toFixed(2),
        total_amount: total.toFixed(2),
      };
    };

    const overallSummary = aggregateGroup(resolvedItems);

    const allFacilityCodes: FacilityCode[] = [
      FacilityCode.SYNTHETIC_TRACK,
      FacilityCode.FOOTBALL_GROUND,
      FacilityCode.POLICE_TURF,
      FacilityCode.BADMINTON_COURT,
    ];

    const byFacility: Record<
      FacilityCode,
      {
        facility_code: FacilityCode;
        transaction_count: number;
        base_amount: string;
        gst_amount: string;
        total_amount: string;
      }
    > = {} as any;

    for (const code of allFacilityCodes) {
      const groupItems = resolvedItems.filter((i) => i.facility_code === code);
      byFacility[code] = {
        facility_code: code,
        ...aggregateGroup(groupItems),
      };
    }

    const byPaymentMode = {
      [PaymentMode.ONLINE_GATEWAY]: {
        payment_mode: PaymentMode.ONLINE_GATEWAY,
        ...aggregateGroup(
          resolvedItems.filter((i) => i.payment_mode === PaymentMode.ONLINE_GATEWAY)
        ),
      },
      [PaymentMode.OFFICE_RECEIPT]: {
        payment_mode: PaymentMode.OFFICE_RECEIPT,
        ...aggregateGroup(
          resolvedItems.filter((i) => i.payment_mode === PaymentMode.OFFICE_RECEIPT)
        ),
      },
    };

    const byUserCategory = {
      [UserCategory.PUBLIC]: {
        user_category: UserCategory.PUBLIC,
        ...aggregateGroup(
          resolvedItems.filter((i) => i.user_category === UserCategory.PUBLIC)
        ),
      },
      [UserCategory.GOVT_PERSONNEL]: {
        user_category: UserCategory.GOVT_PERSONNEL,
        ...aggregateGroup(
          resolvedItems.filter((i) => i.user_category === UserCategory.GOVT_PERSONNEL)
        ),
      },
    };

    // Detailed multi-dimensional breakdown (facility + payment_mode + user_category)
    const breakdownMap = new Map<string, typeof resolvedItems>();
    for (const item of resolvedItems) {
      const key = `${item.facility_code}|${item.payment_mode}|${item.user_category}`;
      const bucket = breakdownMap.get(key) ?? [];
      bucket.push(item);
      breakdownMap.set(key, bucket);
    }

    const detailedBreakdown = Array.from(breakdownMap.entries()).map(([key, bucket]) => {
      const [facility_code, payment_mode, user_category] = key.split('|') as [
        FacilityCode,
        PaymentMode,
        UserCategory,
      ];
      return {
        facility_code,
        payment_mode,
        user_category,
        ...aggregateGroup(bucket),
      };
    });

    if (query.format === 'csv') {
      const headers = [
        'receipt_no',
        'created_at',
        'facility_code',
        'reference_type',
        'pass_or_booking_code',
        'user_category',
        'payment_mode',
        'base_amount',
        'gst_amount',
        'total_amount',
        'status',
      ];
      const rows = resolvedItems.map((item) =>
        [
          escapeCsvCell(item.receipt_no),
          escapeCsvCell(new Date(item.created_at).toISOString()),
          escapeCsvCell(item.facility_code),
          escapeCsvCell(item.reference_type),
          escapeCsvCell(item.pass_or_booking_code),
          escapeCsvCell(item.user_category),
          escapeCsvCell(item.payment_mode),
          escapeCsvCell(item.base_amount.toFixed(2)),
          escapeCsvCell(item.gst_amount.toFixed(2)),
          escapeCsvCell(item.total_amount.toFixed(2)),
          escapeCsvCell(item.status),
        ].join(',')
      );

      return {
        format: 'csv' as const,
        csv: [headers.join(','), ...rows].join('\n'),
      };
    }

    return {
      format: 'json' as const,
      report: {
        generated_at: new Date().toISOString(),
        filters: {
          from_date: query.from_date ?? null,
          to_date: query.to_date ?? null,
          facility_code: query.facility_code ?? 'ALL',
          payment_mode: query.payment_mode ?? 'ALL',
          user_category: query.user_category ?? 'ALL',
        },
        overall_summary: overallSummary,
        by_facility: byFacility,
        by_payment_mode: byPaymentMode,
        by_user_category: byUserCategory,
        detailed_breakdown: detailedBreakdown,
      },
    };
  }

  /**
   * GET /api/admin/dashboard-overview (`STAFF_ADMIN` only)
   * Returns KPI summary metrics, today's bookings schedule, and recent self-registered active members.
   */
  static async getDashboardOverview() {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const todayStr = getTodayIstDateStr(now);

    const [memberUsers, facilities, allBookings, activeBlocks, settledPayments, memberships] =
      await Promise.all([
        prisma.user.findMany({
          where: {
            role: {
              in: [UserRole.PUBLIC, UserRole.GOVT_PERSONNEL],
            },
          },
          select: {
            id: true,
            admin_receipt_no: true,
            username: true,
            full_name: true,
            email: true,
            role: true,
            account_status: true,
            govtVerificationStatus: true,
            penNumber: true,
            govtDepartment: true,
            created_at: true,
          },
          orderBy: { created_at: 'desc' },
        }),
        prisma.facility.findMany({
          orderBy: { code: 'asc' },
        }),
        prisma.slotBooking.findMany({
          include: {
            user: {
              select: {
                id: true,
                username: true,
                full_name: true,
                role: true,
              },
            },
            facility: true,
          },
          orderBy: [{ booking_date: 'desc' }, { start_time: 'asc' }],
        }),
        prisma.authorityBlock.findMany({
          where: { is_active: true },
        }),
        prisma.payment.findMany({
          where: { status: PaymentStatus.SETTLED },
        }),
        typeof (prisma as any).membership?.findMany === 'function'
          ? prisma.membership.findMany({
              include: { facility: true },
            })
          : Promise.resolve([] as any[]),
      ]);

    const todaysBookingsRaw = allBookings
      .filter(
        (b) =>
          formatDateOnly(b.booking_date) === todayStr &&
          (b as any).activity_mode !== 'TRACK_CHECKIN'
      )
      .sort((a, b) => {
        const aMins = timeToMinutes(formatDateToTime(a.start_time));
        const bMins = timeToMinutes(formatDateToTime(b.start_time));
        return aMins - bMins;
      });

    const todaysActiveBookings = todaysBookingsRaw.filter((b) => isBookingHoldActive(b, now));
    const todaysConfirmed = todaysActiveBookings.filter(
      (b) => b.status === SlotBookingStatus.CONFIRMED
    );

    const todaysBlocks = activeBlocks.filter(
      (blk) => formatDateOnly(blk.block_date) === todayStr
    );

    // Compute daily slot utilization across active hourly-bookable facilities using live managed slots
    const activeFacilities = facilities.filter(
      (f) => getFacilityOperationalStatus(f) === 'ACTIVE'
    );
    const maintenanceFacilitiesCount = facilities.filter(
      (f) => getFacilityOperationalStatus(f) === 'MAINTENANCE'
    ).length;
    const closedFacilitiesCount = facilities.filter(
      (f) => getFacilityOperationalStatus(f) === 'CLOSED'
    ).length;

    const getCourtCount = (f: any) =>
      f.court_count ?? getFacilityDefaultsByCode(f.code).court_count;
    const totalCourtsCount = facilities.reduce((sum, f) => sum + getCourtCount(f), 0);
    const activeCourtsCount = activeFacilities.reduce((sum, f) => sum + getCourtCount(f), 0);

    const hourlyFacilities = activeFacilities.filter((f: any) => {
      const mode = f.booking_mode ?? getFacilityDefaultsByCode(f.code).booking_mode;
      return mode !== 'MONTHLY_MEMBERSHIP_ONLY' && f.code !== FacilityCode.SYNTHETIC_TRACK;
    });

    let totalDailySlots = 0;
    let occupiedDailySlots = 0;

    for (const fac of hourlyFacilities) {
      const facBookings = todaysActiveBookings.filter((b) => b.facility_id === fac.id);
      const facBlocks = todaysBlocks.filter((blk) => blk.facility_id === fac.id);
      const facSlots = await getSlotsForFacilityOnDate(fac, todayStr);

      for (const slot of facSlots) {
        totalDailySlots += 1;
        const isBooked = facBookings.some((b) =>
          doTimeRangesOverlap(slot.start_time, slot.end_time, b.start_time, b.end_time)
        );
        const isBlocked =
          slot.status === 'BLOCKED_MAINTENANCE' ||
          slot.status === 'RESERVED_DEPARTMENT' ||
          facBlocks.some((blk) =>
            doTimeRangesOverlap(slot.start_time, slot.end_time, blk.start_time, blk.end_time)
          );

        if (isBooked || isBlocked) {
          occupiedDailySlots += 1;
        }
      }
    }

    const slotUtilizationRate =
      totalDailySlots > 0 ? Math.round((occupiedDailySlots / totalDailySlots) * 100) : 0;

    const syncedMonthlyRevenue = computeMonthlySettledRevenue(settledPayments);
    const totalRevenue = round2(
      settledPayments.reduce((sum, p) => sum + Number(p.total_amount ?? 0), 0)
    );
    const todaysRevenue = round2(
      settledPayments
        .filter((p) => getTodayIstDateStr(new Date(p.created_at)) === todayStr)
        .reduce((sum, p) => sum + Number(p.total_amount ?? 0), 0)
    );
    const activeTrackPassesCount = memberships.filter((m: any) => {
      if (m.facility?.code !== FacilityCode.SYNTHETIC_TRACK) return false;
      if (m.status !== MembershipStatus.ACTIVE) return false;
      const meta = resolveMembershipRenewalMeta({
        status: m.status,
        end_date: m.end_date,
      });
      return meta.renewal_status !== 'RENEWAL_NEEDED';
    }).length;

    const allHourlyFacilities = facilities.filter((f: any) => {
      const mode = f.booking_mode ?? getFacilityDefaultsByCode(f.code).booking_mode;
      return mode !== 'MONTHLY_MEMBERSHIP_ONLY' && f.code !== FacilityCode.SYNTHETIC_TRACK;
    });

    const facilityBookingsBreakdown = allHourlyFacilities.map((fac) => ({
      facility_code: fac.code,
      facility_name: fac.name,
      operational_status: getFacilityOperationalStatus(fac),
      confirmed_count: todaysConfirmed.filter((b) => b.facility_id === fac.id).length,
    }));

    const todaysBookingsFormatted = todaysActiveBookings.map((b) => ({
      id: b.id,
      booking_code: b.booking_code,
      member_name: b.user?.full_name ?? b.user?.username ?? 'Portal Member',
      member_username: b.user?.username ?? 'member',
      member_role: b.user?.role ?? UserRole.PUBLIC,
      facility_code: b.facility?.code ?? FacilityCode.POLICE_TURF,
      facility_name: b.facility?.name ?? 'Sports Facility',
      booking_date: formatDateOnly(b.booking_date),
      start_time: formatDateToTime(b.start_time),
      end_time: formatEndDateToTime(b.end_time, b.start_time),
      court_partition: b.court_partition,
      activity_mode: (b as any).activity_mode ?? undefined,
      total_amount: Number(b.total_amount).toFixed(2),
      status: b.status,
    }));

    const recentMemberSignups = memberUsers.slice(0, 8).map((u) => ({
      id: u.id,
      admin_receipt_no: (u as any).admin_receipt_no ?? null,
      username: u.username,
      full_name: u.full_name,
      email: u.email,
      role: u.role,
      account_status: u.account_status,
      govtVerificationStatus:
        (u as any).govtVerificationStatus ?? GovtVerificationStatus.NONE,
      penNumber: (u as any).penNumber ?? null,
      govtDepartment: (u as any).govtDepartment ?? null,
      created_at: u.created_at,
    }));

    const pendingOfficerApprovalsCount = memberUsers.filter(
      (u) => (u as any).govtVerificationStatus === GovtVerificationStatus.PENDING
    ).length;

    return {
      date: todayStr,
      kpis: {
        total_registered_members: memberUsers.length,
        active_members_count: memberUsers.filter(
          (u) => u.account_status === AccountStatus.ACTIVE
        ).length,
        public_members_count: memberUsers.filter((u) => u.role === UserRole.PUBLIC).length,
        govt_members_count: memberUsers.filter(
          (u) => u.role === UserRole.GOVT_PERSONNEL
        ).length,
        pending_officer_approvals_count: pendingOfficerApprovalsCount,
        todays_confirmed_bookings: todaysConfirmed.length,
        todays_total_bookings: todaysActiveBookings.length,
        active_facilities_count: activeFacilities.length,
        total_facilities_count: facilities.length,
        maintenance_facilities_count: maintenanceFacilitiesCount,
        closed_facilities_count: closedFacilitiesCount,
        active_courts_count: activeCourtsCount,
        total_courts_count: totalCourtsCount,
        bookable_courts_count: hourlyFacilities.length,
        slot_utilization_rate: slotUtilizationRate,
        todays_booked_slots_count: occupiedDailySlots,
        todays_total_slots_count: totalDailySlots,
        monthly_revenue: syncedMonthlyRevenue.toFixed(2),
        total_revenue: totalRevenue.toFixed(2),
        todays_revenue: todaysRevenue.toFixed(2),
        active_track_passes: activeTrackPassesCount,
        facility_bookings_breakdown: facilityBookingsBreakdown,
      },
      todays_bookings: todaysBookingsFormatted,
      recent_member_signups: recentMemberSignups,
    };
  }

  /**
   * GET /api/admin/bookings (`STAFF_ADMIN` only)
   * Filterable listing of all court & facility slot bookings.
   */
  static async listBookings(query: AdminBookingsQuery) {
    await releaseExpiredBookingHolds();
    const bookingRefundsEnabled = isBookingRefundsEnabled();
    if (bookingRefundsEnabled) {
      await RazorpayService.reconcilePendingRefunds().catch(() => {});
    }
    const todayStr = getTodayIstDateStr();

    const allBookings = await prisma.slotBooking.findMany({
      include: {
        user: {
          select: {
            id: true,
            username: true,
            full_name: true,
            email: true,
            role: true,
          },
        },
        facility: true,
      },
      orderBy: [{ booking_date: 'desc' }, { start_time: 'asc' }],
    });

    const filtered = allBookings.filter((b) => {
      if (query.date && formatDateOnly(b.booking_date) !== query.date) {
        return false;
      }
      if (query.facility_code && b.facility?.code !== query.facility_code) {
        return false;
      }
      if (query.status && b.status !== query.status) {
        return false;
      }
      if (query.search) {
        const q = query.search.toLowerCase();
        const matchesCode = b.booking_code.toLowerCase().includes(q);
        const matchesName = (b.user?.full_name ?? '').toLowerCase().includes(q);
        const matchesUsername = (b.user?.username ?? '').toLowerCase().includes(q);
        const matchesEmail = (b.user?.email ?? '').toLowerCase().includes(q);
        const matchesFacility = (b.facility?.name ?? '').toLowerCase().includes(q);
        if (
          !matchesCode &&
          !matchesName &&
          !matchesUsername &&
          !matchesEmail &&
          !matchesFacility
        ) {
          return false;
        }
      }
      return true;
    });

    const isHoldExpiredBooking = (b: any) =>
      b.status === SlotBookingStatus.CANCELLED &&
      b.holdExpiresAt !== null &&
      b.holdExpiresAt !== undefined;

    const summary = {
      total_bookings: allBookings.length,
      confirmed_count: allBookings.filter((b) => b.status === SlotBookingStatus.CONFIRMED).length,
      pending_payment_count: allBookings.filter(
        (b) => b.status === SlotBookingStatus.PENDING_PAYMENT
      ).length,
      cancelled_count: allBookings.filter(
        (b) =>
          (b.status === SlotBookingStatus.CANCELLED && !isHoldExpiredBooking(b)) ||
          b.status === SlotBookingStatus.REFUNDED
      ).length,
      hold_expired_count: allBookings.filter((b) => isHoldExpiredBooking(b)).length,
      todays_confirmed_count: allBookings.filter(
        (b) =>
          formatDateOnly(b.booking_date) === todayStr &&
          b.status === SlotBookingStatus.CONFIRMED
      ).length,
    };

    const bookingPaymentsList =
      typeof (prisma as any).payment?.findMany === 'function'
        ? await (prisma as any).payment.findMany({
          where: { reference_type: PaymentReferenceType.SLOT_BOOKING },
          orderBy: { created_at: 'desc' },
        })
        : [];
    const paymentByBookingId = new Map<string, any>();
    for (const bp of bookingPaymentsList) {
      const existing = paymentByBookingId.get(bp.reference_id);
      const isCurrOfficial = bp.status === 'SETTLED' || bp.status === 'REFUNDED';
      const isPrevOfficial =
        existing && (existing.status === 'SETTLED' || existing.status === 'REFUNDED');
      if (!existing || (isCurrOfficial && !isPrevOfficial)) {
        paymentByBookingId.set(bp.reference_id, bp);
      }
    }

    const formatted = filtered.map((b) => {
      const linkedPayment = paymentByBookingId.get(b.id) ?? null;
      const snapshot =
        extractSavedPricingSnapshot(b) ?? extractSavedPricingSnapshot(linkedPayment) ?? null;
      const gstMode = extractSavedGstMode((b as any).gst_mode ? b : linkedPayment);
      const totalAmountNum = round2(Number(b.total_amount ?? 0));
      const rawTotalPaid =
        (b as any).total_paid !== undefined && (b as any).total_paid !== null
          ? round2(Number((b as any).total_paid))
          : null;
      const settledPaidNum =
        linkedPayment &&
        (linkedPayment.status === PaymentStatus.SETTLED ||
          linkedPayment.status === PaymentStatus.REFUNDED)
          ? round2(Number(linkedPayment.total_paid ?? linkedPayment.total_amount ?? totalAmountNum))
          : null;
      const effectiveTotalPaidNum =
        b.status === SlotBookingStatus.CONFIRMED || b.status === SlotBookingStatus.REFUNDED
          ? settledPaidNum ??
            (rawTotalPaid !== null && (rawTotalPaid > 0 || totalAmountNum <= 0)
              ? rawTotalPaid
              : totalAmountNum)
          : rawTotalPaid !== null && rawTotalPaid > 0
            ? rawTotalPaid
            : null;

      const baseFeeStr =
        snapshot?.base_fee ?? round2(Number((b as any).base_fee ?? 0)).toFixed(2);
      const concessionDiscountStr =
        snapshot?.concession_discount ??
        round2(Number((b as any).concession_discount ?? 0)).toFixed(2);
      const taxableSubtotalStr =
        snapshot?.taxable_subtotal ??
        round2(Number((b as any).taxable_subtotal ?? totalAmountNum)).toFixed(2);
      const gstRateNum = snapshot?.gst_rate ?? round2(Number((b as any).gst_rate ?? 18));
      const gstAmountStr =
        snapshot?.gst_amount ?? round2(Number((b as any).gst_amount ?? 0)).toFixed(2);
      const securityDepositNum =
        snapshot?.security_deposit !== undefined
          ? round2(Number(snapshot.security_deposit))
          : (b as any).security_deposit !== undefined && (b as any).security_deposit !== null
            ? round2(Number((b as any).security_deposit))
            : 0;
      const admissionFeeNum =
        snapshot?.admission_fee !== undefined
          ? round2(Number(snapshot.admission_fee))
          : (b as any).admission_fee !== undefined && (b as any).admission_fee !== null
            ? round2(Number((b as any).admission_fee))
            : 0;

      const baseFeeNum = round2(Number(baseFeeStr));
      const taxableSubtotalNum = round2(Number(taxableSubtotalStr));
      const gstAmountNum = round2(Number(gstAmountStr));
      const pricingBreakdown =
        snapshot ??
        buildPricingBreakdown({
          taxableSubtotal: taxableSubtotalNum,
          standardPublicBase: baseFeeNum > taxableSubtotalNum ? baseFeeNum : null,
          gstRate: gstRateNum,
          gstMode,
          gstAmount: gstAmountNum,
          finalTotal: totalAmountNum,
          userCategory:
            b.user?.role === UserRole.GOVT_PERSONNEL
              ? UserCategory.GOVT_PERSONNEL
              : UserCategory.PUBLIC,
          securityDeposit: securityDepositNum,
          admissionFee: admissionFeeNum,
        });

      return {
        id: b.id,
        booking_code: b.booking_code,
        member_name: b.user?.full_name ?? b.user?.username ?? 'Portal Member',
        member_username: b.user?.username ?? 'member',
        member_email: b.user?.email ?? null,
        member_role: b.user?.role ?? UserRole.PUBLIC,
        facility_code: b.facility?.code ?? FacilityCode.POLICE_TURF,
        facility_name: b.facility?.name ?? 'Sports Facility',
        booking_date: formatDateOnly(b.booking_date),
        start_time: formatDateToTime(b.start_time),
        end_time: formatEndDateToTime(b.end_time, b.start_time),
        court_partition: b.court_partition,
        activity_mode: (b as any).activity_mode ?? undefined,
        is_hold_expired: isHoldExpiredBooking(b),
        base_fee: baseFeeStr,
        concession_discount: concessionDiscountStr,
        taxable_subtotal: taxableSubtotalStr,
        gst_rate: gstRateNum,
        gst_mode: gstMode,
        gst_amount: gstAmountStr,
        security_deposit: securityDepositNum.toFixed(2),
        admission_fee: admissionFeeNum.toFixed(2),
        total_amount: totalAmountNum.toFixed(2),
        total_paid: effectiveTotalPaidNum !== null ? effectiveTotalPaidNum.toFixed(2) : null,
        pricing_breakdown: pricingBreakdown,
        status: b.status,
        receipt_no: linkedPayment?.receipt_no ?? null,
        gateway_provider: linkedPayment?.gatewayProvider ?? null,
        gateway_payment_id: linkedPayment?.gatewayPaymentId ?? null,
        gateway_refund_id: bookingRefundsEnabled
          ? linkedPayment?.gatewayRefundId ?? null
          : null,
        refund_status: bookingRefundsEnabled
          ? linkedPayment
            ? normalizePaymentRefundStatus(linkedPayment.refundStatus)
            : 'NONE'
          : null,
        refunded_amount:
          bookingRefundsEnabled &&
          linkedPayment?.refundedAmount !== undefined &&
          linkedPayment?.refundedAmount !== null
            ? Number(linkedPayment.refundedAmount).toFixed(2)
            : null,
        refunded_at: bookingRefundsEnabled ? linkedPayment?.refundedAt ?? null : null,
        created_at: b.created_at,
      };
    });

    return {
      summary,
      bookings: formatted,
    };
  }

  /**
   * GET /api/admin/members (`STAFF_ADMIN` only)
   * Returns the active self-registered Member Directory with locked 6-digit admin_receipt_no,
   * IST-aware subscription renewal status, renewal fee preview, and bookings/pass summaries.
   */
  static async listMembers(query: AdminMembersQuery) {
    const [memberUsers, allBookings, allMemberships, allTariffs] = await Promise.all([
      prisma.user.findMany({
        where: {
          role: {
            in: [UserRole.PUBLIC, UserRole.GOVT_PERSONNEL],
          },
        },
        select: {
          id: true,
          admin_receipt_no: true,
          username: true,
          full_name: true,
          email: true,
          role: true,
          account_status: true,
          govtVerificationStatus: true,
          penNumber: true,
          govtDepartment: true,
          govtReviewNote: true,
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
          must_change_password: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
      }),
      prisma.slotBooking.findMany({
        select: {
          user_id: true,
          status: true,
        },
      }),
      prisma.membership.findMany({
        include: {
          facility: true,
        },
        orderBy: { created_at: 'desc' },
      }),
      typeof (prisma as any).tariff?.findMany === 'function'
        ? prisma.tariff.findMany({ where: { is_active: true } })
        : Promise.resolve([]),
    ]);

    const enriched = memberUsers.map((u) => {
      const confirmedBookings = allBookings.filter(
        (b) => b.user_id === u.id && b.status === SlotBookingStatus.CONFIRMED
      ).length;
      const userMemberships = allMemberships.filter((m) => m.user_id === u.id);
      const primaryPass = selectPrimaryMembershipForRenewal(userMemberships);
      const activePass = userMemberships.find(
        (m) =>
          m.status === MembershipStatus.ACTIVE &&
          resolveMembershipRenewalMeta({ status: m.status, end_date: m.end_date }).renewal_status !==
          'RENEWAL_NEEDED'
      );

      let renewalFeePreview: Record<string, unknown> | null = null;
      if (
        primaryPass &&
        (primaryPass.status === MembershipStatus.ACTIVE ||
          primaryPass.status === MembershipStatus.EXPIRED)
      ) {
        const facTariffs = (allTariffs as any[]).filter(
          (t) => t.facility_id === primaryPass.facility_id
        );
        const pricing = computeOfficialRenewalPricing({
          facility: primaryPass.facility,
          tariffs: facTariffs,
          userRole: u.role,
          isPoliceWaiver: Boolean((primaryPass as any).is_police_waiver),
          durationMonths: primaryPass.duration_months,
        });
        const window = computeRenewalValidityWindow({
          facilityCode: primaryPass.facility?.code,
          durationMonths: primaryPass.duration_months,
          status: primaryPass.status,
          startDate: primaryPass.start_date,
          endDate: primaryPass.end_date,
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
        id: u.id,
        admin_receipt_no: (u as any).admin_receipt_no ?? null,
        username: u.username,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        account_status: u.account_status,
        govtVerificationStatus:
          (u as any).govtVerificationStatus ?? GovtVerificationStatus.NONE,
        govt_verification_status:
          (u as any).govtVerificationStatus ?? GovtVerificationStatus.NONE,
        penNumber: (u as any).penNumber ?? null,
        pen_number: (u as any).penNumber ?? null,
        govtDepartment: (u as any).govtDepartment ?? null,
        govt_department: (u as any).govtDepartment ?? null,
        govtReviewNote: (u as any).govtReviewNote ?? null,
        gender: u.gender ?? null,
        date_of_birth: u.date_of_birth ?? null,
        parent_name: u.parent_name ?? null,
        present_address: u.present_address ?? null,
        city_locality: u.city_locality ?? null,
        pin_code: u.pin_code ?? null,
        permanent_address: u.permanent_address ?? null,
        designation: u.designation ?? null,
        office_address: u.office_address ?? null,
        track_purpose: u.track_purpose ?? null,
        is_registered_sportsperson: Boolean(u.is_registered_sportsperson),
        sport_discipline: u.sport_discipline ?? null,
        association_details: u.association_details ?? null,
        must_change_password: Boolean(u.must_change_password),
        created_at: u.created_at,
        confirmed_bookings_count: confirmedBookings,
        active_pass_code: activePass?.pass_code ?? null,
        active_pass_plan: activePass
          ? getOfficialRenewalPlanSpec(activePass.facility?.code, activePass.duration_months, {
            respectExplicitDuration: true,
          }).planLabel
          : null,
        membership_id: primaryPass?.id ?? null,
        membership_pass_code: primaryPass?.pass_code ?? null,
        membership_status: primaryPass?.status ?? null,
        membership_facility_code: primaryPass?.facility?.code ?? null,
        membership_facility_name: primaryPass?.facility?.name ?? null,
        membership_duration_months: primaryPass?.duration_months ?? null,
        membership_session_window: primaryPass?.session_window ?? null,
        membership_is_police_waiver: Boolean((primaryPass as any)?.is_police_waiver),
        valid_until: primaryPass?._renewal.valid_until ?? null,
        renewal_status: primaryPass?._renewal.renewal_status ?? null,
        days_remaining: primaryPass?._renewal.days_remaining ?? null,
        days_overdue: primaryPass?._renewal.days_overdue ?? 0,
        renewal_fee_preview: renewalFeePreview,
      };
    });

    const filtered = enriched.filter((m) => {
      if (query.role && m.role !== query.role) return false;
      if (query.account_status && m.account_status !== query.account_status) return false;
      if (query.gender && m.gender !== query.gender) return false;
      if (query.renewal_status && m.renewal_status !== query.renewal_status) return false;
      if (query.search) {
        const q = query.search.toLowerCase();
        const matchesReceipt = String(m.admin_receipt_no ?? '').toLowerCase().includes(q);
        const matchesName = m.full_name.toLowerCase().includes(q);
        const matchesUsername = m.username.toLowerCase().includes(q);
        const matchesEmail = (m.email ?? '').toLowerCase().includes(q);
        const matchesPen = String(m.penNumber ?? '').toLowerCase().includes(q);
        const matchesDepartment = String(m.govtDepartment ?? '').toLowerCase().includes(q);
        const matchesPass =
          (m.active_pass_code ?? '').toLowerCase().includes(q) ||
          (m.membership_pass_code ?? '').toLowerCase().includes(q);
        const matchesLocality = (m.city_locality ?? '').toLowerCase().includes(q);
        const matchesAddress = (m.present_address ?? '').toLowerCase().includes(q);
        const matchesPin = (m.pin_code ?? '').toLowerCase().includes(q);
        const matchesDesignation = (m.designation ?? '').toLowerCase().includes(q);
        if (
          !matchesReceipt &&
          !matchesName &&
          !matchesUsername &&
          !matchesEmail &&
          !matchesPen &&
          !matchesDepartment &&
          !matchesPass &&
          !matchesLocality &&
          !matchesAddress &&
          !matchesPin &&
          !matchesDesignation
        ) {
          return false;
        }
      }
      return true;
    });

    const renewalNeededCount = enriched.filter((m) => m.renewal_status === 'RENEWAL_NEEDED').length;
    const expiringSoonCount = enriched.filter((m) => m.renewal_status === 'EXPIRING_SOON').length;

    return {
      summary: {
        total_members: memberUsers.length,
        active_count: memberUsers.filter((u) => u.account_status === AccountStatus.ACTIVE)
          .length,
        public_count: memberUsers.filter((u) => u.role === UserRole.PUBLIC).length,
        govt_count: memberUsers.filter((u) => u.role === UserRole.GOVT_PERSONNEL).length,
        active_track_passes: allMemberships.filter(
          (m) =>
            m.status === MembershipStatus.ACTIVE &&
            resolveMembershipRenewalMeta({ status: m.status, end_date: m.end_date })
              .renewal_status !== 'RENEWAL_NEEDED'
        ).length,
        renewal_needed_count: renewalNeededCount,
        expiring_soon_count: expiringSoonCount,
      },
      members: filtered,
    };
  }

  /**
   * POST /api/admin/memberships/:membershipId/renew (`STAFF_ADMIN` only)
   * Renews an EXISTING member's subscription in place for Department UPI (On-Site QR) or Cash (Counter):
   * - Never duplicates user, membership row, or locked 6-digit `admin_receipt_no`
   * - Extends validity cleanly (+6 months Track / +1 month Badminton): from today IST if expired, or from existing `valid_until` if renewing early
   * - Applies official District Order renewal tariff + GST (strictly ZERO duplicate admission fee)
   * - Inserts a SETTLED payment ledger entry referencing locked `admin_receipt_no`
   * - Appends an immutable `ADMIN_MEMBERSHIP_RENEWED` entry to `audit_logs`
   */
  static async renewMembershipOnSite(
    membershipId: string,
    officer: AuthenticatedUser,
    input: RenewMembershipOnSiteInput,
    ipAddress: string
  ) {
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

      if (
        existing.status !== MembershipStatus.ACTIVE &&
        existing.status !== MembershipStatus.EXPIRED
      ) {
        throw new AppError(
          `Membership '${existing.pass_code}' in '${existing.status}' state cannot be renewed on-site. Only ACTIVE or EXPIRED subscriptions are eligible for renewal.`,
          400,
          'MEMBERSHIP_NOT_ELIGIBLE_FOR_RENEWAL'
        );
      }

      const targetUser = existing.user;
      if (!targetUser) {
        throw new AppError('Associated member account not found.', 404, 'USER_NOT_FOUND');
      }

      const lockedAdminReceiptNo: string = String((targetUser as any).admin_receipt_no ?? '');
      const facilityTariffs =
        typeof tx.tariff?.findMany === 'function'
          ? await tx.tariff.findMany({
            where: { facility_id: existing.facility_id, is_active: true },
          })
          : [];

      const pricing = computeOfficialRenewalPricing({
        facility: existing.facility,
        tariffs: facilityTariffs,
        userRole: targetUser.role,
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

      const snapshotCols = toPersistedPricingSnapshot(
        pricing.pricing_breakdown,
        pricing.gst_mode
      );

      // Allocate next consecutive GST-compliant receipt ID (distinct per renewal, while user's locked admin_receipt_no stays unchanged)
      const paymentReceiptNo = await generateUnifiedGstReceiptId(tx);

      const cleanRefNo = input.reference_no?.trim() || null;
      const cleanNotes = input.notes?.trim() || null;
      const paymentChannelLabel = formatOnSitePaymentMethodLabel(input.payment_method);

      const createdPayment = await tx.payment.create({
        data: {
          receipt_no: paymentReceiptNo,
          member_admin_receipt_no: lockedAdminReceiptNo || null,
          reference_type: PaymentReferenceType.MEMBERSHIP,
          reference_id: existing.id,
          user_id: existing.user_id,
          payment_mode: PaymentMode.OFFICE_RECEIPT,
          payment_channel: input.payment_method,
          external_reference_no: cleanRefNo,
          notes: cleanNotes,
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
          recorded_by_officer_id: officer.id,
        },
      });

      const renewalRemarks = [
        `Renewed on-site via ${paymentChannelLabel}`,
        cleanRefNo ? `Ref: ${cleanRefNo}` : null,
        cleanNotes || null,
      ]
        .filter(Boolean)
        .join(' · ');

      // Update EXISTING membership record in place — zero duplicate membership rows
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
          reviewed_by_officer_id: officer.id,
          officer_remarks: renewalRemarks,
        },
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
            },
          },
        },
      });

      return {
        previousStatus: existing.status,
        targetUser,
        lockedAdminReceiptNo,
        pricing,
        window,
        cleanRefNo,
        cleanNotes,
        paymentChannelLabel,
        createdPayment,
        updatedMembership,
      };
    };

    const txResult =
      typeof (prisma as any).$transaction === 'function'
        ? await prisma.$transaction(async (tx) => runTx(tx))
        : await runTx(prisma);

    const {
      previousStatus,
      targetUser,
      lockedAdminReceiptNo,
      pricing,
      window,
      cleanRefNo,
      cleanNotes,
      paymentChannelLabel,
      createdPayment,
      updatedMembership,
    } = txResult;

    const freshRenewalMeta = resolveMembershipRenewalMeta({
      status: updatedMembership.status,
      end_date: updatedMembership.end_date,
    });

    const auditReason =
      cleanNotes ||
      `On-site ${pricing.plan_label} renewal settled via ${paymentChannelLabel}${cleanRefNo ? ` (Ref: ${cleanRefNo})` : ''}. Valid until ${window.newValidUntilStr}.`;

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'ADMIN_MEMBERSHIP_RENEWED',
      actionDescription: `Officer '${officer.username}' renewed ${pricing.plan_label} (${updatedMembership.pass_code}) for '${targetUser.full_name}' (Locked Receipt #${lockedAdminReceiptNo}) via ${paymentChannelLabel} — INR ${pricing.pricing_breakdown.final_total_paid}. Validity: ${window.oldValidUntilStr ?? 'N/A'} -> ${window.newValidUntilStr}.`,
      targetRefId: lockedAdminReceiptNo || updatedMembership.pass_code,
      details: {
        officer_id: officer.id,
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'PAYMENT',
        member_id: targetUser.id,
        member_name: targetUser.full_name,
        username: targetUser.username,
        admin_receipt_no: lockedAdminReceiptNo,
        membership_id: updatedMembership.id,
        pass_code: updatedMembership.pass_code,
        pass_or_booking_code: updatedMembership.pass_code,
        facility_code: pricing.facility_code,
        facility_name: updatedMembership.facility?.name ?? pricing.plan_label,
        plan_label: pricing.plan_label,
        duration_months: window.renewalDurationMonths,
        payment_id: createdPayment.id,
        receipt_no: createdPayment.receipt_no,
        payment_receipt_no: createdPayment.receipt_no,
        payment_mode: PaymentMode.OFFICE_RECEIPT,
        payment_method: input.payment_method,
        payment_method_label: paymentChannelLabel,
        reference_no: cleanRefNo,
        notes: cleanNotes,
        base_fee: pricing.pricing_breakdown.base_fee,
        concession_discount: pricing.pricing_breakdown.concession_discount,
        taxable_subtotal: pricing.pricing_breakdown.taxable_subtotal,
        gst_rate: pricing.pricing_breakdown.gst_rate,
        gst_mode: pricing.gst_mode,
        gst_amount: pricing.pricing_breakdown.gst_amount,
        admission_fee: '0.00',
        amount: pricing.pricing_breakdown.final_total_paid,
        total_amount: pricing.pricing_breakdown.final_total_paid,
        previous_status: previousStatus,
        new_status: MembershipStatus.ACTIVE,
        old_valid_until: window.oldValidUntilStr,
        new_valid_until: window.newValidUntilStr,
        reason: auditReason,
      },
      ipAddress,
    });

    return {
      membership: {
        ...updatedMembership,
        admin_receipt_no: lockedAdminReceiptNo,
        valid_until: freshRenewalMeta.valid_until,
        renewal_status: freshRenewalMeta.renewal_status,
        days_remaining: freshRenewalMeta.days_remaining,
        days_overdue: freshRenewalMeta.days_overdue,
        gst_mode: pricing.gst_mode,
        pricing_breakdown: pricing.pricing_breakdown,
      },
      payment: {
        ...createdPayment,
        member_admin_receipt_no: lockedAdminReceiptNo,
        payment_channel: input.payment_method,
        payment_channel_label: paymentChannelLabel,
        user_category: pricing.user_category,
        gst_mode: pricing.gst_mode,
        pass_or_booking_code: updatedMembership.pass_code,
        facility_code: pricing.facility_code,
        facility_name: updatedMembership.facility?.name ?? pricing.plan_label,
        pricing_breakdown: pricing.pricing_breakdown,
      },
      renewal: {
        admin_receipt_no: lockedAdminReceiptNo,
        membership_id: updatedMembership.id,
        pass_code: updatedMembership.pass_code,
        plan_label: pricing.plan_label,
        duration_months: window.renewalDurationMonths,
        payment_method: input.payment_method,
        payment_method_label: paymentChannelLabel,
        payment_receipt_no: createdPayment.receipt_no,
        reference_no: cleanRefNo,
        notes: cleanNotes,
        old_valid_until: window.oldValidUntilStr,
        new_valid_until: window.newValidUntilStr,
        renewal_status: freshRenewalMeta.renewal_status,
        days_remaining: freshRenewalMeta.days_remaining,
        pricing_breakdown: pricing.pricing_breakdown,
      },
    };
  }

  /**
   * POST /api/admin/users/:userId/renew-membership (`STAFF_ADMIN` only)
   * Convenience user-scoped wrapper that locates the member's existing subscription
   * (or specified `membership_id`) and renews it in place.
   */
  static async renewUserMembershipOnSite(
    userId: string,
    officer: AuthenticatedUser,
    input: RenewMembershipOnSiteInput,
    ipAddress: string
  ) {
    const userMemberships = await prisma.membership.findMany({
      where: { user_id: userId },
      include: { facility: true },
      orderBy: { created_at: 'desc' },
    });

    if (userMemberships.length === 0) {
      throw new AppError(
        `No existing membership subscription found for user '${userId}'.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    const target = input.membership_id
      ? userMemberships.find((m) => m.id === input.membership_id) ?? null
      : selectPrimaryMembershipForRenewal(userMemberships);

    if (!target) {
      throw new AppError(
        `Membership '${input.membership_id}' does not belong to user '${userId}'.`,
        404,
        'MEMBERSHIP_NOT_FOUND'
      );
    }

    return AdminService.renewMembershipOnSite(target.id, officer, input, ipAddress);
  }

  /**
   * GET /api/admin/users/:userId/id-card (`STAFF_ADMIN` only)
   * Retrieves the official Member ID Card + Gate QR payload for any user via the shared
   * `MembershipsService.getUserIdCardData` helper.
   */
  static async getUserIdCard(userId: string) {
    return MembershipsService.getUserIdCardData(userId);
  }

  /**
   * GET /api/admin/facilities?date=YYYY-MM-DD (`STAFF_ADMIN` only)
   * Lists all sports facilities with pricing, operational status, and live date-based slots & booking counts.
   */
  static async listFacilitiesWithSlots(query: AdminFacilitiesQuery) {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const targetDateStr = query.date ?? getTodayIstDateStr(now);
    const targetDateObj = parseDateOnly(targetDateStr);
    const db = prisma as any;

    const [allFacilities, rawDateBookings, dateBlocks] = await Promise.all([
      db.facility.findMany({
        include: { tariffs: true },
        orderBy: { name: 'asc' },
      }),
      prisma.slotBooking.findMany({
        where: {
          booking_date: targetDateObj,
          status: {
            in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT],
          },
        },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              role: true,
            },
          },
        },
      }),
      prisma.authorityBlock.findMany({
        where: {
          block_date: targetDateObj,
          is_active: true,
        },
      }),
    ]);

    const dateBookings = rawDateBookings.filter(
      (b: any) => b.activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, now)
    );

    const enrichedAll = await Promise.all(
      allFacilities.map((fac: any) =>
        formatFacilityWithSchedule(fac, targetDateStr, dateBookings, dateBlocks)
      )
    );

    const activeFacilitiesList = enrichedAll.filter(
      (f) => f.operational_status === 'ACTIVE'
    );
    const totalSlotsToday = activeFacilitiesList.reduce(
      (sum, f) => sum + f.stats.total_slots,
      0
    );
    const bookedOrBlockedSlotsToday = activeFacilitiesList.reduce(
      (sum, f) => sum + f.stats.occupied_slots,
      0
    );

    const filtered = enrichedAll.filter((f) => {
      if (query.status && f.operational_status !== query.status) return false;
      if (query.search) {
        const q = query.search.toLowerCase();
        const matchesName = f.name.toLowerCase().includes(q);
        const matchesCat = f.category.toLowerCase().includes(q);
        const matchesCode = String(f.code).toLowerCase().includes(q);
        if (!matchesName && !matchesCat && !matchesCode) return false;
      }
      return true;
    });

    return {
      date: targetDateStr,
      summary: {
        total_facilities: enrichedAll.length,
        active_facilities: activeFacilitiesList.length,
        maintenance_facilities: enrichedAll.filter(
          (f) => f.operational_status === 'MAINTENANCE'
        ).length,
        closed_facilities: enrichedAll.filter(
          (f) => f.operational_status === 'CLOSED'
        ).length,
        total_courts: enrichedAll.reduce((sum, f) => sum + f.court_count, 0),
        active_courts: activeFacilitiesList.reduce((sum, f) => sum + f.court_count, 0),
        total_slots_today: totalSlotsToday,
        booked_or_blocked_slots_today: bookedOrBlockedSlotsToday,
        slot_utilization_rate:
          totalSlotsToday > 0
            ? Math.round((bookedOrBlockedSlotsToday / totalSlotsToday) * 100)
            : 0,
      },
      facilities: filtered,
    };
  }

  /**
   * GET /api/admin/facilities/:facilityId/schedule?date=YYYY-MM-DD (`STAFF_ADMIN` only)
   */
  static async getFacilitySchedule(facilityIdOrCode: string, dateStr?: string) {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const targetDateStr = dateStr ?? getTodayIstDateStr(now);
    const targetDateObj = parseDateOnly(targetDateStr);

    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const [rawDateBookings, dateBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDateObj,
          status: {
            in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT],
          },
        },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              role: true,
            },
          },
        },
      }),
      prisma.authorityBlock.findMany({
        where: {
          facility_id: facility.id,
          block_date: targetDateObj,
          is_active: true,
        },
      }),
    ]);

    const dateBookings = rawDateBookings.filter(
      (b: any) => b.activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, now)
    );

    const formatted = await formatFacilityWithSchedule(
      facility,
      targetDateStr,
      dateBookings,
      dateBlocks
    );

    return {
      date: targetDateStr,
      facility: formatted,
    };
  }

  /**
   * POST /api/admin/facilities (`STAFF_ADMIN` only)
   * Creates a new sports facility with tariffs and default recurring daily time slots.
   */
  static async createFacility(
    officer: AuthenticatedUser,
    input: CreateFacilityInput,
    ipAddress: string
  ) {
    const startMins = timeToMinutes(input.operating_start);
    const endMins = endTimeToMinutes(input.operating_end, startMins);
    if (endMins <= startMins) {
      throw new AppError(
        'Operating end time must be strictly after operating start time.',
        400,
        'INVALID_OPERATING_HOURS'
      );
    }
    const normalizedOperatingEnd = normalizeEndTimeString(
      input.operating_end,
      input.operating_start
    );

    const db = prisma as any;
    const baseCode = input.code ?? generateFacilityCodeFromName(input.name);
    const existingFacilities: any[] = await db.facility.findMany();

    let resolvedCode = baseCode;
    let suffix = 2;
    while (existingFacilities.some((f) => String(f.code) === resolvedCode)) {
      if (input.code) {
        throw new AppError(
          `A facility with code '${input.code}' already exists.`,
          409,
          'DUPLICATE_FACILITY_CODE'
        );
      }
      resolvedCode = `${baseCode.slice(0, 35)}_${suffix}`;
      suffix += 1;
    }

    const resolvedSlotCapacity = input.slot_capacity ?? input.max_capacity_per_slot;
    const createdFacility = await db.facility.create({
      data: {
        code: resolvedCode,
        name: input.name,
        category: input.category,
        court_count: input.court_count,
        court_unit_label: input.court_unit_label,
        operational_status: input.operational_status,
        max_capacity_per_slot: input.max_capacity_per_slot,
        slot_capacity: resolvedSlotCapacity,
        booking_mode: input.booking_mode,
        booking_lock_mode: input.booking_lock_mode ?? 'EXCLUSIVE',
        gst_mode: input.gst_mode ?? 'EXCLUSIVE',
        description: input.description,
        operating_start: parseTimeToDate(input.operating_start),
        operating_end: parseTimeToDate(normalizedOperatingEnd),
        slot_duration_mins: input.slot_duration_mins,
        daily_user_hour_cap: input.daily_user_hour_cap,
        monthly_member_cap: input.monthly_member_cap ?? null,
        is_partitionable: input.is_partitionable,
      },
    });

    const primaryBookingType: BookingType =
      input.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY'
        ? BookingType.MONTHLY_PASS
        : BookingType.FULL_COURT;

    const resolvedGstStr = round2(input.gst_percent ?? 18).toFixed(2);

    const tariffPayloads: Array<{
      facility_id: string;
      user_category: UserCategory;
      booking_type: BookingType;
      base_price: string;
      gst_percent: string;
      is_active: boolean;
    }> = [
        {
          facility_id: createdFacility.id,
          user_category: UserCategory.PUBLIC,
          booking_type: primaryBookingType,
          base_price: input.public_rate.toFixed(2),
          gst_percent: resolvedGstStr,
          is_active: true,
        },
        {
          facility_id: createdFacility.id,
          user_category: UserCategory.GOVT_PERSONNEL,
          booking_type: primaryBookingType,
          base_price: input.govt_rate.toFixed(2),
          gst_percent: resolvedGstStr,
          is_active: true,
        },
      ];

    if (input.is_partitionable) {
      if (input.half_court_public_rate !== undefined && input.half_court_public_rate !== null) {
        tariffPayloads.push({
          facility_id: createdFacility.id,
          user_category: UserCategory.PUBLIC,
          booking_type: BookingType.HALF_COURT,
          base_price: input.half_court_public_rate.toFixed(2),
          gst_percent: resolvedGstStr,
          is_active: true,
        });
      }
      if (input.half_court_govt_rate !== undefined && input.half_court_govt_rate !== null) {
        tariffPayloads.push({
          facility_id: createdFacility.id,
          user_category: UserCategory.GOVT_PERSONNEL,
          booking_type: BookingType.HALF_COURT,
          base_price: input.half_court_govt_rate.toFixed(2),
          gst_percent: resolvedGstStr,
          is_active: true,
        });
      }
    }

    for (const t of tariffPayloads) {
      await db.tariff.create({ data: t });
    }

    // Seed initial recurring daily time slots matching the facility operating hours
    const slotDelegate = getManagedSlotDelegate();
    const step = input.slot_duration_mins || 60;
    if (slotDelegate && typeof slotDelegate.create === 'function') {
      for (let current = startMins; current + step <= endMins; current += step) {
        await slotDelegate.create({
          data: {
            facility_id: createdFacility.id,
            slot_date: null,
            start_time: parseTimeToDate(minutesToTime(current)),
            end_time: parseTimeToDate(minutesToTime(current + step)),
            max_capacity: input.max_capacity_per_slot,
            status: 'OPEN',
            block_reason: null,
            court_partition: CourtPartition.FULL,
          },
        });
      }
    }

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_CREATED',
      actionDescription: `Officer '${officer.username}' created facility '${createdFacility.name}' (${createdFacility.code}) with status '${input.operational_status}'.`,
      targetRefId: createdFacility.code,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'FACILITY',
        facility_id: createdFacility.id,
        facility_code: createdFacility.code,
        facility_name: createdFacility.name,
        code: createdFacility.code,
        category: input.category,
        court_count: input.court_count,
        operational_status: input.operational_status,
        max_capacity_per_slot: input.max_capacity_per_slot,
        slot_capacity: resolvedSlotCapacity,
        gst_mode: input.gst_mode ?? 'EXCLUSIVE',
        booking_lock_mode: input.booking_lock_mode ?? 'EXCLUSIVE',
        public_rate: input.public_rate,
        govt_rate: input.govt_rate,
        gst_percent: round2(input.gst_percent ?? 18),
        reason: `Added new venue (${input.category}) • Public ₹${input.public_rate} / Govt ₹${input.govt_rate} (${input.gst_mode === 'INCLUSIVE' ? 'Incl.' : '+'} ${round2(input.gst_percent ?? 18)}% GST)`,
      },
      ipAddress,
    });

    const todayStr = getTodayIstDateStr();
    const reloaded = await findFacilityByIdOrCode(createdFacility.id);
    const formatted = await formatFacilityWithSchedule(reloaded, todayStr, [], []);

    return { facility: formatted };
  }

  /**
   * PATCH /api/admin/facilities/:id (`STAFF_ADMIN` only)
   * Updates facility name, operational status, max capacity, operating hours, and fee rates.
   */
  static async updateFacility(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: UpdateFacilityInput,
    ipAddress: string
  ) {
    const existing = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!existing) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const nextStartStr = input.operating_start ?? formatDateToTime(existing.operating_start);
    const rawNextEndStr =
      input.operating_end ??
      formatEndDateToTime(existing.operating_end, existing.operating_start);
    const nextStartMins = timeToMinutes(nextStartStr);
    const nextEndMins = endTimeToMinutes(rawNextEndStr, nextStartMins);
    if (nextEndMins <= nextStartMins) {
      throw new AppError(
        'Operating end time must be strictly after operating start time.',
        400,
        'INVALID_OPERATING_HOURS'
      );
    }
    const normalizedNextEndStr = normalizeEndTimeString(rawNextEndStr, nextStartStr);

    const defaults = getFacilityDefaultsByCode(existing.code);
    const prevMaxCap = existing.max_capacity_per_slot ?? defaults.max_capacity_per_slot;
    const prevGstMode = normalizeGstMode(existing.gst_mode);
    const prevBookingLockMode = normalizeBookingLockMode(existing.booking_lock_mode, existing.code);
    const nextBookingMode: FacilityBookingMode =
      input.booking_mode ?? existing.booking_mode ?? defaults.booking_mode;
    const nextIsPartitionable =
      input.is_partitionable !== undefined ? input.is_partitionable : Boolean(existing.is_partitionable);

    const db = prisma as any;
    const updatePayload: Record<string, unknown> = {};
    if (input.name !== undefined) updatePayload.name = input.name;
    if (input.category !== undefined) updatePayload.category = input.category;
    if (input.court_count !== undefined) updatePayload.court_count = input.court_count;
    if (input.court_unit_label !== undefined) updatePayload.court_unit_label = input.court_unit_label;
    if (input.operational_status !== undefined) {
      updatePayload.operational_status = input.operational_status;
    }
    if (input.max_capacity_per_slot !== undefined) {
      updatePayload.max_capacity_per_slot = input.max_capacity_per_slot;
      if (input.slot_capacity === undefined) {
        updatePayload.slot_capacity = input.max_capacity_per_slot;
      }
    }
    if (input.slot_capacity !== undefined) {
      updatePayload.slot_capacity = input.slot_capacity;
      if (input.max_capacity_per_slot === undefined) {
        updatePayload.max_capacity_per_slot = input.slot_capacity;
      }
    }
    if (input.operating_start !== undefined) {
      updatePayload.operating_start = parseTimeToDate(input.operating_start);
    }
    if (input.operating_end !== undefined) {
      updatePayload.operating_end = parseTimeToDate(normalizedNextEndStr);
    }
    if (input.slot_duration_mins !== undefined) {
      updatePayload.slot_duration_mins = input.slot_duration_mins;
    }
    if (input.daily_user_hour_cap !== undefined) {
      updatePayload.daily_user_hour_cap = input.daily_user_hour_cap;
    }
    if (input.monthly_member_cap !== undefined) {
      updatePayload.monthly_member_cap = input.monthly_member_cap;
    }
    if (input.is_partitionable !== undefined) {
      updatePayload.is_partitionable = input.is_partitionable;
    }
    if (input.booking_mode !== undefined) {
      updatePayload.booking_mode = input.booking_mode;
    }
    if (input.booking_lock_mode !== undefined) {
      updatePayload.booking_lock_mode = input.booking_lock_mode;
    }
    if (input.gst_mode !== undefined) {
      updatePayload.gst_mode = input.gst_mode;
    }
    if (input.description !== undefined) {
      updatePayload.description = input.description;
    }

    const updatedFacility = await db.facility.update({
      where: { id: existing.id },
      data: updatePayload,
    });

    const nextGstMode = normalizeGstMode(updatedFacility.gst_mode);
    const nextBookingLockMode = normalizeBookingLockMode(
      updatedFacility.booking_lock_mode,
      updatedFacility.code
    );
    const beforeTariffs = formatStructuredTariffRows(existing.tariffs ?? [], prevGstMode);
    const touchedTariffKeys = new Set<string>();

    const hasSixMonthTariff = beforeTariffs.some(
      (t) => t.booking_type === ('SIX_MONTH_PASS' as BookingType) && t.is_active
    );
    const primaryBookingType =
      nextBookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
        ? hasSixMonthTariff
          ? ('SIX_MONTH_PASS' as BookingType)
          : BookingType.MONTHLY_PASS
        : BookingType.FULL_COURT;

    const existingSampleGst = beforeTariffs[0]?.gst_percent ?? 18;
    const nextGstPercent =
      input.gst_percent !== undefined ? round2(input.gst_percent) : existingSampleGst;

    const upsertTariffRate = async (
      userCategory: UserCategory,
      bookingType: BookingType,
      rate: number,
      gstOverride?: number
    ) => {
      touchedTariffKeys.add(`${userCategory}|${bookingType}`);
      const existingRow = beforeTariffs.find(
        (t) => t.user_category === userCategory && t.booking_type === bookingType
      );
      const resolvedGst =
        gstOverride !== undefined
          ? round2(gstOverride)
          : existingRow?.gst_percent ?? nextGstPercent;
      await db.tariff.upsert({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: existing.id,
            user_category: userCategory,
            booking_type: bookingType,
          },
        },
        update: {
          base_price: rate.toFixed(2),
          ...(gstOverride !== undefined ? { gst_percent: resolvedGst.toFixed(2) } : {}),
          is_active: true,
        },
        create: {
          facility_id: existing.id,
          user_category: userCategory,
          booking_type: bookingType,
          base_price: rate.toFixed(2),
          gst_percent: resolvedGst.toFixed(2),
          is_active: true,
        },
      });
    };

    if (input.public_rate !== undefined) {
      await upsertTariffRate(
        UserCategory.PUBLIC,
        primaryBookingType,
        input.public_rate,
        input.gst_percent
      );
    }
    if (input.govt_rate !== undefined) {
      await upsertTariffRate(
        UserCategory.GOVT_PERSONNEL,
        primaryBookingType,
        input.govt_rate,
        input.gst_percent
      );
    }
    if (nextIsPartitionable) {
      if (input.half_court_public_rate !== undefined && input.half_court_public_rate !== null) {
        await upsertTariffRate(
          UserCategory.PUBLIC,
          BookingType.HALF_COURT,
          input.half_court_public_rate,
          input.gst_percent
        );
      }
      if (input.half_court_govt_rate !== undefined && input.half_court_govt_rate !== null) {
        await upsertTariffRate(
          UserCategory.GOVT_PERSONNEL,
          BookingType.HALF_COURT,
          input.half_court_govt_rate,
          input.gst_percent
        );
      }
    }

    // If gst_percent was updated via FacilityFormDrawer, propagate it to any remaining active tariff rows on this facility
    if (input.gst_percent !== undefined) {
      const gstFormatted = round2(input.gst_percent).toFixed(2);
      for (const existingRow of beforeTariffs) {
        const key = `${existingRow.user_category}|${existingRow.booking_type}`;
        if (!touchedTariffKeys.has(key) && existingRow.is_active) {
          touchedTariffKeys.add(key);
          await db.tariff.update({
            where: { id: existingRow.id },
            data: { gst_percent: gstFormatted },
          });
        }
      }
    }

    // Propagate updated facility default max capacity to standard slots that matched previous default
    const incomingSlotCap = input.slot_capacity ?? input.max_capacity_per_slot;
    if (incomingSlotCap !== undefined && incomingSlotCap !== prevMaxCap) {
      const slotDelegate = getManagedSlotDelegate();
      if (slotDelegate && typeof slotDelegate.findMany === 'function') {
        const facSlots: FacilitySlotRecord[] = await slotDelegate.findMany({
          where: { facility_id: existing.id },
        });
        for (const s of facSlots) {
          if (s.max_capacity === prevMaxCap) {
            await slotDelegate.update({
              where: { id: s.id },
              data: { max_capacity: incomingSlotCap },
            });
          }
        }
      }
    }

    const refreshedForDiff = await findFacilityByIdOrCode(existing.id);
    const afterTariffs = formatStructuredTariffRows(refreshedForDiff?.tariffs ?? [], nextGstMode);
    const {
      changes: tariffChanges,
      tierDiffs,
      summaryText: tariffDiffSummary,
    } = buildTariffDiffs(beforeTariffs, afterTariffs, touchedTariffKeys);

    const pricingSummaryParts: string[] = [];
    if (input.public_rate !== undefined) pricingSummaryParts.push(`Public ₹${input.public_rate}`);
    if (input.govt_rate !== undefined) pricingSummaryParts.push(`Govt ₹${input.govt_rate}`);
    if (input.gst_percent !== undefined) pricingSummaryParts.push(`GST ${round2(input.gst_percent)}%`);
    if (prevGstMode !== nextGstMode) {
      pricingSummaryParts.push(`GST Mode ${prevGstMode} → ${nextGstMode}`);
    }
    if (prevBookingLockMode !== nextBookingLockMode) {
      pricingSummaryParts.push(`Lock Mode ${prevBookingLockMode} → ${nextBookingLockMode}`);
    }
    if (input.half_court_public_rate !== undefined && input.half_court_public_rate !== null) {
      pricingSummaryParts.push(`Half Public ₹${input.half_court_public_rate}`);
    }
    if (input.half_court_govt_rate !== undefined && input.half_court_govt_rate !== null) {
      pricingSummaryParts.push(`Half Govt ₹${input.half_court_govt_rate}`);
    }
    const updateReason =
      input.revision_reason?.trim() ||
      (tariffChanges.length > 0
        ? `Updated ${Object.keys(input).join(', ')} (${tariffDiffSummary}${prevGstMode !== nextGstMode ? ` | GST Mode ${prevGstMode} → ${nextGstMode}` : ''})`
        : pricingSummaryParts.length > 0
          ? `Updated ${Object.keys(input).join(', ')} (${pricingSummaryParts.join(' / ')})`
          : `Updated facility configuration (${Object.keys(input).join(', ')})`);

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_UPDATED',
      actionDescription: `Officer '${officer.username}' updated facility '${updatedFacility.name}' (${updatedFacility.code}).`,
      targetRefId: updatedFacility.code,
      details: {
        officer_id: officer.id,
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'FACILITY',
        facility_id: existing.id,
        facility_code: updatedFacility.code,
        facility_name: updatedFacility.name,
        updated_fields: Object.keys(input),
        operational_status: getFacilityOperationalStatus(updatedFacility),
        ...(input.public_rate !== undefined ? { public_rate: input.public_rate } : {}),
        ...(input.govt_rate !== undefined ? { govt_rate: input.govt_rate } : {}),
        ...(input.gst_percent !== undefined ? { gst_percent: round2(input.gst_percent) } : {}),
        ...(input.gst_mode !== undefined
          ? {
            old_gst_mode: prevGstMode,
            new_gst_mode: nextGstMode,
            gst_mode: nextGstMode,
          }
          : {}),
        ...(input.booking_lock_mode !== undefined
          ? {
            old_booking_lock_mode: prevBookingLockMode,
            new_booking_lock_mode: nextBookingLockMode,
          }
          : {}),
        ...(input.revision_reason?.trim()
          ? { revision_reason: input.revision_reason.trim() }
          : {}),
        ...(tariffChanges.length > 0 ? { tariff_changes: tariffChanges, tier_diffs: tierDiffs } : {}),
        reason: updateReason,
      } as unknown as Prisma.InputJsonValue,
      ipAddress,
    });

    const todayStr = getTodayIstDateStr();
    const todayDateObj = parseDateOnly(todayStr);
    const [reloaded, dateBookings, dateBlocks] = await Promise.all([
      Promise.resolve(refreshedForDiff),
      prisma.slotBooking.findMany({
        where: {
          facility_id: existing.id,
          booking_date: todayDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: existing.id, block_date: todayDateObj, is_active: true },
      }),
    ]);

    const formatted = await formatFacilityWithSchedule(
      reloaded,
      todayStr,
      dateBookings,
      dateBlocks
    );
    return { facility: formatted };
  }

  /**
   * GET /api/admin/facilities/:facilityId/tariffs (`STAFF_ADMIN` only)
   * Returns all structured tariff rows and pricing summary for a facility.
   */
  static async getFacilityTariffs(facilityIdOrCode: string) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const defaults = getFacilityDefaultsByCode(facility.code);
    const gstMode = normalizeGstMode(facility.gst_mode);
    const structuredTariffs = formatStructuredTariffRows(facility.tariffs ?? [], gstMode);

    return {
      facility: {
        id: facility.id,
        code: facility.code,
        name: facility.name,
        category: facility.category ?? defaults.category,
        operational_status: getFacilityOperationalStatus(facility),
        gst_mode: gstMode,
        is_partitionable: Boolean(facility.is_partitionable),
        booking_mode: (facility.booking_mode ?? defaults.booking_mode) as FacilityBookingMode,
      },
      pricing: formatFacilityPricing(facility, facility.tariffs ?? []),
      tariffs: structuredTariffs,
    };
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/tariffs (`STAFF_ADMIN` only)
   * Atomically updates one or more tariff rows (base fees & GST %) and/or facility GST billing mode,
   * recording an immutable Audit Log entry with exact before-and-after diffs and revision reason.
   */
  static async updateFacilityTariffs(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: UpdateFacilityTariffsInput,
    ipAddress: string
  ) {
    const existing = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!existing) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const incomingTariffs = input.tariffs ?? [];

    if (
      !existing.is_partitionable &&
      incomingTariffs.some((row) => row.booking_type === BookingType.HALF_COURT)
    ) {
      throw new AppError(
        `Facility '${existing.code}' is not partitionable and does not support HALF_COURT tariffs.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    const prevGstMode = normalizeGstMode(existing.gst_mode);
    const nextGstMode = input.gst_mode ? normalizeGstMode(input.gst_mode) : prevGstMode;
    const gstModeChanged = prevGstMode !== nextGstMode;

    const beforeTariffs = formatStructuredTariffRows(existing.tariffs ?? [], prevGstMode);
    const touchedKeys = new Set<string>();

    const runAtomicUpsert = async (tx: any) => {
      if (input.gst_mode !== undefined) {
        await tx.facility.update({
          where: { id: existing.id },
          data: { gst_mode: nextGstMode },
        });
      }

      for (const row of incomingTariffs) {
        const key = `${row.user_category}|${row.booking_type}`;
        touchedKeys.add(key);

        const basePriceStr = round2(row.base_price).toFixed(2);
        const gstPercentStr = round2(row.gst_percent).toFixed(2);

        await tx.tariff.upsert({
          where: {
            uq_tariff_facility_category_type: {
              facility_id: existing.id,
              user_category: row.user_category,
              booking_type: row.booking_type,
            },
          },
          update: {
            base_price: basePriceStr,
            gst_percent: gstPercentStr,
            is_active: row.is_active ?? true,
          },
          create: {
            facility_id: existing.id,
            user_category: row.user_category,
            booking_type: row.booking_type,
            base_price: basePriceStr,
            gst_percent: gstPercentStr,
            is_active: row.is_active ?? true,
          },
        });
      }
    };

    if (typeof (prisma as any).$transaction === 'function') {
      await (prisma as any).$transaction(async (tx: any) => runAtomicUpsert(tx));
    } else {
      await runAtomicUpsert(prisma as any);
    }

    const reloaded = await findFacilityByIdOrCode(existing.id);
    const afterTariffs = formatStructuredTariffRows(reloaded?.tariffs ?? [], nextGstMode);
    const { changes, tierDiffs, summaryText: rawSummaryText } = buildTariffDiffs(
      beforeTariffs,
      afterTariffs,
      touchedKeys
    );

    const summaryText = gstModeChanged
      ? changes.length > 0
        ? `${rawSummaryText} | GST Mode: ${prevGstMode} → ${nextGstMode}`
        : `GST Mode: ${prevGstMode} → ${nextGstMode}`
      : rawSummaryText;

    const revisionReason = input.revision_reason?.trim() || null;
    const timestampIso = new Date().toISOString();

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_TARIFF_UPDATED',
      actionDescription: `Officer '${officer.username}' revised tariffs for '${existing.name}' (${existing.code}): ${summaryText}.${revisionReason ? ` Reason: ${revisionReason}` : ''}`,
      targetRefId: existing.code,
      details: {
        officer_id: officer.id,
        officer_username: officer.username,
        officer_role: officer.role,
        revised_at: timestampIso,
        target_entity: 'FACILITY',
        facility_id: existing.id,
        facility_code: existing.code,
        facility_name: existing.name,
        old_gst_mode: prevGstMode,
        new_gst_mode: nextGstMode,
        gst_mode_changed: gstModeChanged,
        changed_tiers: tierDiffs.map((td) => td.booking_type),
        tier_diffs: tierDiffs,
        tariff_changes: changes,
        before_tariffs: beforeTariffs,
        after_tariffs: afterTariffs,
        revision_reason: revisionReason,
        reason: revisionReason || summaryText,
      } as unknown as Prisma.InputJsonValue,
      ipAddress,
    });

    const todayStr = getTodayIstDateStr();
    const todayDateObj = parseDateOnly(todayStr);
    const [dateBookings, dateBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: existing.id,
          booking_date: todayDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: existing.id, block_date: todayDateObj, is_active: true },
      }),
    ]);

    const formatted = await formatFacilityWithSchedule(
      reloaded,
      todayStr,
      dateBookings,
      dateBlocks
    );

    return {
      facility: formatted,
      pricing: formatted.pricing,
      tariffs: afterTariffs,
      changes,
      tier_diffs: tierDiffs,
      revision_reason: revisionReason,
    };
  }

  /**
   * PATCH /api/admin/facilities/:id/status (`STAFF_ADMIN` only)
   * Quick-toggles a facility's operational status (ACTIVE | MAINTENANCE | CLOSED).
   */
  static async updateFacilityStatus(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: UpdateFacilityStatusInput,
    ipAddress: string
  ) {
    const existing = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!existing) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const previousStatus = getFacilityOperationalStatus(existing);
    const db = prisma as any;
    const updatedFacility = await db.facility.update({
      where: { id: existing.id },
      data: { operational_status: input.operational_status },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_STATUS_UPDATED',
      actionDescription: `Officer '${officer.username}' changed operational status of '${updatedFacility.name}' from '${previousStatus}' to '${input.operational_status}'.${input.reason ? ` Reason: ${input.reason}` : ''}`,
      targetRefId: updatedFacility.code,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'FACILITY',
        facility_id: existing.id,
        facility_code: updatedFacility.code,
        facility_name: updatedFacility.name,
        previous_status: previousStatus,
        new_status: input.operational_status,
        reason:
          input.reason?.trim() ||
          `Operational status changed from ${previousStatus} to ${input.operational_status}`,
      },
      ipAddress,
    });

    const todayStr = getTodayIstDateStr();
    const todayDateObj = parseDateOnly(todayStr);
    const [reloaded, dateBookings, dateBlocks] = await Promise.all([
      findFacilityByIdOrCode(existing.id),
      prisma.slotBooking.findMany({
        where: {
          facility_id: existing.id,
          booking_date: todayDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: existing.id, block_date: todayDateObj, is_active: true },
      }),
    ]);

    const formatted = await formatFacilityWithSchedule(
      reloaded,
      todayStr,
      dateBookings,
      dateBlocks
    );
    return { facility: formatted };
  }

  /**
   * POST /api/admin/facilities/:facilityId/slots (`STAFF_ADMIN` only)
   * Creates a new time slot for the selected facility.
   */
  static async createFacilitySlot(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: CreateFacilitySlotInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const startMins = timeToMinutes(input.start_time);
    const endMins = endTimeToMinutes(input.end_time, startMins);
    if (endMins <= startMins) {
      throw new AppError(
        'Slot end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }
    const normalizedEndTime = normalizeEndTimeString(input.end_time, input.start_time);

    const slotDate = input.slot_date ?? null;
    if (slotDate) {
      parseDateOnly(slotDate);
    }

    const slotDelegate = getManagedSlotDelegate();
    if (!slotDelegate || typeof slotDelegate.create !== 'function') {
      throw new AppError(
        'Managed slot storage is not initialized.',
        500,
        'SLOT_STORAGE_UNAVAILABLE'
      );
    }

    const startTimeDate = parseTimeToDate(input.start_time);
    const endTimeDate = parseTimeToDate(normalizedEndTime);

    const existingSlots: FacilitySlotRecord[] = await slotDelegate.findMany({
      where: { facility_id: facility.id },
    });

    const conflictingSlot = existingSlots.find((s) => {
      const sameScope =
        s.slot_date === null || slotDate === null || s.slot_date === slotDate;
      return sameScope && doTimeRangesOverlap(startTimeDate, endTimeDate, s.start_time, s.end_time);
    });

    if (conflictingSlot) {
      throw new AppError(
        `A time slot (${formatDateToTime(conflictingSlot.start_time)} - ${formatEndDateToTime(conflictingSlot.end_time, conflictingSlot.start_time)}) already overlaps the requested window (${input.start_time} - ${normalizedEndTime}).`,
        409,
        'DUPLICATE_SLOT_WINDOW'
      );
    }

    const defaults = getFacilityDefaultsByCode(facility.code);
    const maxCapacity =
      input.max_capacity ?? facility.max_capacity_per_slot ?? defaults.max_capacity_per_slot;

    // Reject half-court overrides (weekday or weekend) on non-partitionable venues with HTTP 400
    if (
      !facility.is_partitionable &&
      ((input.half_court_public_override !== undefined &&
        input.half_court_public_override !== null) ||
        (input.half_court_govt_override !== undefined &&
          input.half_court_govt_override !== null) ||
        (input.weekend_half_court_public_override !== undefined &&
          input.weekend_half_court_public_override !== null) ||
        (input.weekend_half_court_govt_override !== undefined &&
          input.weekend_half_court_govt_override !== null))
    ) {
      throw new AppError(
        `Facility '${facility.code}' is not partitionable and does not support half-court slot rate overrides.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    const toNullableRateStr = (val: number | null | undefined): string | null =>
      val === undefined || val === null ? null : round2(val).toFixed(2);

    const createdSlot: FacilitySlotRecord = await slotDelegate.create({
      data: {
        facility_id: facility.id,
        slot_date: slotDate,
        start_time: startTimeDate,
        end_time: endTimeDate,
        max_capacity: maxCapacity,
        status: input.status,
        block_reason:
          input.status === 'OPEN'
            ? null
            : input.block_reason?.trim() ||
            (input.status === 'BLOCKED_MAINTENANCE'
              ? 'Scheduled facility maintenance'
              : 'Reserved for Kannur City Police department'),
        court_partition: input.court_partition,
        pricing_tier_label: input.pricing_tier_label ?? null,
        public_rate_override: toNullableRateStr(input.public_rate_override),
        govt_rate_override: toNullableRateStr(input.govt_rate_override),
        half_court_public_override: facility.is_partitionable
          ? toNullableRateStr(input.half_court_public_override)
          : null,
        half_court_govt_override: facility.is_partitionable
          ? toNullableRateStr(input.half_court_govt_override)
          : null,
        weekend_public_rate_override: toNullableRateStr(input.weekend_public_rate_override),
        weekend_govt_rate_override: toNullableRateStr(input.weekend_govt_rate_override),
        weekend_half_court_public_override: facility.is_partitionable
          ? toNullableRateStr(input.weekend_half_court_public_override)
          : null,
        weekend_half_court_govt_override: facility.is_partitionable
          ? toNullableRateStr(input.weekend_half_court_govt_override)
          : null,
      },
    });

    const baseRates = extractFacilityBaseTariffRates(facility, facility.tariffs ?? []);
    const baseResolved = resolveEffectiveSlotPricing(null, baseRates);
    const createdResolved = resolveEffectiveSlotPricing(createdSlot, baseRates);

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_SLOT_CREATED',
      actionDescription: `Officer '${officer.username}' created time slot ${input.start_time}-${normalizedEndTime} (cap: ${maxCapacity}) on '${facility.name}'.`,
      targetRefId: createdSlot.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        slot_id: createdSlot.id,
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        slot_date: slotDate,
        start_time: input.start_time,
        end_time: normalizedEndTime,
        max_capacity: maxCapacity,
        status: input.status,
        block_reason: createdSlot.block_reason,
        pricing_tier_label: createdResolved.pricing_tier_label,
        effective_public_rate: createdResolved.effective_public_rate,
        effective_govt_rate: createdResolved.effective_govt_rate,
        reason:
          createdSlot.block_reason ||
          `Created ${slotDate ? `date-specific (${slotDate})` : 'recurring daily'} slot ${input.start_time}-${normalizedEndTime} with max capacity ${maxCapacity}.`,
      },
      ipAddress,
    });

    if (createdResolved.is_custom_slot_price || createdResolved.has_weekend_override) {
      const revisionReason = input.revision_reason?.trim() || null;
      const windowLabel = `${input.start_time}-${normalizedEndTime}`;
      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'SLOT_PRICING_UPDATED',
        actionDescription: `Officer '${officer.username}' configured custom pricing for slot ${windowLabel} on '${facility.name}' (${facility.code}): ${createdResolved.pricing_tier_label ?? 'Custom Rate'} — Public ₹${baseResolved.effective_public_rate} → ₹${createdResolved.effective_public_rate}, Govt ₹${baseResolved.effective_govt_rate} → ₹${createdResolved.effective_govt_rate}${createdResolved.has_weekend_override ? `, Weekend Public ₹${createdResolved.effective_weekend_public_rate} / Govt ₹${createdResolved.effective_weekend_govt_rate}` : ''}.${revisionReason ? ` Reason: ${revisionReason}` : ''}`,
        targetRefId: facility.code,
        details: {
          officer_id: officer.id,
          officer_username: officer.username,
          officer_role: officer.role,
          revised_at: new Date().toISOString(),
          target_entity: 'SLOT',
          facility_id: facility.id,
          facility_code: facility.code,
          facility_name: facility.name,
          update_mode: 'SINGLE_SLOT',
          slot_id: createdSlot.id,
          start_time: input.start_time,
          end_time: normalizedEndTime,
          pricing_tier_label: createdResolved.pricing_tier_label,
          affected_slots_count: 1,
          affected_slot_windows: [windowLabel],
          slot_pricing_diffs: [
            {
              slot_id: createdSlot.id,
              start_time: input.start_time,
              end_time: normalizedEndTime,
              before: {
                pricing_tier_label: null,
                is_custom_slot_price: false,
                has_weekend_override: false,
                effective_public_rate: baseResolved.effective_public_rate,
                effective_govt_rate: baseResolved.effective_govt_rate,
                effective_half_court_public_rate: baseResolved.effective_half_court_public_rate,
                effective_half_court_govt_rate: baseResolved.effective_half_court_govt_rate,
                effective_weekend_public_rate: baseResolved.effective_weekend_public_rate,
                effective_weekend_govt_rate: baseResolved.effective_weekend_govt_rate,
                effective_weekend_half_court_public_rate:
                  baseResolved.effective_weekend_half_court_public_rate,
                effective_weekend_half_court_govt_rate:
                  baseResolved.effective_weekend_half_court_govt_rate,
              },
              after: {
                pricing_tier_label: createdResolved.pricing_tier_label,
                is_custom_slot_price: createdResolved.is_custom_slot_price,
                has_weekend_override: createdResolved.has_weekend_override,
                effective_public_rate: createdResolved.effective_public_rate,
                effective_govt_rate: createdResolved.effective_govt_rate,
                effective_half_court_public_rate: createdResolved.effective_half_court_public_rate,
                effective_half_court_govt_rate: createdResolved.effective_half_court_govt_rate,
                effective_weekend_public_rate: createdResolved.effective_weekend_public_rate,
                effective_weekend_govt_rate: createdResolved.effective_weekend_govt_rate,
                effective_weekend_half_court_public_rate:
                  createdResolved.effective_weekend_half_court_public_rate,
                effective_weekend_half_court_govt_rate:
                  createdResolved.effective_weekend_half_court_govt_rate,
              },
            },
          ],
          revision_reason: revisionReason,
          reason:
            revisionReason ||
            `Set ${createdResolved.pricing_tier_label ?? 'custom slot pricing'} on ${windowLabel} (Public ₹${createdResolved.effective_public_rate} / Govt ₹${createdResolved.effective_govt_rate})`,
        } as unknown as Prisma.InputJsonValue,
        ipAddress,
      });
    }

    const targetDateStr = slotDate ?? getTodayIstDateStr();
    const targetDateObj = parseDateOnly(targetDateStr);
    const [dateBookings, dateBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: facility.id, block_date: targetDateObj, is_active: true },
      }),
    ]);

    return {
      slot: buildEnrichedFacilitySlot(
        createdSlot,
        facility,
        dateBookings,
        dateBlocks,
        targetDateStr
      ),
    };
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/:slotId (`STAFF_ADMIN` only)
   * Edits time slot timing, capacity, or status.
   */
  static async updateFacilitySlot(
    facilityIdOrCode: string,
    slotId: string,
    officer: AuthenticatedUser,
    input: UpdateFacilitySlotInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const slotDelegate = getManagedSlotDelegate();
    const existingSlot: FacilitySlotRecord | null = slotDelegate
      ? await slotDelegate.findUnique({ where: { id: slotId } })
      : null;

    if (!existingSlot || existingSlot.facility_id !== facility.id) {
      throw new AppError(`Time slot '${slotId}' not found.`, 404, 'SLOT_NOT_FOUND');
    }

    const nextStartStr = input.start_time ?? formatDateToTime(existingSlot.start_time);
    const rawNextEndStr =
      input.end_time ?? formatEndDateToTime(existingSlot.end_time, existingSlot.start_time);
    const nextStartMins = timeToMinutes(nextStartStr);
    const nextEndMins = endTimeToMinutes(rawNextEndStr, nextStartMins);
    if (nextEndMins <= nextStartMins) {
      throw new AppError(
        'Slot end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }
    const nextEndStr = normalizeEndTimeString(rawNextEndStr, nextStartStr);

    const nextStartDate = parseTimeToDate(nextStartStr);
    const nextEndDate = parseTimeToDate(nextEndStr);

    const siblingSlots: FacilitySlotRecord[] = await slotDelegate.findMany({
      where: { facility_id: facility.id },
    });

    const overlapOther = siblingSlots.find((s) => {
      if (s.id === existingSlot.id) return false;
      const sameScope =
        s.slot_date === null ||
        existingSlot.slot_date === null ||
        s.slot_date === existingSlot.slot_date;
      return sameScope && doTimeRangesOverlap(nextStartDate, nextEndDate, s.start_time, s.end_time);
    });

    if (overlapOther) {
      throw new AppError(
        `Updated timing (${nextStartStr} - ${nextEndStr}) overlaps existing slot (${formatDateToTime(overlapOther.start_time)} - ${formatEndDateToTime(overlapOther.end_time, overlapOther.start_time)}).`,
        409,
        'SLOT_TIME_OVERLAP'
      );
    }

    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const targetDateStr = input.date ?? existingSlot.slot_date ?? getTodayIstDateStr(now);
    const targetDateObj = parseDateOnly(targetDateStr);

    const activeDateBookings = await prisma.slotBooking.findMany({
      where: {
        facility_id: facility.id,
        booking_date: targetDateObj,
        status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
      },
      include: {
        user: { select: { id: true, username: true, full_name: true, role: true } },
      },
    });

    const currentSlotBookings = activeDateBookings.filter(
      (b) =>
        (b as any).activity_mode !== 'TRACK_CHECKIN' &&
        isBookingHoldActive(b, now) &&
        doTimeRangesOverlap(existingSlot.start_time, existingSlot.end_time, b.start_time, b.end_time)
    );

    if (
      input.max_capacity !== undefined &&
      input.max_capacity < currentSlotBookings.length
    ) {
      throw new AppError(
        `Cannot reduce capacity to ${input.max_capacity}: ${currentSlotBookings.length} active booking(s) already exist on ${targetDateStr}.`,
        409,
        'CAPACITY_BELOW_ACTIVE_BOOKINGS'
      );
    }

    // Reject half-court overrides (weekday or weekend) on non-partitionable venues with HTTP 400
    if (
      !facility.is_partitionable &&
      ((input.half_court_public_override !== undefined &&
        input.half_court_public_override !== null) ||
        (input.half_court_govt_override !== undefined &&
          input.half_court_govt_override !== null) ||
        (input.weekend_half_court_public_override !== undefined &&
          input.weekend_half_court_public_override !== null) ||
        (input.weekend_half_court_govt_override !== undefined &&
          input.weekend_half_court_govt_override !== null))
    ) {
      throw new AppError(
        `Facility '${facility.code}' is not partitionable and does not support half-court slot rate overrides.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    const baseRates = extractFacilityBaseTariffRates(facility, facility.tariffs ?? []);
    const beforeResolved: ResolvedSlotPricing = resolveEffectiveSlotPricing(existingSlot, baseRates);

    const nextStatus: ManagedSlotStatus = input.status ?? existingSlot.status;
    const nextReason =
      nextStatus === 'OPEN'
        ? null
        : input.block_reason !== undefined
          ? input.block_reason
          : existingSlot.block_reason;

    const toRateValue = (
      incoming: number | null | undefined,
      existingVal: string | null | undefined
    ): string | null => {
      if (incoming === undefined) return existingVal ?? null;
      if (incoming === null) return null;
      return round2(incoming).toFixed(2);
    };

    const nextPricingTierLabel = input.reset_to_base
      ? null
      : input.pricing_tier_label !== undefined
        ? input.pricing_tier_label
        : (existingSlot.pricing_tier_label ?? null);

    const nextPublicOverride = input.reset_to_base
      ? null
      : toRateValue(input.public_rate_override, existingSlot.public_rate_override);
    const nextGovtOverride = input.reset_to_base
      ? null
      : toRateValue(input.govt_rate_override, existingSlot.govt_rate_override);
    const nextHalfPublicOverride =
      !facility.is_partitionable || input.reset_to_base
        ? null
        : toRateValue(input.half_court_public_override, existingSlot.half_court_public_override);
    const nextHalfGovtOverride =
      !facility.is_partitionable || input.reset_to_base
        ? null
        : toRateValue(input.half_court_govt_override, existingSlot.half_court_govt_override);
    const nextWeekendPublicOverride = input.reset_to_base
      ? null
      : toRateValue(
        input.weekend_public_rate_override,
        existingSlot.weekend_public_rate_override
      );
    const nextWeekendGovtOverride = input.reset_to_base
      ? null
      : toRateValue(input.weekend_govt_rate_override, existingSlot.weekend_govt_rate_override);
    const nextWeekendHalfPublicOverride =
      !facility.is_partitionable || input.reset_to_base
        ? null
        : toRateValue(
          input.weekend_half_court_public_override,
          existingSlot.weekend_half_court_public_override
        );
    const nextWeekendHalfGovtOverride =
      !facility.is_partitionable || input.reset_to_base
        ? null
        : toRateValue(
          input.weekend_half_court_govt_override,
          existingSlot.weekend_half_court_govt_override
        );

    const updatedSlot: FacilitySlotRecord = await slotDelegate.update({
      where: { id: existingSlot.id },
      data: {
        start_time: nextStartDate,
        end_time: nextEndDate,
        max_capacity: input.max_capacity ?? existingSlot.max_capacity,
        status: nextStatus,
        block_reason: nextReason,
        pricing_tier_label: nextPricingTierLabel,
        public_rate_override: nextPublicOverride,
        govt_rate_override: nextGovtOverride,
        half_court_public_override: nextHalfPublicOverride,
        half_court_govt_override: nextHalfGovtOverride,
        weekend_public_rate_override: nextWeekendPublicOverride,
        weekend_govt_rate_override: nextWeekendGovtOverride,
        weekend_half_court_public_override: nextWeekendHalfPublicOverride,
        weekend_half_court_govt_override: nextWeekendHalfGovtOverride,
      },
    });

    const afterResolved: ResolvedSlotPricing = resolveEffectiveSlotPricing(updatedSlot, baseRates);

    const pricingFieldsTouched =
      Boolean(input.reset_to_base) ||
      input.pricing_tier_label !== undefined ||
      input.public_rate_override !== undefined ||
      input.govt_rate_override !== undefined ||
      input.half_court_public_override !== undefined ||
      input.half_court_govt_override !== undefined ||
      input.weekend_public_rate_override !== undefined ||
      input.weekend_govt_rate_override !== undefined ||
      input.weekend_half_court_public_override !== undefined ||
      input.weekend_half_court_govt_override !== undefined;

    const pricingActuallyChanged =
      beforeResolved.pricing_tier_label !== afterResolved.pricing_tier_label ||
      beforeResolved.effective_public_rate !== afterResolved.effective_public_rate ||
      beforeResolved.effective_govt_rate !== afterResolved.effective_govt_rate ||
      beforeResolved.effective_half_court_public_rate !==
      afterResolved.effective_half_court_public_rate ||
      beforeResolved.effective_half_court_govt_rate !==
      afterResolved.effective_half_court_govt_rate ||
      beforeResolved.effective_weekend_public_rate !==
      afterResolved.effective_weekend_public_rate ||
      beforeResolved.effective_weekend_govt_rate !==
      afterResolved.effective_weekend_govt_rate ||
      beforeResolved.effective_weekend_half_court_public_rate !==
      afterResolved.effective_weekend_half_court_public_rate ||
      beforeResolved.effective_weekend_half_court_govt_rate !==
      afterResolved.effective_weekend_half_court_govt_rate ||
      parseNullableRate(existingSlot.public_rate_override) !==
      parseNullableRate(updatedSlot.public_rate_override) ||
      parseNullableRate(existingSlot.govt_rate_override) !==
      parseNullableRate(updatedSlot.govt_rate_override) ||
      parseNullableRate(existingSlot.half_court_public_override) !==
      parseNullableRate(updatedSlot.half_court_public_override) ||
      parseNullableRate(existingSlot.half_court_govt_override) !==
      parseNullableRate(updatedSlot.half_court_govt_override) ||
      parseNullableRate(existingSlot.weekend_public_rate_override) !==
      parseNullableRate(updatedSlot.weekend_public_rate_override) ||
      parseNullableRate(existingSlot.weekend_govt_rate_override) !==
      parseNullableRate(updatedSlot.weekend_govt_rate_override) ||
      parseNullableRate(existingSlot.weekend_half_court_public_override) !==
      parseNullableRate(updatedSlot.weekend_half_court_public_override) ||
      parseNullableRate(existingSlot.weekend_half_court_govt_override) !==
      parseNullableRate(updatedSlot.weekend_half_court_govt_override);

    // If explicitly setting status to OPEN via edit drawer, also clear active blocks on targetDateStr
    if (input.status === 'OPEN') {
      const dateBlocks = await prisma.authorityBlock.findMany({
        where: { facility_id: facility.id, block_date: targetDateObj, is_active: true },
      });
      for (const blk of dateBlocks) {
        if (doTimeRangesOverlap(updatedSlot.start_time, updatedSlot.end_time, blk.start_time, blk.end_time)) {
          await prisma.authorityBlock.update({
            where: { id: blk.id },
            data: { is_active: false },
          });
        }
      }
    }

    const nonPricingFieldsChanged =
      formatDateToTime(existingSlot.start_time) !== nextStartStr ||
      formatEndDateToTime(existingSlot.end_time, existingSlot.start_time) !== nextEndStr ||
      existingSlot.max_capacity !== updatedSlot.max_capacity ||
      existingSlot.status !== updatedSlot.status ||
      (existingSlot.block_reason ?? null) !== (updatedSlot.block_reason ?? null);

    if (nonPricingFieldsChanged || !pricingFieldsTouched) {
      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'FACILITY_SLOT_UPDATED',
        actionDescription: `Officer '${officer.username}' updated time slot '${existingSlot.id}' on '${facility.name}' to ${nextStartStr}-${nextEndStr} (cap: ${updatedSlot.max_capacity}, status: ${updatedSlot.status}).`,
        targetRefId: existingSlot.id,
        details: {
          officer_username: officer.username,
          officer_role: officer.role,
          target_entity: 'SLOT',
          slot_id: existingSlot.id,
          facility_id: facility.id,
          facility_code: facility.code,
          facility_name: facility.name,
          previous_start_time: formatDateToTime(existingSlot.start_time),
          previous_end_time: formatEndDateToTime(existingSlot.end_time, existingSlot.start_time),
          previous_max_capacity: existingSlot.max_capacity,
          start_time: nextStartStr,
          end_time: nextEndStr,
          max_capacity: updatedSlot.max_capacity,
          status: updatedSlot.status,
          block_reason: updatedSlot.block_reason,
          reason:
            updatedSlot.block_reason ||
            `Updated slot to ${nextStartStr}-${nextEndStr} (capacity ${updatedSlot.max_capacity}, status ${updatedSlot.status}).`,
        },
        ipAddress,
      });
    }

    if (pricingFieldsTouched && (pricingActuallyChanged || input.reset_to_base)) {
      const revisionReason = input.revision_reason?.trim() || null;
      const windowLabel = `${nextStartStr}-${nextEndStr}`;
      const weekendChanged =
        beforeResolved.effective_weekend_public_rate !==
        afterResolved.effective_weekend_public_rate ||
        beforeResolved.effective_weekend_govt_rate !==
        afterResolved.effective_weekend_govt_rate ||
        beforeResolved.has_weekend_override !== afterResolved.has_weekend_override;
      const diffSummary = input.reset_to_base
        ? `Reset ${windowLabel} to Facility Base Tariff (Public ₹${beforeResolved.effective_public_rate} → ₹${afterResolved.effective_public_rate}, Govt ₹${beforeResolved.effective_govt_rate} → ₹${afterResolved.effective_govt_rate})`
        : `${windowLabel} (${afterResolved.pricing_tier_label ?? 'Base Tariff'}): Public ₹${beforeResolved.effective_public_rate} → ₹${afterResolved.effective_public_rate}, Govt ₹${beforeResolved.effective_govt_rate} → ₹${afterResolved.effective_govt_rate}${facility.is_partitionable &&
          (beforeResolved.effective_half_court_public_rate !==
            afterResolved.effective_half_court_public_rate ||
            beforeResolved.effective_half_court_govt_rate !==
            afterResolved.effective_half_court_govt_rate)
          ? `, Half Public ₹${beforeResolved.effective_half_court_public_rate ?? 0} → ₹${afterResolved.effective_half_court_public_rate ?? 0}, Half Govt ₹${beforeResolved.effective_half_court_govt_rate ?? 0} → ₹${afterResolved.effective_half_court_govt_rate ?? 0}`
          : ''
        }${weekendChanged
          ? `, Weekend Public ₹${beforeResolved.effective_weekend_public_rate} → ₹${afterResolved.effective_weekend_public_rate}, Weekend Govt ₹${beforeResolved.effective_weekend_govt_rate} → ₹${afterResolved.effective_weekend_govt_rate}`
          : ''
        }`;

      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'SLOT_PRICING_UPDATED',
        actionDescription: `Officer '${officer.username}' updated slot pricing on '${facility.name}' (${facility.code}): ${diffSummary}.${revisionReason ? ` Reason: ${revisionReason}` : ''}`,
        targetRefId: facility.code,
        details: {
          officer_id: officer.id,
          officer_username: officer.username,
          officer_role: officer.role,
          revised_at: new Date().toISOString(),
          target_entity: 'SLOT',
          facility_id: facility.id,
          facility_code: facility.code,
          facility_name: facility.name,
          update_mode: input.reset_to_base ? 'RESET_TO_BASE' : 'SINGLE_SLOT',
          slot_id: existingSlot.id,
          start_time: nextStartStr,
          end_time: nextEndStr,
          pricing_tier_label: afterResolved.pricing_tier_label,
          affected_slots_count: 1,
          affected_slot_windows: [windowLabel],
          slot_pricing_diffs: [
            {
              slot_id: existingSlot.id,
              start_time: nextStartStr,
              end_time: nextEndStr,
              before: {
                pricing_tier_label: beforeResolved.pricing_tier_label,
                is_custom_slot_price: beforeResolved.is_custom_slot_price,
                has_weekend_override: beforeResolved.has_weekend_override,
                effective_public_rate: beforeResolved.effective_public_rate,
                effective_govt_rate: beforeResolved.effective_govt_rate,
                effective_half_court_public_rate: beforeResolved.effective_half_court_public_rate,
                effective_half_court_govt_rate: beforeResolved.effective_half_court_govt_rate,
                effective_weekend_public_rate: beforeResolved.effective_weekend_public_rate,
                effective_weekend_govt_rate: beforeResolved.effective_weekend_govt_rate,
                effective_weekend_half_court_public_rate:
                  beforeResolved.effective_weekend_half_court_public_rate,
                effective_weekend_half_court_govt_rate:
                  beforeResolved.effective_weekend_half_court_govt_rate,
              },
              after: {
                pricing_tier_label: afterResolved.pricing_tier_label,
                is_custom_slot_price: afterResolved.is_custom_slot_price,
                has_weekend_override: afterResolved.has_weekend_override,
                effective_public_rate: afterResolved.effective_public_rate,
                effective_govt_rate: afterResolved.effective_govt_rate,
                effective_half_court_public_rate: afterResolved.effective_half_court_public_rate,
                effective_half_court_govt_rate: afterResolved.effective_half_court_govt_rate,
                effective_weekend_public_rate: afterResolved.effective_weekend_public_rate,
                effective_weekend_govt_rate: afterResolved.effective_weekend_govt_rate,
                effective_weekend_half_court_public_rate:
                  afterResolved.effective_weekend_half_court_public_rate,
                effective_weekend_half_court_govt_rate:
                  afterResolved.effective_weekend_half_court_govt_rate,
              },
            },
          ],
          revision_reason: revisionReason,
          reason: revisionReason || diffSummary,
        } as unknown as Prisma.InputJsonValue,
        ipAddress,
      });
    }

    const refreshedBlocks = await prisma.authorityBlock.findMany({
      where: { facility_id: facility.id, block_date: targetDateObj, is_active: true },
    });

    return {
      slot: buildEnrichedFacilitySlot(
        updatedSlot,
        facility,
        activeDateBookings,
        refreshedBlocks,
        targetDateStr
      ),
    };
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/pricing (`STAFF_ADMIN` only)
   * Bulk-applies a slot pricing tier + rate overrides (or resets to facility Base Tariff)
   * across selected slot IDs or a time-of-day band (MORNING | AFTERNOON | EVENING | ALL),
   * recording a single immutable `SLOT_PRICING_UPDATED` Audit Log entry with exact before -> after diffs.
   */
  static async bulkUpdateSlotPricing(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: BulkUpdateSlotPricingInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    if (
      !facility.is_partitionable &&
      !input.reset_to_base &&
      ((input.half_court_public_override !== undefined &&
        input.half_court_public_override !== null) ||
        (input.half_court_govt_override !== undefined &&
          input.half_court_govt_override !== null) ||
        (input.weekend_half_court_public_override !== undefined &&
          input.weekend_half_court_public_override !== null) ||
        (input.weekend_half_court_govt_override !== undefined &&
          input.weekend_half_court_govt_override !== null))
    ) {
      throw new AppError(
        `Facility '${facility.code}' is not partitionable and does not support half-court slot rate overrides.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    const slotDelegate = getManagedSlotDelegate();
    if (!slotDelegate || typeof slotDelegate.findMany !== 'function') {
      throw new AppError(
        'Managed slot storage is not initialized.',
        500,
        'SLOT_STORAGE_UNAVAILABLE'
      );
    }

    const targetDateStr = input.date ?? getTodayIstDateStr();
    const allFacilitySlots: FacilitySlotRecord[] = await slotDelegate.findMany({
      where: { facility_id: facility.id },
      orderBy: { start_time: 'asc' },
    });

    const matchesBand = (slot: FacilitySlotRecord, band: NonNullable<BulkUpdateSlotPricingInput['time_band']>) => {
      if (band === 'ALL') return true;
      const startHour = Number.parseInt(formatDateToTime(slot.start_time).split(':')[0] ?? '0', 10);
      if (band === 'MORNING') return startHour < 12;
      if (band === 'AFTERNOON') return startHour >= 12 && startHour < 17;
      return startHour >= 17;
    };

    const selectedIdSet = input.slot_ids ? new Set(input.slot_ids) : null;

    const targetSlots = allFacilitySlots.filter((s) => {
      if (s.slot_date !== null && s.slot_date !== targetDateStr) return false;
      if (selectedIdSet && !selectedIdSet.has(s.id)) return false;
      if (input.time_band && !matchesBand(s, input.time_band)) return false;
      return true;
    });

    if (targetSlots.length === 0) {
      throw new AppError(
        'No matching facility time slots found for the requested selection or time band.',
        404,
        'NO_MATCHING_SLOTS'
      );
    }

    const baseRates = extractFacilityBaseTariffRates(facility, facility.tariffs ?? []);

    const toRateValue = (
      incoming: number | null | undefined,
      existingVal: string | null | undefined
    ): string | null => {
      if (incoming === undefined) return existingVal ?? null;
      if (incoming === null) return null;
      return round2(incoming).toFixed(2);
    };

    const updatedRawSlots: FacilitySlotRecord[] = [];
    const slotPricingDiffs: Array<{
      slot_id: string;
      start_time: string;
      end_time: string;
      before: {
        pricing_tier_label: string | null;
        is_custom_slot_price: boolean;
        has_weekend_override: boolean;
        effective_public_rate: number;
        effective_govt_rate: number;
        effective_half_court_public_rate: number | null;
        effective_half_court_govt_rate: number | null;
        effective_weekend_public_rate: number;
        effective_weekend_govt_rate: number;
        effective_weekend_half_court_public_rate: number | null;
        effective_weekend_half_court_govt_rate: number | null;
      };
      after: {
        pricing_tier_label: string | null;
        is_custom_slot_price: boolean;
        has_weekend_override: boolean;
        effective_public_rate: number;
        effective_govt_rate: number;
        effective_half_court_public_rate: number | null;
        effective_half_court_govt_rate: number | null;
        effective_weekend_public_rate: number;
        effective_weekend_govt_rate: number;
        effective_weekend_half_court_public_rate: number | null;
        effective_weekend_half_court_govt_rate: number | null;
      };
    }> = [];

    for (const slot of targetSlots) {
      const beforeResolved = resolveEffectiveSlotPricing(slot, baseRates);
      const nextData = input.reset_to_base
        ? {
          pricing_tier_label: null,
          public_rate_override: null,
          govt_rate_override: null,
          half_court_public_override: null,
          half_court_govt_override: null,
          weekend_public_rate_override: null,
          weekend_govt_rate_override: null,
          weekend_half_court_public_override: null,
          weekend_half_court_govt_override: null,
        }
        : {
          pricing_tier_label:
            input.pricing_tier_label !== undefined
              ? input.pricing_tier_label
              : (slot.pricing_tier_label ?? null),
          public_rate_override: toRateValue(
            input.public_rate_override,
            slot.public_rate_override
          ),
          govt_rate_override: toRateValue(
            input.govt_rate_override,
            slot.govt_rate_override
          ),
          half_court_public_override: facility.is_partitionable
            ? toRateValue(input.half_court_public_override, slot.half_court_public_override)
            : null,
          half_court_govt_override: facility.is_partitionable
            ? toRateValue(input.half_court_govt_override, slot.half_court_govt_override)
            : null,
          weekend_public_rate_override: toRateValue(
            input.weekend_public_rate_override,
            slot.weekend_public_rate_override
          ),
          weekend_govt_rate_override: toRateValue(
            input.weekend_govt_rate_override,
            slot.weekend_govt_rate_override
          ),
          weekend_half_court_public_override: facility.is_partitionable
            ? toRateValue(
              input.weekend_half_court_public_override,
              slot.weekend_half_court_public_override
            )
            : null,
          weekend_half_court_govt_override: facility.is_partitionable
            ? toRateValue(
              input.weekend_half_court_govt_override,
              slot.weekend_half_court_govt_override
            )
            : null,
        };

      const savedSlot: FacilitySlotRecord = await slotDelegate.update({
        where: { id: slot.id },
        data: nextData,
      });
      updatedRawSlots.push(savedSlot);

      const afterResolved = resolveEffectiveSlotPricing(savedSlot, baseRates);
      slotPricingDiffs.push({
        slot_id: slot.id,
        start_time: formatDateToTime(slot.start_time),
        end_time: formatEndDateToTime(slot.end_time, slot.start_time),
        before: {
          pricing_tier_label: beforeResolved.pricing_tier_label,
          is_custom_slot_price: beforeResolved.is_custom_slot_price,
          has_weekend_override: beforeResolved.has_weekend_override,
          effective_public_rate: beforeResolved.effective_public_rate,
          effective_govt_rate: beforeResolved.effective_govt_rate,
          effective_half_court_public_rate: beforeResolved.effective_half_court_public_rate,
          effective_half_court_govt_rate: beforeResolved.effective_half_court_govt_rate,
          effective_weekend_public_rate: beforeResolved.effective_weekend_public_rate,
          effective_weekend_govt_rate: beforeResolved.effective_weekend_govt_rate,
          effective_weekend_half_court_public_rate:
            beforeResolved.effective_weekend_half_court_public_rate,
          effective_weekend_half_court_govt_rate:
            beforeResolved.effective_weekend_half_court_govt_rate,
        },
        after: {
          pricing_tier_label: afterResolved.pricing_tier_label,
          is_custom_slot_price: afterResolved.is_custom_slot_price,
          has_weekend_override: afterResolved.has_weekend_override,
          effective_public_rate: afterResolved.effective_public_rate,
          effective_govt_rate: afterResolved.effective_govt_rate,
          effective_half_court_public_rate: afterResolved.effective_half_court_public_rate,
          effective_half_court_govt_rate: afterResolved.effective_half_court_govt_rate,
          effective_weekend_public_rate: afterResolved.effective_weekend_public_rate,
          effective_weekend_govt_rate: afterResolved.effective_weekend_govt_rate,
          effective_weekend_half_court_public_rate:
            afterResolved.effective_weekend_half_court_public_rate,
          effective_weekend_half_court_govt_rate:
            afterResolved.effective_weekend_half_court_govt_rate,
        },
      });
    }

    const revisionReason = input.revision_reason?.trim() || null;
    const affectedWindows = slotPricingDiffs.map((d) => `${d.start_time}-${d.end_time}`);
    const firstAfter = slotPricingDiffs[0]?.after;
    const resolvedTierLabel = input.reset_to_base
      ? null
      : (input.pricing_tier_label ?? firstAfter?.pricing_tier_label ?? null);

    const summaryText = input.reset_to_base
      ? `Reset ${slotPricingDiffs.length} slot(s) (${affectedWindows[0]}${affectedWindows.length > 1 ? ` … ${affectedWindows[affectedWindows.length - 1]}` : ''}) to Facility Base Tariff (Public ₹${baseRates.public_rate}, Govt ₹${baseRates.govt_rate})`
      : `Applied ${resolvedTierLabel ?? 'Custom Pricing'} to ${slotPricingDiffs.length} slot(s) (${affectedWindows[0]}${affectedWindows.length > 1 ? ` … ${affectedWindows[affectedWindows.length - 1]}` : ''}): Public ₹${firstAfter?.effective_public_rate ?? baseRates.public_rate}, Govt ₹${firstAfter?.effective_govt_rate ?? baseRates.govt_rate}`;

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'SLOT_PRICING_UPDATED',
      actionDescription: `Officer '${officer.username}' bulk-updated slot pricing on '${facility.name}' (${facility.code}): ${summaryText}.${revisionReason ? ` Reason: ${revisionReason}` : ''}`,
      targetRefId: facility.code,
      details: {
        officer_id: officer.id,
        officer_username: officer.username,
        officer_role: officer.role,
        revised_at: new Date().toISOString(),
        target_entity: 'SLOT',
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        update_mode: input.reset_to_base
          ? 'RESET_TO_BASE'
          : input.time_band
            ? 'BULK_TIME_BAND'
            : 'BULK_SELECTED',
        time_band: input.time_band ?? null,
        pricing_tier_label: resolvedTierLabel,
        affected_slots_count: slotPricingDiffs.length,
        affected_slot_windows: affectedWindows,
        slot_pricing_diffs: slotPricingDiffs,
        revision_reason: revisionReason,
        reason: revisionReason || summaryText,
      } as unknown as Prisma.InputJsonValue,
      ipAddress,
    });

    const targetDateObj = parseDateOnly(targetDateStr);
    const [reloadedFacility, dateBookings, dateBlocks] = await Promise.all([
      findFacilityByIdOrCode(facility.id),
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: facility.id, block_date: targetDateObj, is_active: true },
      }),
    ]);

    const formattedFacility = await formatFacilityWithSchedule(
      reloadedFacility,
      targetDateStr,
      dateBookings,
      dateBlocks
    );
    const updatedSlotsFormatted = updatedRawSlots.map((slot) =>
      buildEnrichedFacilitySlot(slot, reloadedFacility, dateBookings, dateBlocks, targetDateStr)
    );

    return {
      facility: formattedFacility,
      affected_count: updatedSlotsFormatted.length,
      updated_slots: updatedSlotsFormatted,
      slot_pricing_diffs: slotPricingDiffs,
      revision_reason: revisionReason,
    };
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/:slotId/block (`STAFF_ADMIN` only)
   * Toggles block/unblock for a slot on a specific date with optional reason and block type.
   */
  static async toggleFacilitySlotBlock(
    facilityIdOrCode: string,
    slotId: string,
    officer: AuthenticatedUser,
    input: ToggleSlotBlockInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const slotDelegate = getManagedSlotDelegate();
    const slot: FacilitySlotRecord | null = slotDelegate
      ? await slotDelegate.findUnique({ where: { id: slotId } })
      : null;

    if (!slot || slot.facility_id !== facility.id) {
      throw new AppError(`Time slot '${slotId}' not found.`, 404, 'SLOT_NOT_FOUND');
    }

    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);

    const targetDateStr = input.date ?? slot.slot_date ?? getTodayIstDateStr(now);
    const targetDateObj = parseDateOnly(targetDateStr);
    const db = prisma as any;

    const existingBlocks = await prisma.authorityBlock.findMany({
      where: {
        facility_id: facility.id,
        block_date: targetDateObj,
        is_active: true,
      },
    });
    const overlappingBlocks = existingBlocks.filter((blk) =>
      doTimeRangesOverlap(slot.start_time, slot.end_time, blk.start_time, blk.end_time)
    );

    let activeBlockRecord: any = null;
    let updatedSlot: FacilitySlotRecord = slot;

    if (input.blocked) {
      const slotConflictingPartitions = getConflictingPartitions(
        slot.court_partition ?? CourtPartition.FULL
      );
      const activeBookings = await prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
      });
      const overlappingBookings = activeBookings.filter(
        (b) =>
          (b as any).activity_mode !== 'TRACK_CHECKIN' &&
          isBookingHoldActive(b, now) &&
          slotConflictingPartitions.includes(b.court_partition) &&
          doTimeRangesOverlap(slot.start_time, slot.end_time, b.start_time, b.end_time)
      );
      const overlappingConfirmed = overlappingBookings.filter(
        (b) => b.status === SlotBookingStatus.CONFIRMED
      );

      if (overlappingConfirmed.length > 0 && !input.force_override) {
        throw new AppError(
          `Cannot block slot: ${overlappingConfirmed.length} CONFIRMED booking(s) exist (${overlappingConfirmed.map((b) => b.booking_code).join(', ')}). Confirm override to cancel existing reservations.`,
          409,
          'CONFIRMED_BOOKING_CONFLICT',
          {
            conflicting_bookings: overlappingConfirmed.map((b) => ({
              id: b.id,
              booking_code: b.booking_code,
              start_time: formatDateToTime(b.start_time),
              end_time: formatEndDateToTime(b.end_time, b.start_time),
              status: b.status,
            })),
          }
        );
      }

      const bookingsToCancel = overlappingBookings.filter(
        (b) =>
          b.status === SlotBookingStatus.PENDING_PAYMENT || Boolean(input.force_override)
      );
      const overriddenBookingCodes: string[] = [];
      for (const conflict of bookingsToCancel) {
        await prisma.slotBooking.update({
          where: { id: conflict.id },
          data: { status: SlotBookingStatus.CANCELLED, holdExpiresAt: null } as any,
        });
        await RazorpayService.failUnpaidOrderDraftsForCancelledBooking(conflict.id);
        overriddenBookingCodes.push(conflict.booking_code);
      }

      // Deactivate any prior overlapping block on this date to avoid duplicate active blocks
      for (const blk of overlappingBlocks) {
        await prisma.authorityBlock.update({
          where: { id: blk.id },
          data: { is_active: false },
        });
      }

      const resolvedReason =
        input.reason?.trim() ||
        (input.block_status === 'BLOCKED_MAINTENANCE'
          ? 'Scheduled facility maintenance'
          : 'Reserved for Kannur City Police department');

      activeBlockRecord = await db.authorityBlock.create({
        data: {
          facility_id: facility.id,
          block_date: targetDateObj,
          start_time: slot.start_time,
          end_time: slot.end_time,
          court_partition: slot.court_partition ?? CourtPartition.FULL,
          internal_reason: resolvedReason,
          block_type: input.block_status,
          created_by_officer_id: officer.id,
          is_active: true,
        },
      });

      if (slot.slot_date === targetDateStr) {
        updatedSlot = await slotDelegate.update({
          where: { id: slot.id },
          data: {
            status: input.block_status,
            block_reason: resolvedReason,
          },
        });
      }

      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'FACILITY_SLOT_BLOCKED',
        actionDescription: `Officer '${officer.username}' marked slot ${formatDateToTime(slot.start_time)}-${formatEndDateToTime(slot.end_time, slot.start_time)} on '${facility.name}' (${targetDateStr}) as ${input.block_status}. Reason: ${resolvedReason}`,
        targetRefId: slot.id,
        details: {
          officer_username: officer.username,
          officer_role: officer.role,
          target_entity: 'SLOT',
          slot_id: slot.id,
          block_id: activeBlockRecord.id,
          facility_id: facility.id,
          facility_code: facility.code,
          facility_name: facility.name,
          date: targetDateStr,
          start_time: formatDateToTime(slot.start_time),
          end_time: formatEndDateToTime(slot.end_time, slot.start_time),
          block_type: input.block_status,
          block_status: input.block_status,
          reason: resolvedReason,
          force_override: input.force_override,
          overridden_bookings: overriddenBookingCodes,
        },
        ipAddress,
      });

      for (const conflict of bookingsToCancel) {
        await recordAuditLog({
          officerId: officer.id,
          actionCategory: 'BOOKING_BLOCK_OVERRIDE',
          actionDescription: `Booking '${conflict.booking_code}' on '${facility.name}' (${targetDateStr}) was cancelled due to an official authority slot block.`,
          targetRefId: conflict.booking_code,
          details: {
            officer_username: officer.username,
            officer_role: officer.role,
            target_entity: 'SLOT',
            booking_id: conflict.id,
            booking_code: conflict.booking_code,
            block_id: activeBlockRecord.id,
            slot_id: slot.id,
            facility_code: facility.code,
            facility_name: facility.name,
            date: targetDateStr,
            overridden_bookings: [conflict.booking_code],
          },
          ipAddress,
        });
      }
    } else {
      const previousBlockType =
        overlappingBlocks.length > 0
          ? inferBlockType(overlappingBlocks[0])
          : slot.status !== 'OPEN'
            ? slot.status
            : null;
      const previousBlockReason =
        overlappingBlocks[0]?.internal_reason ?? slot.block_reason ?? null;

      for (const blk of overlappingBlocks) {
        await prisma.authorityBlock.update({
          where: { id: blk.id },
          data: { is_active: false },
        });
      }

      if (slot.slot_date === targetDateStr && slot.status !== 'OPEN') {
        updatedSlot = await slotDelegate.update({
          where: { id: slot.id },
          data: { status: 'OPEN', block_reason: null },
        });
      }

      const unblockReason =
        input.reason?.trim() ||
        (previousBlockReason
          ? `Cleared block (${previousBlockReason}) and reopened slot.`
          : 'Time slot unblocked and reopened for bookings.');

      await recordAuditLog({
        officerId: officer.id,
        actionCategory: 'FACILITY_SLOT_UNBLOCKED',
        actionDescription: `Officer '${officer.username}' unblocked slot ${formatDateToTime(slot.start_time)}-${formatEndDateToTime(slot.end_time, slot.start_time)} on '${facility.name}' (${targetDateStr}).`,
        targetRefId: slot.id,
        details: {
          officer_username: officer.username,
          officer_role: officer.role,
          target_entity: 'SLOT',
          slot_id: slot.id,
          facility_id: facility.id,
          facility_code: facility.code,
          facility_name: facility.name,
          date: targetDateStr,
          start_time: formatDateToTime(slot.start_time),
          end_time: formatEndDateToTime(slot.end_time, slot.start_time),
          previous_block_type: previousBlockType,
          previous_reason: previousBlockReason,
          deactivated_blocks: overlappingBlocks.map((b) => b.id),
          reason: unblockReason,
        },
        ipAddress,
      });
    }

    const [dateBookings, dateBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDateObj,
          status: { in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT] },
        },
        include: {
          user: { select: { id: true, username: true, full_name: true, role: true } },
        },
      }),
      prisma.authorityBlock.findMany({
        where: { facility_id: facility.id, block_date: targetDateObj, is_active: true },
      }),
    ]);

    return {
      slot: buildEnrichedFacilitySlot(
        updatedSlot,
        facility,
        dateBookings,
        dateBlocks,
        targetDateStr
      ),
      authority_block: activeBlockRecord,
    };
  }

  /**
   * DELETE /api/admin/facilities/:facilityId/slots/:slotId (`STAFF_ADMIN` only)
   * Deletes a time slot if and only if no active (CONFIRMED / PENDING_PAYMENT) bookings exist on it.
   */
  static async deleteFacilitySlot(
    facilityIdOrCode: string,
    slotId: string,
    officer: AuthenticatedUser,
    ipAddress: string,
    dateStr?: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const slotDelegate = getManagedSlotDelegate();
    const slot: FacilitySlotRecord | null = slotDelegate
      ? await slotDelegate.findUnique({ where: { id: slotId } })
      : null;

    if (!slot || slot.facility_id !== facility.id) {
      throw new AppError(`Time slot '${slotId}' not found.`, 404, 'SLOT_NOT_FOUND');
    }

    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);

    const activeFacilityBookings = await prisma.slotBooking.findMany({
      where: {
        facility_id: facility.id,
        status: {
          in: [SlotBookingStatus.CONFIRMED, SlotBookingStatus.PENDING_PAYMENT],
        },
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            full_name: true,
          },
        },
      },
    });

    const overlappingActiveBookings = activeFacilityBookings.filter((b) => {
      if ((b as any).activity_mode === 'TRACK_CHECKIN' || !isBookingHoldActive(b, now)) {
        return false;
      }
      if (slot.slot_date && formatDateOnly(b.booking_date) !== slot.slot_date) {
        return false;
      }
      return doTimeRangesOverlap(slot.start_time, slot.end_time, b.start_time, b.end_time);
    });

    if (overlappingActiveBookings.length > 0) {
      throw new AppError(
        `Cannot delete time slot (${formatDateToTime(slot.start_time)} - ${formatEndDateToTime(slot.end_time, slot.start_time)}): ${overlappingActiveBookings.length} active booking(s) exist (${overlappingActiveBookings.map((b) => b.booking_code).join(', ')}).`,
        409,
        'SLOT_HAS_ACTIVE_BOOKINGS',
        {
          active_bookings_count: overlappingActiveBookings.length,
          bookings: overlappingActiveBookings.map((b) => ({
            id: b.id,
            booking_code: b.booking_code,
            booking_date: formatDateOnly(b.booking_date),
            member_name: b.user?.full_name ?? b.user?.username ?? 'Portal Member',
            status: b.status,
          })),
        }
      );
    }

    await slotDelegate.delete({ where: { id: slot.id } });

    // Deactivate active blocks attached to the deleted slot window on target date (if any)
    const cleanupDateStr = slot.slot_date ?? dateStr ?? getTodayIstDateStr();
    const cleanupDateObj = parseDateOnly(cleanupDateStr);
    const activeBlocks = await prisma.authorityBlock.findMany({
      where: {
        facility_id: facility.id,
        block_date: cleanupDateObj,
        is_active: true,
      },
    });
    for (const blk of activeBlocks) {
      if (doTimeRangesOverlap(slot.start_time, slot.end_time, blk.start_time, blk.end_time)) {
        await prisma.authorityBlock.update({
          where: { id: blk.id },
          data: { is_active: false },
        });
      }
    }

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_SLOT_DELETED',
      actionDescription: `Officer '${officer.username}' deleted time slot ${formatDateToTime(slot.start_time)}-${formatEndDateToTime(slot.end_time, slot.start_time)} from '${facility.name}'.`,
      targetRefId: slot.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        deleted_slot_id: slot.id,
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        start_time: formatDateToTime(slot.start_time),
        end_time: formatEndDateToTime(slot.end_time, slot.start_time),
        slot_date: slot.slot_date,
        reason: `Removed unbooked time slot ${formatDateToTime(slot.start_time)}-${formatEndDateToTime(slot.end_time, slot.start_time)} from ${facility.name}.`,
      },
      ipAddress,
    });

    return {
      deleted_slot_id: slot.id,
      facility_id: facility.id,
    };
  }

  /**
   * GET /api/admin/facilities/:facilityId/weekly-blocks (`STAFF_ADMIN` only)
   * Lists all recurring weekly schedule blocks for a facility.
   */
  static async listWeeklyBlocks(facilityIdOrCode: string) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const delegate = getWeeklyBlockDelegate();
    const blocks: any[] =
      delegate && typeof delegate.findMany === 'function'
        ? await delegate.findMany({
          where: { facility_id: facility.id },
          orderBy: [{ day_of_week: 'asc' }, { start_time: 'asc' }],
        })
        : [];

    return {
      facility_id: facility.id,
      facility_code: facility.code,
      facility_name: facility.name,
      weekly_blocks: blocks.map(formatWeeklyBlock),
    };
  }

  /**
   * POST /api/admin/facilities/:facilityId/weekly-blocks (`STAFF_ADMIN` only)
   * Creates a recurring weekly schedule block (e.g., Friday morning parade) and writes an Audit Log entry.
   */
  static async createWeeklyBlock(
    facilityIdOrCode: string,
    officer: AuthenticatedUser,
    input: CreateWeeklyBlockInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const startMins = timeToMinutes(input.start_time);
    const endMins = endTimeToMinutes(input.end_time, startMins);
    if (endMins <= startMins) {
      throw new AppError(
        'Weekly block end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }
    const normalizedEndTime = normalizeEndTimeString(input.end_time, input.start_time);

    const delegate = getWeeklyBlockDelegate();
    if (!delegate || typeof delegate.create !== 'function') {
      throw new AppError(
        'Weekly block storage is not initialized.',
        500,
        'WEEKLY_BLOCK_STORAGE_UNAVAILABLE'
      );
    }

    const created = await delegate.create({
      data: {
        facility_id: facility.id,
        day_of_week: input.day_of_week,
        start_time: parseTimeToDate(input.start_time),
        end_time: parseTimeToDate(normalizedEndTime),
        public_label: input.public_label,
        is_active: input.is_active ?? true,
      },
    });

    const formatted = formatWeeklyBlock(created);
    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_WEEKLY_BLOCK_CREATED',
      actionDescription: `Officer '${officer.username}' added recurring weekly block on '${facility.name}' (${facility.code}): ${formatted.day_label} ${formatted.start_time}-${formatted.end_time} — ${formatted.public_label}.`,
      targetRefId: created.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        weekly_block_id: created.id,
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        day_of_week: formatted.day_of_week,
        day_label: formatted.day_label,
        start_time: formatted.start_time,
        end_time: formatted.end_time,
        public_label: formatted.public_label,
        is_active: formatted.is_active,
        reason: `Added recurring ${formatted.day_label} ${formatted.start_time}-${formatted.end_time} block: ${formatted.public_label}`,
      },
      ipAddress,
    });

    return { weekly_block: formatted };
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/weekly-blocks/:blockId (`STAFF_ADMIN` only)
   * Toggles active state or updates timing/label of a recurring weekly block and logs in Audit Log.
   */
  static async updateWeeklyBlock(
    facilityIdOrCode: string,
    blockId: string,
    officer: AuthenticatedUser,
    input: UpdateWeeklyBlockInput,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const delegate = getWeeklyBlockDelegate();
    const existing = delegate ? await delegate.findUnique({ where: { id: blockId } }) : null;
    if (!existing || existing.facility_id !== facility.id) {
      throw new AppError(`Weekly block '${blockId}' not found.`, 404, 'WEEKLY_BLOCK_NOT_FOUND');
    }

    const nextStartStr = input.start_time ?? formatDateToTime(existing.start_time);
    const rawNextEndStr =
      input.end_time ?? formatEndDateToTime(existing.end_time, existing.start_time);
    const nextStartMins = timeToMinutes(nextStartStr);
    const nextEndMins = endTimeToMinutes(rawNextEndStr, nextStartMins);
    if (nextEndMins <= nextStartMins) {
      throw new AppError(
        'Weekly block end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }
    const normalizedNextEnd = normalizeEndTimeString(rawNextEndStr, nextStartStr);

    const updated = await delegate.update({
      where: { id: existing.id },
      data: {
        ...(input.day_of_week !== undefined ? { day_of_week: input.day_of_week } : {}),
        ...(input.start_time !== undefined ? { start_time: parseTimeToDate(input.start_time) } : {}),
        ...(input.end_time !== undefined ? { end_time: parseTimeToDate(normalizedNextEnd) } : {}),
        ...(input.public_label !== undefined ? { public_label: input.public_label } : {}),
        ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
      },
    });

    const formatted = formatWeeklyBlock(updated);
    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_WEEKLY_BLOCK_UPDATED',
      actionDescription: `Officer '${officer.username}' updated recurring weekly block on '${facility.name}' (${facility.code}): ${formatted.day_label} ${formatted.start_time}-${formatted.end_time} (active: ${formatted.is_active}).`,
      targetRefId: existing.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        weekly_block_id: existing.id,
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        previous_is_active: Boolean(existing.is_active),
        is_active: formatted.is_active,
        day_of_week: formatted.day_of_week,
        day_label: formatted.day_label,
        start_time: formatted.start_time,
        end_time: formatted.end_time,
        public_label: formatted.public_label,
        reason: `Updated recurring ${formatted.day_label} ${formatted.start_time}-${formatted.end_time} block (${formatted.is_active ? 'Active' : 'Paused'}): ${formatted.public_label}`,
      },
      ipAddress,
    });

    return { weekly_block: formatted };
  }

  /**
   * DELETE /api/admin/facilities/:facilityId/weekly-blocks/:blockId (`STAFF_ADMIN` only)
   * Removes a recurring weekly block and records the removal in the immutable Audit Log.
   */
  static async deleteWeeklyBlock(
    facilityIdOrCode: string,
    blockId: string,
    officer: AuthenticatedUser,
    ipAddress: string
  ) {
    const facility = await findFacilityByIdOrCode(facilityIdOrCode);
    if (!facility) {
      throw new AppError(
        `Facility '${facilityIdOrCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const delegate = getWeeklyBlockDelegate();
    const existing = delegate ? await delegate.findUnique({ where: { id: blockId } }) : null;
    if (!existing || existing.facility_id !== facility.id) {
      throw new AppError(`Weekly block '${blockId}' not found.`, 404, 'WEEKLY_BLOCK_NOT_FOUND');
    }

    const formatted = formatWeeklyBlock(existing);
    await delegate.delete({ where: { id: existing.id } });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'FACILITY_WEEKLY_BLOCK_DELETED',
      actionDescription: `Officer '${officer.username}' deleted recurring weekly block (${formatted.day_label} ${formatted.start_time}-${formatted.end_time}) from '${facility.name}' (${facility.code}).`,
      targetRefId: existing.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'SLOT',
        deleted_weekly_block_id: existing.id,
        facility_id: facility.id,
        facility_code: facility.code,
        facility_name: facility.name,
        day_of_week: formatted.day_of_week,
        day_label: formatted.day_label,
        start_time: formatted.start_time,
        end_time: formatted.end_time,
        public_label: formatted.public_label,
        reason: `Removed recurring ${formatted.day_label} ${formatted.start_time}-${formatted.end_time} block: ${formatted.public_label}`,
      },
      ipAddress,
    });

    return {
      deleted_weekly_block_id: existing.id,
      facility_id: facility.id,
    };
  }

  /**
   * GET /api/admin/verify-pass?token=<qr_token>&code=<pass_code> (`STAFF_ADMIN` only)
   * Privacy-safe official gate verification:
   * - Verifies a signed Member ID Card QR JWT (`purpose === 'MEMBER_ID_CARD_QR'`) OR looks up by `pass_code`.
   * - Queries live PostgreSQL / inMemoryDb records to compute real-time renewal status, IST age,
   *   locked 6-digit Admin Receipt No., and on-site renewal fee preview.
   */
  static async verifyGatePass(query: AdminVerifyPassQuery, referenceDate: Date = new Date()) {
    let membership: any = null;
    let verificationMethod: 'SIGNED_QR' | 'MANUAL_PASS_CODE' = 'MANUAL_PASS_CODE';

    const userSelect = {
      id: true,
      admin_receipt_no: true,
      username: true,
      full_name: true,
      email: true,
      role: true,
      account_status: true,
      ban_reason: true,
      photo_data_url: true,
      profile_photo_url: true,
      gender: true,
      date_of_birth: true,
      present_address: true,
      city_locality: true,
      pin_code: true,
      permanent_address: true,
      designation: true,
    } as const;

    if (query.token && query.token.trim().length > 0) {
      verificationMethod = 'SIGNED_QR';
      const parsedQr = verifyMemberIdCardQrToken(query.token);

      if (parsedQr.format === 'COMPACT_HMAC') {
        membership = await prisma.membership.findUnique({
          where: { pass_code: parsedQr.passCode },
          include: {
            facility: true,
            user: { select: userSelect },
          },
        });

        const validCompactSig =
          Boolean(membership) &&
          isCompactIdCardQrSignatureValid({
            membershipId: membership.id,
            userId: membership.user_id,
            passCode: membership.pass_code,
            signature: parsedQr.signature,
          });

        if (!membership || !validCompactSig) {
          throw new AppError(
            'Invalid or tampered Member ID Card QR token. Please re-scan an official Kannur City Police Sports ID Card or look up by Pass Code.',
            400,
            'INVALID_QR_TOKEN'
          );
        }
      } else {
        membership = await prisma.membership.findUnique({
          where: { id: parsedQr.membershipId },
          include: {
            facility: true,
            user: { select: userSelect },
          },
        });

        if (
          !membership ||
          membership.user_id !== parsedQr.userId ||
          membership.pass_code !== parsedQr.passCode
        ) {
          throw new AppError(
            'Signed QR token does not match an active membership record.',
            404,
            'MEMBERSHIP_NOT_FOUND'
          );
        }
      }
    } else if (query.code && query.code.trim().length > 0) {
      verificationMethod = 'MANUAL_PASS_CODE';
      const normalizedCode = query.code.trim().toUpperCase();

      membership = await prisma.membership.findUnique({
        where: { pass_code: normalizedCode },
        include: {
          facility: true,
          user: { select: userSelect },
        },
      });

      if (!membership) {
        // Case-insensitive fallback scan for operator convenience
        const allPasses = await prisma.membership.findMany({
          include: {
            facility: true,
            user: { select: userSelect },
          },
        });
        membership =
          allPasses.find(
            (m: any) => String(m.pass_code ?? '').trim().toUpperCase() === normalizedCode
          ) ?? null;
      }

      if (!membership) {
        throw new AppError(
          `No membership pass found matching code '${normalizedCode}'.`,
          404,
          'MEMBERSHIP_NOT_FOUND'
        );
      }
    }

    const targetUser = membership.user;
    if (!targetUser) {
      throw new AppError('Associated member account not found.', 404, 'USER_NOT_FOUND');
    }

    const renewalMeta = resolveMembershipRenewalMeta(
      {
        status: membership.status,
        end_date: membership.end_date,
      },
      referenceDate
    );

    const facTariffs =
      typeof (prisma as any).tariff?.findMany === 'function'
        ? await prisma.tariff.findMany({
          where: { facility_id: membership.facility_id, is_active: true },
        })
        : [];

    const renewalPricing = computeOfficialRenewalPricing({
      facility: membership.facility,
      tariffs: facTariffs,
      userRole: targetUser.role,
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

    const planSpec = getOfficialRenewalPlanSpec(
      membership.facility?.code,
      membership.duration_months
    );

    const residentialAddress =
      [targetUser.present_address, targetUser.city_locality, targetUser.pin_code]
        .filter((part: unknown) => typeof part === 'string' && part.trim().length > 0)
        .join(', ') ||
      targetUser.permanent_address ||
      null;

    const calculatedAge = calculateAgeYearsIst(targetUser.date_of_birth);
    const validFrom = membership.start_date
      ? formatDateOnly(new Date(membership.start_date))
      : null;

    const nowIst = getCurrentIstDateAndMinutes(referenceDate);
    const currentIstTimeStr = `${String(nowIst.hours).padStart(2, '0')}:${String(nowIst.minutes).padStart(2, '0')}`;
    const todayIstObj = parseDateOnly(nowIst.todayIst);
    const todayIstDow = getIstDayOfWeek(nowIst.todayIst);

    // Check active weekly blocks & authority blocks on the pass facility (plus Football/Parade Ground for Synthetic Track)
    const closureFacilityIds = [membership.facility_id];
    if (membership.facility?.code === FacilityCode.SYNTHETIC_TRACK) {
      const paradeGroundFacility = await prisma.facility.findUnique({
        where: { code: FacilityCode.FOOTBALL_GROUND },
      });
      if (paradeGroundFacility && !closureFacilityIds.includes(paradeGroundFacility.id)) {
        closureFacilityIds.push(paradeGroundFacility.id);
      }
    }

    const weeklyBlockDelegate = getWeeklyBlockDelegate();
    const [activeWeeklyBlocks, activeAuthorityBlocks] = await Promise.all([
      weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
        ? weeklyBlockDelegate.findMany({
            where: {
              facility_id: { in: closureFacilityIds },
              day_of_week: todayIstDow,
              is_active: true,
            },
          })
        : Promise.resolve([] as any[]),
      prisma.authorityBlock.findMany({
        where: {
          facility_id: { in: closureFacilityIds },
          block_date: todayIstObj,
          is_active: true,
        },
      }),
    ]);

    let activeClosureReason: string | null = null;
    let activeClosureWindow: string | null = null;

    for (const wb of activeWeeklyBlocks) {
      if (wb.is_active === false) continue;
      const bStartStr = formatDateToTime(wb.start_time);
      const bStartMins = timeToMinutes(bStartStr);
      const bEndStr = formatEndDateToTime(wb.end_time, wb.start_time);
      const bEndMins = endTimeToMinutes(bEndStr, bStartMins);
      if (nowIst.nowIstMinutes >= bStartMins && nowIst.nowIstMinutes < bEndMins) {
        activeClosureReason =
          wb.public_label ?? 'Facility closed under recurring weekly schedule.';
        activeClosureWindow = `${bStartStr} - ${bEndStr}`;
        break;
      }
    }

    if (!activeClosureReason) {
      for (const blk of activeAuthorityBlocks) {
        const bStartStr = formatDateToTime(blk.start_time);
        const bStartMins = timeToMinutes(bStartStr);
        const bEndStr = formatEndDateToTime(blk.end_time, blk.start_time);
        const bEndMins = endTimeToMinutes(bEndStr, bStartMins);
        if (nowIst.nowIstMinutes >= bStartMins && nowIst.nowIstMinutes < bEndMins) {
          activeClosureReason = blk.internal_reason ?? 'Facility closed under authority block.';
          activeClosureWindow = `${bStartStr} - ${bEndStr}`;
          break;
        }
      }
    }

    const facilityCode = membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK;
    const sessionRanges =
      facilityCode === FacilityCode.BADMINTON_COURT
        ? {
            MORNING: [300, 660] as const, // 05:00 - 11:00 IST
            EVENING: [1050, 1320] as const, // 17:30 - 22:00 IST
          }
        : {
            MORNING: [330, 540] as const, // 05:30 - 09:00 IST
            EVENING: [1080, 1260] as const, // 18:00 - 21:00 IST
          };
    const isWithinAssignedSession = (() => {
      if (membership.session_window === 'MORNING') {
        return (
          nowIst.nowIstMinutes >= sessionRanges.MORNING[0] &&
          nowIst.nowIstMinutes < sessionRanges.MORNING[1]
        );
      }
      if (membership.session_window === 'EVENING') {
        return (
          nowIst.nowIstMinutes >= sessionRanges.EVENING[0] &&
          nowIst.nowIstMinutes < sessionRanges.EVENING[1]
        );
      }
      if (membership.session_window === 'BOTH') {
        return (
          (nowIst.nowIstMinutes >= sessionRanges.MORNING[0] &&
            nowIst.nowIstMinutes < sessionRanges.MORNING[1]) ||
          (nowIst.nowIstMinutes >= sessionRanges.EVENING[0] &&
            nowIst.nowIstMinutes < sessionRanges.EVENING[1])
        );
      }
      return true;
    })();

    let gateDecision:
      | 'ENTRY_APPROVED'
      | 'EXPIRING_SOON'
      | 'ACCESS_HOLD_RENEWAL_NEEDED'
      | 'ACCESS_HOLD_ACCOUNT_BLOCKED'
      | 'ACCESS_HOLD_FACILITY_CLOSED'
      | 'ACCESS_HOLD_WRONG_SESSION'
      | 'ACCESS_HOLD_INACTIVE' = 'ACCESS_HOLD_INACTIVE';

    if (targetUser.account_status !== AccountStatus.ACTIVE) {
      gateDecision = 'ACCESS_HOLD_ACCOUNT_BLOCKED';
    } else if (
      renewalMeta.renewal_status === 'RENEWAL_NEEDED' ||
      membership.status === MembershipStatus.EXPIRED
    ) {
      gateDecision = 'ACCESS_HOLD_RENEWAL_NEEDED';
    } else if (
      renewalMeta.renewal_status !== 'ACTIVE' &&
      renewalMeta.renewal_status !== 'EXPIRING_SOON'
    ) {
      gateDecision = 'ACCESS_HOLD_INACTIVE';
    } else if (activeClosureReason) {
      gateDecision = 'ACCESS_HOLD_FACILITY_CLOSED';
    } else if (!isWithinAssignedSession) {
      gateDecision = 'ACCESS_HOLD_WRONG_SESSION';
    } else if (renewalMeta.renewal_status === 'EXPIRING_SOON') {
      gateDecision = 'EXPIRING_SOON';
    } else {
      gateDecision = 'ENTRY_APPROVED';
    }

    return {
      verified_at: referenceDate.toISOString(),
      verification_method: verificationMethod,
      gate_decision: gateDecision,
      closure_reason: gateDecision === 'ACCESS_HOLD_FACILITY_CLOSED' ? activeClosureReason : null,
      closure_window: gateDecision === 'ACCESS_HOLD_FACILITY_CLOSED' ? activeClosureWindow : null,
      expected_session_window:
        gateDecision === 'ACCESS_HOLD_WRONG_SESSION' ? membership.session_window : null,
      current_ist_time: currentIstTimeStr,
      member: {
        id: targetUser.id,
        full_name: targetUser.full_name,
        username: targetUser.username,
        email: targetUser.email ?? null,
        role: targetUser.role,
        account_status: targetUser.account_status,
        ban_reason: targetUser.ban_reason ?? null,
        photo_data_url: (targetUser as any).photo_data_url ?? null,
        dob: targetUser.date_of_birth ?? null,
        date_of_birth: targetUser.date_of_birth ?? null,
        age: calculatedAge,
        gender: targetUser.gender ?? null,
        residential_address: residentialAddress,
        present_address: targetUser.present_address ?? null,
        city_locality: targetUser.city_locality ?? null,
        pin_code: targetUser.pin_code ?? null,
        permanent_address: targetUser.permanent_address ?? null,
        designation: targetUser.designation ?? null,
        admin_receipt_no: targetUser.admin_receipt_no ?? null,
      },
      membership: {
        membership_id: membership.id,
        id: membership.id,
        pass_code: membership.pass_code,
        facility_code: membership.facility?.code ?? FacilityCode.SYNTHETIC_TRACK,
        facility_name: membership.facility?.name ?? planSpec.planLabel,
        plan_name: planSpec.planLabel,
        duration_months: membership.duration_months,
        session_window: membership.session_window,
        session_slot: formatMembershipSessionSlot(
          membership.session_window,
          membership.facility?.code
        ),
        status: membership.status,
        is_police_waiver: Boolean((membership as any).is_police_waiver),
        valid_from: validFrom,
        valid_until: renewalMeta.valid_until,
        renewal_status: renewalMeta.renewal_status,
        days_remaining: renewalMeta.days_remaining,
        days_overdue: renewalMeta.days_overdue,
        id_card_saved_at: (membership as any).id_card_saved_at ?? null,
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
      },
    };
  }

  /* ==========================================================================
   * 9. STAFF ADMIN OFFICER PEN VERIFICATION APPROVALS
   * ======================================================================== */

  private static formatApprovalRecord(u: any) {
    return {
      id: u.id,
      full_name: u.full_name,
      email: u.email ?? null,
      username: u.username,
      role: u.role,
      account_status: u.account_status,
      penNumber: u.penNumber ?? null,
      govtDepartment: u.govtDepartment ?? null,
      govtVerificationStatus: u.govtVerificationStatus ?? GovtVerificationStatus.NONE,
      govtSubmittedAt: u.govtSubmittedAt ?? u.created_at ?? null,
      govtReviewedAt: u.govtReviewedAt ?? null,
      govtReviewedById: u.govtReviewedById ?? null,
      govtReviewNote: u.govtReviewNote ?? null,
      created_at: u.created_at,
    };
  }

  private static async countPendingOfficerApprovals(): Promise<number> {
    const allPending = await prisma.user.findMany({
      where: {
        role: { in: [UserRole.PUBLIC, UserRole.GOVT_PERSONNEL] },
        govtVerificationStatus: GovtVerificationStatus.PENDING,
      },
      select: { id: true },
    });
    return allPending.length;
  }

  /**
   * GET /api/admin/approvals?status=PENDING|APPROVED|DECLINED|ALL
   */
  static async listOfficerApprovals(query: AdminApprovalsQuery) {
    const verificationUsers = await prisma.user.findMany({
      where: {
        role: { in: [UserRole.PUBLIC, UserRole.GOVT_PERSONNEL] },
        govtVerificationStatus: {
          in: [
            GovtVerificationStatus.PENDING,
            GovtVerificationStatus.APPROVED,
            GovtVerificationStatus.DECLINED,
          ],
        },
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        role: true,
        account_status: true,
        penNumber: true,
        govtDepartment: true,
        govtVerificationStatus: true,
        govtSubmittedAt: true,
        govtReviewedAt: true,
        govtReviewedById: true,
        govtReviewNote: true,
        created_at: true,
      },
      orderBy: [{ govtSubmittedAt: 'desc' }, { created_at: 'desc' }],
    });

    const pendingCount = verificationUsers.filter(
      (u) => u.govtVerificationStatus === GovtVerificationStatus.PENDING
    ).length;
    const approvedCount = verificationUsers.filter(
      (u) => u.govtVerificationStatus === GovtVerificationStatus.APPROVED
    ).length;
    const declinedCount = verificationUsers.filter(
      (u) => u.govtVerificationStatus === GovtVerificationStatus.DECLINED
    ).length;

    const statusFilter = query.status ?? 'PENDING';
    const searchNeedle = query.search?.trim().toLowerCase() ?? '';

    const filtered = verificationUsers
      .filter((u) => {
        if (statusFilter !== 'ALL' && u.govtVerificationStatus !== statusFilter) {
          return false;
        }
        if (!searchNeedle) return true;
        return (
          u.full_name.toLowerCase().includes(searchNeedle) ||
          u.username.toLowerCase().includes(searchNeedle) ||
          (u.email ?? '').toLowerCase().includes(searchNeedle) ||
          (u.penNumber ?? '').toLowerCase().includes(searchNeedle) ||
          (u.govtDepartment ?? '').toLowerCase().includes(searchNeedle)
        );
      })
      .sort((a, b) => {
        const aTime = new Date(a.govtSubmittedAt ?? a.created_at ?? 0).getTime();
        const bTime = new Date(b.govtSubmittedAt ?? b.created_at ?? 0).getTime();
        return bTime - aTime;
      })
      .map((u) => AdminService.formatApprovalRecord(u));

    return {
      pendingCount,
      counts: {
        pending: pendingCount,
        approved: approvedCount,
        declined: declinedCount,
        total: verificationUsers.length,
      },
      approvals: filtered,
    };
  }

  /**
   * POST /api/admin/approvals/:userId/approve
   */
  static async approveOfficer(
    targetUserId: string,
    officer: AuthenticatedUser,
    input: ApproveOfficerInput,
    ipAddress: string
  ) {
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new AppError(`User '${targetUserId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    if (targetUser.role === UserRole.STAFF_ADMIN) {
      throw new AppError(
        'Staff Admin accounts cannot be modified through Officer PEN Approvals.',
        400,
        'ADMIN_ACCOUNT_NOT_ELIGIBLE'
      );
    }

    const cleanPen = typeof targetUser.penNumber === 'string' ? targetUser.penNumber.trim() : '';
    if (!cleanPen) {
      throw new AppError(
        `User '${targetUser.username}' cannot be approved without a valid PEN number.`,
        400,
        'MISSING_PEN_NUMBER'
      );
    }

    const previousStatus =
      targetUser.govtVerificationStatus ?? GovtVerificationStatus.NONE;
    if (previousStatus === GovtVerificationStatus.APPROVED) {
      throw new AppError(
        `Officer verification for '${targetUser.username}' has already been approved.`,
        409,
        'ALREADY_REVIEWED'
      );
    }
    if (
      previousStatus !== GovtVerificationStatus.PENDING &&
      previousStatus !== GovtVerificationStatus.DECLINED
    ) {
      throw new AppError(
        `User '${targetUser.username}' does not have a pending or declined PEN verification request.`,
        400,
        'INVALID_APPROVAL_STATE'
      );
    }
    const cleanNote = input?.note?.trim() ? input.note.trim() : null;

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        role: UserRole.GOVT_PERSONNEL,
        govtVerificationStatus: GovtVerificationStatus.APPROVED,
        govtReviewedById: officer.id,
        govtReviewedAt: new Date(),
        govtReviewNote: cleanNote,
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        role: true,
        account_status: true,
        penNumber: true,
        govtDepartment: true,
        govtVerificationStatus: true,
        govtSubmittedAt: true,
        govtReviewedAt: true,
        govtReviewedById: true,
        govtReviewNote: true,
        created_at: true,
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'GOVT_PEN_APPROVED',
      actionDescription: `Officer '${officer.username}' approved Govt / Police PEN verification (${targetUser.penNumber ?? 'N/A'}) for '${targetUser.username}'.`,
      targetRefId: targetUser.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'USER',
        target_user_id: targetUser.id,
        username: targetUser.username,
        penNumber: targetUser.penNumber ?? null,
        govtDepartment: targetUser.govtDepartment ?? null,
        previous_status: previousStatus,
        new_status: GovtVerificationStatus.APPROVED,
        reason: cleanNote ?? 'Verified Kerala Govt / Police PEN details and approved officer account.',
      },
      ipAddress,
    });

    const pendingCount = await AdminService.countPendingOfficerApprovals();

    return {
      user: AdminService.formatApprovalRecord(updated),
      pendingCount,
    };
  }

  /**
   * POST /api/admin/approvals/:userId/decline
   */
  static async declineOfficer(
    targetUserId: string,
    officer: AuthenticatedUser,
    input: DeclineOfficerInput,
    ipAddress: string
  ) {
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new AppError(`User '${targetUserId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    if (targetUser.role === UserRole.STAFF_ADMIN) {
      throw new AppError(
        'Staff Admin accounts cannot be modified through Officer PEN Approvals.',
        400,
        'ADMIN_ACCOUNT_NOT_ELIGIBLE'
      );
    }

    const previousStatus =
      targetUser.govtVerificationStatus ?? GovtVerificationStatus.NONE;
    if (previousStatus === GovtVerificationStatus.APPROVED) {
      throw new AppError(
        `Officer verification for '${targetUser.username}' has already been approved. Use the revoke endpoint instead.`,
        409,
        'ALREADY_REVIEWED'
      );
    }
    if (previousStatus !== GovtVerificationStatus.PENDING) {
      throw new AppError(
        `Officer verification for '${targetUser.username}' has already been reviewed ('${previousStatus}').`,
        409,
        'ALREADY_REVIEWED'
      );
    }
    const rawNote = input?.note ?? input?.reason ?? null;
    const resolvedNote = rawNote && rawNote.trim().length > 0 ? rawNote.trim() : null;

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        role: UserRole.PUBLIC,
        govtVerificationStatus: GovtVerificationStatus.DECLINED,
        govtReviewedById: officer.id,
        govtReviewedAt: new Date(),
        govtReviewNote: resolvedNote,
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        role: true,
        account_status: true,
        penNumber: true,
        govtDepartment: true,
        govtVerificationStatus: true,
        govtSubmittedAt: true,
        govtReviewedAt: true,
        govtReviewedById: true,
        govtReviewNote: true,
        created_at: true,
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'GOVT_PEN_DECLINED',
      actionDescription: `Officer '${officer.username}' declined Govt / Police PEN verification (${targetUser.penNumber ?? 'N/A'}) for '${targetUser.username}'.${resolvedNote ? ` Note: ${resolvedNote}` : ''}`,
      targetRefId: targetUser.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'USER',
        target_user_id: targetUser.id,
        username: targetUser.username,
        penNumber: targetUser.penNumber ?? null,
        govtDepartment: targetUser.govtDepartment ?? null,
        previous_status: previousStatus,
        new_status: GovtVerificationStatus.DECLINED,
        note: resolvedNote,
        reason: resolvedNote ?? 'PEN verification declined by Staff Admin.',
      },
      ipAddress,
    });

    const pendingCount = await AdminService.countPendingOfficerApprovals();

    return {
      user: AdminService.formatApprovalRecord(updated),
      pendingCount,
    };
  }

  /**
   * POST /api/admin/approvals/:userId/revoke
   * Moves an approved (or verified) Govt / Police user back to PUBLIC / NONE (default)
   * or marks them as DECLINED if `targetStatus === 'DECLINED'`.
   */
  static async revokeOfficer(
    targetUserId: string,
    officer: AuthenticatedUser,
    input: RevokeOfficerInput,
    ipAddress: string
  ) {
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new AppError(`User '${targetUserId}' not found.`, 404, 'USER_NOT_FOUND');
    }

    if (targetUser.role === UserRole.STAFF_ADMIN) {
      throw new AppError(
        'Staff Admin accounts cannot be revoked through Officer PEN Approvals.',
        400,
        'ADMIN_ACCOUNT_NOT_ELIGIBLE'
      );
    }

    const previousRole = targetUser.role;
    const previousStatus =
      targetUser.govtVerificationStatus ?? GovtVerificationStatus.NONE;
    const targetStatus =
      input?.targetStatus ?? input?.status ?? GovtVerificationStatus.NONE;
    const rawNote = input?.note ?? input?.reason ?? null;
    const resolvedNote = rawNote && rawNote.trim().length > 0 ? rawNote.trim() : null;

    const nextRole =
      targetStatus === GovtVerificationStatus.DECLINED
        ? UserRole.GOVT_PERSONNEL
        : UserRole.PUBLIC;
    const nextVerificationStatus =
      targetStatus === GovtVerificationStatus.DECLINED
        ? GovtVerificationStatus.DECLINED
        : GovtVerificationStatus.NONE;

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        role: nextRole,
        govtVerificationStatus: nextVerificationStatus,
        govtReviewedById: officer.id,
        govtReviewedAt: new Date(),
        govtReviewNote: resolvedNote,
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        role: true,
        account_status: true,
        penNumber: true,
        govtDepartment: true,
        govtVerificationStatus: true,
        govtSubmittedAt: true,
        govtReviewedAt: true,
        govtReviewedById: true,
        govtReviewNote: true,
        created_at: true,
      },
    });

    await recordAuditLog({
      officerId: officer.id,
      actionCategory: 'GOVT_PEN_REVOKED',
      actionDescription: `Officer '${officer.username}' revoked Govt / Police verification for '${targetUser.username}' (role '${previousRole}' -> '${nextRole}', status '${previousStatus}' -> '${nextVerificationStatus}').${resolvedNote ? ` Note: ${resolvedNote}` : ''}`,
      targetRefId: targetUser.id,
      details: {
        officer_username: officer.username,
        officer_role: officer.role,
        target_entity: 'USER',
        target_user_id: targetUser.id,
        username: targetUser.username,
        penNumber: targetUser.penNumber ?? null,
        previous_role: previousRole,
        new_role: nextRole,
        previous_status: previousStatus,
        new_status: nextVerificationStatus,
        note: resolvedNote,
        reason:
          resolvedNote ??
          (nextRole === UserRole.PUBLIC
            ? 'Revoked Govt / Police verification and moved account to General Public.'
            : 'Revoked Govt / Police verification and marked as Declined.'),
      },
      ipAddress,
    });

    const pendingCount = await AdminService.countPendingOfficerApprovals();

    return {
      user: AdminService.formatApprovalRecord(updated),
      pendingCount,
    };
  }
}
