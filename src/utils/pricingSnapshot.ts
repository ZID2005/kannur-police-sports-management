import { BookingType, FacilityCode, UserCategory } from '@prisma/client';
import {
  doTimeRangesOverlap,
  endTimeToMinutes,
  formatDateToTime,
  formatEndDateToTime,
  isIstWeekend,
  minutesToTime,
  timeToMinutes,
} from './time';

export type GstModeValue = 'EXCLUSIVE' | 'INCLUSIVE';
export type BookingLockModeValue = 'EXCLUSIVE' | 'SHARED_CAPACITY';

export function normalizeGstMode(value: unknown): GstModeValue {
  return value === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';
}

export function normalizeBookingLockMode(
  value: unknown,
  facilityCode?: string
): BookingLockModeValue {
  if (value === 'SHARED_CAPACITY') return 'SHARED_CAPACITY';
  if (value === 'EXCLUSIVE') return 'EXCLUSIVE';
  return facilityCode === FacilityCode.SYNTHETIC_TRACK ? 'SHARED_CAPACITY' : 'EXCLUSIVE';
}

export interface PricingBreakdownSnapshot {
  base_fee: string;
  concession_discount: string;
  concession_percent: number;
  taxable_subtotal: string;
  gst_rate: number;
  gst_amount: string;
  security_deposit?: string;
  admission_fee?: string;
  final_total_paid: string;
}

export interface PersistedPricingSnapshotColumns {
  base_fee: string;
  concession_discount: string;
  taxable_subtotal: string;
  gst_rate: string;
  gst_mode: GstModeValue;
  gst_amount: string;
  total_paid: string;
}

export interface HourlyPricingSegment {
  start_time: string;
  end_time: string;
  rate: string;
  standard_public_rate: string;
  pricing_tier_label: string;
  is_weekend_rate: boolean;
}

export interface SlotPricingOverridesInput {
  pricing_tier_label?: string | null;
  public_rate_override?: string | number | { toString(): string } | null;
  govt_rate_override?: string | number | { toString(): string } | null;
  half_court_public_override?: string | number | { toString(): string } | null;
  half_court_govt_override?: string | number | { toString(): string } | null;
  weekend_public_rate_override?: string | number | { toString(): string } | null;
  weekend_govt_rate_override?: string | number | { toString(): string } | null;
  weekend_half_court_public_override?: string | number | { toString(): string } | null;
  weekend_half_court_govt_override?: string | number | { toString(): string } | null;
}

export interface FacilityBaseTariffRates {
  is_partitionable: boolean;
  gst_mode: GstModeValue;
  public_rate: number;
  govt_rate: number;
  has_public_tariff: boolean;
  has_govt_tariff: boolean;
  gst_percent: number;
  govt_gst_percent: number;
  half_court_public_rate: number | null;
  half_court_govt_rate: number | null;
  has_half_court_public_tariff: boolean;
  has_half_court_govt_tariff: boolean;
  half_court_gst_percent: number | null;
  half_court_govt_gst_percent: number | null;
}

export interface ResolvedSlotPricing {
  pricing_tier_label: string | null;
  is_custom_slot_price: boolean;
  gst_mode: GstModeValue;
  public_rate_override: number | null;
  govt_rate_override: number | null;
  half_court_public_override: number | null;
  half_court_govt_override: number | null;
  weekend_public_rate_override: number | null;
  weekend_govt_rate_override: number | null;
  weekend_half_court_public_override: number | null;
  weekend_half_court_govt_override: number | null;
  has_weekend_override: boolean;
  is_weekend_rate_applied: boolean;
  day_type: 'WEEKDAY' | 'WEEKEND';
  effective_public_rate: number;
  effective_govt_rate: number;
  is_govt_rate_auto_derived: boolean;
  effective_gst_percent: number;
  effective_govt_gst_percent: number;
  effective_half_court_public_rate: number | null;
  effective_half_court_govt_rate: number | null;
  is_half_court_govt_auto_derived: boolean;
  effective_half_court_gst_percent: number | null;
  effective_half_court_govt_gst_percent: number | null;
  weekday_effective_public_rate: number;
  weekday_effective_govt_rate: number;
  weekday_effective_half_court_public_rate: number | null;
  weekday_effective_half_court_govt_rate: number | null;
  effective_weekend_public_rate: number;
  effective_weekend_govt_rate: number;
  is_weekend_govt_rate_auto_derived: boolean;
  effective_weekend_half_court_public_rate: number | null;
  effective_weekend_half_court_govt_rate: number | null;
  is_weekend_half_court_govt_auto_derived: boolean;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes taxable subtotal, GST amount, and final payable total for both GST modes:
 * - EXCLUSIVE (+GST): taxable_subtotal = net_fee; gst_amount = round(taxable_subtotal * gst_rate / 100); total_paid = taxable_subtotal + gst_amount.
 * - INCLUSIVE (Incl. GST): total_paid = net_fee; taxable_subtotal = round(total_paid / (1 + gst_rate / 100)); gst_amount = total_paid - taxable_subtotal.
 */
export function computeGstAmounts(
  netFee: number,
  gstRate: number,
  gstMode: GstModeValue = 'EXCLUSIVE'
): {
  taxableSubtotal: number;
  gstAmount: number;
  totalPaid: number;
} {
  const cleanNet = round2(Math.max(0, netFee));
  const cleanRate = round2(Math.max(0, gstRate));
  const mode = normalizeGstMode(gstMode);

  if (mode === 'INCLUSIVE') {
    const totalPaid = cleanNet;
    const taxableSubtotal =
      cleanRate > 0 ? round2(totalPaid / (1 + cleanRate / 100)) : totalPaid;
    const gstAmount = round2(totalPaid - taxableSubtotal);
    return { taxableSubtotal, gstAmount, totalPaid };
  }

  const taxableSubtotal = cleanNet;
  const gstAmount = round2(taxableSubtotal * (cleanRate / 100));
  const totalPaid = round2(taxableSubtotal + gstAmount);
  return { taxableSubtotal, gstAmount, totalPaid };
}

export function parseNullableRate(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return round2(num);
}

/**
 * Extracts normalized base facility tariff rates from a Facility + its Tariff rows.
 * Centralized so Admin, Public Slots, Bookings, and Payments all resolve identical base rates.
 */
export function extractFacilityBaseTariffRates(
  facility: {
    is_partitionable?: boolean;
    booking_mode?: string;
    code?: string;
    gst_mode?: GstModeValue | string | null;
  },
  tariffsList: any[]
): FacilityBaseTariffRates {
  const isPartitionable = Boolean(facility?.is_partitionable);
  const gstMode = normalizeGstMode(facility?.gst_mode);
  const bookingMode =
    facility?.booking_mode ??
    (facility?.code === FacilityCode.SYNTHETIC_TRACK
      ? 'MONTHLY_MEMBERSHIP_ONLY'
      : 'HOURLY_SLOTS');

  const primaryType =
    bookingMode === 'MONTHLY_MEMBERSHIP_ONLY'
      ? BookingType.MONTHLY_PASS
      : BookingType.FULL_COURT;

  const activeTariffs = (tariffsList ?? []).filter((t) => t && t.is_active !== false);
  const findTariff = (cat: UserCategory, type: BookingType): any | null =>
    activeTariffs.find((t) => t.user_category === cat && t.booking_type === type) ?? null;

  const pubPrimary =
    findTariff(UserCategory.PUBLIC, primaryType) ??
    findTariff(UserCategory.PUBLIC, BookingType.FULL_COURT) ??
    findTariff(UserCategory.PUBLIC, BookingType.MONTHLY_PASS);
  const govPrimary =
    findTariff(UserCategory.GOVT_PERSONNEL, primaryType) ??
    findTariff(UserCategory.GOVT_PERSONNEL, BookingType.FULL_COURT) ??
    findTariff(UserCategory.GOVT_PERSONNEL, BookingType.MONTHLY_PASS);

  const pubRate = pubPrimary ? round2(Number(pubPrimary.base_price)) : 0;
  const govRate = govPrimary ? round2(Number(govPrimary.base_price)) : pubRate;

  const gstPercent =
    pubPrimary?.gst_percent !== undefined && pubPrimary?.gst_percent !== null
      ? round2(Number(pubPrimary.gst_percent))
      : govPrimary?.gst_percent !== undefined && govPrimary?.gst_percent !== null
        ? round2(Number(govPrimary.gst_percent))
        : 18;

  const govtGstPercent =
    govPrimary?.gst_percent !== undefined && govPrimary?.gst_percent !== null
      ? round2(Number(govPrimary.gst_percent))
      : gstPercent;

  const pubHalf = isPartitionable
    ? findTariff(UserCategory.PUBLIC, BookingType.HALF_COURT)
    : null;
  const govHalf = isPartitionable
    ? findTariff(UserCategory.GOVT_PERSONNEL, BookingType.HALF_COURT)
    : null;

  const halfPubRate = pubHalf ? round2(Number(pubHalf.base_price)) : null;
  const halfGovRate = govHalf
    ? round2(Number(govHalf.base_price))
    : halfPubRate;

  const halfGstPercent = isPartitionable
    ? pubHalf?.gst_percent !== undefined && pubHalf?.gst_percent !== null
      ? round2(Number(pubHalf.gst_percent))
      : govHalf?.gst_percent !== undefined && govHalf?.gst_percent !== null
        ? round2(Number(govHalf.gst_percent))
        : gstPercent
    : null;

  const halfGovtGstPercent = isPartitionable
    ? govHalf?.gst_percent !== undefined && govHalf?.gst_percent !== null
      ? round2(Number(govHalf.gst_percent))
      : halfGstPercent ?? govtGstPercent
    : null;

  return {
    is_partitionable: isPartitionable,
    gst_mode: gstMode,
    public_rate: pubRate,
    govt_rate: govRate,
    has_public_tariff: Boolean(pubPrimary),
    has_govt_tariff: Boolean(govPrimary),
    gst_percent: gstPercent,
    govt_gst_percent: govtGstPercent,
    half_court_public_rate: halfPubRate,
    half_court_govt_rate: halfGovRate,
    has_half_court_public_tariff: Boolean(pubHalf),
    has_half_court_govt_tariff: Boolean(govHalf),
    half_court_gst_percent: halfGstPercent,
    half_court_govt_gst_percent: halfGovtGstPercent,
  };
}

/**
 * Resolves a single facility time-slot's effective Public, Govt/Police, Half-Court, and GST rates,
 * including Weekday (Mon–Fri) vs. Weekend (Sat–Sun in Asia/Kolkata IST) override resolution:
 * - On Saturday/Sunday (when `options.dateStr` is provided), applies weekend overrides if set;
 *   otherwise falls back cleanly to standard slot overrides, then facility base tariffs
 *   (auto-deriving Govt concession ratio if weekend Govt override is omitted).
 * - On Monday–Friday (or when no date is passed), applies standard slot overrides or facility base tariffs.
 */
export function resolveEffectiveSlotPricing(
  slot: SlotPricingOverridesInput | null | undefined,
  baseRates: FacilityBaseTariffRates,
  options?: { dateStr?: string }
): ResolvedSlotPricing {
  const pubOverride = parseNullableRate(slot?.public_rate_override);
  const govOverride = parseNullableRate(slot?.govt_rate_override);
  const halfPubOverride = baseRates.is_partitionable
    ? parseNullableRate(slot?.half_court_public_override)
    : null;
  const halfGovOverride = baseRates.is_partitionable
    ? parseNullableRate(slot?.half_court_govt_override)
    : null;

  const wkndPubOverride = parseNullableRate(slot?.weekend_public_rate_override);
  const wkndGovOverride = parseNullableRate(slot?.weekend_govt_rate_override);
  const wkndHalfPubOverride = baseRates.is_partitionable
    ? parseNullableRate(slot?.weekend_half_court_public_override)
    : null;
  const wkndHalfGovOverride = baseRates.is_partitionable
    ? parseNullableRate(slot?.weekend_half_court_govt_override)
    : null;

  const trimmedLabel =
    typeof slot?.pricing_tier_label === 'string' && slot.pricing_tier_label.trim().length > 0
      ? slot.pricing_tier_label.trim()
      : null;

  const fullConcessionRatio =
    baseRates.has_public_tariff && baseRates.public_rate > 0
      ? Math.max(0, baseRates.govt_rate / baseRates.public_rate)
      : 1;

  const halfConcessionRatio =
    baseRates.is_partitionable &&
    baseRates.has_half_court_public_tariff &&
    baseRates.half_court_public_rate !== null &&
    baseRates.half_court_public_rate > 0 &&
    baseRates.half_court_govt_rate !== null
      ? Math.max(0, baseRates.half_court_govt_rate / baseRates.half_court_public_rate)
      : fullConcessionRatio;

  // 1. Weekday (Mon–Fri) rates
  const weekdayPublicRate =
    pubOverride !== null ? pubOverride : round2(baseRates.public_rate);
  const isWeekdayGovtAutoDerived = govOverride === null && pubOverride !== null;
  const weekdayGovtRate =
    govOverride !== null
      ? govOverride
      : pubOverride !== null
        ? round2(pubOverride * fullConcessionRatio)
        : round2(baseRates.govt_rate);

  let weekdayHalfPublicRate: number | null = null;
  let weekdayHalfGovtRate: number | null = null;
  let isWeekdayHalfGovtAutoDerived = false;

  if (baseRates.is_partitionable) {
    weekdayHalfPublicRate =
      halfPubOverride !== null
        ? halfPubOverride
        : baseRates.half_court_public_rate !== null
          ? round2(baseRates.half_court_public_rate)
          : null;

    isWeekdayHalfGovtAutoDerived = halfGovOverride === null && halfPubOverride !== null;
    weekdayHalfGovtRate =
      halfGovOverride !== null
        ? halfGovOverride
        : halfPubOverride !== null
          ? round2(halfPubOverride * halfConcessionRatio)
          : baseRates.half_court_govt_rate !== null
            ? round2(baseRates.half_court_govt_rate)
            : weekdayHalfPublicRate;
  }

  // 2. Weekend (Sat–Sun) rates (fallback: weekend override -> standard override -> base tariff)
  const weekendPublicRate =
    wkndPubOverride !== null ? wkndPubOverride : weekdayPublicRate;
  const isWeekendGovtAutoDerived = wkndGovOverride === null && wkndPubOverride !== null;
  const weekendGovtRate =
    wkndGovOverride !== null
      ? wkndGovOverride
      : wkndPubOverride !== null
        ? round2(wkndPubOverride * fullConcessionRatio)
        : weekdayGovtRate;

  let weekendHalfPublicRate: number | null = null;
  let weekendHalfGovtRate: number | null = null;
  let isWeekendHalfGovtAutoDerived = false;

  if (baseRates.is_partitionable) {
    weekendHalfPublicRate =
      wkndHalfPubOverride !== null ? wkndHalfPubOverride : weekdayHalfPublicRate;
    isWeekendHalfGovtAutoDerived =
      wkndHalfGovOverride === null && wkndHalfPubOverride !== null;
    weekendHalfGovtRate =
      wkndHalfGovOverride !== null
        ? wkndHalfGovOverride
        : wkndHalfPubOverride !== null
          ? round2(wkndHalfPubOverride * halfConcessionRatio)
          : weekdayHalfGovtRate;
  }

  const isWeekend = options?.dateStr ? isIstWeekend(options.dateStr) : false;
  const dayType: 'WEEKDAY' | 'WEEKEND' = isWeekend ? 'WEEKEND' : 'WEEKDAY';

  const hasStandardOverride =
    pubOverride !== null ||
    govOverride !== null ||
    halfPubOverride !== null ||
    halfGovOverride !== null;

  const hasWeekendOverride =
    wkndPubOverride !== null ||
    wkndGovOverride !== null ||
    wkndHalfPubOverride !== null ||
    wkndHalfGovOverride !== null;

  const isWeekendRateApplied = isWeekend && hasWeekendOverride;

  const effectivePublicRate = isWeekend ? weekendPublicRate : weekdayPublicRate;
  const effectiveGovtRate = isWeekend ? weekendGovtRate : weekdayGovtRate;
  const isGovtAutoDerived = isWeekend
    ? wkndPubOverride !== null || wkndGovOverride !== null
      ? isWeekendGovtAutoDerived
      : isWeekdayGovtAutoDerived
    : isWeekdayGovtAutoDerived;

  const effectiveHalfPublicRate = isWeekend ? weekendHalfPublicRate : weekdayHalfPublicRate;
  const effectiveHalfGovtRate = isWeekend ? weekendHalfGovtRate : weekdayHalfGovtRate;
  const isHalfGovtAutoDerived = isWeekend
    ? wkndHalfPubOverride !== null || wkndHalfGovOverride !== null
      ? isWeekendHalfGovtAutoDerived
      : isWeekdayHalfGovtAutoDerived
    : isWeekdayHalfGovtAutoDerived;

  return {
    pricing_tier_label: trimmedLabel,
    is_custom_slot_price:
      hasStandardOverride || isWeekendRateApplied || trimmedLabel !== null,
    gst_mode: normalizeGstMode(baseRates.gst_mode),
    public_rate_override: pubOverride,
    govt_rate_override: govOverride,
    half_court_public_override: halfPubOverride,
    half_court_govt_override: halfGovOverride,
    weekend_public_rate_override: wkndPubOverride,
    weekend_govt_rate_override: wkndGovOverride,
    weekend_half_court_public_override: wkndHalfPubOverride,
    weekend_half_court_govt_override: wkndHalfGovOverride,
    has_weekend_override: hasWeekendOverride,
    is_weekend_rate_applied: isWeekendRateApplied,
    day_type: dayType,
    effective_public_rate: effectivePublicRate,
    effective_govt_rate: effectiveGovtRate,
    is_govt_rate_auto_derived: isGovtAutoDerived,
    effective_gst_percent: round2(baseRates.gst_percent),
    effective_govt_gst_percent: round2(baseRates.govt_gst_percent),
    effective_half_court_public_rate: effectiveHalfPublicRate,
    effective_half_court_govt_rate: effectiveHalfGovtRate,
    is_half_court_govt_auto_derived: isHalfGovtAutoDerived,
    effective_half_court_gst_percent: baseRates.half_court_gst_percent,
    effective_half_court_govt_gst_percent: baseRates.half_court_govt_gst_percent,
    weekday_effective_public_rate: weekdayPublicRate,
    weekday_effective_govt_rate: weekdayGovtRate,
    weekday_effective_half_court_public_rate: weekdayHalfPublicRate,
    weekday_effective_half_court_govt_rate: weekdayHalfGovtRate,
    effective_weekend_public_rate: weekendPublicRate,
    effective_weekend_govt_rate: weekendGovtRate,
    is_weekend_govt_rate_auto_derived: isWeekendGovtAutoDerived,
    effective_weekend_half_court_public_rate: weekendHalfPublicRate,
    effective_weekend_half_court_govt_rate: weekendHalfGovtRate,
    is_weekend_half_court_govt_auto_derived: isWeekendHalfGovtAutoDerived,
  };
}

/**
 * Computes the exact hourly rate, standard public reference rate, GST %, GST mode,
 * itemized hour-by-hour breakdown, and full pricing snapshot for a single- or multi-hour
 * booking window (evaluating weekday vs. weekend overrides in IST).
 */
export function computeSlotWindowBookingPricing(params: {
  managedSlots: Array<
    SlotPricingOverridesInput & {
      slot_date?: string | null;
      start_time: Date;
      end_time: Date;
    }
  >;
  bookingDateStr: string;
  startTime: Date;
  endTime: Date;
  baseRates: FacilityBaseTariffRates;
  userCategory: UserCategory;
  bookingType: BookingType;
  perSlotBilling?: boolean;
  admissionFee?: number;
}): {
  pricingBreakdown: PricingBreakdownSnapshot;
  taxableSubtotal: number;
  gstRate: number;
  gstMode: GstModeValue;
  gstAmount: number;
  admissionFee: number;
  totalAmount: number;
  pricingTierLabel: string | null;
  isCustomSlotPrice: boolean;
  isWeekendRateApplied: boolean;
  hourlyBreakdown: HourlyPricingSegment[];
} {
  const {
    managedSlots,
    bookingDateStr,
    startTime,
    endTime,
    baseRates,
    userCategory,
    bookingType,
    perSlotBilling = false,
    admissionFee: rawAdmissionFee = 0,
  } = params;
  const admissionFee = round2(Math.max(0, rawAdmissionFee));

  const isHalf = bookingType === BookingType.HALF_COURT && baseRates.is_partitionable;
  const isGovt = userCategory === UserCategory.GOVT_PERSONNEL;
  const gstMode = normalizeGstMode(baseRates.gst_mode);

  const startMins = timeToMinutes(formatDateToTime(startTime));
  const endMins = endTimeToMinutes(formatEndDateToTime(endTime, startTime), startMins);
  const totalMins = Math.max(1, endMins - startMins);
  const totalHours = totalMins / 60;

  // Prefer date-specific slots over recurring (slot_date === null) slots for any overlapping window
  const applicableSlots = managedSlots
    .filter(
      (s) =>
        (s.slot_date === null || s.slot_date === undefined || s.slot_date === bookingDateStr) &&
        doTimeRangesOverlap(startTime, endTime, s.start_time, s.end_time)
    )
    .sort((a, b) => {
      const timeCmp =
        timeToMinutes(formatDateToTime(a.start_time)) -
        timeToMinutes(formatDateToTime(b.start_time));
      if (timeCmp !== 0) return timeCmp;
      // Date-specific overrides recurring
      return (b.slot_date ? 1 : 0) - (a.slot_date ? 1 : 0);
    });

  // Deduplicate slots covering the exact same start-end window (keep date-specific first)
  const dedupedSlots: typeof applicableSlots = [];
  const seenWindow = new Set<string>();
  for (const s of applicableSlots) {
    const key = `${formatDateToTime(s.start_time)}-${formatEndDateToTime(s.end_time, s.start_time)}`;
    if (!seenWindow.has(key)) {
      seenWindow.add(key);
      dedupedSlots.push(s);
    }
  }

  const getRatesForResolved = (resolved: ResolvedSlotPricing) => {
    if (isHalf) {
      const gst = isGovt
        ? (resolved.effective_half_court_govt_gst_percent ??
          resolved.effective_half_court_gst_percent ??
          resolved.effective_govt_gst_percent)
        : (resolved.effective_half_court_gst_percent ?? resolved.effective_gst_percent);
      const hasPublicRef =
        resolved.half_court_public_override !== null ||
        resolved.weekend_half_court_public_override !== null ||
        baseRates.has_half_court_public_tariff;
      const publicHourly = hasPublicRef
        ? (resolved.effective_half_court_public_rate ?? resolved.effective_public_rate)
        : null;
      const userHourly = isGovt
        ? (resolved.effective_half_court_govt_rate ??
          resolved.effective_half_court_public_rate ??
          resolved.effective_govt_rate)
        : (resolved.effective_half_court_public_rate ?? resolved.effective_public_rate);
      return { userHourly, publicHourly, gst };
    }

    const gst = isGovt ? resolved.effective_govt_gst_percent : resolved.effective_gst_percent;
    const hasPublicRef =
      resolved.public_rate_override !== null ||
      resolved.weekend_public_rate_override !== null ||
      baseRates.has_public_tariff;
    const publicHourly = hasPublicRef ? resolved.effective_public_rate : null;
    const userHourly = isGovt ? resolved.effective_govt_rate : resolved.effective_public_rate;
    return { userHourly, publicHourly, gst };
  };

  let netFeeAccum = 0;
  let standardPublicAccum = 0;
  let hasStandardPublicRef = false;
  let resolvedGstRate = isHalf
    ? (isGovt
        ? (baseRates.half_court_govt_gst_percent ??
          baseRates.half_court_gst_percent ??
          baseRates.govt_gst_percent)
        : (baseRates.half_court_gst_percent ?? baseRates.gst_percent))
    : isGovt
      ? baseRates.govt_gst_percent
      : baseRates.gst_percent;

  const explicitLabels: Array<string | null> = [];
  const hourlyBreakdown: HourlyPricingSegment[] = [];
  let isCustomSlotPrice = false;
  let anyWeekendRateApplied = false;

  if (dedupedSlots.length === 0) {
    const baseResolved = resolveEffectiveSlotPricing(null, baseRates, {
      dateStr: bookingDateStr,
    });
    const { userHourly, publicHourly, gst } = getRatesForResolved(baseResolved);
    const unitMultiplier = perSlotBilling ? 1 : totalHours;
    netFeeAccum = round2(userHourly * unitMultiplier);
    if (publicHourly !== null) {
      standardPublicAccum = round2(publicHourly * unitMultiplier);
      hasStandardPublicRef = true;
    }
    resolvedGstRate = gst;
    hourlyBreakdown.push({
      start_time: formatDateToTime(startTime),
      end_time: formatEndDateToTime(endTime, startTime),
      rate: netFeeAccum.toFixed(2),
      standard_public_rate: (publicHourly !== null
        ? round2(publicHourly * unitMultiplier)
        : netFeeAccum
      ).toFixed(2),
      pricing_tier_label: 'Base Tariff',
      is_weekend_rate: false,
    });
  } else {
    let coveredMins = 0;
    for (const slot of dedupedSlots) {
      const sStart = timeToMinutes(formatDateToTime(slot.start_time));
      const sEnd = endTimeToMinutes(formatEndDateToTime(slot.end_time, slot.start_time), sStart);
      const overlapStart = Math.max(startMins, sStart);
      const overlapEnd = Math.min(endMins, sEnd);
      const overlapMins = Math.max(0, overlapEnd - overlapStart);
      if (overlapMins <= 0) continue;

      const resolved = resolveEffectiveSlotPricing(slot, baseRates, {
        dateStr: bookingDateStr,
      });
      const { userHourly, publicHourly, gst } = getRatesForResolved(resolved);
      const slotSpanMins = Math.max(1, sEnd - sStart);
      const unitMultiplier = perSlotBilling ? overlapMins / slotSpanMins : overlapMins / 60;
      const segUserFee = round2(userHourly * unitMultiplier);
      const segPubFee =
        publicHourly !== null ? round2(publicHourly * unitMultiplier) : segUserFee;

      netFeeAccum += userHourly * unitMultiplier;
      if (publicHourly !== null) {
        standardPublicAccum += publicHourly * unitMultiplier;
        hasStandardPublicRef = true;
      }
      resolvedGstRate = gst;
      coveredMins += overlapMins;

      const segLabel = resolved.pricing_tier_label
        ? resolved.is_weekend_rate_applied
          ? `${resolved.pricing_tier_label} (Weekend)`
          : resolved.pricing_tier_label
        : resolved.is_weekend_rate_applied
          ? 'Weekend Rate'
          : null;

      explicitLabels.push(segLabel);
      hourlyBreakdown.push({
        start_time: minutesToTime(overlapStart),
        end_time: minutesToTime(overlapEnd),
        rate: segUserFee.toFixed(2),
        standard_public_rate: segPubFee.toFixed(2),
        pricing_tier_label: segLabel ?? 'Base Tariff',
        is_weekend_rate: resolved.is_weekend_rate_applied,
      });

      if (resolved.is_custom_slot_price) {
        isCustomSlotPrice = true;
      }
      if (resolved.is_weekend_rate_applied) {
        anyWeekendRateApplied = true;
      }
    }

    // Any uncovered remainder (e.g. edge booking extending beyond managed slots) uses facility base tariff
    const uncoveredMins = Math.max(0, totalMins - coveredMins);
    if (uncoveredMins > 0) {
      const baseResolved = resolveEffectiveSlotPricing(null, baseRates, {
        dateStr: bookingDateStr,
      });
      const { userHourly, publicHourly } = getRatesForResolved(baseResolved);
      const uncoveredHours = uncoveredMins / 60;
      netFeeAccum += userHourly * uncoveredHours;
      if (publicHourly !== null) {
        standardPublicAccum += publicHourly * uncoveredHours;
        hasStandardPublicRef = true;
      }
      explicitLabels.push(null);
    }

    netFeeAccum = round2(netFeeAccum);
    standardPublicAccum = round2(standardPublicAccum);
  }

  const totalNetWithAdmission = round2(netFeeAccum + admissionFee);
  const totalStandardWithAdmission = hasStandardPublicRef
    ? round2(standardPublicAccum + admissionFee)
    : null;

  const {
    taxableSubtotal,
    gstAmount,
    totalPaid: totalAmount,
  } = computeGstAmounts(totalNetWithAdmission, resolvedGstRate, gstMode);

  const pricingBreakdown = buildPricingBreakdown({
    taxableSubtotal,
    standardPublicBase: totalStandardWithAdmission,
    gstRate: resolvedGstRate,
    gstMode,
    gstAmount,
    finalTotal: totalAmount,
    userCategory,
    admissionFee,
  });

  // Build concise tier summary label:
  // - All standard base tariff -> null
  // - All slots share one label -> that single label
  // - Mixed tiers (e.g., Afternoon Off-Peak + Base Tariff, or Base Tariff + Evening Prime) -> joined uniquely in order
  const hasAnyExplicitLabel = explicitLabels.some((lbl) => lbl !== null);
  let pricingTierLabel: string | null = null;
  if (hasAnyExplicitLabel) {
    const uniqueOrdered: string[] = [];
    for (const lbl of explicitLabels) {
      const resolvedLbl = lbl ?? 'Base Tariff';
      if (!uniqueOrdered.includes(resolvedLbl)) {
        uniqueOrdered.push(resolvedLbl);
      }
    }
    pricingTierLabel = uniqueOrdered.join(' + ');
  }

  return {
    pricingBreakdown,
    taxableSubtotal,
    gstRate: resolvedGstRate,
    gstMode,
    gstAmount,
    admissionFee,
    totalAmount,
    pricingTierLabel,
    isCustomSlotPrice,
    isWeekendRateApplied: anyWeekendRateApplied,
    hourlyBreakdown,
  };
}

/**
 * Official Athletic Meet (Parade Ground Full Day 09:00-18:00, DO No. 704/2025/KC) pricing:
 * - Public (Unaided Schools / NGOs): ₹15,000/day (+18% GST) + ₹5,000 refundable security deposit
 * - Govt (Govt Depts, Govt & Aided Schools, Co-op Societies): ₹7,500/day (+18% GST) + ₹2,500 refundable deposit
 * GST is calculated STRICTLY on the rent subtotal — NEVER on the refundable security deposit.
 */
export function computeAthleticMeetBookingPricing(params: {
  tariffs: any[];
  userCategory: UserCategory;
  gstMode: GstModeValue;
}): {
  pricingBreakdown: PricingBreakdownSnapshot;
  taxableSubtotal: number;
  gstRate: number;
  gstMode: GstModeValue;
  gstAmount: number;
  securityDeposit: number;
  totalAmount: number;
  pricingTierLabel: string;
} {
  const activeTariffs = (params.tariffs ?? []).filter((t) => t && t.is_active !== false);
  const pubTariff = activeTariffs.find(
    (t) => t.user_category === UserCategory.PUBLIC && t.booking_type === 'ATHLETIC_MEET'
  );
  const catTariff =
    activeTariffs.find(
      (t) => t.user_category === params.userCategory && t.booking_type === 'ATHLETIC_MEET'
    ) ?? pubTariff;

  const isGovt = params.userCategory === UserCategory.GOVT_PERSONNEL;
  const standardRent = pubTariff ? round2(Number(pubTariff.base_price)) : 15000;
  const userRent = catTariff
    ? round2(Number(catTariff.base_price))
    : isGovt
      ? 7500
      : standardRent;
  const gstRate = catTariff?.gst_percent !== undefined ? round2(Number(catTariff.gst_percent)) : 18;
  const gstMode = normalizeGstMode(params.gstMode);
  const securityDeposit = isGovt ? 2500 : 5000;

  const { taxableSubtotal, gstAmount, totalPaid: rentWithGst } = computeGstAmounts(
    userRent,
    gstRate,
    gstMode
  );
  const totalAmount = round2(rentWithGst + securityDeposit);

  const pricingBreakdown = buildPricingBreakdown({
    taxableSubtotal,
    standardPublicBase: standardRent,
    gstRate,
    gstMode,
    gstAmount,
    finalTotal: totalAmount,
    userCategory: params.userCategory,
    securityDeposit,
  });

  return {
    pricingBreakdown,
    taxableSubtotal,
    gstRate,
    gstMode,
    gstAmount,
    securityDeposit,
    totalAmount,
    pricingTierLabel: 'Athletic Meet (Full Day 09:00–18:00)',
  };
}

/**
 * Official Indoor Badminton Court Exclusive Tournament Hire (up to 4 hours, DO No. 734/2026/KC):
 * - Public: ₹3,000 (incl. 18% GST)
 * - Govt Departments: ₹2,000 (incl. 18% GST)
 */
export function computeTournamentHirePricing(params: {
  tariffs: any[];
  userCategory: UserCategory;
  gstMode: GstModeValue;
}): {
  pricingBreakdown: PricingBreakdownSnapshot;
  taxableSubtotal: number;
  gstRate: number;
  gstMode: GstModeValue;
  gstAmount: number;
  totalAmount: number;
  pricingTierLabel: string;
} {
  const activeTariffs = (params.tariffs ?? []).filter((t) => t && t.is_active !== false);
  const pubTariff = activeTariffs.find(
    (t) => t.user_category === UserCategory.PUBLIC && t.booking_type === 'TOURNAMENT_HIRE'
  );
  const catTariff =
    activeTariffs.find(
      (t) => t.user_category === params.userCategory && t.booking_type === 'TOURNAMENT_HIRE'
    ) ?? pubTariff;

  const isGovt = params.userCategory === UserCategory.GOVT_PERSONNEL;
  const standardFee = pubTariff ? round2(Number(pubTariff.base_price)) : 3000;
  const userFee = catTariff
    ? round2(Number(catTariff.base_price))
    : isGovt
      ? 2000
      : standardFee;
  const gstRate = catTariff?.gst_percent !== undefined ? round2(Number(catTariff.gst_percent)) : 18;
  const gstMode = normalizeGstMode(params.gstMode);

  const { taxableSubtotal, gstAmount, totalPaid: totalAmount } = computeGstAmounts(
    userFee,
    gstRate,
    gstMode
  );

  const pricingBreakdown = buildPricingBreakdown({
    taxableSubtotal,
    standardPublicBase: standardFee,
    gstRate,
    gstMode,
    gstAmount,
    finalTotal: totalAmount,
    userCategory: params.userCategory,
  });

  return {
    pricingBreakdown,
    taxableSubtotal,
    gstRate,
    gstMode,
    gstAmount,
    totalAmount,
    pricingTierLabel: 'Tournament Hire (Exclusive · Up to 4 Hrs)',
  };
}

/**
 * Builds a deterministic structured pricing breakdown from numeric amounts.
 * Supports both EXCLUSIVE (+GST) and INCLUSIVE (Incl. GST) billing modes:
 * - In EXCLUSIVE mode, net fee before GST equals `taxableSubtotal`.
 * - In INCLUSIVE mode, net fee (inclusive of GST) equals `finalTotal`, while
 *   `taxableSubtotal = round(finalTotal / (1 + gstRate/100))` and `gstAmount = finalTotal - taxableSubtotal`.
 */
export function buildPricingBreakdown(params: {
  taxableSubtotal: number;
  standardPublicBase: number | null;
  gstRate: number;
  gstMode?: GstModeValue;
  gstAmount: number;
  finalTotal: number;
  userCategory: UserCategory;
  securityDeposit?: number;
  admissionFee?: number;
}): PricingBreakdownSnapshot {
  const taxableSubtotal = round2(params.taxableSubtotal);
  const gstRate = round2(params.gstRate);
  const gstMode = normalizeGstMode(params.gstMode);
  const gstAmount = round2(params.gstAmount);
  const finalTotal = round2(params.finalTotal);
  const securityDeposit = round2(Math.max(0, params.securityDeposit ?? 0));
  const admissionFee = round2(Math.max(0, params.admissionFee ?? 0));

  const effectiveNetFee =
    gstMode === 'INCLUSIVE' ? round2(Math.max(0, finalTotal - securityDeposit)) : taxableSubtotal;
  let baseFee = effectiveNetFee;
  let concessionDiscount = 0;

  if (
    params.userCategory === UserCategory.GOVT_PERSONNEL &&
    params.standardPublicBase !== null &&
    params.standardPublicBase > effectiveNetFee
  ) {
    baseFee = round2(params.standardPublicBase);
    concessionDiscount = round2(baseFee - effectiveNetFee);
  }

  const concessionPercent =
    baseFee > 0 && concessionDiscount > 0
      ? Math.round((concessionDiscount / baseFee) * 1000) / 10
      : 0;

  return {
    base_fee: baseFee.toFixed(2),
    concession_discount: concessionDiscount.toFixed(2),
    concession_percent: concessionPercent,
    taxable_subtotal: taxableSubtotal.toFixed(2),
    gst_rate: gstRate,
    gst_amount: gstAmount.toFixed(2),
    ...(securityDeposit > 0 ? { security_deposit: securityDeposit.toFixed(2) } : {}),
    ...(admissionFee > 0 ? { admission_fee: admissionFee.toFixed(2) } : {}),
    final_total_paid: finalTotal.toFixed(2),
  };
}

/**
 * Converts a structured breakdown into immutable snapshot columns for Prisma/PostgreSQL persistence.
 */
export function toPersistedPricingSnapshot(
  breakdown: PricingBreakdownSnapshot,
  gstMode: GstModeValue = 'EXCLUSIVE'
): PersistedPricingSnapshotColumns {
  return {
    base_fee: Number(breakdown.base_fee).toFixed(2),
    concession_discount: Number(breakdown.concession_discount).toFixed(2),
    taxable_subtotal: Number(breakdown.taxable_subtotal).toFixed(2),
    gst_rate: Number(breakdown.gst_rate).toFixed(2),
    gst_mode: normalizeGstMode(gstMode),
    gst_amount: Number(breakdown.gst_amount).toFixed(2),
    total_paid: Number(breakdown.final_total_paid).toFixed(2),
  };
}

/**
 * Reads the persisted GST billing mode from a Payment, SlotBooking, or Membership record.
 */
export function extractSavedGstMode(record: any): GstModeValue {
  return normalizeGstMode(record?.gst_mode);
}

/**
 * Reads an immutable historical pricing snapshot directly from a Payment, SlotBooking,
 * or Membership record WITHOUT touching live Tariff table rows.
 * Returns null only if the record predates snapshot columns (legacy/mock records).
 */
export function extractSavedPricingSnapshot(record: any): PricingBreakdownSnapshot | null {
  if (!record) return null;

  const hasBaseFee = record.base_fee !== undefined && record.base_fee !== null;
  const hasGstRate = record.gst_rate !== undefined && record.gst_rate !== null;

  if (!hasBaseFee || !hasGstRate) {
    return null;
  }

  const baseFee = round2(Number(record.base_fee));
  const concessionDiscount = round2(Number(record.concession_discount ?? 0));
  const taxableSubtotal = round2(
    Number(
      record.taxable_subtotal ??
        record.base_amount ??
        Math.max(0, baseFee - concessionDiscount)
    )
  );
  const gstRate = round2(Number(record.gst_rate));
  const gstAmount = round2(
    Number(record.gst_amount ?? round2(taxableSubtotal * (gstRate / 100)))
  );
  const securityDeposit = round2(Math.max(0, Number(record.security_deposit ?? 0)));
  const admissionFee = round2(Math.max(0, Number(record.admission_fee ?? 0)));
  const computedTotal = round2(taxableSubtotal + gstAmount + securityDeposit);

  const rawTotalAmount =
    record.total_amount !== undefined && record.total_amount !== null
      ? round2(Number(record.total_amount))
      : null;
  const rawTotalPaid =
    record.total_paid !== undefined && record.total_paid !== null
      ? round2(Number(record.total_paid))
      : null;

  // Guard against pending/unsettled placeholders (`total_paid = '0.00'`) masking a non-zero `total_amount`
  const finalTotalPaid =
    rawTotalPaid !== null && (rawTotalPaid > 0 || (rawTotalAmount ?? computedTotal) <= 0)
      ? rawTotalPaid
      : rawTotalAmount !== null && (rawTotalAmount > 0 || computedTotal <= 0)
        ? rawTotalAmount
        : computedTotal;

  const concessionPercent =
    baseFee > 0 && concessionDiscount > 0
      ? Math.round((concessionDiscount / baseFee) * 1000) / 10
      : 0;

  return {
    base_fee: baseFee.toFixed(2),
    concession_discount: concessionDiscount.toFixed(2),
    concession_percent: concessionPercent,
    taxable_subtotal: taxableSubtotal.toFixed(2),
    gst_rate: gstRate,
    gst_amount: gstAmount.toFixed(2),
    ...(securityDeposit > 0 ? { security_deposit: securityDeposit.toFixed(2) } : {}),
    ...(admissionFee > 0 ? { admission_fee: admissionFee.toFixed(2) } : {}),
    final_total_paid: finalTotalPaid.toFixed(2),
  };
}
