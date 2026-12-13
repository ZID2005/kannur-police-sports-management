import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  Building2,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Footprints,
  Loader2,
  ReceiptText,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  bookingsApi,
  membershipsApi,
  paymentsApi,
  type ApiMembership,
  type ApiPaymentRecord,
  type ApiSlotBooking,
  type BackendCourtPartition,
  type BackendSlotBookingStatus,
} from '@/api/client';
import { completeGatewayOrMockSettlement } from '@/lib/razorpay';
import {
  GatewayReferenceStrip,
  normalizeRefundStatus,
  RazorpayVerifyingOverlay,
} from '@/components/payments/RefundStatusBadge';
import { triggerNotificationsRefresh } from '@/components/layout/NotificationBell';
import { BookingReceiptDrawer } from '@/components/bookings/BookingReceiptDrawer';
import { PageLoader } from '@/components/ui/PageLoader';
import { PaginationControls } from '@/components/ui/Pagination';
import { MemberActivityInsights } from '@/components/bookings/MemberActivityInsights';
import { TrackMembershipProgressCard } from '@/components/membership/TrackMembershipProgressCard';
import { useAuth } from '@/context/AuthContext';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';
import type { BookingReceiptData } from '@/types/bookings';
import { resolveEffectiveTotalPaid } from '@/utils/gstCalc';
import '@/styles/bookings.css';

type FilterTab = 'ALL' | 'UPCOMING' | 'CONFIRMED' | 'PENDING_PAYMENT' | 'CANCELLED';

const PAGE_SIZE = 10;

function formatTime12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function formatDateLabel(dateStr?: string | null): string {
  if (!dateStr) return 'Active';
  const dt = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatInr(amount?: string | number | null): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n)) return '₹0.00';
  return `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCourtMode(
  partition: BackendCourtPartition,
  facilityCode?: string,
  activityMode?: string,
): string {
  if (activityMode === 'ATHLETIC_MEET') return 'Athletic Meet (Full Day)';
  if (activityMode === 'TOURNAMENT_HIRE') return 'Tournament Hire';
  if (activityMode === 'TRACK_CHECKIN') return 'Track Pass Visit';
  if (partition === 'HALF_A') return 'Half Court A (5s)';
  if (partition === 'HALF_B') return 'Half Court B (5s)';
  if (facilityCode === 'BADMINTON_COURT') return 'Court 2 (90-Min Batch)';
  return facilityCode === 'POLICE_TURF' ? 'Full Court (7s)' : 'Full Court';
}

function getTrackVisitSessionLabel(startTimeFormatted?: string): 'Morning Session' | 'Evening Session' {
  const hour = Number.parseInt((startTimeFormatted ?? '06:00').split(':')[0] ?? '6', 10);
  return hour < 12 ? 'Morning Session' : 'Evening Session';
}

const SYNTHETIC_TRACK_DISPLAY_NAME = 'Kannur City Police 8-Lane Synthetic Athletic Track';

function formatHoldExpiryTimeIst(isoStr?: string | null): string | null {
  if (!isoStr) return null;
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
    timeZone: 'Asia/Kolkata',
  });
}

function getStatusPill(
  status: BackendSlotBookingStatus,
  holdExpiresAt?: string | null,
  hasSettlementReceipt?: boolean,
  bookingRefundsEnabled = true,
): { label: string; classes: string } {
  switch (status) {
    case 'CONFIRMED':
      return {
        label: 'Confirmed',
        classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
      };
    case 'PENDING_PAYMENT':
      return {
        label: 'Pending Payment',
        classes: 'bg-amber-50 border-amber-200 text-amber-800',
      };
    case 'REFUNDED':
      if (!bookingRefundsEnabled) {
        return {
          label: 'Cancelled',
          classes: 'bg-slate-100 border-slate-200 text-slate-600',
        };
      }
      return {
        label: 'Refunded',
        classes: 'bg-indigo-50 border-indigo-200 text-indigo-700',
      };
    case 'CANCELLED':
    default:
      if (holdExpiresAt && !hasSettlementReceipt) {
        return {
          label: 'Hold Expired',
          classes: 'bg-slate-100 border-slate-200 text-slate-600',
        };
      }
      return {
        label: 'Cancelled',
        classes: 'bg-slate-100 border-slate-200 text-slate-600',
      };
  }
}

export default function MyBookingsPage() {
  const { user, loading: authLoading } = useAuth();
  const { bookingRefundsEnabled } = useFeatures();
  const { t } = useLanguage();

  const [bookings, setBookings] = useState<ApiSlotBooking[]>([]);
  const [memberships, setMemberships] = useState<ApiMembership[]>([]);
  const [payments, setPayments] = useState<ApiPaymentRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<FilterTab>('ALL');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [selectedReceipt, setSelectedReceipt] = useState<BookingReceiptData | null>(null);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3800);
  }, []);

  const loadData = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [bookRes, memRes, payRes] = await Promise.all([
        bookingsApi.getMy().catch(() => ({ bookings: [] as ApiSlotBooking[] })),
        membershipsApi.getMy().catch(() => ({ memberships: [] as ApiMembership[] })),
        paymentsApi.getMy().catch(() => ({ payments: [] as ApiPaymentRecord[] })),
      ]);
      setBookings(bookRes.bookings);
      setMemberships(memRes.memberships);
      setPayments(payRes.payments);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Refresh automatically when an active 10-minute payment hold expires while viewing My Bookings
  useEffect(() => {
    const activeHoldExpiries = bookings
      .filter((b) => b.status === 'PENDING_PAYMENT' && Boolean(b.holdExpiresAt))
      .map((b) => new Date(b.holdExpiresAt!).getTime())
      .filter((ms) => Number.isFinite(ms));

    if (activeHoldExpiries.length === 0) return;

    const earliestExpiryMs = Math.min(...activeHoldExpiries);
    const delayMs = Math.max(1000, earliestExpiryMs - Date.now() + 500);
    const timerId = window.setTimeout(() => {
      void loadData();
    }, Math.min(delayMs, 60_000));

    return () => window.clearTimeout(timerId);
  }, [bookings, loadData]);

  const handleCloseReceipt = useCallback(() => {
    setSelectedReceipt(null);
  }, []);

  const findLinkedPayment = useCallback(
    (bookingId: string): ApiPaymentRecord | undefined => {
      const matches = payments.filter(
        (p) => p.reference_type === 'SLOT_BOOKING' && p.reference_id === bookingId,
      );
      return (
        matches.find((p) => p.status === 'SETTLED' || p.status === 'REFUNDED') ??
        matches.find((p) => Boolean(p.gatewayRefundId) || Boolean(p.gatewayPaymentId)) ??
        matches[0]
      );
    },
    [payments],
  );

  const toReceiptData = useCallback(
    (booking: ApiSlotBooking): BookingReceiptData => {
      const payment = findLinkedPayment(booking.id);
      const userCategory: 'PUBLIC' | 'GOVT_PERSONNEL' =
        booking.user_category ??
        (user?.role === 'GOVT_PERSONNEL' ? 'GOVT_PERSONNEL' : 'PUBLIC');
      const totalNum = Number(payment?.total_amount ?? booking.total_amount ?? 0);
      const taxable = Number(
        payment?.base_amount ?? booking.fee_breakdown?.base_amount ?? totalNum,
      );
      const gst = Number(
        payment?.gst_amount ?? booking.fee_breakdown?.gst_amount ?? Math.max(0, totalNum - taxable),
      );
      const inferredGstRate =
        booking.fee_breakdown?.gst_percent !== undefined
          ? Number(booking.fee_breakdown.gst_percent)
          : taxable > 0
            ? Math.round((gst / taxable) * 10000) / 100
            : 0;

      const isTrackCheckIn = booking.activity_mode === 'TRACK_CHECKIN';
      const sessionWindowLabel = isTrackCheckIn
        ? getTrackVisitSessionLabel(booking.start_time_formatted)
        : null;

      return {
        bookingId: booking.id,
        bookingReference: booking.booking_code,
        receiptNo: booking.receipt?.receipt_no ?? payment?.receipt_no ?? null,
        status: booking.status,
        venueName: isTrackCheckIn
          ? SYNTHETIC_TRACK_DISPLAY_NAME
          : (booking.facility?.name ?? 'Kannur City Police Sports Facility'),
        facilityCode: isTrackCheckIn ? 'SYNTHETIC_TRACK' : booking.facility?.code,
        courtPartition: booking.court_partition,
        courtModeLabel: isTrackCheckIn
          ? `Track Pass Visit · ${sessionWindowLabel}`
          : formatCourtMode(booking.court_partition, booking.facility?.code, booking.activity_mode),
        activityMode: booking.activity_mode,
        dateLabel: formatDateLabel(booking.booking_date_formatted),
        timeSlotLabel: `${formatTime12h(booking.start_time_formatted)} – ${formatTime12h(
          booking.end_time_formatted,
        )}`,
        bookingDateIso: booking.booking_date_formatted,
        startTime: booking.start_time_formatted,
        endTime: booking.end_time_formatted,
        durationHours: booking.duration_hours,
        pricingTierLabel: isTrackCheckIn ? 'Track Pass Visit' : (booking.pricing_tier_label ?? null),
        gstMode: booking.receipt?.gst_mode ?? payment?.gst_mode ?? booking.gst_mode ?? 'EXCLUSIVE',
        memberName: user?.full_name ?? 'Member',
        memberUsername: user?.username,
        userCategory,
        paymentMode: booking.receipt?.payment_mode ?? payment?.payment_mode ?? null,
        paidAt: booking.receipt?.paid_at ?? payment?.created_at ?? booking.created_at,
        gatewayProvider:
          booking.receipt?.gatewayProvider ?? payment?.gatewayProvider ?? null,
        gatewayPaymentId:
          booking.receipt?.gatewayPaymentId ?? payment?.gatewayPaymentId ?? null,
        gatewayOrderId:
          booking.receipt?.gatewayOrderId ?? payment?.gatewayOrderId ?? null,
        gatewayRefundId:
          booking.receipt?.gatewayRefundId ?? payment?.gatewayRefundId ?? null,
        refundStatus: booking.receipt?.refundStatus ?? payment?.refundStatus ?? 'NONE',
        refundedAmount:
          booking.receipt?.refundedAmount ?? payment?.refundedAmount ?? null,
        refundedAt: booking.receipt?.refundedAt ?? payment?.refundedAt ?? null,
        pricingBreakdown: (() => {
          const raw = booking.pricing_breakdown ??
            payment?.pricing_breakdown ?? {
              base_fee: taxable.toFixed(2),
              concession_discount: '0.00',
              concession_percent: 0,
              taxable_subtotal: taxable.toFixed(2),
              gst_rate: inferredGstRate,
              gst_amount: gst.toFixed(2),
              final_total_paid: totalNum.toFixed(2),
            };
          return {
            ...raw,
            final_total_paid: resolveEffectiveTotalPaid(raw, totalNum),
          };
        })(),
      };
    },
    [findLinkedPayment, user],
  );

  const handleSettlePending = async (booking: ApiSlotBooking) => {
    setBusyBookingId(booking.id);
    try {
      const rawSettled = await paymentsApi.settle({
        reference_type: 'SLOT_BOOKING',
        reference_id: booking.id,
      });
      const settled = await completeGatewayOrMockSettlement(rawSettled, {
        description: `${booking.facility?.name ?? 'Sports Facility'} (${booking.booking_code})`,
        onVerifyingChange: setVerifyingPayment,
        verifyPayment: paymentsApi.verifyRazorpay,
      });
      showToast(`Booking & Receipt ${settled.payment.receipt_no} confirmed.`);
      await loadData();
      triggerNotificationsRefresh();
      const updatedBooking: ApiSlotBooking = {
        ...booking,
        status: 'CONFIRMED',
        receipt: {
          receipt_no: settled.payment.receipt_no,
          payment_mode: settled.payment.payment_mode,
          gst_mode: settled.receipt?.gst_mode ?? settled.payment.gst_mode,
          status: settled.payment.status,
          gatewayProvider:
            settled.receipt?.gatewayProvider ?? settled.payment.gatewayProvider ?? null,
          gatewayPaymentId:
            settled.receipt?.gatewayPaymentId ?? settled.payment.gatewayPaymentId ?? null,
          gatewayOrderId:
            settled.receipt?.gatewayOrderId ?? settled.payment.gatewayOrderId ?? null,
          gatewayRefundId:
            settled.receipt?.gatewayRefundId ?? settled.payment.gatewayRefundId ?? null,
          refundStatus: settled.receipt?.refundStatus ?? settled.payment.refundStatus ?? 'NONE',
          refundedAmount:
            settled.receipt?.refundedAmount ?? settled.payment.refundedAmount ?? null,
          refundedAt: settled.receipt?.refundedAt ?? settled.payment.refundedAt ?? null,
          paid_at: settled.payment.created_at,
        },
        pricing_breakdown:
          settled.receipt?.pricing_breakdown ??
          settled.payment.pricing_breakdown ??
          booking.pricing_breakdown,
      };
      setSelectedReceipt(toReceiptData(updatedBooking));
    } catch (error) {
      showToast(
        error instanceof ApiError
          ? error.message
          : error instanceof Error && error.message
            ? error.message
            : 'Unable to settle payment.',
      );
      await loadData();
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleCancelBooking = async (booking: ApiSlotBooking) => {
    setBusyBookingId(booking.id);
    try {
      const res = await bookingsApi.cancel(booking.id, 'Cancelled by member via Member Portal');
      if (bookingRefundsEnabled && res.refund?.refund_id) {
        const isRefundProcessed =
          normalizeRefundStatus(res.refund.refund_status) === 'REFUND_PROCESSED';
        showToast(
          `Booking ${booking.booking_code} cancelled. Refund ₹${res.refund.refund_amount} (${res.refund.refund_id}) ${isRefundProcessed ? 'processed' : 'initiated'}.`,
        );
      } else {
        showToast(`Booking ${booking.booking_code} cancelled.`);
      }
      await loadData();
      triggerNotificationsRefresh();
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : 'Unable to cancel booking.');
    } finally {
      setBusyBookingId(null);
    }
  };

  const todayIso = new Date().toISOString().slice(0, 10);

  const filteredBookings = useMemo(() => {
    return bookings.filter((b) => {
      if (activeTab === 'UPCOMING') {
        return (
          (b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT') &&
          b.booking_date_formatted >= todayIso
        );
      }
      if (activeTab === 'CONFIRMED') return b.status === 'CONFIRMED';
      if (activeTab === 'PENDING_PAYMENT') return b.status === 'PENDING_PAYMENT';
      if (activeTab === 'CANCELLED') return b.status === 'CANCELLED' || b.status === 'REFUNDED';
      return true;
    });
  }, [bookings, activeTab, todayIso]);

  const totalPages = Math.max(1, Math.ceil(filteredBookings.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedBookings = useMemo(
    () => filteredBookings.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredBookings, safePage],
  );

  const activeTrackPass = useMemo(
    () => memberships.find((m) => m.status === 'ACTIVE') ?? null,
    [memberships],
  );

  if (authLoading) {
    return (
      <PageLoader
        kind="wave"
        caption={t('Loading your bookings...')}
      />
    );
  }

  if (!authLoading && !user) {
    return (
      <div className="w-full max-w-[1200px] mx-auto px-4 md:px-6 py-14 flex items-center justify-center">
        <div className="max-w-md w-full rounded-[28px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-8 text-center shadow-[0_18px_44px_-18px_rgba(15,23,42,0.12)] flex flex-col items-center gap-4">
          <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <ReceiptText className="w-6 h-6" />
          </span>
          <div>
            <h1 className="font-display text-[22px] font-bold text-[#0F172A]">
              {t('Sign in to view your bookings')}
            </h1>
            <p className="text-[13.5px] text-[#64748B] mt-1.5 leading-relaxed">
              {t('Access your live slot reservations, track membership receipts, and printable GST fee summaries.')}
            </p>
          </div>
          <div className="flex items-center gap-2.5 mt-1">
            <Link to="/login" className="btn-primary !h-11 px-6 text-[14px] inline-flex items-center">
              {t('Sign in')}
            </Link>
            <Link to="/register" className="btn-glass !h-11 px-5 text-[14px] inline-flex items-center">
              {t('Create account')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bookings-page-container flex flex-col w-full text-[#0F172A] antialiased">
      {/* Main listing view — hidden when printing if a receipt drawer is open */}
      <div
        className={`w-full max-w-[1200px] mx-auto px-4 md:px-6 pt-4 md:pt-7 pb-16 flex flex-col gap-6 ${
          selectedReceipt ? 'print:hidden' : ''
        }`}
      >
        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[#165DF5] text-[12.5px] font-semibold">
              <ReceiptText className="w-4 h-4" />
              <span>{t('Reservations & Official Receipts')}</span>
            </div>
            <h1 className="font-display text-[30px] sm:text-[36px] md:text-[40px] font-extrabold text-[#0F172A] tracking-[-0.03em] leading-[1.08] mt-1">
              {t('My Bookings')}
            </h1>
          </div>

          <Link
            to="/bookings"
            className="btn-primary !h-11 px-5 text-[13.5px] inline-flex items-center gap-2 self-start md:self-auto"
          >
            <CalendarPlus className="w-4 h-4" />
            <span>{t('Book a New Slot')}</span>
          </Link>
        </header>

        {/* Member Activity Insights Panel (6-Month SVG Bar Chart, Venue Mix, 3 Micro-KPI Pills) */}
        <MemberActivityInsights
          bookings={bookings}
          memberships={memberships}
          userRole={user?.role}
          loading={loading}
        />

        {/* Active Synthetic Athletic Track Membership Progress Bar (if any) */}
        {activeTrackPass && (
          <TrackMembershipProgressCard membership={activeTrackPass} showReceiptLink />
        )}

        {/* Filter Tabs (single swipeable row on mobile, wrapping on sm+) */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:pb-0 sm:flex-wrap">
          {(
            [
              { id: 'ALL', label: t('All Bookings') },
              { id: 'UPCOMING', label: t('Upcoming') },
              { id: 'CONFIRMED', label: t('Confirmed') },
              { id: 'PENDING_PAYMENT', label: t('Pending Payment') },
              { id: 'CANCELLED', label: t('Cancelled') },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setCurrentPage(1);
                }}
                className={`h-9 px-4 rounded-full text-[13px] font-semibold transition-all whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-[#165DF5] text-white shadow-[0_6px_16px_rgba(22,93,245,0.28)]'
                    : 'bg-white/80 border border-slate-200/90 text-[#475569] hover:text-[#0F172A] hover:bg-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Bookings List */}
        {loading ? (
          <PageLoader
            compact
            kind="wave"
            caption={t('Loading your bookings...')}
          />
        ) : filteredBookings.length === 0 ? (
          <div className="rounded-[24px] bg-white/85 border border-slate-200/85 p-10 text-center flex flex-col items-center gap-3">
            <span className="w-12 h-12 rounded-2xl bg-slate-100 text-[#64748B] flex items-center justify-center">
              <CalendarDays className="w-6 h-6" />
            </span>
            <div>
              <h2 className="font-display text-[18px] font-bold text-[#0F172A]">
                {t('No bookings in this view')}
              </h2>
              <p className="text-[13.5px] text-[#64748B] mt-1">
                {t('Reserve an hourly court slot to see your booking confirmation and fee receipt here.')}
              </p>
            </div>
            <Link
              to="/bookings"
              className="btn-primary !h-10 px-5 text-[13.5px] inline-flex items-center gap-2 mt-1"
            >
              <CalendarPlus className="w-4 h-4" />
              <span>{t('Browse Available Slots')}</span>
            </Link>
          </div>
        ) : (
          <>
          <div className="grid grid-cols-1 gap-4">
            {paginatedBookings.map((booking) => {
              const linkedPayment = findLinkedPayment(booking.id);
              const effectiveGatewayPaymentId =
                booking.receipt?.gatewayPaymentId ?? linkedPayment?.gatewayPaymentId ?? null;
              const effectiveGatewayRefundId =
                booking.receipt?.gatewayRefundId ?? linkedPayment?.gatewayRefundId ?? null;
              const effectiveRefundStatus =
                booking.receipt?.refundStatus ?? linkedPayment?.refundStatus ?? 'NONE';
              const effectiveRefundedAmount =
                booking.receipt?.refundedAmount ?? linkedPayment?.refundedAmount ?? null;
              const effectiveReceiptStatus =
                booking.receipt?.status ?? linkedPayment?.status ?? null;
              const hasSettledPayment = Boolean(
                effectiveReceiptStatus === 'SETTLED' ||
                  effectiveReceiptStatus === 'REFUNDED' ||
                  (Boolean(effectiveGatewayPaymentId) &&
                    normalizeRefundStatus(effectiveRefundStatus) !== 'NONE'),
              );
              const rawPaidNum = Number(booking.total_paid ?? 0);
              const resolvedTotalPaid =
                Number.isFinite(rawPaidNum) && rawPaidNum > 0
                  ? rawPaidNum
                  : hasSettledPayment
                    ? Number(booking.pricing_breakdown?.final_total_paid ?? booking.total_amount ?? 0)
                    : 0;
              const showTotalPayable =
                booking.status === 'PENDING_PAYMENT' ||
                ((booking.status === 'CANCELLED' || booking.status === 'REFUNDED') &&
                  resolvedTotalPaid === 0);

              const pill = getStatusPill(
                booking.status,
                booking.holdExpiresAt,
                hasSettledPayment,
                bookingRefundsEnabled,
              );
              const holdExpiryTimeLabel =
                booking.status === 'PENDING_PAYMENT'
                  ? formatHoldExpiryTimeIst(booking.holdExpiresAt)
                  : null;
              const isBusy = busyBookingId === booking.id;
              const isTrackCheckIn = booking.activity_mode === 'TRACK_CHECKIN';
              const trackSessionLabel = isTrackCheckIn
                ? getTrackVisitSessionLabel(booking.start_time_formatted)
                : null;
              const concession = Number(booking.pricing_breakdown?.concession_discount ?? 0);
              const courtMode = formatCourtMode(
                booking.court_partition,
                booking.facility?.code,
                booking.activity_mode,
              );
              const displayVenueTitle = isTrackCheckIn
                ? SYNTHETIC_TRACK_DISPLAY_NAME
                : (booking.facility?.name ?? 'Sports Facility');
              const bookAgainTo = isTrackCheckIn
                ? '/bookings?venue=FOOTBALL_GROUND&mode=WALKING_TRACK'
                : `/bookings?venue=${encodeURIComponent(
                    booking.facility?.code ?? 'POLICE_TURF',
                  )}&partition=${encodeURIComponent(
                    booking.court_partition,
                  )}&preferredTime=${encodeURIComponent(booking.start_time_formatted)}`;

              return (
                <div
                  key={booking.id}
                  className="rounded-[22px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 shadow-[0_12px_32px_-16px_rgba(15,23,42,0.1)] flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="flex flex-col gap-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-bold text-[#0F172A] px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-200">
                        {booking.booking_code}
                      </span>
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11px] font-bold uppercase tracking-[0.04em] ${pill.classes}`}
                      >
                        {pill.label}
                      </span>
                      {holdExpiryTimeLabel && (
                        <span
                          title={`Hold expires at ${holdExpiryTimeLabel} IST`}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50/90 border border-amber-200/80 text-amber-800 text-[11px] font-semibold tabular-nums"
                        >
                          <Clock className="w-3 h-3 text-amber-600 shrink-0" />
                          {`Hold expires at ${holdExpiryTimeLabel}`}
                        </span>
                      )}
                      {concession > 0 && !isTrackCheckIn && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold">
                          <ShieldCheck className="w-3 h-3" />
                          {t('Govt / Police Concession')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                      <h3 className="font-display text-[17.5px] font-bold text-[#0F172A] flex items-center gap-2">
                        {isTrackCheckIn ? (
                          <Footprints className="w-4 h-4 text-sky-600 shrink-0" />
                        ) : (
                          <Building2 className="w-4 h-4 text-[#165DF5] shrink-0" />
                        )}
                        <span>{displayVenueTitle}</span>
                      </h3>
                      {isTrackCheckIn ? (
                        <>
                          <span className="text-[12px] font-semibold text-sky-700 bg-sky-50 border border-sky-200/80 px-2.5 py-0.5 rounded-full">
                            {t('Track Pass Visit')}
                          </span>
                          {trackSessionLabel && (
                            <span className="text-[12px] font-semibold text-[#475569] bg-slate-100 border border-slate-200/80 px-2.5 py-0.5 rounded-full">
                              {trackSessionLabel}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="text-[13px] font-semibold text-[#165DF5] bg-[#165DF5]/10 px-2.5 py-0.5 rounded-full">
                            {courtMode}
                          </span>
                          {booking.pricing_tier_label && (
                            <span className="text-[11.5px] font-semibold text-[#0F50DC] bg-[#EFF5FF] border border-[#DCE8FE] px-2 py-0.5 rounded-full">
                              {booking.pricing_tier_label}
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#475569]">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <CalendarDays className="w-3.5 h-3.5 text-[#64748B]" />
                        {formatDateLabel(booking.booking_date_formatted)}
                      </span>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                        {formatTime12h(booking.start_time_formatted)} –{' '}
                        {formatTime12h(booking.end_time_formatted)}
                      </span>
                      {booking.receipt?.receipt_no &&
                        booking.receipt.receipt_no !== booking.booking_code && (
                          <span className="font-mono text-[12px] text-[#64748B]">
                            Receipt: {booking.receipt.receipt_no}
                          </span>
                        )}
                    </div>

                    <GatewayReferenceStrip
                      gatewayPaymentId={effectiveGatewayPaymentId}
                      gatewayRefundId={effectiveGatewayRefundId}
                      refundStatus={effectiveRefundStatus}
                      refundedAmount={effectiveRefundedAmount}
                      compact
                    />
                  </div>

                  {/* Right Side: Fee & Actions */}
                  <div className="w-full lg:w-auto flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end justify-between gap-3 pt-3 lg:pt-0 border-t lg:border-t-0 border-slate-200/75 shrink-0">
                    <div className="lg:text-right">
                      {isTrackCheckIn ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200/80 text-emerald-700 text-[12.5px] font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>{t('Included in Pass')}</span>
                        </span>
                      ) : (
                        <>
                          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B]">
                            {showTotalPayable
                              ? t('Total Payable')
                              : t('Total Paid')}
                          </span>
                          <p className="font-display text-[21px] font-extrabold text-[#165DF5] tabular-nums leading-tight">
                            {formatInr(
                              booking.pricing_breakdown?.final_total_paid ?? booking.total_amount,
                            )}
                          </p>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {booking.status === 'PENDING_PAYMENT' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSettlePending(booking)}
                          className="btn-primary !h-9 px-3.5 text-[12.5px] inline-flex items-center gap-1.5"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CreditCard className="w-3.5 h-3.5" />
                          )}
                          <span>{t('Pay Now')}</span>
                        </button>
                      )}

                      {booking.status === 'CONFIRMED' && (isTrackCheckIn || booking.facility?.code) && (
                        <Link
                          to={bookAgainTo}
                          className="h-9 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-200/90 hover:border-[#165DF5]/45 text-[#334155] hover:text-[#165DF5] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>{t('Book Again')}</span>
                        </Link>
                      )}

                      <button
                        type="button"
                        onClick={() => setSelectedReceipt(toReceiptData(booking))}
                        className="h-9 px-3.5 rounded-xl bg-[#165DF5]/10 hover:bg-[#165DF5]/15 text-[#0F50DC] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition"
                      >
                        <ReceiptText className="w-3.5 h-3.5" />
                        <span>{t('View Receipt')}</span>
                      </button>

                      <Link
                        to={`/bookings/ticket?code=${encodeURIComponent(booking.booking_code)}`}
                        aria-label="Open full receipt page"
                        className="h-9 w-9 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#475569] inline-flex items-center justify-center transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>

                      {(bookingRefundsEnabled
                        ? booking.can_cancel
                        : booking.status === 'PENDING_PAYMENT') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleCancelBooking(booking)}
                          className="h-9 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200/80 text-rose-700 text-[12.5px] font-semibold inline-flex items-center gap-1 transition disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t('Cancel')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <PaginationControls
            currentPage={safePage}
            totalPages={totalPages}
            totalItems={filteredBookings.length}
            pageSize={PAGE_SIZE}
            itemLabel={t('bookings')}
            onPageChange={setCurrentPage}
            className="mt-1"
          />
          </>
        )}
      </div>

      {/* Top-Level Portal Slide-Over Receipt Drawer (renders above PublicLayout navbar) */}
      <BookingReceiptDrawer
        receipt={selectedReceipt}
        onClose={handleCloseReceipt}
        onActionToast={showToast}
      />

      {/* Portal Toast (renders above both page content and open receipt drawer) */}
      {toastMessage &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="print:hidden fixed bottom-5 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 z-[110] bookings-toast-enter">
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-[14px] bg-[#0F172A] text-white border border-white/10 shadow-[0_18px_40px_-10px_rgba(15,23,42,0.45)] sm:max-w-md">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="text-[13px] font-medium leading-snug">{toastMessage}</span>
            </div>
          </div>,
          document.body,
        )}
      <RazorpayVerifyingOverlay open={verifyingPayment} />
    </div>
  );
}
