import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CalendarPlus,
  Clock,
  CreditCard,
  ReceiptText,
  ShieldCheck,
  UserCheck,
  Wrench,
  AlertTriangle,
} from 'lucide-react';
import {
  ApiError,
  bookingsApi,
  facilitiesApi,
  membershipsApi,
  type ApiFacility,
  type ApiMembership,
  type ApiSlotBooking,
} from '@/api/client';
import { ActivitySummaryCard } from '@/components/home/ActivitySummaryCard';
import { GuestAccessCard } from '@/components/home/GuestAccessCard';
import { GuestHomeHero } from '@/components/home/GuestHomeHero';
import { HourlyFacilityCard } from '@/components/home/HourlyFacilityCard';
import { TrackFacilityCard } from '@/components/home/TrackFacilityCard';
import { UpcomingBookingBanner } from '@/components/home/UpcomingBookingBanner';
import { PageLoader } from '@/components/ui/PageLoader';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import {
  homeActivitySummary,
  homeHourlyFacilities,
  homeTrackFacility,
} from '@/data/mockData';
import type {
  HomeActiveMembership,
  HomeActivitySummary,
  HomeHourlyFacility,
  HomeHourlyFacilityId,
  HomeTrackFacility,
  HomeUpcomingBooking,
} from '@/types/home';
import { formatIstDate } from '@/utils/istDate';
import { computeHomeMonthlyActivity, getIstNowParts } from '@/utils/memberActivity';
import {
  getUserRoleDisplayLabel,
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '@/utils/userAccess';
import '@/styles/home.css';

interface HomePageProps {
  activeMembership?: HomeActiveMembership | null;
  upcomingBooking?: HomeUpcomingBooking | null;
}

const CORE_FACILITY_CODES = new Set([
  'SYNTHETIC_TRACK',
  'FOOTBALL_GROUND',
  'POLICE_TURF',
  'BADMINTON_COURT',
]);

const hourlyGridClasses: Record<HomeHourlyFacilityId, string> = {
  'football-ground':
    'col-span-1 h-[200px] sm:h-[215px] lg:h-auto lg:col-span-1 lg:col-start-2 lg:row-start-1',
  'police-turf':
    'col-span-1 h-[200px] sm:h-[215px] lg:h-auto lg:col-span-1 lg:col-start-2 lg:row-start-2',
  'badminton-court':
    'col-span-1 sm:col-span-2 h-[200px] sm:h-[215px] lg:h-auto lg:col-span-1 lg:col-start-3 lg:row-start-1',
};

const hourlyDelayById: Record<HomeHourlyFacilityId, number> = {
  'football-ground': 190,
  'police-turf': 250,
  'badminton-court': 230,
};

const howItWorksSteps = [
  {
    step: '01',
    icon: UserCheck,
    title: 'Create your active account',
    description:
      'Citizen accounts activate immediately with no wait; Govt / Police PEN concession eligibility activates after quick Admin verification.',
  },
  {
    step: '02',
    icon: CalendarPlus,
    title: 'Pick a live slot or track pass',
    description:
      'Browse real-time availability for Football Ground, Turf, Badminton, or newly added complex venues.',
  },
  {
    step: '03',
    icon: ReceiptText,
    title: 'Get instant booking receipt',
    description:
      'Receive an official Booking Confirmation & GST Fee Receipt with your reference ID ready to print anytime.',
  },
] as const;

function formatDisplayDate(dateStr?: string | null): string {
  return formatIstDate(
    dateStr,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    'Active',
  );
}

function formatTime12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${mStr ?? '00'} ${suffix}`;
}

function getDynamicGreeting(): string {
  const hour = Math.floor(getIstNowParts().nowMinutes / 60);
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Member Home screen (`/`).
 * Renders public landing when signed out and live personalized dashboard when signed in.
 */
export default function HomePage({ activeMembership, upcomingBooking }: HomePageProps = {}) {
  const location = useLocation();
  const { user, loading: authLoading } = useAuth();
  const { t } = useLanguage();

  const [facilities, setFacilities] = useState<ApiFacility[]>([]);
  const [facilitiesError, setFacilitiesError] = useState<string | null>(null);
  const [myMemberships, setMyMemberships] = useState<ApiMembership[]>([]);
  const [myBookings, setMyBookings] = useState<ApiSlotBooking[]>([]);
  const [activityLoaded, setActivityLoaded] = useState<boolean>(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [activityReferenceDate, setActivityReferenceDate] = useState<Date>(() => new Date());

  const loadFacilities = useCallback(async () => {
    try {
      const res = await facilitiesApi.list();
      setFacilities(res.facilities);
      setFacilitiesError(null);
    } catch (error) {
      setFacilitiesError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load live facility tariffs right now.',
      );
    }
  }, []);

  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;
    facilitiesApi
      .list()
      .then((res) => {
        if (!active) return;
        setFacilities(res.facilities);
        setFacilitiesError(null);
      })
      .catch((error) => {
        if (!active) return;
        setFacilitiesError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load live facility tariffs right now.',
        );
      });
    return () => {
      active = false;
    };
  }, [authLoading, user?.id, user?.role]);

  const lastActivityRefreshMsRef = useRef<number>(0);

  const fetchAccountActivity = useCallback(async () => {
    if (!user?.id) {
      setMyMemberships([]);
      setMyBookings([]);
      setActivityError(null);
      setActivityLoaded(false);
      return;
    }
    lastActivityRefreshMsRef.current = Date.now();

    const [memResult, bookResult] = await Promise.allSettled([
      membershipsApi.getMy(),
      bookingsApi.getMy(),
    ]);

    const errors: string[] = [];
    if (memResult.status === 'fulfilled') {
      setMyMemberships(memResult.value.memberships);
    } else {
      errors.push(
        memResult.reason instanceof ApiError
          ? memResult.reason.message
          : 'Unable to load your membership status.',
      );
    }

    if (bookResult.status === 'fulfilled') {
      setMyBookings(bookResult.value.bookings);
    } else {
      errors.push(
        bookResult.reason instanceof ApiError
          ? bookResult.reason.message
          : 'Unable to load your bookings summary.',
      );
    }

    setActivityError(errors.length > 0 ? errors[0] : null);
    setActivityReferenceDate(new Date());
    setActivityLoaded(true);
  }, [user?.id]);

  // Re-fetch live memberships and bookings on mount, user change, and any SPA route return to `/`
  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setMyMemberships([]);
      setMyBookings([]);
      setActivityError(null);
      setActivityLoaded(false);
      return undefined;
    }

    setActivityLoaded(false);
    lastActivityRefreshMsRef.current = Date.now();
    Promise.allSettled([membershipsApi.getMy(), bookingsApi.getMy()]).then(
      ([memResult, bookResult]) => {
        if (!active) return;
        const errors: string[] = [];
        if (memResult.status === 'fulfilled') {
          setMyMemberships(memResult.value.memberships);
        } else {
          errors.push(
            memResult.reason instanceof ApiError
              ? memResult.reason.message
              : 'Unable to load your membership status.',
          );
        }
        if (bookResult.status === 'fulfilled') {
          setMyBookings(bookResult.value.bookings);
        } else {
          errors.push(
            bookResult.reason instanceof ApiError
              ? bookResult.reason.message
              : 'Unable to load your bookings summary.',
          );
        }
        setActivityError(errors.length > 0 ? errors[0] : null);
        setActivityReferenceDate(new Date());
        setActivityLoaded(true);
      }
    );

    return () => {
      active = false;
    };
  }, [user?.id, location.key]);

  // Also refresh on browser back-forward cache restore (pageshow), window focus, or tab switch
  useEffect(() => {
    if (!user?.id) return undefined;

    const triggerThrottledRefresh = () => {
      const now = Date.now();
      if (now - lastActivityRefreshMsRef.current < 3000) return;
      void fetchAccountActivity();
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        triggerThrottledRefresh();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerThrottledRefresh();
      }
    };

    window.addEventListener('focus', triggerThrottledRefresh);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', triggerThrottledRefresh);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user?.id, fetchAccountActivity]);

  const trackFacilityCardData = useMemo<HomeTrackFacility>(() => {
    const liveTrack = facilities.find((f) => f.code === 'SYNTHETIC_TRACK');
    const baseSub = t(homeTrackFacility.subtitle);
    if (!liveTrack) return { ...homeTrackFacility, subtitle: baseSub };
    const sixMonthTariff = liveTrack.tariffs.find((tItem) => tItem.booking_type === 'SIX_MONTH_PASS');
    const monthlyTariff = liveTrack.tariffs.find((tItem) => tItem.booking_type === 'MONTHLY_PASS');
    const tariff = sixMonthTariff ?? monthlyTariff ?? liveTrack.tariffs[0];
    return {
      ...homeTrackFacility,
      title: liveTrack.name || homeTrackFacility.title,
      operationalStatus: liveTrack.operational_status ?? 'ACTIVE',
      subtitle: tariff
        ? tariff.booking_type === 'SIX_MONTH_PASS'
          ? `${t('6-month pass')} • ₹${Number(tariff.base_price).toLocaleString('en-IN')} / 6 mo`
          : `${t('Monthly membership')} • ₹${Number(tariff.base_price).toLocaleString('en-IN')}/${t('mo')}`
        : baseSub,
    };
  }, [facilities, t]);

  const hourlyFacilitiesCardData = useMemo<HomeHourlyFacility[]>(() => {
    const codeById: Record<HomeHourlyFacilityId, ApiFacility['code']> = {
      'football-ground': 'FOOTBALL_GROUND',
      'police-turf': 'POLICE_TURF',
      'badminton-court': 'BADMINTON_COURT',
    };
    const routeById: Record<HomeHourlyFacilityId, string> = {
      'football-ground': '/bookings?venue=FOOTBALL_GROUND',
      'police-turf': '/bookings?venue=POLICE_TURF',
      'badminton-court': '/bookings?venue=BADMINTON_COURT',
    };
    return homeHourlyFacilities.map((item) => {
      const live = facilities.find((f) => f.code === codeById[item.id]);
      if (item.id === 'badminton-court') {
        const batchTariff =
          live?.tariffs.find((tItem) => tItem.booking_type === 'MONTHLY_PASS') ??
          live?.tariffs.find((tItem) => tItem.booking_type === 'FULL_COURT') ??
          live?.tariffs[0];
        return {
          ...item,
          to: routeById[item.id],
          operationalStatus: live?.operational_status ?? 'ACTIVE',
          subtitle:
            live && batchTariff
              ? `${t('90-min monthly batch')} • ₹${Number(batchTariff.base_price).toLocaleString('en-IN')}/mo`
              : item.subtitle,
        };
      }
      const baseTariff =
        live?.tariffs.find((tItem) => tItem.booking_type === 'FULL_COURT') ?? live?.tariffs[0];
      return {
        ...item,
        to: routeById[item.id],
        operationalStatus: live?.operational_status ?? 'ACTIVE',
        subtitle:
          live && baseTariff
            ? `${live.is_partitionable ? t('Full / half court') : t('Book by hour')} • ₹${Number(baseTariff.base_price).toLocaleString('en-IN')}/${t('hr')}`
            : item.subtitle,
      };
    });
  }, [facilities, t]);

  const customFacilities = useMemo<ApiFacility[]>(() => {
    return facilities.filter((f) => !CORE_FACILITY_CODES.has(f.code));
  }, [facilities]);

  const liveMembershipBanner = useMemo<HomeActiveMembership | null>(() => {
    if (!user) return null;
    const activePass =
      myMemberships.find((m) => isTrackPassEffectivelyActive(m)) ??
      myMemberships.find((m) => m.status === 'APPROVED_UNPAID');

    if (!activePass) return null;

    if (activePass.status === 'ACTIVE') {
      return {
        facilityName: 'Synthetic Track',
        membershipLabel: `Track membership • ${activePass.pass_code}`,
        validUntilText: `Active until ${formatDisplayDate(activePass.valid_until ?? activePass.end_date)}`,
        ctaLabel: 'View Receipt',
        to: '/membership/pass',
        imageUrl: homeTrackFacility.activeMembershipImageUrl,
      };
    }

    return {
      facilityName: 'Synthetic Track',
      membershipLabel: `Ready to activate • ${activePass.pass_code}`,
      validUntilText: 'Complete fee payment to activate pass',
      ctaLabel: 'Pay & Activate',
      to: '/membership',
      imageUrl: homeTrackFacility.activeMembershipImageUrl,
    };
  }, [user, myMemberships]);

  const homeMonthlyActivity = useMemo(
    () =>
      computeHomeMonthlyActivity({
        bookings: myBookings,
        referenceDate: activityReferenceDate,
      }),
    [myBookings, activityReferenceDate]
  );

  const liveUpcomingBooking = useMemo<HomeUpcomingBooking | null>(() => {
    if (!user) return null;
    const next = homeMonthlyActivity.upcomingConfirmedBookings[0];
    if (!next) return null;

    const dateStr = next.booking_date_formatted || next.booking_date.slice(0, 10);
    const startStr = next.start_time_formatted || next.start_time.slice(0, 5);

    return {
      label: 'Next confirmed booking',
      facilityName: next.facility?.name ?? 'Sports Facility',
      dateTimeText: `${formatDisplayDate(dateStr)}, ${formatTime12h(startStr)} • ${next.booking_code}`,
      ctaLabel: 'View Receipt',
      to: `/bookings/ticket?code=${encodeURIComponent(next.booking_code)}`,
    };
  }, [user, homeMonthlyActivity.upcomingConfirmedBookings]);

  const activitySummary = useMemo<HomeActivitySummary>(() => {
    if (!user) return homeActivitySummary;
    return {
      title: 'Your activity',
      periodLabel: 'This month',
      stats: [
        { id: 'bookings', value: homeMonthlyActivity.bookingsCount, label: 'Bookings' },
        { id: 'hours-played', value: homeMonthlyActivity.hoursBooked, label: 'Hours booked' },
        { id: 'coming-up', value: homeMonthlyActivity.comingUpCount, label: 'Coming up' },
      ],
    };
  }, [user, homeMonthlyActivity]);

  const resolvedActiveMembership: HomeActiveMembership | null =
    activeMembership !== undefined
      ? activeMembership
      : user
        ? liveMembershipBanner
        : null;

  const resolvedUpcomingBooking: HomeUpcomingBooking | null =
    upcomingBooking !== undefined
      ? upcomingBooking
      : user
        ? liveUpcomingBooking
        : null;

  const isStaffAdmin = user?.role === 'STAFF_ADMIN';
  const isVerifiedGovt = isVerifiedGovtUser(user);
  const roleBadgeLabel = t(getUserRoleDisplayLabel(user));

  const combinedLoadError = facilitiesError ?? activityError;
  const handleRetryHomeLoad = () => {
    void loadFacilities();
    void fetchAccountActivity();
  };

  const rawGreeting = getDynamicGreeting();
  const greetingText =
    rawGreeting === 'Good morning'
      ? t('Good morning')
      : rawGreeting === 'Good afternoon'
        ? t('Good afternoon')
        : t('Good evening');

  if (authLoading) {
    return (
      <div className="w-full max-w-[1200px] mx-auto px-4 md:px-6 pt-3 md:pt-5 pb-8 md:pb-10 relative z-10 flex-1 flex flex-col justify-center">
        <PageLoader
          kind="wave"
          className="min-h-[55vh]"
          caption={t('Loading Kannur City Police Sports Portal...')}
        />
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1200px] mx-auto px-4 md:px-6 pt-3 md:pt-5 pb-8 md:pb-10 relative z-10 flex-1 flex flex-col justify-start">
      {combinedLoadError && (
        <PortalErrorState
          variant="banner"
          tone="error"
          description={combinedLoadError}
          onRetry={handleRetryHomeLoad}
          retryLabel={t('Try Again')}
          className="mb-4"
        />
      )}

      {/* Top Section: Guest Editorial Hero OR Signed-In Personal Greeting */}
      {user ? (
        <section className="pt-2 pb-5 md:pt-5 md:pb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <p
                style={{ animationDelay: '40ms' }}
                className="animate-fade-rise text-[14px] md:text-[15px] font-semibold text-[#0053CD] tracking-[0.01em]"
              >
                {greetingText}
              </p>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  isStaffAdmin
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    : isVerifiedGovt
                      ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                      : 'bg-white/85 border-slate-200 text-[#334155]'
                }`}
              >
                <ShieldCheck className="w-3 h-3" />
                {roleBadgeLabel}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                {t('Active Account')}
              </span>
            </div>
            <h1 className="font-display text-[34px] sm:text-[42px] md:text-[50px] font-extrabold text-[#111418] tracking-[-0.03em] leading-[1.12]">
              <span className="text-reveal-mask">
                <span className="animate-text-reveal" style={{ animationDelay: '100ms' }}>
                  {user.full_name}
                </span>
              </span>
            </h1>
          </div>

          {/* Balanced right-side quick actions for authenticated users */}
          <div
            style={{ animationDelay: '160ms' }}
            className="animate-fade-rise flex flex-wrap items-center gap-2.5 sm:justify-end"
          >
            <Link
              to="/bookings"
              className="h-10 px-4 rounded-full bg-[#1F6FFF] hover:bg-[#155EE6] text-white text-[13.5px] font-semibold inline-flex items-center gap-2 shadow-[0_8px_20px_rgba(31,111,255,0.28)] transition"
            >
              <CalendarPlus className="w-4 h-4" />
              <span>{t('Book a slot')}</span>
            </Link>
            <Link
              to="/my-bookings"
              className="h-10 px-4 rounded-full bg-white/85 hover:bg-white border border-white/95 text-[#111418] text-[13.5px] font-semibold inline-flex items-center gap-2 shadow-sm transition"
            >
              <ReceiptText className="w-4 h-4 text-[#1F6FFF]" />
              <span>{t('My Bookings')}</span>
            </Link>
            <Link
              to={resolvedActiveMembership?.to ?? '/membership'}
              className="h-10 px-4 rounded-full bg-white/80 hover:bg-white border border-white/95 text-[#111418] text-[13.5px] font-semibold inline-flex items-center gap-2 shadow-sm transition"
            >
              <CreditCard className="w-4 h-4 text-[#1F6FFF]" />
              <span>
                {resolvedActiveMembership
                  ? t('Track Receipt')
                  : t('Track Pass')}
              </span>
            </Link>
          </div>
        </section>
      ) : (
        <GuestHomeHero venueCount={Math.max(4, facilities.length)} />
      )}

      {/* Optional Upcoming Booking Banner (signed-in users) */}
      {resolvedUpcomingBooking && <UpcomingBookingBanner booking={resolvedUpcomingBooking} />}

      {/* Structured Venues Section Header */}
      <section id="venues" className="scroll-mt-24">
        {!user && (
          <div
            style={{ animationDelay: '120ms' }}
            className="animate-fade-rise flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-4 md:mb-5 pt-2"
          >
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.09em] text-[#0053CD]">
                {t('Athletic Facilities')}
              </p>
              <h2 className="font-display text-[24px] md:text-[30px] font-bold text-[#111418] tracking-[-0.025em] leading-tight mt-0.5">
                {t('Choose your arena')}
              </h2>
            </div>
            <Link
              to="/bookings"
              className="text-[13.5px] md:text-[14px] font-semibold text-[#1F6FFF] hover:text-[#0053CD] inline-flex items-center gap-1.5 group self-start sm:self-auto"
            >
              <span>{t('Check live slot availability')}</span>
              <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </Link>
          </div>
        )}

        {/* Responsive 3x2 Bento Grid (Core 4 Venues + Activity/Access Card) */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 lg:grid-rows-2 lg:gap-5 lg:min-h-[560px] items-stretch">
          <TrackFacilityCard
            facility={trackFacilityCardData}
            activeMembership={resolvedActiveMembership}
            animationDelayMs={140}
          />

          {hourlyFacilitiesCardData.map((facility) => (
            <HourlyFacilityCard
              key={facility.id}
              facility={facility}
              gridPositionClass={hourlyGridClasses[facility.id]}
              animationDelayMs={hourlyDelayById[facility.id]}
            />
          ))}

          {user ? (
            <ActivitySummaryCard
              summary={activitySummary}
              loading={!activityLoaded && myBookings.length === 0}
              animationDelayMs={300}
            />
          ) : (
            <GuestAccessCard animationDelayMs={300} />
          )}
        </div>

        {/* Live Sync: Additional Admin-Created Venues */}
        {customFacilities.length > 0 && (
          <div className="mt-8 md:mt-10 animate-fade-rise">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-4">
              <div>
                <p className="text-[11.5px] font-bold uppercase tracking-[0.09em] text-[#0053CD]">
                  {t('More Sports Complex Venues')}
                </p>
                <h2 className="font-display text-[21px] md:text-[25px] font-bold text-[#111418] tracking-[-0.025em] leading-tight mt-0.5">
                  {t('Additional Bookable Facilities')}
                </h2>
              </div>
              <Link
                to="/bookings"
                className="text-[13px] font-semibold text-[#1F6FFF] hover:text-[#0053CD] inline-flex items-center gap-1"
              >
                <span>{t('View all venues')}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {customFacilities.map((fac) => {
                const tariff =
                  fac.tariffs.find((tItem) => tItem.booking_type === 'FULL_COURT') ??
                  fac.tariffs[0];
                const isMaintenance = fac.operational_status === 'MAINTENANCE';
                const isClosed = fac.operational_status === 'CLOSED';
                const targetUrl =
                  fac.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY'
                    ? '/membership'
                    : `/bookings?venue=${encodeURIComponent(fac.code)}`;

                return (
                  <Link
                    key={fac.id}
                    to={targetUrl}
                    className="group rounded-[24px] p-5 bg-white/80 hover:bg-white backdrop-blur-2xl border border-white/95 shadow-[0_14px_34px_-16px_rgba(15,23,42,0.12)] transition-all duration-200 hover:-translate-y-0.5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="w-10 h-10 rounded-2xl bg-[#1F6FFF]/10 text-[#1F6FFF] flex items-center justify-center shrink-0">
                          <Building2 className="w-5 h-5" />
                        </span>
                        {isMaintenance ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                            <Wrench className="w-3 h-3" />
                            {t('Under Maintenance')}
                          </span>
                        ) : isClosed ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold">
                            <AlertTriangle className="w-3 h-3" />
                            {t('Closed')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            {t('Open')}
                          </span>
                        )}
                      </div>

                      <h3 className="font-display text-[17.5px] font-bold text-[#111418] tracking-[-0.02em] mt-3 leading-snug">
                        {fac.name}
                      </h3>
                      <p className="text-[12.5px] text-[#64748B] mt-1 line-clamp-2">
                        {fac.description || fac.category || t('Sports Complex Facility')}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-200/75 flex items-center justify-between gap-2 text-[12.5px]">
                      <span className="inline-flex items-center gap-1 text-[#475569] tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#1F6FFF]" />
                        {formatTime12h(fac.operating_start)} – {formatTime12h(fac.operating_end)}
                      </span>
                      <span className="font-bold text-[#1F6FFF] tabular-nums">
                        {tariff
                          ? `₹${Number(tariff.base_price).toLocaleString('en-IN')}/${fac.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY' ? 'mo' : 'hr'}`
                          : t('View Slots')}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Unauthenticated 3-Step Workflow Strip & Clean Footer */}
      {!user && (
        <>
          <section
            style={{ animationDelay: '360ms' }}
            className="animate-fade-rise mt-10 md:mt-14"
          >
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-4 md:mb-5">
              <div>
                <p className="text-[11.5px] font-bold uppercase tracking-[0.09em] text-[#0053CD]">
                  {t('Simple Access Flow')}
                </p>
                <h2 className="font-display text-[22px] md:text-[26px] font-bold text-[#111418] tracking-[-0.025em] leading-tight mt-0.5">
                  {t('From signup to confirmed receipt in three steps')}
                </h2>
              </div>
              <span className="text-[13px] font-medium text-[#6B7280]">
                {t('Instant citizen activation • Verified Govt/Police PEN concessions')}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-5">
              {howItWorksSteps.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.step}
                    className="rounded-[24px] p-5 md:p-6 bg-white/70 backdrop-blur-2xl border border-white/90 shadow-[0_14px_34px_-16px_rgba(31,111,255,0.1)] flex flex-col gap-3 transition-transform duration-300 hover:-translate-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-10 h-10 rounded-2xl bg-[#1F6FFF]/10 text-[#1F6FFF] flex items-center justify-center">
                        <Icon className="w-5 h-5" />
                      </div>
                      <span className="font-display text-[13px] font-bold text-[#9CA3AF] tracking-[0.06em] tabular-nums">
                        {t('STEP')} {item.step}
                      </span>
                    </div>
                    <div>
                      <h3 className="font-display text-[17px] font-bold text-[#111418] tracking-[-0.015em]">
                        {item.title}
                      </h3>
                      <p className="text-[13.5px] text-[#4B5563] leading-relaxed mt-1.5">
                        {item.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
