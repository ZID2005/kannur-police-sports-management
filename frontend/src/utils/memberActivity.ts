import type { ApiMembership, ApiSlotBooking, BackendSessionWindow, BackendUserRole } from '../api/client';

const IST_OFFSET_MS = 330 * 60 * 1000;

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_FULL_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const CORE_VENUE_META: Record<string, { shortLabel: string; color: string }> = {
  POLICE_TURF: { shortLabel: 'Police Turf', color: '#165DF5' },
  FOOTBALL_GROUND: { shortLabel: 'Football Ground', color: '#059669' },
  BADMINTON_COURT: { shortLabel: 'Badminton Court', color: '#6366F1' },
  SYNTHETIC_TRACK: { shortLabel: 'Synthetic Track', color: '#0EA5E9' },
};

const CUSTOM_VENUE_PALETTE = [
  '#0284C7',
  '#0D9488',
  '#4F46E5',
  '#D97706',
  '#2563EB',
  '#475569',
] as const;

export interface MonthlyActivityBucket {
  monthKey: string;
  shortLabel: string;
  fullLabel: string;
  bookingsCount: number;
  hoursBooked: number;
}

export interface VenueMixItem {
  facilityCode: string;
  facilityName: string;
  shortLabel: string;
  bookingsCount: number;
  hoursBooked: number;
  percentage: number;
  color: string;
}

export interface MemberActivityInsightsSummary {
  hasActivity: boolean;
  totalConfirmedBookings: number;
  pendingPaymentBookingsCount: number;
  totalHoursBooked: number;
  upcomingActiveBookings: number;
  completedSessions: number;
  concessionSavedInr: number;
  isGovtAccount: boolean;
  monthlyActivity: MonthlyActivityBucket[];
  maxMonthlyBookings: number;
  maxMonthlyHours: number;
  venueMix: VenueMixItem[];
}

export interface TrackMembershipProgress {
  passCode: string;
  facilityName: string;
  sessionWindow: BackendSessionWindow;
  sessionLabel: string;
  startDateIso: string | null;
  endDateIso: string | null;
  startDateLabel: string;
  expiryDateLabel: string;
  totalDays: number;
  daysRemaining: number;
  daysElapsed: number;
  percentRemaining: number;
  isExpiringSoon: boolean;
  durationMonths: number;
}

export interface HomeMonthlyActivitySummary {
  monthKey: string;
  bookingsCount: number;
  hoursBooked: number;
  comingUpCount: number;
  upcomingConfirmedBookings: ApiSlotBooking[];
}

function round1(val: number): number {
  return Math.round((val + Number.EPSILON) * 10) / 10;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function getIstNowParts(referenceDate: Date = new Date()): {
  year: number;
  monthIndex: number;
  day: number;
  todayIso: string;
  nowMinutes: number;
} {
  const shifted = new Date(referenceDate.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const monthIndex = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const todayIso = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    year,
    monthIndex,
    day,
    todayIso,
    nowMinutes: hours * 60 + minutes,
  };
}

export function parseTimeToMinutes(timeStr?: string | null): number {
  if (!timeStr) return 0;
  const trimmed = timeStr.trim();
  const isoMatch = trimmed.match(/T(\d{2}):(\d{2})/);
  if (isoMatch) {
    if (trimmed.startsWith('1970-01-02') && isoMatch[1] === '00' && isoMatch[2] === '00') {
      return 24 * 60;
    }
    const h = Number.parseInt(isoMatch[1], 10);
    const m = Number.parseInt(isoMatch[2], 10);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
  }
  const parts = trimmed.split(':');
  const h = Number.parseInt(parts[0] ?? '0', 10);
  const m = Number.parseInt(parts[1] ?? '0', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function resolveBookingEndMinutes(
  startTime?: string | null,
  endTime?: string | null
): number {
  const startMins = parseTimeToMinutes(startTime);
  const endMins = parseTimeToMinutes(endTime);
  if (endMins === 0 && startMins > 0) {
    return 24 * 60;
  }
  return endMins;
}

export function getBookingDurationMinutes(
  startTime?: string | null,
  endTime?: string | null,
  fallbackHours?: number | null
): number {
  if (startTime && endTime) {
    const startMins = parseTimeToMinutes(startTime);
    const endMins = resolveBookingEndMinutes(startTime, endTime);
    const diff = endMins - startMins;
    if (diff > 0) return diff;
  }
  if (typeof fallbackHours === 'number' && Number.isFinite(fallbackHours) && fallbackHours > 0) {
    return Math.round(fallbackHours * 60);
  }
  return 60;
}

export function getBookingDurationHours(
  startTime?: string | null,
  endTime?: string | null,
  fallbackHours?: number | null
): number {
  return round2(getBookingDurationMinutes(startTime, endTime, fallbackHours) / 60);
}

/**
 * Pure helper powering the Home page ("THIS MONTH — Your activity") card and
 * "Next confirmed booking" banner:
 * - Strictly counts only `CONFIRMED` bookings (excludes `PENDING_PAYMENT`, `CANCELLED`, `HOLD_EXPIRED`, `REFUNDED`).
 * - Compares dates against current month & year in IST (`Asia/Kolkata`, UTC+05:30).
 * - Sums exact booked minutes for current IST month and rounds cleanly (`round2(mins / 60)`).
 * - Counts all upcoming `CONFIRMED` bookings whose slot end time is still in the future in IST
 *   (excluding finished slots earlier today, and including future months).
 */
export function computeHomeMonthlyActivity(params: {
  bookings: ApiSlotBooking[];
  referenceDate?: Date;
}): HomeMonthlyActivitySummary {
  const { bookings, referenceDate = new Date() } = params;
  const { year, monthIndex, todayIso, nowMinutes } = getIstNowParts(referenceDate);
  const monthKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;

  let bookingsCount = 0;
  let currentMonthMinutes = 0;
  const upcomingWithSortKey: Array<{ booking: ApiSlotBooking; sortKey: string }> = [];

  for (const booking of bookings) {
    if (booking.status !== 'CONFIRMED') {
      continue;
    }

    const dateIso = (booking.booking_date_formatted || booking.booking_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      continue;
    }

    const startStr = booking.start_time_formatted || booking.start_time || '';
    const endStr = booking.end_time_formatted || booking.end_time || '';

    if (dateIso.slice(0, 7) === monthKey) {
      bookingsCount += 1;
      currentMonthMinutes += getBookingDurationMinutes(
        startStr,
        endStr,
        booking.duration_hours
      );
    }

    const startMins = parseTimeToMinutes(startStr);
    const endMins = resolveBookingEndMinutes(startStr, endStr);
    const isUpcoming =
      dateIso > todayIso || (dateIso === todayIso && endMins > nowMinutes);

    if (isUpcoming) {
      const startHh = String(Math.floor(startMins / 60)).padStart(2, '0');
      const startMm = String(startMins % 60).padStart(2, '0');
      upcomingWithSortKey.push({
        booking,
        sortKey: `${dateIso}T${startHh}:${startMm}`,
      });
    }
  }

  upcomingWithSortKey.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  return {
    monthKey,
    bookingsCount,
    hoursBooked: round2(currentMonthMinutes / 60),
    comingUpCount: upcomingWithSortKey.length,
    upcomingConfirmedBookings: upcomingWithSortKey.map((item) => item.booking),
  };
}

export function getVenueDisplayMeta(
  facilityCode: string,
  facilityName?: string | null,
): { shortLabel: string; color: string } {
  const normalizedCode = facilityCode.trim().toUpperCase();
  const core = CORE_VENUE_META[normalizedCode];
  if (core) return core;

  let hash = 0;
  for (let i = 0; i < normalizedCode.length; i += 1) {
    hash = (hash * 31 + normalizedCode.charCodeAt(i)) >>> 0;
  }
  const color = CUSTOM_VENUE_PALETTE[hash % CUSTOM_VENUE_PALETTE.length];

  const cleanName = facilityName?.trim();
  const shortLabel = cleanName
    ? cleanName
        .replace(/^Kannur\s+(City\s+)?Police\s+/i, '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .trim()
    : normalizedCode
        .split('_')
        .map((part) => (part ? `${part[0]}${part.slice(1).toLowerCase()}` : ''))
        .join(' ');

  return {
    shortLabel: shortLabel.length > 26 ? `${shortLabel.slice(0, 24).trim()}…` : shortLabel || normalizedCode,
    color,
  };
}

function buildLast6MonthBuckets(year: number, monthIndex: number): MonthlyActivityBucket[] {
  const buckets: MonthlyActivityBucket[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(year, monthIndex - offset, 1));
    const y = dt.getUTCFullYear();
    const mIdx = dt.getUTCMonth();
    const monthKey = `${y}-${String(mIdx + 1).padStart(2, '0')}`;
    buckets.push({
      monthKey,
      shortLabel: MONTH_SHORT_NAMES[mIdx],
      fullLabel: `${MONTH_FULL_NAMES[mIdx]} ${y}`,
      bookingsCount: 0,
      hoursBooked: 0,
    });
  }
  return buckets;
}

export function computeMemberActivityInsights(params: {
  bookings: ApiSlotBooking[];
  memberships?: ApiMembership[];
  userRole?: BackendUserRole | string | null;
  referenceDate?: Date;
}): MemberActivityInsightsSummary {
  const { bookings, memberships = [], userRole, referenceDate = new Date() } = params;
  const { year, monthIndex, todayIso, nowMinutes } = getIstNowParts(referenceDate);
  const isGovtAccount = userRole === 'GOVT_PERSONNEL';

  const monthlyActivity = buildLast6MonthBuckets(year, monthIndex);
  const bucketMap = new Map<string, MonthlyActivityBucket>();
  for (const bucket of monthlyActivity) {
    bucketMap.set(bucket.monthKey, bucket);
  }

  let totalConfirmedBookings = 0;
  let pendingPaymentBookingsCount = 0;
  let totalHoursBooked = 0;
  let upcomingActiveBookings = 0;
  let completedSessions = 0;
  let bookingConcessionSaved = 0;

  const venueAccumulator = new Map<
    string,
    { facilityCode: string; facilityName: string; bookingsCount: number; hoursBooked: number }
  >();

  for (const booking of bookings) {
    if (booking.status === 'CANCELLED' || booking.status === 'REFUNDED') {
      continue;
    }

    const dateIso = (booking.booking_date_formatted || booking.booking_date || '').slice(0, 10);
    const startStr = booking.start_time_formatted || booking.start_time || '';
    const endStr = booking.end_time_formatted || booking.end_time || '';
    const endMins = resolveBookingEndMinutes(startStr, endStr);
    const isPast = Boolean(dateIso) && (dateIso < todayIso || (dateIso === todayIso && endMins <= nowMinutes));

    if (booking.status === 'PENDING_PAYMENT') {
      pendingPaymentBookingsCount += 1;
      if (!isPast) {
        upcomingActiveBookings += 1;
      }
      continue;
    }

    if (booking.status !== 'CONFIRMED') {
      continue;
    }

    totalConfirmedBookings += 1;
    const hours = getBookingDurationHours(startStr, endStr);
    totalHoursBooked = round2(totalHoursBooked + hours);

    if (isPast) {
      completedSessions += 1;
    } else {
      upcomingActiveBookings += 1;
    }

    const discountRaw =
      booking.pricing_breakdown?.concession_discount ??
      booking.fee_breakdown?.concession_discount ??
      0;
    const discountNum = Number(discountRaw);
    if (Number.isFinite(discountNum) && discountNum > 0) {
      bookingConcessionSaved = round2(bookingConcessionSaved + discountNum);
    }

    const monthKey = dateIso.slice(0, 7);
    const bucket = bucketMap.get(monthKey);
    if (bucket) {
      bucket.bookingsCount += 1;
      bucket.hoursBooked = round2(bucket.hoursBooked + hours);
    }

    const isTrackVisit =
      booking.activity_mode === 'TRACK_CHECKIN' ||
      String(booking.facility?.code || '').toUpperCase() === 'SYNTHETIC_TRACK';
    const facilityCode = isTrackVisit
      ? 'SYNTHETIC_TRACK'
      : String(booking.facility?.code || booking.facility_id || 'OTHER').toUpperCase();
    const facilityName = isTrackVisit
      ? 'Kannur City Police 8-Lane Synthetic Athletic Track'
      : booking.facility?.name || facilityCode;
    const existing = venueAccumulator.get(facilityCode);
    if (existing) {
      existing.bookingsCount += 1;
      existing.hoursBooked = round2(existing.hoursBooked + hours);
    } else {
      venueAccumulator.set(facilityCode, {
        facilityCode,
        facilityName,
        bookingsCount: 1,
        hoursBooked: hours,
      });
    }
  }

  let membershipConcessionSaved = 0;
  for (const m of memberships) {
    if (m.status !== 'ACTIVE' && m.status !== 'EXPIRED') continue;
    const discountNum = Number(m.pricing_breakdown?.concession_discount ?? 0);
    if (Number.isFinite(discountNum) && discountNum > 0) {
      membershipConcessionSaved = round2(membershipConcessionSaved + discountNum);
    }
  }

  const venueMix: VenueMixItem[] = Array.from(venueAccumulator.values())
    .sort((a, b) => {
      if (b.bookingsCount !== a.bookingsCount) return b.bookingsCount - a.bookingsCount;
      return a.facilityName.localeCompare(b.facilityName);
    })
    .map((entry) => {
      const meta = getVenueDisplayMeta(entry.facilityCode, entry.facilityName);
      return {
        facilityCode: entry.facilityCode,
        facilityName: entry.facilityName,
        shortLabel: meta.shortLabel,
        bookingsCount: entry.bookingsCount,
        hoursBooked: entry.hoursBooked,
        percentage:
          totalConfirmedBookings > 0
            ? round1((entry.bookingsCount / totalConfirmedBookings) * 100)
            : 0,
        color: meta.color,
      };
    });

  const maxMonthlyBookings = monthlyActivity.reduce(
    (max, item) => Math.max(max, item.bookingsCount),
    0,
  );
  const maxMonthlyHours = monthlyActivity.reduce(
    (max, item) => Math.max(max, item.hoursBooked),
    0,
  );

  return {
    hasActivity: totalConfirmedBookings > 0,
    totalConfirmedBookings,
    pendingPaymentBookingsCount,
    totalHoursBooked,
    upcomingActiveBookings,
    completedSessions,
    concessionSavedInr: round2(bookingConcessionSaved + membershipConcessionSaved),
    isGovtAccount,
    monthlyActivity,
    maxMonthlyBookings,
    maxMonthlyHours,
    venueMix,
  };
}

export function formatSessionWindowLabel(sessionWindow: BackendSessionWindow): string {
  switch (sessionWindow) {
    case 'MORNING':
      return 'Morning Session';
    case 'EVENING':
      return 'Evening Session';
    case 'BOTH':
      return 'Morning & Evening';
    default:
      return 'Track Session';
  }
}

function formatUtcDateShort(isoDate: string): string {
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  return `${dt.getUTCDate()} ${MONTH_SHORT_NAMES[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}

export function computeTrackMembershipProgress(
  membership: ApiMembership,
  referenceDate: Date = new Date(),
): TrackMembershipProgress {
  const { todayIso } = getIstNowParts(referenceDate);
  const todayUtcMs = Date.parse(`${todayIso}T00:00:00.000Z`);

  const startDateIso = (membership.valid_from || membership.start_date)
    ? String(membership.valid_from || membership.start_date).slice(0, 10)
    : null;
  const endDateIso = (membership.valid_until || membership.end_date)
    ? String(membership.valid_until || membership.end_date).slice(0, 10)
    : null;

  const fallbackTotalDays = Math.max(30, (membership.duration_months || 1) * 30);

  let totalDays = fallbackTotalDays;
  let daysRemaining = fallbackTotalDays;

  if (startDateIso && endDateIso) {
    const startMs = Date.parse(`${startDateIso}T00:00:00.000Z`);
    const endMs = Date.parse(`${endDateIso}T00:00:00.000Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      totalDays = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
      daysRemaining = Math.max(
        0,
        Math.min(totalDays, Math.round((endMs - todayUtcMs) / 86_400_000)),
      );
    }
  } else if (endDateIso) {
    const endMs = Date.parse(`${endDateIso}T00:00:00.000Z`);
    if (Number.isFinite(endMs)) {
      daysRemaining = Math.max(
        0,
        Math.min(totalDays, Math.round((endMs - todayUtcMs) / 86_400_000)),
      );
    }
  }

  if (typeof membership.days_remaining === 'number' && Number.isFinite(membership.days_remaining)) {
    daysRemaining = Math.max(0, Math.min(totalDays, membership.days_remaining));
  }

  const daysElapsed = Math.max(0, totalDays - daysRemaining);
  const percentRemaining = Math.round((daysRemaining / totalDays) * 100);
  const isExpiringSoon =
    membership.renewal_status === 'EXPIRING_SOON'
      ? true
      : membership.renewal_status === 'ACTIVE'
        ? false
        : daysRemaining <= 5;

  return {
    passCode: membership.pass_code,
    facilityName: membership.facility?.name ?? 'Kannur City Police 8-Lane Synthetic Athletic Track',
    sessionWindow: membership.session_window,
    sessionLabel: formatSessionWindowLabel(membership.session_window),
    startDateIso,
    endDateIso,
    startDateLabel: startDateIso ? formatUtcDateShort(startDateIso) : 'Active',
    expiryDateLabel: endDateIso ? formatUtcDateShort(endDateIso) : 'Active',
    totalDays,
    daysRemaining,
    daysElapsed,
    percentRemaining,
    isExpiringSoon,
    durationMonths: membership.duration_months || 1,
  };
}
