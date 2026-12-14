import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ApiError,
  bookingsApi,
  facilitiesApi,
  membershipsApi,
  paymentsApi,
  type ApiFacility,
  type ApiFacilityAvailabilitySummaryResponse,
  type ApiMembership,
  type ApiPublicSlotsResponse,
  type ApiSlotBooking,
  type AvailabilityDayStatus,
  type BackendBookingActivityMode,
  type BackendBookingLockMode,
  type BackendCourtPartition,
  type BackendGstMode,
  type FacilityOperationalStatus,
  type PublicSlotOperationalStatus,
} from '@/api/client';
import { completeGatewayOrMockSettlement } from '@/lib/razorpay';
import { RazorpayVerifyingOverlay } from '@/components/payments/RefundStatusBadge';
import { AlertCircle, ArrowRight, CheckCircle2, Footprints, Loader2, Lock, ShieldCheck } from 'lucide-react';
import {
  VenueSelectorCards,
  type BadmintonActivityMode,
  type ParadeActivityMode,
} from '@/components/bookings/VenueSelectorCards';
import { SlotSelectionWorkspace } from '@/components/bookings/SlotSelectionWorkspace';
import {
  BookingSummaryCard,
  type CustomBookingSummaryOverride,
} from '@/components/bookings/BookingSummaryCard';
import {
  AthleticMeetPanel,
  BadmintonTournamentPanel,
  WalkingTrackPanel,
  WalkingTrackSidebarCard,
} from '@/components/bookings/OfficialActivityPanels';
import { DotMatrix } from '@/components/ui/DotMatrix';
import { PageLoader } from '@/components/ui/PageLoader';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import {
  bookingPortalMeta,
  guestBookingRegistrant,
} from '@/data/mockData';
import type {
  BookingCourtOption,
  BookingDateOption,
  BookingPortalMeta,
  BookingReceiptData,
  BookingRegistrant,
  BookingTimeSlot,
  BookingVenue,
} from '@/types/bookings';
import {
  computeClientGst,
  formatGstBadgeLabel,
  resolveEffectiveTotalPaid,
  round2,
} from '@/utils/gstCalc';
import { formatIstDate, formatIstTime, shiftIstIsoDate } from '@/utils/istDate';
import { getIstNowParts } from '@/utils/memberActivity';
import {
  LATEST_BOOKING_RECEIPT_KEY,
  getUserRoleDisplayLabel,
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '@/utils/userAccess';
import '@/styles/bookings.css';

export { LATEST_BOOKING_RECEIPT_KEY };

const LEGACY_SLUG_TO_CODE: Record<string, string> = {
  'police-turf': 'POLICE_TURF',
  'football-ground': 'FOOTBALL_GROUND',
  'indoor-badminton': 'BADMINTON_COURT',
  'badminton-court': 'BADMINTON_COURT',
};

const CORE_VENUE_IMAGES: Record<string, { url: string; alt: string; badge: string; icon: string }> = {
  POLICE_TURF: {
    url: '/images/facilities/police-turf.jpg',
    alt: 'Police Turf floodlit artificial 7-a-side football turf',
    badge: 'Turf',
    icon: 'sports_soccer',
  },
  FOOTBALL_GROUND: {
    url: '/images/facilities/football-ground.jpg',
    alt: 'Police Parade natural grass football ground',
    badge: 'Stadium',
    icon: 'sports_soccer',
  },
  BADMINTON_COURT: {
    url: '/images/facilities/badminton-court.jpg',
    alt: 'Indoor wooden badminton court complex',
    badge: 'Indoor',
    icon: 'sports_tennis',
  },
};

function normalizeVenueCode(param: string | null): string | null {
  if (!param) return null;
  const trimmed = param.trim();
  if (!trimmed) return null;
  return LEGACY_SLUG_TO_CODE[trimmed.toLowerCase()] ?? trimmed.toUpperCase();
}

function normalizePartitionToCourtId(param: string | null): BookingCourtOption['id'] {
  if (!param) return 'full';
  const upper = param.trim().toUpperCase();
  if (upper === 'HALF_A') return 'half_a';
  if (upper === 'HALF_B') return 'half_b';
  return 'full';
}

function normalizeParadeModeParam(param: string | null): ParadeActivityMode {
  if (!param) return 'FOOTBALL';
  const upper = param.trim().toUpperCase();
  if (upper === 'WALKING_TRACK' || upper === 'TRACK' || upper === 'TRACK_CHECKIN') {
    return 'WALKING_TRACK';
  }
  if (upper === 'ATHLETIC_MEET' || upper === 'MEET') return 'ATHLETIC_MEET';
  return 'FOOTBALL';
}

function normalizeBadmintonModeParam(param: string | null): BadmintonActivityMode {
  if (!param) return 'REGULAR';
  const upper = param.trim().toUpperCase();
  if (upper === 'TOURNAMENT_HIRE' || upper === 'TOURNAMENT') return 'TOURNAMENT_HIRE';
  return 'REGULAR';
}

function normalizePreferredTime(param: string | null): string | null {
  if (!param) return null;
  const trimmed = param.trim();
  return /^\d{2}:\d{2}$/.test(trimmed) ? trimmed : null;
}

function formatTime12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function hhmmToMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minsToHhmmStr(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getClientIstDateAndMinutes(now: Date = new Date()): {
  todayIst: string;
  nowIstMinutes: number;
} {
  const { todayIso, nowMinutes } = getIstNowParts(now);
  return {
    todayIst: todayIso,
    nowIstMinutes: nowMinutes,
  };
}

function addDaysIso(isoDate: string, delta: number): string {
  return shiftIstIsoDate(isoDate, delta);
}

function buildDateOptionFromIso(isoDate: string, todayIso: string): BookingDateOption {
  const isToday = isoDate === todayIso;
  const fullLabel = formatIstDate(
    isoDate,
    {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    isoDate,
  );
  return {
    id: isoDate,
    dayShort: isToday
      ? 'Today'
      : formatIstDate(isoDate, { weekday: 'short' }, isoDate),
    dateNum: formatIstDate(isoDate, { day: 'numeric' }, isoDate.slice(8, 10)),
    monthShort: formatIstDate(isoDate, { month: 'short' }, ''),
    fullDateLabel: fullLabel,
    ticketDateLabel: fullLabel,
    slotsCountLabel: '...',
    isToday,
    isPast: isoDate < todayIso,
  };
}

function buildRollingDates(todayIso: string): BookingDateOption[] {
  const list: BookingDateOption[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const iso = addDaysIso(todayIso, offset);
    list.push(buildDateOptionFromIso(iso, todayIso));
  }
  return list;
}

function formatAvailabilityLabel(
  status: AvailabilityDayStatus,
  openSlots: number,
  venueOpStatus: FacilityOperationalStatus,
  isToday?: boolean,
): string {
  if (status === 'UNAVAILABLE') {
    if (venueOpStatus === 'CLOSED') return 'Closed';
    if (venueOpStatus === 'MAINTENANCE') return 'Maint.';
    return isToday ? 'Ended' : 'Blocked';
  }
  if (status === 'FULL') return 'Full';
  if (status === 'FILLING_FAST') return `${openSlots} Left`;
  return `${openSlots} Open`;
}

function formatCourtModeLabel(
  partition: BackendCourtPartition,
  isPartitionable: boolean,
  activityMode?: BackendBookingActivityMode,
  facilityCode?: string,
): string {
  if (activityMode === 'ATHLETIC_MEET') return 'Athletic Meet · Full Day (9:00 AM – 6:00 PM)';
  if (activityMode === 'TOURNAMENT_HIRE') return 'Tournament Hire (Up to 4 Hours)';
  if (activityMode === 'TRACK_CHECKIN') return 'Track Pass Visit';
  if (partition === 'HALF_A') return 'Half Court A (5s)';
  if (partition === 'HALF_B') return 'Half Court B (5s)';
  if (facilityCode === 'BADMINTON_COURT') return 'Court 2 (90-Min Monthly Batch)';
  return isPartitionable ? 'Full Court (7s)' : 'Full Court';
}

function mapFacilityToBookingVenue(fac: ApiFacility): BookingVenue {
  const media = CORE_VENUE_IMAGES[fac.code];
  const fullTariff =
    fac.tariffs.find((tItem) => tItem.booking_type === 'FULL_COURT') ?? fac.tariffs[0];
  const halfTariff = fac.tariffs.find((tItem) => tItem.booking_type === 'HALF_COURT');
  const athleticMeetTariff = fac.tariffs.find((tItem) => tItem.booking_type === 'ATHLETIC_MEET');
  const admissionTariff = fac.tariffs.find((tItem) => tItem.booking_type === 'ADMISSION_FEE');
  const tournamentTariff = fac.tariffs.find((tItem) => tItem.booking_type === 'TOURNAMENT_HIRE');

  const fullRate = fullTariff ? Number(fullTariff.base_price) : 0;
  const fullStandard = fullTariff?.standard_base_price
    ? Number(fullTariff.standard_base_price)
    : fullRate;
  const fullDiscount = fullTariff?.concession_discount
    ? Number(fullTariff.concession_discount)
    : Math.max(0, fullStandard - fullRate);
  const fullConcessionPct = fullTariff?.concession_percent ?? 0;
  const gstRate = fullTariff ? Number(fullTariff.gst_percent) : 18;

  const halfRate = halfTariff ? Number(halfTariff.base_price) : Math.round(fullRate / 2);
  const halfStandard = halfTariff?.standard_base_price
    ? Number(halfTariff.standard_base_price)
    : halfRate;
  const halfDiscount = halfTariff?.concession_discount
    ? Number(halfTariff.concession_discount)
    : Math.max(0, halfStandard - halfRate);
  const halfConcessionPct = halfTariff?.concession_percent ?? fullConcessionPct;
  const halfGstRate = halfTariff ? Number(halfTariff.gst_percent) : gstRate;

  const athleticMeetPublicRate = athleticMeetTariff
    ? Number(athleticMeetTariff.standard_base_price ?? athleticMeetTariff.base_price)
    : 15000;
  const athleticMeetGovtRate = athleticMeetTariff
    ? fac.user_category === 'GOVT_PERSONNEL'
      ? Number(athleticMeetTariff.base_price)
      : round2(athleticMeetPublicRate * 0.5)
    : 7500;
  const admissionFeePublicRate = admissionTariff
    ? Number(admissionTariff.standard_base_price ?? admissionTariff.base_price)
    : 1000;
  const admissionFeeGovtRate = admissionTariff ? Number(admissionTariff.base_price) : 1000;
  const tournamentPublicRate = tournamentTariff
    ? Number(tournamentTariff.standard_base_price ?? tournamentTariff.base_price)
    : 3000;
  const tournamentGovtRate = tournamentTariff
    ? fac.user_category === 'GOVT_PERSONNEL'
      ? Number(tournamentTariff.base_price)
      : 2000
    : 2000;

  const athleticMeetGstRate = athleticMeetTariff
    ? Number(athleticMeetTariff.gst_percent)
    : gstRate;
  const tournamentGstRate = tournamentTariff ? Number(tournamentTariff.gst_percent) : gstRate;

  const courtIcon = media?.icon ?? 'sports_score';
  const isBadminton = fac.code === 'BADMINTON_COURT';
  const unitSuffix = isBadminton ? '/mo' : '/hr';

  const courtOptions: BookingCourtOption[] = fac.is_partitionable
    ? [
      {
        id: 'full',
        partition: 'FULL',
        label: `Full Court • ₹${fullRate.toLocaleString('en-IN')}/hr`,
        shortName: 'Full Court (7s)',
        turfBadge: 'FULL COURT',
        icon: courtIcon,
        hourlyRate: fullRate,
        standardHourlyRate: fullStandard,
        concessionDiscount: fullDiscount,
        concessionPercent: fullConcessionPct,
        gstRate,
      },
      {
        id: 'half_a',
        partition: 'HALF_A',
        label: `Half A • ₹${halfRate.toLocaleString('en-IN')}/hr`,
        shortName: 'Half Court A (5s)',
        turfBadge: 'HALF COURT A',
        icon: 'crop_free',
        hourlyRate: halfRate,
        standardHourlyRate: halfStandard,
        concessionDiscount: halfDiscount,
        concessionPercent: halfConcessionPct,
        gstRate: halfGstRate,
      },
      {
        id: 'half_b',
        partition: 'HALF_B',
        label: `Half B • ₹${halfRate.toLocaleString('en-IN')}/hr`,
        shortName: 'Half Court B (5s)',
        turfBadge: 'HALF COURT B',
        icon: 'crop_free',
        hourlyRate: halfRate,
        standardHourlyRate: halfStandard,
        concessionDiscount: halfDiscount,
        concessionPercent: halfConcessionPct,
        gstRate: halfGstRate,
      },
    ]
    : [
      {
        id: 'full',
        partition: 'FULL',
        label: `${isBadminton ? 'Court 2 Batch' : 'Full Court'} • ₹${fullRate.toLocaleString('en-IN')}${unitSuffix}`,
        shortName: isBadminton ? 'Court 2 (90-Min Batch)' : 'Full Court',
        turfBadge: isBadminton ? 'COURT 2' : 'FULL COURT',
        icon: courtIcon,
        hourlyRate: fullRate,
        standardHourlyRate: fullStandard,
        concessionDiscount: fullDiscount,
        concessionPercent: fullConcessionPct,
        gstRate,
      },
    ];

  const badgeText =
    media?.badge ??
    (fac.category ? fac.category.split(/\s+/)[0].slice(0, 10) : 'Venue');
  const subtitle =
    fac.description ||
    (fac.is_partitionable
      ? 'Full / Half Court Partitionable Venue'
      : `${fac.court_count ?? 1} ${fac.court_unit_label ?? 'Court'} • ${fac.category ?? 'Sports Arena'}`);

  const rateCategoryLabel =
    fac.user_category === 'GOVT_PERSONNEL' ? 'Govt / Police Rate' : 'General Public Rate';
  const gstMode: BackendGstMode = fac.gst_mode === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';
  const bookingLockMode: BackendBookingLockMode =
    fac.booking_lock_mode === 'SHARED_CAPACITY' ? 'SHARED_CAPACITY' : 'EXCLUSIVE';
  const slotCapacity = fac.slot_capacity ?? fac.max_capacity_per_slot ?? 1;
  const gstLabel = formatGstBadgeLabel(gstRate, gstMode);
  const halfGstLabel = formatGstBadgeLabel(halfGstRate, gstMode);

  const regularTariffPrices = fac.tariffs
    .filter((tItem) =>
      isBadminton
        ? tItem.booking_type === 'MONTHLY_PASS' || tItem.booking_type === 'FULL_COURT'
        : tItem.booking_type === 'FULL_COURT' || tItem.booking_type === 'HALF_COURT',
    )
    .flatMap((tItem) => [
      Number(tItem.base_price),
      Number(tItem.standard_base_price ?? tItem.base_price),
    ])
    .filter((n) => Number.isFinite(n) && n > 0);
  const minTariffRate =
    regularTariffPrices.length > 0 ? Math.min(...regularTariffPrices) : fullRate;
  const maxTariffRate =
    regularTariffPrices.length > 0 ? Math.max(...regularTariffPrices) : fullRate;

  const priceLabel = isBadminton
    ? minTariffRate < maxTariffRate
      ? `₹${minTariffRate.toLocaleString('en-IN')} – ₹${maxTariffRate.toLocaleString('en-IN')} / mo`
      : `₹${fullRate.toLocaleString('en-IN')} / mo`
    : minTariffRate < maxTariffRate
      ? `₹${minTariffRate.toLocaleString('en-IN')} – ₹${maxTariffRate.toLocaleString('en-IN')} / hr`
      : `₹${fullRate.toLocaleString('en-IN')} / hr`;

  const rateBannerText = isBadminton
    ? `Court 2 Monthly Batch: ₹${fullRate.toLocaleString('en-IN')}/mo (${gstLabel})`
    : `${rateCategoryLabel}: ₹${fullRate.toLocaleString('en-IN')}/hr Full${fac.is_partitionable ? ` • ₹${halfRate.toLocaleString('en-IN')}/hr Half Court` : ''
    } (${gstLabel}${fac.is_partitionable && halfGstRate !== gstRate ? ` / Half ${halfGstLabel}` : ''})`;

  const operatingHoursText = isBadminton
    ? 'Morning 05:00–11:00 AM · Evening 05:30–10:00 PM (7 × 90-min batches) · Off-slot Tournament Hire 11:00 AM–05:30 PM'
    : fac.code === 'FOOTBALL_GROUND'
      ? `Operating Hours: ${formatTime12h(fac.operating_start)} – ${formatTime12h(fac.operating_end)} • Closed Fridays until 10:00 AM (Police Parade) • Max ${fac.daily_user_hour_cap} hrs/day`
      : `Operating Hours: ${formatTime12h(fac.operating_start)} – ${formatTime12h(
        fac.operating_end,
      )} • Max ${fac.daily_user_hour_cap} hrs/day • Instant booking confirmation & GST receipt`;

  return {
    id: fac.code,
    code: fac.code,
    name: fac.name,
    category: fac.category ?? 'Sports Facility',
    badge: badgeText,
    subtitle,
    priceLabel,
    imageUrl: media?.url ?? null,
    imageAlt: media?.alt ?? fac.name,
    operationalStatus: fac.operational_status ?? 'ACTIVE',
    rateBannerText,
    policyBadge:
      fac.code === 'POLICE_TURF'
        ? 'Full or Half Court'
        : `${bookingLockMode === 'SHARED_CAPACITY'
          ? `Shared (${slotCapacity} cap${isBadminton ? ' · Min 8' : ''})`
          : fac.is_partitionable
            ? 'Full or Half Court'
            : 'Exclusive Slot'
        } • ${isBadminton ? '90-Min Slots' : `Max ${fac.daily_user_hour_cap} hrs/day`}`,
    operatingHoursText,
    dailyUserHourCap: fac.daily_user_hour_cap,
    slotDurationMins: fac.slot_duration_mins || 60,
    isPartitionable: fac.is_partitionable,
    gstMode,
    gstRate,
    bookingLockMode,
    slotCapacity,
    athleticMeetPublicRate,
    athleticMeetGovtRate,
    athleticMeetGstRate,
    admissionFeePublicRate,
    admissionFeeGovtRate,
    tournamentPublicRate,
    tournamentGovtRate,
    tournamentGstRate,
    courtOptions,
  };
}

function mapOperationalToSlotUiStatus(
  rawStatus: 'AVAILABLE' | 'ALREADY_BOOKED' | 'PAST',
  opStatus?: PublicSlotOperationalStatus,
  isPast?: boolean,
): BookingTimeSlot['status'] {
  if (isPast || rawStatus === 'PAST' || opStatus === 'PAST') {
    return 'past';
  }
  if (opStatus === 'FACILITY_MAINTENANCE' || opStatus === 'FACILITY_CLOSED') {
    return 'facility_unavailable';
  }
  if (opStatus === 'BLOCKED_MAINTENANCE') {
    return 'blocked_maintenance';
  }
  if (opStatus === 'RESERVED_DEPARTMENT') {
    return 'reserved_department';
  }
  if (opStatus === 'HELD') {
    return 'held';
  }
  if (rawStatus === 'ALREADY_BOOKED' || opStatus === 'BOOKED') {
    return 'booked';
  }
  return 'available';
}

const TOURNAMENT_START_SLOTS = [
  '11:00',
  '11:30',
  '12:00',
  '12:30',
  '13:00',
  '13:30',
  '14:00',
  '14:30',
  '15:00',
  '15:30',
  '16:00',
  '16:30',
];

export default function BookingsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const { t } = useLanguage();

  const initialCode =
    normalizeVenueCode(searchParams.get('facility') ?? searchParams.get('venue')) ?? 'POLICE_TURF';
  const initialCourtId = normalizePartitionToCourtId(searchParams.get('partition'));
  const rawModeParam = searchParams.get('mode');
  const initialParadeMode = normalizeParadeModeParam(rawModeParam);
  const initialBadmintonMode = normalizeBadmintonModeParam(rawModeParam);
  const initialPreferredTime = normalizePreferredTime(searchParams.get('preferredTime'));

  const [istClock, setIstClock] = useState(() => getClientIstDateAndMinutes());
  useEffect(() => {
    const id = window.setInterval(() => {
      setIstClock(getClientIstDateAndMinutes());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const todayIso = istClock.todayIst;
  const tomorrowIso = useMemo(() => addDaysIso(todayIso, 1), [todayIso]);
  const rollingDates = useMemo(() => buildRollingDates(todayIso), [todayIso]);

  const [facilities, setFacilities] = useState<ApiFacility[]>([]);
  const [loadingFacilities, setLoadingFacilities] = useState<boolean>(true);
  const [facilitiesError, setFacilitiesError] = useState<string | null>(null);
  const [myBookings, setMyBookings] = useState<ApiSlotBooking[]>([]);
  const [myMemberships, setMyMemberships] = useState<ApiMembership[]>([]);
  const [selectedVenueCode, setSelectedVenueCode] = useState<string>(initialCode);
  const [selectedCourtId, setSelectedCourtId] = useState<BookingCourtOption['id']>(initialCourtId);
  const [paradeActivityMode, setParadeActivityMode] =
    useState<ParadeActivityMode>(initialParadeMode);
  const [badmintonActivityMode, setBadmintonActivityMode] =
    useState<BadmintonActivityMode>(initialBadmintonMode);
  const [trackSessionChoice, setTrackSessionChoice] = useState<'MORNING' | 'EVENING'>('MORNING');
  const [checkingInTrack, setCheckingInTrack] = useState<boolean>(false);
  const [lastTrackCheckInCode, setLastTrackCheckInCode] = useState<string | null>(null);
  const [trackCheckInError, setTrackCheckInError] = useState<string | null>(null);
  const [tournamentStartTime, setTournamentStartTime] = useState<string>('11:00');
  const [tournamentDurationHours, setTournamentDurationHours] = useState<number>(4);
  const [preferredTimeHint, setPreferredTimeHint] = useState<string | null>(initialPreferredTime);
  const [selectedDateId, setSelectedDateId] = useState<string>(todayIso);
  const [selectedDurationHours, setSelectedDurationHours] = useState<number>(1);
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const [slotsData, setSlotsData] = useState<ApiPublicSlotsResponse | null>(null);
  const [availabilitySummary, setAvailabilitySummary] =
    useState<ApiFacilityAvailabilitySummaryResponse | null>(null);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(false);
  const [loadingSummary, setLoadingSummary] = useState<boolean>(false);
  const [slotsLoadError, setSlotsLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [reserving, setReserving] = useState<boolean>(false);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const pendingReservedBookingRef = useRef<{
    selectionKey: string;
    ownerUserId: string;
    booking: ApiSlotBooking;
  } | null>(null);
  const [activePendingHold, setActivePendingHold] = useState<{
    bookingCode: string;
    holdExpiresAt: string;
    selectionKey: string;
  } | null>(null);
  const [holdNowMs, setHoldNowMs] = useState<number>(() => Date.now());
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [toastState, setToastState] = useState<{
    message: string;
    kind: 'success' | 'error';
  } | null>(null);
  const [hideDockForBottomSections, setHideDockForBottomSections] = useState<boolean>(false);

  useEffect(() => {
    pendingReservedBookingRef.current = null;
    setActivePendingHold(null);
  }, [user?.id]);

  useEffect(() => {
    if (!activePendingHold) return undefined;
    const expiryMs = Date.parse(activePendingHold.holdExpiresAt);
    if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
      pendingReservedBookingRef.current = null;
      setActivePendingHold(null);
      return undefined;
    }
    setHoldNowMs(Date.now());
    const id = window.setInterval(() => {
      const now = Date.now();
      setHoldNowMs(now);
      if (now >= expiryMs) {
        pendingReservedBookingRef.current = null;
        setActivePendingHold(null);
        setReloadNonce((n) => n + 1);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [activePendingHold]);

  useEffect(() => {
    const paramVenue = normalizeVenueCode(
      searchParams.get('facility') ?? searchParams.get('venue'),
    );
    const paramPartition = searchParams.get('partition');
    const paramMode = searchParams.get('mode');
    const paramTime = searchParams.get('preferredTime');
    if (paramVenue) {
      setSelectedVenueCode(paramVenue);
    }
    if (paramPartition) {
      setSelectedCourtId(normalizePartitionToCourtId(paramPartition));
    }
    if (paramMode) {
      setParadeActivityMode(normalizeParadeModeParam(paramMode));
      setBadmintonActivityMode(normalizeBadmintonModeParam(paramMode));
    }
    if (paramTime) {
      setPreferredTimeHint(normalizePreferredTime(paramTime));
    }
  }, [searchParams]);

  const handleRetryLoad = () => {
    setReloadNonce((n) => n + 1);
  };

  const showToast = (msg: string, kind: 'success' | 'error' = 'success') => {
    setToastState({ message: msg, kind });
    window.setTimeout(() => {
      setToastState((prev) => (prev?.message === msg ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;
    let retryTimer: number | undefined;
    setLoadingFacilities(true);
    setFacilitiesError(null);
    const loadFacilities = (attempt: number) => {
      facilitiesApi
        .list()
        .then((res) => {
          if (active) {
            setFacilities(res.facilities);
            setFacilitiesError(null);
            setLoadingFacilities(false);
          }
        })
        .catch((err) => {
          if (!active) return;
          const isTransient = !(err instanceof ApiError) || err.status >= 500 || err.status === 0;
          if (isTransient && attempt < 2) {
            retryTimer = window.setTimeout(
              () => loadFacilities(attempt + 1),
              attempt === 0 ? 800 : 1800,
            );
          } else {
            setFacilitiesError(
              err instanceof ApiError
                ? err.message
                : 'Unable to load sports venues right now. Please try again.',
            );
            setLoadingFacilities(false);
          }
        });
    };
    loadFacilities(0);
    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [authLoading, user?.id, user?.role, reloadNonce]);

  useEffect(() => {
    if (!user?.id) {
      setMyBookings([]);
      setMyMemberships([]);
      return;
    }
    let active = true;
    bookingsApi
      .getMy()
      .then((res) => {
        if (active) setMyBookings(res.bookings);
      })
      .catch(() => { });
    membershipsApi
      .getMy()
      .then((res) => {
        if (active) setMyMemberships(res.memberships);
      })
      .catch(() => { });
    return () => {
      active = false;
    };
  }, [user?.id]);

  // Build ALL hourly-bookable facilities dynamically (core 3 + any custom Admin-created venues)
  const baseVenues = useMemo<BookingVenue[]>(() => {
    const hourlyFacilities = facilities.filter(
      (f) => f.booking_mode !== 'MONTHLY_MEMBERSHIP_ONLY' && f.code !== 'SYNTHETIC_TRACK',
    );
    if (hourlyFacilities.length === 0) {
      return [];
    }

    // Order POLICE_TURF, FOOTBALL_GROUND, BADMINTON_COURT first, then custom venues
    const coreOrder = ['POLICE_TURF', 'FOOTBALL_GROUND', 'BADMINTON_COURT'];
    const sorted = [...hourlyFacilities].sort((a, b) => {
      const ia = coreOrder.indexOf(a.code);
      const ib = coreOrder.indexOf(b.code);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });

    return sorted.map(mapFacilityToBookingVenue);
  }, [facilities]);

  const isGovtUser = isVerifiedGovtUser(user);

  // Enrich active venue card range dynamically once its live slot pricing has loaded
  const venues = useMemo<BookingVenue[]>(() => {
    if (!slotsData?.slots || slotsData.slots.length === 0) {
      return baseVenues;
    }
    return baseVenues.map((v) => {
      if (v.code !== slotsData.facility.code) return v;
      const isBadminton = v.code === 'BADMINTON_COURT';
      const prices = slotsData.slots
        .flatMap((s) => [
          isGovtUser
            ? (s.effective_govt_rate ?? s.effective_public_rate)
            : s.effective_public_rate,
          s.effective_half_court_public_rate
            ? isGovtUser
              ? (s.effective_half_court_govt_rate ?? s.effective_half_court_public_rate)
              : s.effective_half_court_public_rate
            : null,
        ])
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
      if (prices.length === 0) return v;
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);
      const unitLabel = isBadminton ? 'mo' : 'hr';
      const livePriceLabel =
        minP < maxP
          ? `₹${minP.toLocaleString('en-IN')} – ₹${maxP.toLocaleString('en-IN')} / ${unitLabel}`
          : `₹${maxP.toLocaleString('en-IN')} / ${unitLabel}`;
      const gstBadge = formatGstBadgeLabel(
        v.gstRate ?? v.courtOptions[0]?.gstRate ?? 18,
        slotsData.facility.gst_mode ?? v.gstMode,
      );
      const liveRateBanner =
        v.code === 'FOOTBALL_GROUND'
          ? `${minP < maxP ? `₹${minP.toLocaleString('en-IN')}–₹${maxP.toLocaleString('en-IN')}` : `₹${maxP.toLocaleString('en-IN')}`}/hr (${gstBadge})`
          : v.rateBannerText;
      return {
        ...v,
        priceLabel: livePriceLabel,
        rateBannerText: liveRateBanner,
      };
    });
  }, [baseVenues, slotsData, isGovtUser]);

  const activeBaseVenue = baseVenues.find((v) => v.code === selectedVenueCode) ?? baseVenues[0] ?? null;
  const hasBaseVenues = baseVenues.length > 0;
  const activeBaseVenueCode = activeBaseVenue?.code ?? selectedVenueCode;

  const activeVenue = venues.find((v) => v.code === selectedVenueCode) ?? venues[0] ?? null;
  const activeCourt =
    activeVenue?.courtOptions.find((c) => c.id === selectedCourtId) ??
    activeVenue?.courtOptions[0] ??
    null;

  useEffect(() => {
    if (!activeBaseVenue || facilities.length === 0) return;
    if (!activeBaseVenue.courtOptions.some((c) => c.id === selectedCourtId)) {
      setSelectedCourtId('full');
    }
  }, [facilities.length, activeBaseVenue, selectedCourtId]);

  const activeFacilityCode = activeVenue?.code ?? selectedVenueCode;
  const activePartition = activeCourt?.partition ?? 'FULL';

  useEffect(() => {
    if (!hasBaseVenues) return undefined;
    let active = true;
    let retryTimer: number | undefined;
    setLoadingSummary(true);
    const loadSummary = (attempt: number) => {
      facilitiesApi
        .getAvailabilitySummary(activeBaseVenueCode, todayIso, 7)
        .then((res) => {
          if (active) {
            setAvailabilitySummary(res);
            setLoadingSummary(false);
          }
        })
        .catch((err) => {
          if (!active) return;
          const isTransient = !(err instanceof ApiError) || err.status >= 500 || err.status === 0;
          if (isTransient && attempt < 2) {
            retryTimer = window.setTimeout(() => loadSummary(attempt + 1), attempt === 0 ? 800 : 1800);
          } else {
            setAvailabilitySummary(null);
            setLoadingSummary(false);
          }
        });
    };
    loadSummary(0);

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [hasBaseVenues, activeBaseVenueCode, todayIso, reloadNonce]);

  useEffect(() => {
    if (!hasBaseVenues) return undefined;
    let active = true;
    let retryTimer: number | undefined;
    setLoadingSlots(true);
    setSlotsLoadError(null);
    setInlineError(null);
    const loadSlots = (attempt: number) => {
      facilitiesApi
        .getPublicSlots(activeBaseVenueCode, selectedDateId)
        .then((res) => {
          if (active) {
            setSlotsData(res);
            setSlotsLoadError(null);
            setLoadingSlots(false);
          }
        })
        .catch((err) => {
          if (!active) return;
          const isTransient = !(err instanceof ApiError) || err.status >= 500 || err.status === 0;
          if (isTransient && attempt < 2) {
            retryTimer = window.setTimeout(() => loadSlots(attempt + 1), attempt === 0 ? 800 : 1800);
            return;
          }
          const errMsg =
            err instanceof ApiError ? err.message : 'Unable to fetch live slot availability.';
          setSlotsData(null);
          setSlotsLoadError(errMsg);
          setInlineError(errMsg);
          setLoadingSlots(false);
        });
    };
    loadSlots(0);

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [hasBaseVenues, activeBaseVenueCode, selectedDateId, reloadNonce]);

  // Sync live operational status & GST/lock modes from both facilities list and slots response
  const effectiveOperationalStatus: FacilityOperationalStatus =
    slotsData?.facility?.operational_status ?? activeVenue?.operationalStatus ?? 'ACTIVE';
  const effectiveGstMode: BackendGstMode =
    slotsData?.facility?.gst_mode ?? activeVenue?.gstMode ?? 'EXCLUSIVE';
  const effectiveBookingLockMode: BackendBookingLockMode =
    slotsData?.facility?.booking_lock_mode ?? activeVenue?.bookingLockMode ?? 'EXCLUSIVE';
  const effectiveSlotCapacity: number =
    slotsData?.facility?.slot_capacity ?? activeVenue?.slotCapacity ?? 1;

  const effectiveVenue: BookingVenue | null = useMemo(() => {
    if (!activeVenue) return null;
    return {
      ...activeVenue,
      operationalStatus: effectiveOperationalStatus,
      gstMode: effectiveGstMode,
      bookingLockMode: effectiveBookingLockMode,
      slotCapacity: effectiveSlotCapacity,
    };
  }, [
    activeVenue,
    effectiveOperationalStatus,
    effectiveGstMode,
    effectiveBookingLockMode,
    effectiveSlotCapacity,
  ]);

  const mappedSlots = useMemo<BookingTimeSlot[]>(() => {
    if (!slotsData?.slots || !activeCourt || !effectiveVenue) {
      return [];
    }

    const isHalfPartition = activePartition !== 'FULL';

    return slotsData.slots.map((slot) => {
      const partitionEntry = slot.partitions?.[activePartition];
      const rawStatus = partitionEntry?.status ?? slot.status;
      const isPastFlag = Boolean(slot.is_past || partitionEntry?.is_past || rawStatus === 'PAST');
      const opStatus =
        partitionEntry?.operational_status ??
        slot.operational_status ??
        (isPastFlag ? 'PAST' : rawStatus === 'ALREADY_BOOKED' ? 'BOOKED' : 'OPEN');
      const opLabel = partitionEntry?.operational_label ?? slot.operational_label ?? null;
      const opReason = partitionEntry?.operational_reason ?? slot.operational_reason ?? null;
      const startHour = Number.parseInt(slot.start_time.split(':')[0] ?? '6', 10);
      const isMorning = startHour < 12;
      const isFloodlit = startHour >= 18;

      const standardRate = isHalfPartition
        ? (slot.effective_half_court_public_rate ?? activeCourt.standardHourlyRate)
        : (slot.effective_public_rate ?? activeCourt.standardHourlyRate);

      const userRate = isGovtUser
        ? isHalfPartition
          ? (slot.effective_half_court_govt_rate ?? activeCourt.hourlyRate)
          : (slot.effective_govt_rate ?? activeCourt.hourlyRate)
        : standardRate;

      const slotGstRate = isHalfPartition
        ? isGovtUser
          ? (slot.effective_half_court_govt_gst_percent ??
            slot.effective_half_court_gst_percent ??
            activeCourt.gstRate)
          : (slot.effective_half_court_gst_percent ?? activeCourt.gstRate)
        : isGovtUser
          ? (slot.effective_govt_gst_percent ?? slot.effective_gst_percent ?? activeCourt.gstRate)
          : (slot.effective_gst_percent ?? activeCourt.gstRate);

      const concessionDiscount =
        isGovtUser && standardRate > userRate ? round2(standardRate - userRate) : 0;
      const concessionPercent =
        standardRate > 0 && concessionDiscount > 0
          ? Math.round((concessionDiscount / standardRate) * 1000) / 10
          : 0;

      const pricingTierLabel = slot.pricing_tier_label ?? null;
      const isCustomSlotPrice = Boolean(slot.is_custom_slot_price);
      const slotGstMode: BackendGstMode = slot.gst_mode ?? effectiveGstMode;
      const slotLockMode: BackendBookingLockMode =
        slot.booking_lock_mode ?? effectiveBookingLockMode;

      return {
        id: slot.start_time,
        startTime: slot.start_time,
        endTime: slot.end_time,
        session: isMorning ? 'morning' : 'evening',
        timeLabel: `${formatTime12h(slot.start_time)} – ${formatTime12h(slot.end_time)}`,
        summaryTimeLabel: `${formatTime12h(slot.start_time)} – ${formatTime12h(slot.end_time)}`,
        status: mapOperationalToSlotUiStatus(rawStatus, opStatus, isPastFlag),
        isPast: isPastFlag,
        operationalStatus: opStatus,
        operationalLabel: opLabel,
        operationalReason: opReason,
        sessionTag:
          pricingTierLabel || (isFloodlit ? 'Floodlit' : isMorning ? 'Morning' : 'Daylight'),
        durationLabel:
          effectiveVenue.slotDurationMins === 90
            ? '90 Minutes · Monthly Batch'
            : `1 Hour · ${activeCourt.shortName}`,
        pricingTierLabel,
        isCustomSlotPrice,
        hourlyRate: round2(userRate),
        standardHourlyRate: round2(standardRate),
        concessionDiscount,
        concessionPercent,
        gstRate: slotGstRate,
        gstMode: slotGstMode,
        bookingLockMode: slotLockMode,
        maxCapacity: slot.max_capacity ?? effectiveSlotCapacity,
        bookedCount: slot.enrolled_count ?? slot.booked_count ?? 0,
        remainingCapacity: slot.remaining_capacity ?? (rawStatus === 'AVAILABLE' ? 1 : 0),
        restrictedToRole: slot.restricted_to_role ?? null,
        minBatchMembers: slot.min_batch_members ?? null,
        isWeeklyBlock: Boolean(slot.is_weekly_block),
        weeklyBlockLabel: slot.weekly_block_label ?? null,
        isWeekendRateApplied: Boolean(slot.is_weekend_rate_applied),
        dayType: slot.day_type ?? 'WEEKDAY',
      };
    });
  }, [
    slotsData,
    activePartition,
    activeCourt,
    isGovtUser,
    effectiveGstMode,
    effectiveBookingLockMode,
    effectiveSlotCapacity,
    effectiveVenue,
  ]);

  const usedHoursOnDate = useMemo(() => {
    if (!user) return 0;
    return myBookings
      .filter(
        (b) =>
          b.facility?.code === activeFacilityCode &&
          b.booking_date_formatted === selectedDateId &&
          b.activity_mode !== 'TRACK_CHECKIN' &&
          (b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT'),
      )
      .reduce((sum, b) => {
        const sMins = hhmmToMins(b.start_time_formatted);
        const eMins = hhmmToMins(b.end_time_formatted);
        return sum + Math.max(1, (eMins - sMins) / 60);
      }, 0);
  }, [user, myBookings, activeFacilityCode, selectedDateId]);

  const isBadmintonRegular =
    activeFacilityCode === 'BADMINTON_COURT' && badmintonActivityMode === 'REGULAR';
  const isBadmintonTournament =
    activeFacilityCode === 'BADMINTON_COURT' && badmintonActivityMode === 'TOURNAMENT_HIRE';
  const isParadeWalkingTrack =
    activeFacilityCode === 'FOOTBALL_GROUND' && paradeActivityMode === 'WALKING_TRACK';
  const isParadeAthleticMeet =
    activeFacilityCode === 'FOOTBALL_GROUND' && paradeActivityMode === 'ATHLETIC_MEET';

  const dailyUserCapValue = effectiveVenue?.dailyUserHourCap ?? 2;
  const maxCapForVenue = isBadmintonRegular
    ? 1
    : Math.max(1, Math.min(4, dailyUserCapValue || 1));
  const remainingDailyHours = user
    ? Math.max(0, dailyUserCapValue - usedHoursOnDate)
    : dailyUserCapValue;

  // Clamp selectedDurationHours when switching to a venue/date with fewer remaining hours
  useEffect(() => {
    const allowedMax = isBadmintonRegular
      ? 1
      : Math.max(1, Math.min(maxCapForVenue, remainingDailyHours || 1));
    setSelectedDurationHours((prev) => (prev > allowedMax ? allowedMax : prev));
  }, [maxCapForVenue, remainingDailyHours, isBadmintonRegular]);

  // Precompute which start slots can legally accommodate `selectedDurationHours` consecutive open hours
  const validStartSlotIds = useMemo<Set<string>>(() => {
    const valid = new Set<string>();
    const dur = isBadmintonRegular ? 1 : Math.max(1, selectedDurationHours);
    const canBookGovtSlot = user?.role === 'STAFF_ADMIN' || isVerifiedGovtUser(user);
    for (let i = 0; i + dur <= mappedSlots.length; i += 1) {
      let ok = true;
      for (let k = 0; k < dur; k += 1) {
        const curr = mappedSlots[i + k];
        if (curr.status !== 'available') {
          ok = false;
          break;
        }
        if (curr.restrictedToRole === 'GOVT_PERSONNEL' && !canBookGovtSlot) {
          ok = false;
          break;
        }
        if (k > 0 && mappedSlots[i + k - 1].endTime !== curr.startTime) {
          ok = false;
          break;
        }
      }
      if (ok) {
        valid.add(mappedSlots[i].id);
      }
    }
    return valid;
  }, [mappedSlots, selectedDurationHours, isBadmintonRegular, user]);

  useEffect(() => {
    const preferredExact = preferredTimeHint
      ? mappedSlots.find((s) => s.startTime === preferredTimeHint && validStartSlotIds.has(s.id))
      : undefined;
    const preferredHour = preferredTimeHint
      ? Number.parseInt(preferredTimeHint.split(':')[0] ?? '12', 10)
      : null;
    const preferredSessionMatch =
      preferredHour !== null
        ? mappedSlots.find(
          (s) =>
            validStartSlotIds.has(s.id) &&
            (preferredHour < 12 ? s.session === 'morning' : s.session === 'evening'),
        )
        : undefined;
    const firstValid = mappedSlots.find((s) => validStartSlotIds.has(s.id));

    setSelectedSlotId((prev) => {
      if (prev && validStartSlotIds.has(prev)) return prev;
      return preferredExact?.id ?? preferredSessionMatch?.id ?? firstValid?.id ?? '';
    });
  }, [mappedSlots, preferredTimeHint, validStartSlotIds]);

  const dailyCapReached =
    Boolean(user) &&
    dailyUserCapValue > 0 &&
    usedHoursOnDate >= dailyUserCapValue;

  const selectedSlots = useMemo<BookingTimeSlot[]>(() => {
    if (!selectedSlotId || !validStartSlotIds.has(selectedSlotId)) return [];
    const idx = mappedSlots.findIndex((s) => s.id === selectedSlotId);
    if (idx < 0) return [];
    return mappedSlots.slice(idx, idx + Math.max(1, selectedDurationHours));
  }, [mappedSlots, selectedSlotId, selectedDurationHours, validStartSlotIds]);

  const selectedSlotIds = useMemo<Set<string>>(
    () => new Set(selectedSlots.map((s) => s.id)),
    [selectedSlots],
  );

  const activeSlot = selectedSlots[0] ?? null;

  const datesWithAvailability = useMemo<BookingDateOption[]>(() => {
    const summaryMap = new Map(
      availabilitySummary?.facility.code === activeFacilityCode
        ? availabilitySummary.summary.map((item) => [item.date, item])
        : [],
    );

    const hasLiveSelectedSlots =
      slotsData?.date === selectedDateId && slotsData.facility.code === activeFacilityCode;
    const liveTotalCount = mappedSlots.length;
    const liveOpenCount = mappedSlots.filter((s) => s.status === 'available').length;
    const liveBlockedCount = mappedSlots.filter(
      (s) =>
        s.status === 'past' ||
        s.status === 'blocked_maintenance' ||
        s.status === 'reserved_department' ||
        s.status === 'facility_unavailable',
    ).length;

    const liveStatus: AvailabilityDayStatus =
      effectiveOperationalStatus !== 'ACTIVE' ||
        liveTotalCount === 0 ||
        (liveOpenCount === 0 && liveBlockedCount === liveTotalCount)
        ? 'UNAVAILABLE'
        : liveOpenCount === 0
          ? 'FULL'
          : liveOpenCount < liveTotalCount && liveOpenCount / liveTotalCount <= 0.4
            ? 'FILLING_FAST'
            : 'OPEN';

    return rollingDates.map((d) => {
      const backendDay = summaryMap.get(d.id);
      if (d.id === selectedDateId && hasLiveSelectedSlots) {
        return {
          ...d,
          openSlots: liveOpenCount,
          totalSlots: liveTotalCount,
          availabilityStatus: liveStatus,
          slotsCountLabel: formatAvailabilityLabel(
            liveStatus,
            liveOpenCount,
            effectiveOperationalStatus,
            d.isToday,
          ),
        };
      }
      if (backendDay) {
        return {
          ...d,
          openSlots: backendDay.open_slots,
          totalSlots: backendDay.total_slots,
          availabilityStatus: backendDay.status,
          slotsCountLabel: formatAvailabilityLabel(
            backendDay.status,
            backendDay.open_slots,
            effectiveOperationalStatus,
            d.isToday,
          ),
        };
      }
      if (effectiveOperationalStatus !== 'ACTIVE') {
        return {
          ...d,
          openSlots: 0,
          availabilityStatus: 'UNAVAILABLE',
          slotsCountLabel: formatAvailabilityLabel(
            'UNAVAILABLE',
            0,
            effectiveOperationalStatus,
            d.isToday,
          ),
        };
      }
      return d;
    });
  }, [
    rollingDates,
    availabilitySummary,
    activeFacilityCode,
    selectedDateId,
    slotsData,
    mappedSlots,
    effectiveOperationalStatus,
  ]);

  const activeDate = useMemo<BookingDateOption>(() => {
    const matched = datesWithAvailability.find((d) => d.id === selectedDateId);
    if (matched) return matched;
    return buildDateOptionFromIso(selectedDateId, todayIso);
  }, [datesWithAvailability, selectedDateId, todayIso]);

  const dynamicMeta = useMemo<BookingPortalMeta>(() => {
    const morningAvail = mappedSlots.filter(
      (s) => s.session === 'morning' && s.status === 'available',
    ).length;
    const monthLabel = formatIstDate(
      selectedDateId,
      {
        month: 'long',
        year: 'numeric',
      },
      selectedDateId,
    );
    const isBadminton = activeFacilityCode === 'BADMINTON_COURT';
    const morningTitle = isBadminton ? 'Morning Batches' : bookingPortalMeta.morningTitle;
    const eveningTitle = isBadminton ? 'Evening Batches' : bookingPortalMeta.eveningTitle;
    const morningRange = isBadminton
      ? '(5:00 AM – 11:00 AM)'
      : activeFacilityCode === 'POLICE_TURF' || activeFacilityCode === 'FOOTBALL_GROUND'
        ? '(6:00 AM – 12:00 PM)'
        : bookingPortalMeta.morningRange;
    const eveningRange = isBadminton
      ? '(5:30 PM – 10:00 PM)'
      : activeFacilityCode === 'POLICE_TURF'
        ? '(12:00 PM – 12:00 AM)'
        : activeFacilityCode === 'FOOTBALL_GROUND'
          ? '(12:00 PM – 10:00 PM)'
          : bookingPortalMeta.eveningRange;
    const eveningBadge = isBadminton
      ? '90-Min Batches · Incl. GST'
      : activeFacilityCode === 'POLICE_TURF'
        ? 'Floodlights 6 PM – 12 AM'
        : activeFacilityCode === 'FOOTBALL_GROUND'
          ? 'Floodlights 6 PM – 10 PM'
          : bookingPortalMeta.eveningBadge;
    const liveScheduleVenueLabel =
      activeFacilityCode === 'POLICE_TURF'
        ? 'Police Turf'
        : activeFacilityCode === 'FOOTBALL_GROUND'
          ? 'Parade Ground'
          : activeFacilityCode === 'BADMINTON_COURT'
            ? 'Indoor Badminton'
            : activeVenue?.name ?? 'Sports Facility';
    const supportBadge = isBadminton
      ? 'Police Maidan'
      : activeFacilityCode === 'POLICE_TURF'
        ? 'Police Turf'
        : activeFacilityCode === 'FOOTBALL_GROUND' || activeFacilityCode === 'SYNTHETIC_TRACK'
          ? 'Parade Ground'
          : activeVenue?.badge || bookingPortalMeta.supportBadge;
    return {
      ...bookingPortalMeta,
      morningTitle,
      eveningTitle,
      morningRange,
      eveningRange,
      eveningBadge,
      supportBadge,
      calendarMonthLabel: monthLabel,
      morningBadge: isBadminton
        ? `${morningAvail} ${morningAvail === 1 ? 'Batch' : 'Batches'} Open`
        : `${morningAvail} Slots Available`,
      statusPillText: loadingSlots
        ? 'Syncing live facility schedule...'
        : effectiveOperationalStatus === 'MAINTENANCE'
          ? `${liveScheduleVenueLabel} · Under Maintenance`
          : effectiveOperationalStatus === 'CLOSED'
            ? `${liveScheduleVenueLabel} · Closed`
            : `Live Schedule · ${liveScheduleVenueLabel}`,
    };
  }, [
    mappedSlots,
    selectedDateId,
    loadingSlots,
    activeFacilityCode,
    effectiveOperationalStatus,
    activeVenue?.name,
    activeVenue?.badge,
  ]);

  const registrant = useMemo<BookingRegistrant>(() => {
    if (!user) return guestBookingRegistrant;
    const isGovt = isVerifiedGovtUser(user);
    return {
      name: user.full_name,
      registrantId: `@${user.username}`,
      email: user.email || 'Active Member Account',
      accountBadge:
        user.role === 'STAFF_ADMIN'
          ? 'Staff Admin'
          : isGovt
            ? 'Govt / Police • Concession'
            : getUserRoleDisplayLabel(user),
      isGovt,
    };
  }, [user]);

  const effectiveTodayIst = slotsData?.server_ist_date ?? todayIso;
  const effectiveIstMinutes =
    slotsData?.server_ist_minutes !== undefined
      ? slotsData.server_ist_minutes
      : istClock.nowIstMinutes;
  const isSelectedDateToday = selectedDateId === effectiveTodayIst;
  const isSelectedDatePast = Boolean(slotsData?.is_past_date) || selectedDateId < effectiveTodayIst;
  const allRegularSlotsPassed =
    mappedSlots.length > 0 &&
    effectiveOperationalStatus === 'ACTIVE' &&
    mappedSlots.every((s) => s.status === 'past');

  const isSelectedDateFriday = useMemo(() => {
    if (slotsData?.day_of_week !== undefined) {
      return slotsData.day_of_week === 5;
    }
    return formatIstDate(selectedDateId, { weekday: 'short' }, '') === 'Fri';
  }, [slotsData?.day_of_week, selectedDateId]);

  useEffect(() => {
    const morningEndedToday = isSelectedDateToday && effectiveIstMinutes >= 9 * 60;
    const eveningStillOpen = !isSelectedDateToday || effectiveIstMinutes < 21 * 60;
    if ((isSelectedDateFriday || morningEndedToday) && eveningStillOpen && trackSessionChoice === 'MORNING') {
      setTrackSessionChoice('EVENING');
    }
  }, [isSelectedDateFriday, isSelectedDateToday, effectiveIstMinutes, trackSessionChoice]);

  useEffect(() => {
    setLastTrackCheckInCode(null);
    setTrackCheckInError(null);
  }, [selectedDateId, paradeActivityMode]);

  const activeTrackPass = useMemo<ApiMembership | null>(
    () =>
      myMemberships.find(
        (m) =>
          isTrackPassEffectivelyActive(m) &&
          (m.facility?.code === 'SYNTHETIC_TRACK' || !m.facility?.code),
      ) ?? null,
    [myMemberships],
  );

  // Athletic Meet 09:00–18:00 full-day conflict inspection (including IST past-window & Friday Parade 9:00–10:00 AM overlap)
  const athleticMeetInspection = useMemo(() => {
    const isPastWindow = isSelectedDatePast || (isSelectedDateToday && effectiveIstMinutes >= 9 * 60);
    const conflicts: string[] = [];
    let hasFridayParadeConflict = false;
    for (const s of mappedSlots) {
      const sMins = hhmmToMins(s.startTime);
      const eMins = hhmmToMins(s.endTime);
      if (sMins < 18 * 60 && eMins > 9 * 60 && s.status !== 'available') {
        if (s.status === 'past') {
          continue;
        }
        if (s.isWeeklyBlock) {
          hasFridayParadeConflict = true;
          conflicts.push(
            '9:00 AM – 10:00 AM overlaps the Weekly Friday Parade (closed until 10:00 AM)',
          );
        } else {
          conflicts.push(
            `${s.timeLabel} — ${s.operationalLabel || (s.status === 'booked' ? 'Already Booked' : 'Blocked')}`,
          );
        }
      }
    }
    if (!isPastWindow && isSelectedDateFriday && !hasFridayParadeConflict && mappedSlots.length === 0) {
      hasFridayParadeConflict = true;
      conflicts.push(
        '9:00 AM – 10:00 AM overlaps the Weekly Friday Parade (closed until 10:00 AM)',
      );
    }
    return {
      isOpen: effectiveOperationalStatus === 'ACTIVE' && !isPastWindow && conflicts.length === 0,
      isPastWindow,
      hasFridayParadeConflict,
      conflicts,
    };
  }, [
    mappedSlots,
    effectiveOperationalStatus,
    isSelectedDateFriday,
    isSelectedDateToday,
    isSelectedDatePast,
    effectiveIstMinutes,
  ]);

  // Badminton Tournament Hire (11:00–17:30 off-slot window) conflict & IST past inspection
  const tournamentBookedWindows = useMemo(
    () => slotsData?.tournament_booked_windows ?? [],
    [slotsData?.tournament_booked_windows],
  );

  const allTournamentWindowsPast = useMemo(() => {
    if (isSelectedDatePast) return true;
    if (!isSelectedDateToday) return false;
    return !TOURNAMENT_START_SLOTS.some(
      (opt) => hhmmToMins(opt) > effectiveIstMinutes && hhmmToMins(opt) + 60 <= 17 * 60 + 30,
    );
  }, [isSelectedDatePast, isSelectedDateToday, effectiveIstMinutes]);

  useEffect(() => {
    if (!isBadmintonTournament || allTournamentWindowsPast) return;
    if (!isSelectedDateToday) return;
    const currentStartMins = hhmmToMins(tournamentStartTime);
    if (currentStartMins > effectiveIstMinutes) return;
    const nextUpcoming = TOURNAMENT_START_SLOTS.find(
      (opt) => hhmmToMins(opt) > effectiveIstMinutes && hhmmToMins(opt) + 60 <= 17 * 60 + 30,
    );
    if (nextUpcoming) {
      setTournamentStartTime(nextUpcoming);
      const maxHrs = Math.max(
        1,
        Math.min(4, Math.floor((17 * 60 + 30 - hhmmToMins(nextUpcoming)) / 60)),
      );
      setTournamentDurationHours((prev) => (prev > maxHrs ? maxHrs : prev));
    }
  }, [isBadmintonTournament, isSelectedDateToday, effectiveIstMinutes, tournamentStartTime, allTournamentWindowsPast]);

  const tournamentEndTime = useMemo(
    () => minsToHhmmStr(hhmmToMins(tournamentStartTime) + tournamentDurationHours * 60),
    [tournamentStartTime, tournamentDurationHours],
  );

  const isTournamentPast = useMemo(() => {
    if (isSelectedDatePast || allTournamentWindowsPast) return true;
    if (!isSelectedDateToday) return false;
    return hhmmToMins(tournamentStartTime) <= effectiveIstMinutes;
  }, [isSelectedDatePast, allTournamentWindowsPast, isSelectedDateToday, tournamentStartTime, effectiveIstMinutes]);

  const isTournamentConflicting = useMemo(() => {
    const reqS = hhmmToMins(tournamentStartTime);
    const reqE = reqS + tournamentDurationHours * 60;
    if (reqS < 11 * 60 || reqE > 17 * 60 + 30) return true;
    return tournamentBookedWindows.some((w) => {
      const ws = hhmmToMins(w.start_time);
      const we = hhmmToMins(w.end_time);
      return reqS < we && ws < reqE;
    });
  }, [tournamentStartTime, tournamentDurationHours, tournamentBookedWindows]);

  const handleSelectTournamentStart = (hhmm: string) => {
    setTournamentStartTime(hhmm);
    const maxHrs = Math.max(1, Math.min(4, Math.floor((17 * 60 + 30 - hhmmToMins(hhmm)) / 60)));
    setTournamentDurationHours((prev) => (prev > maxHrs ? maxHrs : prev));
    setInlineError(null);
  };

  const handleSelectTournamentDuration = (hrs: number) => {
    setTournamentDurationHours(hrs);
    const maxAllowedEnd = 17 * 60 + 30;
    const currentStartMins = hhmmToMins(tournamentStartTime);
    if (currentStartMins + hrs * 60 > maxAllowedEnd) {
      // Auto-shift to the latest valid start time that fits within 11:00 AM – 5:30 PM
      const validStarts = TOURNAMENT_START_SLOTS.filter((opt) => {
        const optMins = hhmmToMins(opt);
        const isPastOption = isSelectedDatePast || (isSelectedDateToday && optMins <= effectiveIstMinutes);
        return !isPastOption && optMins + hrs * 60 <= maxAllowedEnd;
      });
      if (validStarts.length > 0) {
        setTournamentStartTime(validStarts[validStarts.length - 1]);
      }
    }
    setInlineError(null);
  };

  const userBadmintonAdmissionPaid = Boolean(slotsData?.user_badminton_admission_paid);
  const badmintonAdmissionFeeValue = registrant.isGovt
    ? (effectiveVenue?.admissionFeeGovtRate ?? 1000)
    : (effectiveVenue?.admissionFeePublicRate ?? 1000);

  const athleticMeetGstRate = effectiveVenue?.athleticMeetGstRate ?? activeCourt?.gstRate ?? 18;
  const tournamentGstRate = effectiveVenue?.tournamentGstRate ?? activeCourt?.gstRate ?? 18;

  const customBookingSummary = useMemo<CustomBookingSummaryOverride | null>(() => {
    if (isParadeAthleticMeet) {
      const pubRent = effectiveVenue?.athleticMeetPublicRate ?? 15000;
      const govRent = effectiveVenue?.athleticMeetGovtRate ?? 7500;
      const netRent = registrant.isGovt ? govRent : pubRent;
      const deposit = registrant.isGovt ? 2500 : 5000;
      return {
        modeLabel: 'Athletic Meet (Full Day)',
        timeSlotLabel: '9:00 AM – 6:00 PM',
        durationLabel: 'Full-Day Event (9:00 AM – 6:00 PM)',
        tierLabel: 'Full-Day Event',
        standardBaseFee: pubRent,
        netRentFee: netRent,
        gstRatePercent: athleticMeetGstRate,
        securityDeposit: deposit,
        isOpen: athleticMeetInspection.isOpen,
        statusBadgeLabel: 'Full Day Open',
      };
    }

    if (isBadmintonTournament) {
      const pubRate = effectiveVenue?.tournamentPublicRate ?? 3000;
      const govRate = effectiveVenue?.tournamentGovtRate ?? 2000;
      const netRate = registrant.isGovt ? govRate : pubRate;
      const tournGstBadge = formatGstBadgeLabel(tournamentGstRate, effectiveGstMode);
      return {
        modeLabel: 'Tournament Hire (Up to 4 Hours)',
        timeSlotLabel: `${formatTime12h(tournamentStartTime)} – ${formatTime12h(tournamentEndTime)}`,
        durationLabel: `${tournamentDurationHours} ${tournamentDurationHours === 1 ? 'Hour' : 'Hours'} · 11:00 AM – 5:30 PM Window`,
        tierLabel: `${tournGstBadge} · No Admission Fee`,
        standardBaseFee: pubRate,
        netRentFee: netRate,
        gstRatePercent: tournamentGstRate,
        securityDeposit: 0,
        admissionFee: 0,
        isOpen:
          effectiveOperationalStatus === 'ACTIVE' && !isTournamentPast && !isTournamentConflicting,
        statusBadgeLabel: 'Window Open',
      };
    }

    return null;
  }, [
    isParadeAthleticMeet,
    isBadmintonTournament,
    effectiveVenue,
    registrant.isGovt,
    athleticMeetGstRate,
    tournamentGstRate,
    effectiveGstMode,
    athleticMeetInspection.isOpen,
    tournamentStartTime,
    tournamentEndTime,
    tournamentDurationHours,
    effectiveOperationalStatus,
    isTournamentPast,
    isTournamentConflicting,
  ]);

  const disabledReason = useMemo<string | null>(() => {
    if (effectiveOperationalStatus === 'MAINTENANCE') {
      return t('Venue Under Maintenance');
    }
    if (effectiveOperationalStatus === 'CLOSED') {
      return t('Venue Currently Closed');
    }
    if (isParadeAthleticMeet) {
      if (athleticMeetInspection.isPastWindow) {
        return t('Window Already Started');
      }
      return athleticMeetInspection.isOpen
        ? null
        : athleticMeetInspection.hasFridayParadeConflict
          ? t('Friday Parade Overlap (until 10 AM)')
          : t('9:00 AM – 6:00 PM Unavailable');
    }
    if (isBadmintonTournament) {
      if (isTournamentPast) {
        return t('Window Passed Today');
      }
      return !isTournamentConflicting
        ? null
        : t('Tournament Window Unavailable');
    }
    if (allRegularSlotsPassed) {
      return isSelectedDateToday
        ? t("Today's Sessions Ended")
        : t('Date Has Passed');
    }
    if (dailyCapReached) {
      return t(`Daily Limit Reached (${dailyUserCapValue}h/day)`);
    }
    if (selectedSlots.length === 0 || !activeSlot || activeSlot.status !== 'available') {
      return selectedDurationHours > 1
        ? t(`No ${selectedDurationHours} Consecutive Open Hours`)
        : t('Select an Available Slot');
    }
    return null;
  }, [
    effectiveOperationalStatus,
    isParadeAthleticMeet,
    athleticMeetInspection.isOpen,
    athleticMeetInspection.isPastWindow,
    athleticMeetInspection.hasFridayParadeConflict,
    isBadmintonTournament,
    isTournamentPast,
    isTournamentConflicting,
    allRegularSlotsPassed,
    isSelectedDateToday,
    dailyCapReached,
    dailyUserCapValue,
    selectedSlots.length,
    activeSlot,
    selectedDurationHours,
    t,
  ]);

  const handleLogTrackCheckIn = async () => {
    if (checkingInTrack || !user) return;
    setCheckingInTrack(true);
    setTrackCheckInError(null);
    setLastTrackCheckInCode(null);
    try {
      const res = await bookingsApi.reserve({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: selectedDateId,
        start_time: trackSessionChoice === 'MORNING' ? '05:30' : '18:00',
        activity_mode: 'TRACK_CHECKIN',
        court_partition: 'FULL',
      });
      setLastTrackCheckInCode(res.booking.booking_code);
      showToast(
        `Track visit logged in My Bookings (${res.booking.booking_code}) — Included in Pass.`,
      );
      bookingsApi
        .getMy()
        .then((r) => setMyBookings(r.bookings))
        .catch(() => { });
    } catch (error) {
      const msg =
        error instanceof ApiError
          ? error.message
          : 'Unable to log shared track check-in. Please verify your active Track Pass.';
      setTrackCheckInError(msg);
      showToast(msg);
    } finally {
      setCheckingInTrack(false);
    }
  };

  const handleSelectVenue = (venueCode: string) => {
    setSelectedVenueCode(venueCode);
    setSelectedDurationHours(1);
    setParadeActivityMode('FOOTBALL');
    setBadmintonActivityMode('REGULAR');
    setPreferredTimeHint(null);
    setSelectedSlotId('');
    setInlineError(null);
    setSearchParams({ venue: venueCode }, { replace: true });
  };

  const handleSelectCourt = (courtId: BookingCourtOption['id']) => {
    setSelectedCourtId(courtId);
    setInlineError(null);
  };

  const handleSelectDate = (dateId: string) => {
    if (!dateId || dateId < todayIso) return;
    setSelectedDateId(dateId);
    if (preferredTimeHint) {
      setSelectedSlotId('');
    }
    setInlineError(null);
  };

  const handleSelectDuration = (hours: number) => {
    setSelectedDurationHours(hours);
    setInlineError(null);
  };

  const handleSelectSlot = (slotId: string) => {
    if (!validStartSlotIds.has(slotId)) return;
    setSelectedSlotId(slotId);
    setInlineError(null);
  };

  const handleProceedToPayment = async () => {
    if (reserving || disabledReason || !effectiveVenue || !activeCourt) return;
    if (!user) {
      showToast('Please sign in or register first to book a facility slot.');
      navigate('/login', { state: { from: `/bookings?venue=${activeFacilityCode}` } });
      return;
    }

    let reservePayload: Parameters<typeof bookingsApi.reserve>[0];
    let resolvedStartTime: string;
    let resolvedEndTime: string;
    let resolvedDurationHours: number;
    let resolvedActivityMode: BackendBookingActivityMode;
    let resolvedSessionNote: string;
    let fallbackTierLabel: string | null = null;

    if (isParadeAthleticMeet) {
      resolvedActivityMode = 'ATHLETIC_MEET';
      resolvedStartTime = '09:00';
      resolvedEndTime = '18:00';
      resolvedDurationHours = 9;
      resolvedSessionNote = 'Athletic Meet · Full Day (9:00 AM – 6:00 PM)';
      fallbackTierLabel = 'Athletic Meet · Full Day';
      reservePayload = {
        facility_code: 'FOOTBALL_GROUND',
        booking_date: selectedDateId,
        start_time: '09:00',
        end_time: '18:00',
        court_partition: 'FULL',
        activity_mode: 'ATHLETIC_MEET',
      };
    } else if (isBadmintonTournament) {
      resolvedActivityMode = 'TOURNAMENT_HIRE';
      resolvedStartTime = tournamentStartTime;
      resolvedEndTime = tournamentEndTime;
      resolvedDurationHours = tournamentDurationHours;
      resolvedSessionNote = `Tournament Hire (${tournamentDurationHours} ${tournamentDurationHours === 1 ? 'hr' : 'hrs'} · 11:00 AM – 5:30 PM Window)`;
      fallbackTierLabel = `${formatGstBadgeLabel(tournamentGstRate, effectiveGstMode)} · No Admission Fee`;
      reservePayload = {
        facility_code: 'BADMINTON_COURT',
        booking_date: selectedDateId,
        start_time: tournamentStartTime,
        end_time: tournamentEndTime,
        duration_hours: tournamentDurationHours,
        court_partition: 'FULL',
        activity_mode: 'TOURNAMENT_HIRE',
      };
    } else {
      if (selectedSlots.length === 0 || !activeSlot) {
        setInlineError(
          'Selected consecutive slot window is unavailable. Please choose an open starting hour.',
        );
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
          scrollToMobileSummary();
        }
        return;
      }
      const firstSlot = selectedSlots[0];
      const lastSlot = selectedSlots[selectedSlots.length - 1];
      resolvedActivityMode = 'REGULAR';
      resolvedStartTime = firstSlot.startTime;
      resolvedEndTime = lastSlot.endTime;
      resolvedDurationHours = isBadmintonRegular ? 1 : selectedSlots.length;
      resolvedSessionNote = isBadmintonRegular
        ? '90-Minute Monthly Batch (Court 2)'
        : selectedSlots.length > 1
          ? `${selectedSlots.length} Consecutive Hours`
          : firstSlot.sessionTag;
      fallbackTierLabel = firstSlot.pricingTierLabel ?? null;
      reservePayload = {
        facility_code: activeFacilityCode,
        booking_date: selectedDateId,
        start_time: firstSlot.startTime,
        end_time: lastSlot.endTime,
        duration_hours: resolvedDurationHours,
        court_partition: activePartition,
        activity_mode: 'REGULAR',
      };
    }

    setReserving(true);
    setInlineError(null);

    try {
      const selectionKey = JSON.stringify(reservePayload);
      let bookingToSettle: ApiSlotBooking;

      const existingHold = pendingReservedBookingRef.current;
      const existingHoldExpiryMs = existingHold?.booking.holdExpiresAt
        ? Date.parse(existingHold.booking.holdExpiresAt)
        : Number.POSITIVE_INFINITY;
      const isReusableHold =
        existingHold !== null &&
        existingHold.selectionKey === selectionKey &&
        existingHold.ownerUserId === user.id &&
        Number.isFinite(existingHoldExpiryMs) &&
        existingHoldExpiryMs > Date.now();

      if (isReusableHold) {
        bookingToSettle = existingHold.booking;
      } else {
        pendingReservedBookingRef.current = null;
        setActivePendingHold(null);
        const reserveRes = await bookingsApi.reserve(reservePayload);
        bookingToSettle = reserveRes.booking;
        pendingReservedBookingRef.current = {
          selectionKey,
          ownerUserId: user.id,
          booking: bookingToSettle,
        };
      }

      if (
        bookingToSettle.holdExpiresAt &&
        Date.parse(bookingToSettle.holdExpiresAt) > Date.now()
      ) {
        setActivePendingHold({
          bookingCode: bookingToSettle.booking_code,
          holdExpiresAt: bookingToSettle.holdExpiresAt,
          selectionKey,
        });
      }

      const rawSettle = await paymentsApi.settle({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingToSettle.id,
      });

      const settleRes = await completeGatewayOrMockSettlement(rawSettle, {
        description: `${effectiveVenue.name} (${activeDate.ticketDateLabel})`,
        onVerifyingChange: setVerifyingPayment,
        verifyPayment: paymentsApi.verifyRazorpay,
      });

      pendingReservedBookingRef.current = null;
      setActivePendingHold(null);

      const rawBreakdown =
        settleRes.receipt?.pricing_breakdown ??
        settleRes.payment.pricing_breakdown ??
        bookingToSettle.pricing_breakdown ?? {
          base_fee: (activeCourt.standardHourlyRate * resolvedDurationHours).toFixed(2),
          concession_discount: (activeCourt.concessionDiscount * resolvedDurationHours).toFixed(2),
          concession_percent: activeCourt.concessionPercent,
          taxable_subtotal: Number(settleRes.payment.base_amount).toFixed(2),
          gst_rate: activeCourt.gstRate,
          gst_amount: Number(settleRes.payment.gst_amount).toFixed(2),
          security_deposit: bookingToSettle.security_deposit,
          admission_fee: bookingToSettle.admission_fee,
          final_total_paid: Number(settleRes.payment.total_amount).toFixed(2),
        };
      const breakdown = {
        ...rawBreakdown,
        final_total_paid: resolveEffectiveTotalPaid(
          rawBreakdown,
          settleRes.payment.total_amount ?? bookingToSettle.total_amount,
        ),
      };

      const resolvedRangeLabel = `${formatTime12h(resolvedStartTime)} – ${formatTime12h(
        resolvedEndTime,
      )}`;
      const resolvedReceiptGstMode: BackendGstMode =
        settleRes.receipt?.gst_mode ??
        settleRes.payment.gst_mode ??
        bookingToSettle.gst_mode ??
        effectiveGstMode;

      const receiptData: BookingReceiptData = {
        ownerUserId: user.id,
        bookingId: bookingToSettle.id,
        bookingReference:
          settleRes.receipt?.booking_or_pass_code ?? bookingToSettle.booking_code,
        receiptNo: settleRes.receipt?.receipt_no ?? settleRes.payment.receipt_no,
        status: settleRes.slot_booking?.status ?? 'CONFIRMED',
        paymentStatus: settleRes.payment.status ?? 'SETTLED',
        hasSettledPayment: true,
        isHoldExpired: false,
        holdExpiresAt: null,
        venueName:
          settleRes.receipt?.facility_name ??
          bookingToSettle.facility?.name ??
          effectiveVenue.name,
        facilityCode: activeFacilityCode,
        courtPartition: activePartition,
        courtModeLabel: formatCourtModeLabel(
          activePartition,
          effectiveVenue.isPartitionable,
          resolvedActivityMode,
          activeFacilityCode,
        ),
        activityMode: resolvedActivityMode,
        dateLabel: activeDate.ticketDateLabel,
        timeSlotLabel: resolvedRangeLabel,
        bookingDateIso: selectedDateId,
        startTime: resolvedStartTime,
        endTime: resolvedEndTime,
        durationHours: resolvedDurationHours,
        sessionNote: resolvedSessionNote,
        pricingTierLabel:
          settleRes.receipt?.pricing_tier_label ??
          bookingToSettle.pricing_tier_label ??
          fallbackTierLabel,
        gstMode: resolvedReceiptGstMode,
        memberName: user.full_name,
        memberUsername: user.username,
        userCategory: isVerifiedGovtUser(user) ? 'GOVT_PERSONNEL' : 'PUBLIC',
        paymentMode: settleRes.payment.payment_mode,
        paidAt: settleRes.receipt?.issued_at ?? settleRes.payment.created_at,
        gatewayProvider:
          settleRes.receipt?.gatewayProvider ?? settleRes.payment.gatewayProvider ?? null,
        gatewayPaymentId:
          settleRes.receipt?.gatewayPaymentId ?? settleRes.payment.gatewayPaymentId ?? null,
        gatewayOrderId:
          settleRes.receipt?.gatewayOrderId ?? settleRes.payment.gatewayOrderId ?? null,
        gatewayRefundId:
          settleRes.receipt?.gatewayRefundId ?? settleRes.payment.gatewayRefundId ?? null,
        refundStatus:
          settleRes.receipt?.refundStatus ?? settleRes.payment.refundStatus ?? 'NONE',
        refundedAmount:
          settleRes.receipt?.refundedAmount ?? settleRes.payment.refundedAmount ?? null,
        refundedAt:
          settleRes.receipt?.refundedAt ?? settleRes.payment.refundedAt ?? null,
        pricingBreakdown: breakdown,
      };

      try {
        window.sessionStorage.setItem(LATEST_BOOKING_RECEIPT_KEY, JSON.stringify(receiptData));
      } catch {
        // Ignore storage quota errors
      }

      navigate(`/bookings/ticket?code=${encodeURIComponent(receiptData.bookingReference)}`, {
        state: receiptData,
      });
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.status === 409 ||
          error.errorCode === 'HOLD_EXPIRED_SLOT_TAKEN' ||
          error.errorCode === 'BOOKING_NOT_ELIGIBLE_FOR_PAYMENT')
      ) {
        pendingReservedBookingRef.current = null;
        setActivePendingHold(null);
      }
      const msg =
        error instanceof ApiError
          ? error.message
          : error instanceof Error && error.message
            ? error.message
            : 'Slot reservation or payment failed. Please refresh slots and try again.';
      setInlineError(msg);
      showToast(msg, 'error');
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        scrollToMobileSummary();
      }

      // Live refresh slots, 7-day summary, user bookings, and facilities state after any conflict
      facilitiesApi
        .getPublicSlots(activeFacilityCode, selectedDateId)
        .then((res) => setSlotsData(res))
        .catch(() => { });
      facilitiesApi
        .getAvailabilitySummary(activeFacilityCode, todayIso, 7)
        .then((res) => setAvailabilitySummary(res))
        .catch(() => { });
      facilitiesApi
        .list()
        .then((res) => setFacilities(res.facilities))
        .catch(() => { });
      if (user) {
        bookingsApi
          .getMy()
          .then((res) => setMyBookings(res.bookings))
          .catch(() => { });
      }
    } finally {
      setReserving(false);
    }
  };

  const mobileSummaryTotal = useMemo(() => {
    if (customBookingSummary) {
      const rentPlusGst = computeClientGst(
        customBookingSummary.netRentFee + (customBookingSummary.admissionFee ?? 0),
        customBookingSummary.gstRatePercent,
        effectiveGstMode,
      ).totalPayable;
      return round2(rentPlusGst + (customBookingSummary.securityDeposit ?? 0));
    }
    const slotSum =
      selectedSlots.length > 0
        ? round2(selectedSlots.reduce((sum, s) => sum + s.hourlyRate, 0))
        : round2((activeCourt?.hourlyRate ?? 0) * selectedDurationHours);
    const admFee =
      isBadmintonRegular && !userBadmintonAdmissionPaid ? badmintonAdmissionFeeValue : 0;
    const gstPct =
      selectedSlots[0] && Number.isFinite(selectedSlots[0].gstRate)
        ? selectedSlots[0].gstRate
        : (activeCourt?.gstRate ?? 18);
    return computeClientGst(round2(slotSum + admFee), gstPct, effectiveGstMode).totalPayable;
  }, [
    customBookingSummary,
    selectedSlots,
    activeCourt,
    selectedDurationHours,
    effectiveGstMode,
    isBadmintonRegular,
    userBadmintonAdmissionPaid,
    badmintonAdmissionFeeValue,
  ]);

  const selectedRangeSummaryLabel = useMemo(() => {
    if (customBookingSummary) return customBookingSummary.timeSlotLabel;
    if (selectedSlots.length === 0) return null;
    const first = selectedSlots[0];
    const last = selectedSlots[selectedSlots.length - 1];
    return `${formatTime12h(first.startTime)} – ${formatTime12h(last.endTime)}`;
  }, [customBookingSummary, selectedSlots]);

  const customWorkspaceContent = useMemo(() => {
    const jumpToTomorrow = () => handleSelectDate(tomorrowIso);
    if (isParadeWalkingTrack) {
      return (
        <WalkingTrackPanel
          selectedDate={activeDate}
          isToday={isSelectedDateToday}
          isPastDate={isSelectedDatePast}
          nowIstMinutes={effectiveIstMinutes}
          isFriday={isSelectedDateFriday}
          athleticMeetScheduled={Boolean(slotsData?.athletic_meet_scheduled)}
          athleticMeetAdvisory={slotsData?.athletic_meet_advisory ?? null}
          activeTrackPass={activeTrackPass}
          isSignedIn={Boolean(user)}
          trackSessionChoice={trackSessionChoice}
          onSelectTrackSession={setTrackSessionChoice}
          checkingIn={checkingInTrack}
          lastCheckInCode={lastTrackCheckInCode}
          checkInError={trackCheckInError}
          onLogTrackCheckIn={handleLogTrackCheckIn}
          onSelectTomorrow={jumpToTomorrow}
        />
      );
    }
    if (isParadeAthleticMeet) {
      return (
        <AthleticMeetPanel
          selectedDate={activeDate}
          isFriday={isSelectedDateFriday}
          isPastWindow={athleticMeetInspection.isPastWindow}
          isPastDate={isSelectedDatePast}
          isGovt={registrant.isGovt}
          publicRent={effectiveVenue?.athleticMeetPublicRate ?? 15000}
          govtRent={effectiveVenue?.athleticMeetGovtRate ?? 7500}
          gstRatePercent={athleticMeetGstRate}
          isWindowOpen={athleticMeetInspection.isOpen}
          conflictDetails={athleticMeetInspection.conflicts}
          onSelectTomorrow={jumpToTomorrow}
        />
      );
    }
    if (isBadmintonTournament) {
      return (
        <BadmintonTournamentPanel
          selectedDate={activeDate}
          isToday={isSelectedDateToday}
          isPastDate={isSelectedDatePast}
          nowIstMinutes={effectiveIstMinutes}
          isSelectionPast={isTournamentPast}
          allWindowsPast={allTournamentWindowsPast}
          isGovt={registrant.isGovt}
          publicRate={effectiveVenue?.tournamentPublicRate ?? 3000}
          govtRate={effectiveVenue?.tournamentGovtRate ?? 2000}
          gstRatePercent={tournamentGstRate}
          startTime={tournamentStartTime}
          durationHours={tournamentDurationHours}
          onSelectStartTime={handleSelectTournamentStart}
          onSelectDurationHours={handleSelectTournamentDuration}
          bookedWindows={tournamentBookedWindows}
          isSelectionConflicting={isTournamentConflicting}
          onSelectTomorrow={jumpToTomorrow}
        />
      );
    }
    return null;
  }, [
    tomorrowIso,
    isParadeWalkingTrack,
    isParadeAthleticMeet,
    isBadmintonTournament,
    activeDate,
    isSelectedDateToday,
    isSelectedDatePast,
    effectiveIstMinutes,
    isSelectedDateFriday,
    slotsData?.athletic_meet_scheduled,
    slotsData?.athletic_meet_advisory,
    activeTrackPass,
    user,
    trackSessionChoice,
    checkingInTrack,
    lastTrackCheckInCode,
    trackCheckInError,
    registrant.isGovt,
    effectiveVenue,
    athleticMeetGstRate,
    tournamentGstRate,
    athleticMeetInspection,
    isTournamentPast,
    allTournamentWindowsPast,
    tournamentStartTime,
    tournamentDurationHours,
    tournamentBookedWindows,
    isTournamentConflicting,
  ]);

  const badmintonDayRateSummary = useMemo<string | null>(() => {
    if (activeFacilityCode !== 'BADMINTON_COURT' || !activeVenue) return null;
    const batchFallback = activeVenue.courtOptions[0]?.hourlyRate ?? 1000;
    const gstPct = activeVenue.gstRate ?? activeVenue.courtOptions[0]?.gstRate ?? 18;
    const gstBadge = formatGstBadgeLabel(gstPct, effectiveGstMode);
    const matchingSlots =
      slotsData?.facility.code === 'BADMINTON_COURT' && slotsData.slots.length > 0
        ? slotsData.slots
        : null;
    if (!matchingSlots) {
      return `Court 2 Monthly Batch: ₹${batchFallback.toLocaleString('en-IN')}/mo (${gstBadge})`;
    }
    const govtSpecialSlot = matchingSlots.find(
      (s) => s.restricted_to_role === 'GOVT_PERSONNEL',
    );
    const regularSlot = matchingSlots.find(
      (s) => s.restricted_to_role !== 'GOVT_PERSONNEL',
    );
    const mainRate = regularSlot
      ? isGovtUser
        ? (regularSlot.effective_govt_rate ?? regularSlot.effective_public_rate ?? batchFallback)
        : (regularSlot.effective_public_rate ?? batchFallback)
      : batchFallback;
    if (govtSpecialSlot) {
      const govtSpecialRate =
        govtSpecialSlot.effective_govt_rate ?? govtSpecialSlot.effective_public_rate;
      if (typeof govtSpecialRate === 'number' && Number.isFinite(govtSpecialRate)) {
        return `Court 2 Monthly Batch: ₹${mainRate.toLocaleString('en-IN')}/mo (Govt ${formatTime12h(govtSpecialSlot.start_time)} ₹${govtSpecialRate.toLocaleString('en-IN')}/mo) · ${gstBadge}`;
      }
    }
    return `Court 2 Monthly Batch: ₹${mainRate.toLocaleString('en-IN')}/mo · ${gstBadge}`;
  }, [activeFacilityCode, activeVenue, slotsData, effectiveGstMode, isGovtUser]);

  const turfDayRateSummary = useMemo<string | null>(() => {
    if (activeFacilityCode !== 'POLICE_TURF' || !activeVenue) return null;
    const matchingTurfSlots =
      slotsData?.facility.code === 'POLICE_TURF' && slotsData.slots.length > 0
        ? slotsData.slots
        : null;
    const isWeekend =
      matchingTurfSlots && slotsData?.date === selectedDateId && slotsData.is_weekend !== undefined
        ? Boolean(slotsData.is_weekend)
        : (() => {
          const dow = formatIstDate(selectedDateId, { weekday: 'short' }, '');
          return dow === 'Sat' || dow === 'Sun';
        })();
    const dayLabel = isWeekend ? 'Weekend Rates (Sat–Sun)' : 'Weekday Rates (Mon–Fri)';

    const fullCourtFallback =
      activeVenue.courtOptions.find((c) => c.partition === 'FULL')?.hourlyRate ?? 1000;
    const halfCourtFallback =
      activeVenue.courtOptions.find((c) => c.partition === 'HALF_A')?.hourlyRate ?? 750;

    if (!matchingTurfSlots) {
      const gstBadge = formatGstBadgeLabel(activeCourt?.gstRate ?? 18, effectiveGstMode);
      return `${dayLabel}: ₹${fullCourtFallback.toLocaleString('en-IN')} Full · ₹${halfCourtFallback.toLocaleString('en-IN')} Half (${gstBadge})`;
    }

    const fullRates = matchingTurfSlots
      .map((s) =>
        isGovtUser
          ? (s.effective_govt_rate ?? s.effective_public_rate ?? fullCourtFallback)
          : (s.effective_public_rate ?? fullCourtFallback),
      )
      .filter((n): n is number => Number.isFinite(n));
    const halfRates = matchingTurfSlots
      .map((s) =>
        isGovtUser
          ? (s.effective_half_court_govt_rate ??
            s.effective_half_court_public_rate ??
            halfCourtFallback)
          : (s.effective_half_court_public_rate ?? halfCourtFallback),
      )
      .filter((n): n is number => Number.isFinite(n));

    const minFull = fullRates.length > 0 ? Math.min(...fullRates) : fullCourtFallback;
    const maxFull = fullRates.length > 0 ? Math.max(...fullRates) : fullCourtFallback;
    const minHalf = halfRates.length > 0 ? Math.min(...halfRates) : halfCourtFallback;
    const maxHalf = halfRates.length > 0 ? Math.max(...halfRates) : halfCourtFallback;

    const firstSlot = matchingTurfSlots[0];
    const resolvedGstPct =
      (isGovtUser ? firstSlot?.effective_govt_gst_percent : firstSlot?.effective_gst_percent) ??
      firstSlot?.effective_gst_percent ??
      activeCourt?.gstRate ??
      18;
    const gstSuffix =
      effectiveGstMode === 'INCLUSIVE'
        ? `Incl. ${resolvedGstPct}% GST`
        : `+${resolvedGstPct}% GST`;

    const fmtRange = (minVal: number, maxVal: number) =>
      minVal === maxVal
        ? `₹${minVal.toLocaleString('en-IN')}`
        : `₹${minVal.toLocaleString('en-IN')}–₹${maxVal.toLocaleString('en-IN')}`;

    return `${dayLabel}: ${fmtRange(minFull, maxFull)} Full · ${fmtRange(minHalf, maxHalf)} Half (${gstSuffix})`;
  }, [
    activeFacilityCode,
    activeVenue,
    slotsData,
    selectedDateId,
    isGovtUser,
    effectiveGstMode,
    activeCourt?.gstRate,
  ]);

  const selectedTurfSlotPartitionRates = useMemo<{ fullRate: number; halfRate: number } | null>(() => {
    if (activeFacilityCode !== 'POLICE_TURF' || !activeVenue) return null;
    if (!activeSlot || activeSlot.status !== 'available') return null;
    if (slotsData?.facility.code !== 'POLICE_TURF') return null;
    const rawSlot = slotsData.slots.find((s) => s.start_time === activeSlot.startTime);
    if (!rawSlot) return null;

    const fullFallback =
      activeVenue.courtOptions.find((c) => c.partition === 'FULL')?.hourlyRate ?? 1000;
    const halfFallback =
      activeVenue.courtOptions.find((c) => c.partition === 'HALF_A')?.hourlyRate ?? 750;

    const fullRate = round2(
      isGovtUser
        ? (rawSlot.effective_govt_rate ?? rawSlot.effective_public_rate ?? fullFallback)
        : (rawSlot.effective_public_rate ?? fullFallback),
    );
    const halfRate = round2(
      isGovtUser
        ? (rawSlot.effective_half_court_govt_rate ??
          rawSlot.effective_half_court_public_rate ??
          halfFallback)
        : (rawSlot.effective_half_court_public_rate ?? halfFallback),
    );
    return { fullRate, halfRate };
  }, [activeFacilityCode, activeSlot, slotsData, isGovtUser, activeVenue]);

  const activeHoldCountdown = useMemo(() => {
    if (!activePendingHold) return null;
    const expiryMs = Date.parse(activePendingHold.holdExpiresAt);
    if (!Number.isFinite(expiryMs)) return null;
    const remainingMs = expiryMs - holdNowMs;
    if (remainingMs <= 0) return null;
    const totalSecs = Math.ceil(remainingMs / 1000);
    const mins = String(Math.floor(totalSecs / 60)).padStart(2, '0');
    const secs = String(totalSecs % 60).padStart(2, '0');
    const expiresAtIstLabel = formatIstTime(activePendingHold.holdExpiresAt, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    return {
      bookingCode: activePendingHold.bookingCode,
      remainingLabel: `${mins}:${secs} left · IST`,
      expiresAtIstLabel,
    };
  }, [activePendingHold, holdNowMs]);

  const scrollToMobileSummary = () => {
    const el = document.getElementById('booking-summary');
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' });
  };

  useEffect(() => {
    if (
      isParadeWalkingTrack ||
      authLoading ||
      (loadingFacilities && facilities.length === 0) ||
      typeof IntersectionObserver === 'undefined'
    ) {
      setHideDockForBottomSections(false);
      return undefined;
    }

    const summaryEl = document.getElementById('booking-summary');
    const footerEl = document.querySelector('.kcp-portal-footer');
    if (!summaryEl && !footerEl) {
      setHideDockForBottomSections(false);
      return undefined;
    }

    let summaryVisible = false;
    let footerVisible = false;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === summaryEl) summaryVisible = entry.isIntersecting;
          if (entry.target === footerEl) footerVisible = entry.isIntersecting;
        }
        setHideDockForBottomSections(summaryVisible || footerVisible);
      },
      { threshold: 0.05 },
    );

    if (summaryEl) observer.observe(summaryEl);
    if (footerEl) observer.observe(footerEl);
    return () => observer.disconnect();
  }, [isParadeWalkingTrack, authLoading, loadingFacilities, facilities.length]);

  if (authLoading || (loadingFacilities && facilities.length === 0)) {
    return (
      <PageLoader
        kind="wave"
        caption={t('Loading sports venues & live schedules...')}
      />
    );
  }

  if (!effectiveVenue || !activeCourt) {
    return (
      <div className="bookings-page-container flex flex-col w-full text-[#0F172A] antialiased">
        <div className="w-full max-w-[720px] mx-auto px-4 md:px-6 py-16">
          <PortalErrorState
            variant="card"
            tone="error"
            title={t('Unable to Load Sports Venues')}
            description={
              facilitiesError ??
              t('Live venue tariffs and slot schedules could not be loaded right now.')
            }
            onRetry={handleRetryLoad}
            retryLabel={t('Try Again')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="bookings-page-container flex flex-col w-full text-[#0F172A] antialiased">
      <div className="relative w-full max-w-[1200px] mx-auto px-4 md:px-6 pt-4 md:pt-7 pb-28 lg:pb-14 flex flex-col gap-5 md:gap-6">
        {facilitiesError && (
          <PortalErrorState
            variant="banner"
            tone="error"
            description={facilitiesError}
            onRetry={handleRetryLoad}
            retryLabel={t('Try Again')}
          />
        )}
        {/* Editorial Header Context & Live Sync Pill */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="flex flex-col gap-2">
            <div
              style={{ animationDelay: '30ms' }}
              className="bookings-rise inline-flex items-center gap-1.5 text-[#165DF5] text-[12.5px] font-semibold tracking-[0.01em]"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" strokeWidth={2.1} />
              <span>
                {t(dynamicMeta.portalBadge)}
              </span>
            </div>
            <h1 className="font-display text-[30px] sm:text-[36px] md:text-[42px] font-extrabold text-[#0F172A] tracking-[-0.03em] leading-[1.08]">
              <span className="bookings-text-mask">
                <span className="bookings-text-reveal" style={{ animationDelay: '70ms' }}>
                  {t(dynamicMeta.title)}
                </span>
              </span>
            </h1>
          </div>

          <div
            style={{ animationDelay: '120ms' }}
            className="bookings-rise inline-flex items-center gap-2 bg-white/80 backdrop-blur-xl border border-slate-200/85 px-3.5 py-2 rounded-full shadow-[0_6px_18px_-10px_rgba(15,23,42,0.1)] self-start md:self-auto"
          >
            {loadingSlots ? (
              <DotMatrix
                kind="scan"
                size={6}
                label={t('Syncing live facility schedule...')}
              />
            ) : (
              <span className="relative flex h-2 w-2">
                <span
                  className={`animate-ping motion-reduce:animate-none absolute inline-flex h-full w-full rounded-full opacity-70 ${effectiveOperationalStatus === 'ACTIVE' ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                />
                <span
                  className={`relative inline-flex rounded-full h-2 w-2 ${effectiveOperationalStatus === 'ACTIVE' ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                />
              </span>
            )}
            <span className="text-[12.5px] font-semibold text-[#334155]">
              {dynamicMeta.statusPillText}
            </span>
          </div>
        </header>

        {/* 1. Dynamic Venue Selector Cards & Policy Banner */}
        <VenueSelectorCards
          venues={venues}
          selectedVenueId={effectiveVenue.id}
          selectedCourtId={activeCourt.id}
          onSelectVenue={handleSelectVenue}
          onSelectCourt={handleSelectCourt}
          paradeActivityMode={paradeActivityMode}
          onSelectParadeActivityMode={(m) => {
            setParadeActivityMode(m);
            setInlineError(null);
          }}
          badmintonActivityMode={badmintonActivityMode}
          onSelectBadmintonActivityMode={(m) => {
            setBadmintonActivityMode(m);
            setInlineError(null);
          }}
          turfRateSummaryText={turfDayRateSummary}
          badmintonRateSummaryText={badmintonDayRateSummary}
          selectedSlotPartitionRates={selectedTurfSlotPartitionRates}
        />

        {/* Concise Synthetic Track Pass prompt (hidden when member already holds an ACTIVE Track Pass) */}
        {activeFacilityCode === 'FOOTBALL_GROUND' &&
          paradeActivityMode === 'FOOTBALL' &&
          !activeTrackPass && (
            <Link
              to="/membership"
              className="bookings-rise group rounded-[18px] bg-gradient-to-r from-[#EFF5FF] via-white to-[#F0FDF4] border border-[#DCE8FE] hover:border-[#165DF5]/45 px-4 sm:px-5 py-3 shadow-[0_6px_18px_-12px_rgba(22,93,245,0.22)] flex items-center justify-between gap-3 transition-all"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="w-8 h-8 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
                  <Footprints className="w-4 h-4" strokeWidth={2.1} />
                </span>
                <p className="text-[12.5px] sm:text-[13px] font-medium text-[#1E293B] sm:truncate leading-snug">
                  Walking or running?{' '}
                  <span className="font-bold text-[#165DF5] group-hover:underline">
                    Enroll in the 6-Month Synthetic Track Pass
                  </span>{' '}
                  (5:30–9:00 AM &amp; 6:00–9:00 PM)
                </p>
              </div>
              <ArrowRight className="w-4 h-4 text-[#165DF5] shrink-0 transition-transform group-hover:translate-x-0.5" />
            </Link>
          )}

        {/* 2. Main Booking Two-Column Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 md:gap-6 items-start">
          <SlotSelectionWorkspace
            meta={dynamicMeta}
            venueCode={activeFacilityCode}
            venueName={effectiveVenue.name}
            venueOperationalStatus={effectiveOperationalStatus}
            loadingSlots={loadingSlots}
            loadingSummary={loadingSummary}
            slotsError={slotsLoadError}
            onRetryLoad={handleRetryLoad}
            dailyCapInfo={
              user && !isParadeWalkingTrack && !isParadeAthleticMeet && !isBadmintonTournament
                ? {
                  usedHours: usedHoursOnDate,
                  capHours: effectiveVenue.dailyUserHourCap,
                }
                : null
            }
            maxDurationHours={maxCapForVenue}
            remainingDailyHours={remainingDailyHours}
            selectedDurationHours={selectedDurationHours}
            onSelectDuration={handleSelectDuration}
            showDurationSelector={!isBadmintonRegular}
            userRole={user?.role ?? null}
            isVerifiedGovt={isGovtUser}
            customWorkspaceContent={customWorkspaceContent}
            dates={datesWithAvailability}
            selectedDateId={selectedDateId}
            minDateIso={todayIso}
            tomorrowIso={tomorrowIso}
            onSelectDate={handleSelectDate}
            slots={mappedSlots}
            selectedSlotId={activeSlot?.id ?? ''}
            selectedSlotIds={selectedSlotIds}
            validStartSlotIds={validStartSlotIds}
            onSelectSlot={handleSelectSlot}
            hourlyRate={activeCourt.hourlyRate}
            preferredTimeHint={preferredTimeHint}
            onDismissPreferredTimeHint={() => setPreferredTimeHint(null)}
          />

          {isParadeWalkingTrack ? (
            <WalkingTrackSidebarCard
              activeTrackPass={activeTrackPass}
              selectedDate={activeDate}
              isToday={isSelectedDateToday}
              isPastDate={isSelectedDatePast}
              nowIstMinutes={effectiveIstMinutes}
              isFriday={isSelectedDateFriday}
              athleticMeetScheduled={Boolean(slotsData?.athletic_meet_scheduled)}
            />
          ) : (
            <BookingSummaryCard
              meta={dynamicMeta}
              venue={effectiveVenue}
              court={activeCourt}
              date={activeDate}
              slot={activeSlot}
              selectedSlots={selectedSlots}
              durationHours={selectedDurationHours}
              gstMode={effectiveGstMode}
              registrant={registrant}
              reserving={reserving}
              disabledReason={disabledReason}
              inlineError={inlineError}
              activeHoldCountdown={activeHoldCountdown}
              customSummary={customBookingSummary}
              badmintonAdmissionFee={isBadmintonRegular ? badmintonAdmissionFeeValue : 0}
              badmintonAdmissionAlreadyPaid={isBadmintonRegular && userBadmintonAdmissionPaid}
              onProceedToPayment={handleProceedToPayment}
            />
          )}
        </div>
      </div>

      {/* Sticky Mobile Booking Checkout Dock (hidden on Walking Track shared info mode) */}
      {!isParadeWalkingTrack &&
        Boolean(customBookingSummary || activeSlot) &&
        !hideDockForBottomSections && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-[#F7F9FC] via-[#F7F9FC]/95 to-transparent pointer-events-none">
          <div className="pointer-events-auto max-w-[600px] mx-auto rounded-[20px] bg-white/95 backdrop-blur-md md:backdrop-blur-2xl border border-slate-200/90 shadow-[0_14px_36px_-10px_rgba(15,23,42,0.22)] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={scrollToMobileSummary}
              className="min-w-0 text-left flex flex-col items-start"
            >
              <span className="text-[11px] font-semibold text-[#64748B] truncate max-w-full tabular-nums">
                {selectedRangeSummaryLabel
                  ? `${activeDate.dayShort} ${activeDate.dateNum} · ${selectedRangeSummaryLabel}${!customBookingSummary && selectedSlots.length > 1 ? ` (${selectedSlots.length}h)` : ''
                  }`
                  : activeVenue.name}
              </span>
              <span className="font-display text-[17px] min-[390px]:text-[19px] font-extrabold text-[#165DF5] tabular-nums leading-tight">
                ₹{mobileSummaryTotal.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
              <span className="text-[11px] font-semibold text-[#475569] underline underline-offset-2 mt-0.5">
                {t('Breakdown')}
              </span>
            </button>

            <button
              type="button"
              disabled={
                Boolean(disabledReason) ||
                reserving ||
                (!customBookingSummary && !activeSlot)
              }
              onClick={handleProceedToPayment}
              className={`btn-primary !h-11 min-h-[44px] px-4 text-[13px] inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap ${Boolean(disabledReason) ||
                reserving ||
                (!customBookingSummary && !activeSlot)
                ? 'opacity-55 cursor-not-allowed'
                : ''
                }`}
            >
              {reserving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('Confirming...')}</span>
                </>
              ) : disabledReason ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span className="max-w-[130px] truncate">{disabledReason}</span>
                </>
              ) : (
                <>
                  <span>{t('Confirm & Pay')}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Interactive Toast Feedback */}
      {toastState && (
        <div
          role={toastState.kind === 'error' ? 'alert' : 'status'}
          className="fixed bottom-24 lg:bottom-6 left-4 right-4 sm:left-auto sm:right-6 z-50 bookings-toast-enter"
        >
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-[14px] bg-[#0F172A] text-white border border-white/10 shadow-[0_18px_40px_-10px_rgba(15,23,42,0.45)] sm:max-w-md">
            {toastState.kind === 'error' ? (
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" strokeWidth={2.2} />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" strokeWidth={2.2} />
            )}
            <span className="text-[13.5px] font-medium leading-snug">{toastState.message}</span>
          </div>
        </div>
      )}
      <RazorpayVerifyingOverlay open={verifyingPayment} />
    </div>
  );
}
