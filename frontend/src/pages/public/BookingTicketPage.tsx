import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ReceiptText,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  bookingsApi,
  paymentsApi,
  type ApiPaymentRecord,
  type ApiSlotBooking,
  type AuthUser,
  type BackendCourtPartition,
} from '@/api/client';
import { BookingReceiptCard } from '@/components/bookings/BookingReceiptCard';
import { PageLoader } from '@/components/ui/PageLoader';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import { useAuth } from '@/context/AuthContext';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';
import type { BookingReceiptData } from '@/types/bookings';
import { resolveEffectiveTotalPaid } from '@/utils/gstCalc';
import { formatIstDate } from '@/utils/istDate';
import { LATEST_BOOKING_RECEIPT_KEY, isVerifiedGovtUser } from '@/utils/userAccess';
import '@/styles/bookings.css';

function formatTime12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function formatDateLabel(dateStr: string): string {
  return formatIstDate(
    dateStr,
    {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    dateStr,
  );
}

function formatCourtMode(
  partition: BackendCourtPartition,
  facilityCode?: string,
  activityMode?: string,
): string {
  if (activityMode === 'ATHLETIC_MEET') return 'Athletic Meet (Full Day · 9:00 AM – 6:00 PM)';
  if (activityMode === 'TOURNAMENT_HIRE') return 'Tournament Hire (Up to 4 Hours)';
  if (activityMode === 'TRACK_CHECKIN') return 'Track Pass Visit';
  if (partition === 'HALF_A') return 'Half Court A (5s)';
  if (partition === 'HALF_B') return 'Half Court B (5s)';
  if (facilityCode === 'BADMINTON_COURT') return 'Court 2 (90-Min Monthly Batch)';
  return facilityCode === 'POLICE_TURF' ? 'Full Court (7s)' : 'Full Court';
}

function buildReceiptFromBooking(
  booking: ApiSlotBooking,
  payment: ApiPaymentRecord | undefined,
  memberUser: AuthUser,
): BookingReceiptData {
  const userCategory: 'PUBLIC' | 'GOVT_PERSONNEL' =
    booking.user_category ??
    (isVerifiedGovtUser(memberUser) ? 'GOVT_PERSONNEL' : 'PUBLIC');
  const paymentStatus = booking.receipt?.status ?? payment?.status ?? null;
  const hasSettledPayment =
    paymentStatus === 'SETTLED' ||
    paymentStatus === 'REFUNDED' ||
    booking.status === 'CONFIRMED' ||
    booking.status === 'REFUNDED';
  const isHoldExpired = Boolean(
    booking.holdExpiresAt &&
      !hasSettledPayment &&
      (booking.status === 'CANCELLED' ||
        (booking.status === 'PENDING_PAYMENT' &&
          Date.parse(booking.holdExpiresAt) <= Date.now())),
  );

  const totalNum = Number(payment?.total_amount ?? booking.total_amount ?? 0);
  const fallbackTaxable = Number(
    payment?.base_amount ?? booking.fee_breakdown?.base_amount ?? totalNum,
  );
  const fallbackGst = Number(
    payment?.gst_amount ?? booking.fee_breakdown?.gst_amount ?? Math.max(0, totalNum - fallbackTaxable),
  );
  const inferredGstRate =
    booking.fee_breakdown?.gst_percent !== undefined
      ? Number(booking.fee_breakdown.gst_percent)
      : fallbackTaxable > 0
        ? Math.round((fallbackGst / fallbackTaxable) * 10000) / 100
        : 0;

  const rawBreakdown =
    booking.pricing_breakdown ??
    payment?.pricing_breakdown ?? {
      base_fee: fallbackTaxable.toFixed(2),
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: fallbackTaxable.toFixed(2),
      gst_rate: inferredGstRate,
      gst_amount: fallbackGst.toFixed(2),
      final_total_paid: totalNum.toFixed(2),
    };

  const pricingBreakdown = {
    ...rawBreakdown,
    final_total_paid: resolveEffectiveTotalPaid(rawBreakdown, totalNum),
  };

  const isTrackCheckIn = booking.activity_mode === 'TRACK_CHECKIN';
  const sessionLabel =
    Number.parseInt((booking.start_time_formatted ?? '06:00').split(':')[0] ?? '6', 10) < 12
      ? 'Morning Session'
      : 'Evening Session';

  return {
    ownerUserId: memberUser.id,
    bookingId: booking.id,
    bookingReference: booking.booking_code,
    receiptNo: booking.receipt?.receipt_no ?? payment?.receipt_no ?? null,
    status: booking.status,
    paymentStatus,
    hasSettledPayment,
    isHoldExpired,
    holdExpiresAt: booking.holdExpiresAt ?? null,
    venueName: isTrackCheckIn
      ? 'Kannur City Police 8-Lane Synthetic Athletic Track'
      : (booking.facility?.name ?? 'Kannur City Police Sports Facility'),
    facilityCode: isTrackCheckIn ? 'SYNTHETIC_TRACK' : booking.facility?.code,
    courtPartition: booking.court_partition,
    courtModeLabel: isTrackCheckIn
      ? `Track Pass Visit · ${sessionLabel}`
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
    memberName: memberUser.full_name,
    memberUsername: memberUser.username,
    userCategory,
    paymentMode: hasSettledPayment
      ? (booking.receipt?.payment_mode ?? payment?.payment_mode ?? null)
      : null,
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
    pricingBreakdown,
  };
}

export default function BookingTicketPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const { bookingRefundsEnabled } = useFeatures();
  const { t } = useLanguage();

  const stateReceipt = (location.state as BookingReceiptData | null) ?? null;
  const codeParam = searchParams.get('code');

  const [receipt, setReceipt] = useState<BookingReceiptData | null>(() => {
    if (stateReceipt && (!codeParam || stateReceipt.bookingReference === codeParam)) {
      return {
        ...stateReceipt,
        pricingBreakdown: {
          ...stateReceipt.pricingBreakdown,
          final_total_paid: resolveEffectiveTotalPaid(stateReceipt.pricingBreakdown),
        },
      };
    }
    return null;
  });
  const [loading, setLoading] = useState<boolean>(!receipt);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const stateOwnerMatches =
      !stateReceipt?.ownerUserId || !user?.id || stateReceipt.ownerUserId === user.id;
    if (
      stateReceipt &&
      stateOwnerMatches &&
      (!codeParam || stateReceipt.bookingReference === codeParam)
    ) {
      setReceipt({
        ...stateReceipt,
        pricingBreakdown: {
          ...stateReceipt.pricingBreakdown,
          final_total_paid: resolveEffectiveTotalPaid(stateReceipt.pricingBreakdown),
        },
      });
      setLoadError(null);
      setLoading(false);
      return;
    }

    if (authLoading) return;

    try {
      const storedRaw = window.sessionStorage.getItem(LATEST_BOOKING_RECEIPT_KEY);
      if (storedRaw) {
        const parsed = JSON.parse(storedRaw) as BookingReceiptData;
        const matchesOwner = Boolean(user?.id) && parsed?.ownerUserId === user?.id;
        if (!matchesOwner) {
          window.sessionStorage.removeItem(LATEST_BOOKING_RECEIPT_KEY);
        } else if (
          parsed?.bookingReference &&
          (!codeParam || parsed.bookingReference === codeParam)
        ) {
          setReceipt({
            ...parsed,
            pricingBreakdown: {
              ...parsed.pricingBreakdown,
              final_total_paid: resolveEffectiveTotalPaid(parsed.pricingBreakdown),
            },
          });
          setLoading(false);
        }
      }
    } catch {
      // Ignore storage failure
    }

    if (!user) {
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(null);

    Promise.all([bookingsApi.getMy(), paymentsApi.getMy()])
      .then(([bookRes, payRes]) => {
        if (!active) return;
        const target = codeParam
          ? bookRes.bookings.find((b) => b.booking_code === codeParam)
          : bookRes.bookings.find((b) => b.status === 'CONFIRMED') ?? bookRes.bookings[0];

        if (!target) {
          setLoading(false);
          return;
        }

        const matchingPayments = payRes.payments.filter(
          (p) => p.reference_type === 'SLOT_BOOKING' && p.reference_id === target.id,
        );
        const matchingPayment =
          matchingPayments.find((p) => p.status === 'SETTLED' || p.status === 'REFUNDED') ??
          matchingPayments.find((p) => Boolean(p.gatewayRefundId) || Boolean(p.gatewayPaymentId)) ??
          matchingPayments[0];

        setReceipt(buildReceiptFromBooking(target, matchingPayment, user));
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load booking receipt details right now.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [stateReceipt, codeParam, user, authLoading, reloadNonce]);

  const handleActionToast = (message: string) => {
    setToastMessage(message);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === message ? null : prev));
    }, 3200);
  };

  return (
    <div className="bookings-page-container flex flex-col w-full text-[#0F172A] antialiased">
      <div className="w-full max-w-[920px] mx-auto px-4 md:px-6 pt-3.5 md:pt-5 pb-12 flex flex-col gap-4 sm:gap-5">
        {/* Top Back Navigation (hidden when printing) */}
        <div className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/my-bookings"
            className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#64748B] hover:text-[#0F172A] transition-colors group"
          >
            <ArrowLeft className="w-4 h-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
            <span>{t('Back to My Bookings')}</span>
          </Link>

          <Link
            to="/bookings"
            className="text-[13px] font-semibold text-[#165DF5] hover:text-[#0F50DC] transition-colors"
          >
            {t('Book Another Slot →')}
          </Link>
        </div>

        {/* Confirmation Header Banner (hidden when printing so receipt sheet prints cleanly) */}
        {receipt && (
          <div className="print:hidden text-center flex flex-col items-center max-w-2xl mx-auto">
            {receipt.isHoldExpired ? (
              <span className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-700 flex items-center justify-center mb-2.5">
                <Clock className="w-6 h-6" strokeWidth={2.2} />
              </span>
            ) : receipt.status === 'CANCELLED' || receipt.status === 'REFUNDED' ? (
              <span className="w-11 h-11 rounded-2xl bg-rose-500/15 text-rose-600 flex items-center justify-center mb-2.5">
                <XCircle className="w-6 h-6" strokeWidth={2.2} />
              </span>
            ) : (
              <span className="w-11 h-11 rounded-2xl bg-emerald-500/15 text-emerald-600 flex items-center justify-center mb-2.5">
                <CheckCircle2 className="w-6 h-6" strokeWidth={2.2} />
              </span>
            )}
            <h1 className="font-display text-[26px] sm:text-[31px] font-extrabold text-[#0F172A] tracking-[-0.03em] leading-tight">
              {receipt.isHoldExpired
                ? t('Booking Hold Expired')
                : receipt.status === 'CONFIRMED'
                  ? t('Booking Confirmed')
                  : receipt.status === 'CANCELLED' || receipt.status === 'REFUNDED'
                    ? t('Booking Cancelled')
                    : t('Booking Summary & Receipt')}
            </h1>
            <p className="text-[14px] text-[#475569] mt-1">
              {receipt.isHoldExpired
                ? t('The 10-minute payment hold elapsed before checkout completed. No charges were collected.')
                : receipt.status === 'CANCELLED' || receipt.status === 'REFUNDED'
                  ? bookingRefundsEnabled
                    ? t('Your cancellation summary and refund reference details are shown below.')
                    : t('Your cancellation summary details are shown below.')
                  : t('Your slot reservation and official GST fee receipt are ready below.')}
            </p>
          </div>
        )}

        {/* Receipt Content or Loading/Empty State */}
        {loading || (authLoading && !receipt) ? (
          <PageLoader
            kind="wave"
            caption={t('Loading booking receipt...')}
          />
        ) : loadError && !receipt ? (
          <PortalErrorState
            variant="card"
            tone="error"
            className="max-w-lg mx-auto w-full"
            title={t('Unable to Load Receipt')}
            description={loadError}
            onRetry={() => setReloadNonce((n) => n + 1)}
            retryLabel={t('Try Again')}
          />
        ) : receipt ? (
          <BookingReceiptCard
            receipt={receipt}
            onActionToast={handleActionToast}
          />
        ) : (
          <div className="rounded-[26px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-8 sm:p-10 text-center max-w-lg mx-auto flex flex-col items-center gap-4 shadow-[0_18px_42px_-18px_rgba(15,23,42,0.1)]">
            <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
              <ReceiptText className="w-6 h-6" />
            </span>
            <div>
              <h2 className="font-display text-[20px] font-bold text-[#0F172A]">
                {t('No Booking Receipt Found')}
              </h2>
              <p className="text-[13.5px] text-[#64748B] mt-1">
                {user
                  ? t('Select a confirmed reservation from My Bookings or book a new facility slot to view its receipt.')
                  : t('Sign in to your account to view your booking confirmations and GST fee receipts.')}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 mt-1">
              {user ? (
                <>
                  <Link
                    to="/my-bookings"
                    className="btn-primary !h-11 px-5 text-[13.5px] inline-flex items-center"
                  >
                    {t('Go to My Bookings')}
                  </Link>
                  <Link
                    to="/bookings"
                    className="btn-glass !h-11 px-5 text-[13.5px] inline-flex items-center"
                  >
                    {t('Book a Slot')}
                  </Link>
                </>
              ) : (
                <Link
                  to="/login"
                  className="btn-primary !h-11 px-6 text-[13.5px] inline-flex items-center"
                >
                  {t('Sign in')}
                </Link>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Toast Feedback */}
      {toastMessage && (
        <div className="print:hidden fixed bottom-5 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 bookings-toast-enter">
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-[14px] bg-[#0F172A] text-white border border-white/10 shadow-[0_18px_40px_-10px_rgba(15,23,42,0.45)] sm:max-w-md">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-[13px] font-medium">{toastMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
}
