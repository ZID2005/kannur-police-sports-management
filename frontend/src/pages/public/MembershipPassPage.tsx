import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  IdCard,
  Info,
  Printer,
  ReceiptText,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  ApiError,
  membershipsApi,
  paymentsApi,
  type ApiMembership,
  type ApiPaymentPricingBreakdown,
  type ApiPaymentRecord,
  type ApiSettlePaymentResponse,
} from '@/api/client';
import { PageLoader } from '@/components/ui/PageLoader';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import { GatewayReferenceStrip } from '@/components/payments/RefundStatusBadge';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { formatIstDate } from '@/utils/istDate';
import { prefetchUserMemberships } from '@/utils/idCardCache';
import { formatFyGstCaption } from '@/utils/gstCalc';
import {
  ACTIVATED_PASS_STORAGE_KEY,
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '@/utils/userAccess';
import '@/styles/bookings.css';

function formatPassDate(dateStr?: string | null): string {
  return formatIstDate(
    dateStr,
    {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    },
    '—',
  );
}

function formatInr(amount?: string | number | null): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n)) return '₹0.00';
  return `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Clean Track Membership Confirmation & Fee Receipt page (`/membership/pass`).
 * Clean printable pass summary and official fee receipt with zero third-party PDF libraries.
 */
export default function MembershipPassPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const requestedReceiptNo = searchParams.get('receipt')?.trim() || null;
  const { user, loading: authLoading } = useAuth();
  const { t } = useLanguage();

  const [liveMembership, setLiveMembership] = useState<ApiMembership | null>(null);
  const [livePayment, setLivePayment] = useState<ApiPaymentRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const stateSettled = (location.state as ApiSettlePaymentResponse | null) ?? null;
    if (
      stateSettled?.membership &&
      (!requestedReceiptNo || stateSettled.payment?.receipt_no === requestedReceiptNo)
    ) {
      setLiveMembership(stateSettled.membership);
      setLivePayment(stateSettled.payment);
      setLoadError(null);
      setLoading(false);
      return;
    }

    if (authLoading) return;

    if (!requestedReceiptNo) {
      try {
        const storedRaw = window.sessionStorage.getItem(ACTIVATED_PASS_STORAGE_KEY);
        if (storedRaw) {
          const parsed = JSON.parse(storedRaw) as ApiSettlePaymentResponse & {
            ownerUserId?: string;
          };
          const matchesOwner = Boolean(user?.id) && parsed?.ownerUserId === user?.id;
          if (!matchesOwner) {
            window.sessionStorage.removeItem(ACTIVATED_PASS_STORAGE_KEY);
          } else if (parsed.membership) {
            setLiveMembership(parsed.membership);
            setLivePayment(parsed.payment);
            setLoading(false);
          }
        }
      } catch {
        // Ignore storage failure
      }
    }

    if (!user) {
      setLoading(false);
      return;
    }

    let active = true;
    setLoadError(null);
    Promise.all([membershipsApi.getMy(), paymentsApi.getMy()])
      .then(([memRes, payRes]) => {
        if (!active) return;
        const activePass =
          memRes.memberships.find((m) => isTrackPassEffectivelyActive(m)) ??
          memRes.memberships.find((m) => m.status === 'ACTIVE') ??
          memRes.memberships[0] ??
          null;
        if (activePass) {
          setLiveMembership(activePass);
          const matchingPayment =
            (requestedReceiptNo
              ? payRes.payments.find(
                  (p) =>
                    p.reference_type === 'MEMBERSHIP' &&
                    p.receipt_no === requestedReceiptNo,
                )
              : null) ??
            payRes.payments.find(
              (p) =>
                p.reference_type === 'MEMBERSHIP' &&
                p.reference_id === activePass.id &&
                p.status === 'SETTLED',
            ) ??
            payRes.payments.find(
              (p) => p.reference_type === 'MEMBERSHIP' && p.reference_id === activePass.id,
            ) ??
            null;
          if (matchingPayment) setLivePayment(matchingPayment);
        }
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load your track membership receipt right now.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [location.state, requestedReceiptNo, user, authLoading, reloadNonce]);

  const breakdown = useMemo<ApiPaymentPricingBreakdown | null>(() => {
    if (!liveMembership) return null;
    if (livePayment?.pricing_breakdown) return livePayment.pricing_breakdown;
    if (liveMembership.pricing_breakdown) return liveMembership.pricing_breakdown;

    const taxable = Number(
      livePayment?.base_amount ?? liveMembership.calculated_tariff?.base_amount ?? 0,
    );
    const gst = Number(
      livePayment?.gst_amount ?? liveMembership.calculated_tariff?.gst_amount ?? 0,
    );
    const total = Number(
      livePayment?.total_amount ?? liveMembership.calculated_tariff?.total_amount ?? 0,
    );

    const inferredGstRate =
      liveMembership.calculated_tariff?.gst_percent !== undefined
        ? Number(liveMembership.calculated_tariff.gst_percent)
        : taxable > 0
          ? Math.round((gst / taxable) * 10000) / 100
          : 0;

    return {
      base_fee: taxable.toFixed(2),
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: taxable.toFixed(2),
      gst_rate: inferredGstRate,
      gst_amount: gst.toFixed(2),
      final_total_paid: total.toFixed(2),
    };
  }, [liveMembership, livePayment]);

  const officialReceiptId = livePayment?.receipt_no ?? liveMembership?.pass_code ?? '';
  const fySerialCaption = formatFyGstCaption(officialReceiptId);

  const handleCopyRef = async () => {
    if (!liveMembership) return;
    const valueToCopy = officialReceiptId || liveMembership.pass_code;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(valueToCopy).catch(() => { });
    }
    setCopiedCode(true);
    setToastMessage(`Copied Official Receipt ID ${valueToCopy}`);
    window.setTimeout(() => {
      setCopiedCode(false);
      setToastMessage(null);
    }, 2400);
  };

  const sessionDisplay = useMemo(() => {
    if (!liveMembership) return '';
    if (liveMembership.session_slot?.trim()) {
      return liveMembership.session_slot.trim();
    }
    const facilityCode = liveMembership.facility_code ?? liveMembership.facility?.code;
    if (facilityCode === 'BADMINTON_COURT') {
      if (liveMembership.session_window === 'MORNING') {
        return 'Morning (05:00 AM – 11:00 AM)';
      }
      if (liveMembership.session_window === 'EVENING') {
        return 'Evening (05:30 PM – 10:00 PM)';
      }
      return 'Allotted Indoor Batch';
    }
    if (liveMembership.session_window === 'MORNING') {
      return 'Morning (05:30 AM – 09:00 AM)';
    }
    if (liveMembership.session_window === 'EVENING') {
      return 'Evening (06:00 PM – 09:00 PM)';
    }
    return 'Morning & Evening (05:30 AM – 09:00 AM & 06:00 PM – 09:00 PM)';
  }, [liveMembership]);

  const isGovt =
    liveMembership?.user_category === 'GOVT_PERSONNEL' || isVerifiedGovtUser(user);
  const concessionAmount = Number(breakdown?.concession_discount ?? 0);

  return (
    <div className="bookings-page-container flex flex-col w-full text-[#0F172A] antialiased">
      <div className="w-full max-w-[880px] mx-auto px-4 md:px-6 pt-5 md:pt-8 pb-16 flex flex-col gap-6">
        {/* Back link (hidden on print) */}
        <div className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#64748B] hover:text-[#0F172A] transition-colors group"
          >
            <ArrowLeft className="w-4 h-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
            <span>{t('Back to home')}</span>
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/id-card"
              onPointerEnter={() => prefetchUserMemberships(user?.id)}
              onFocus={() => prefetchUserMemberships(user?.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#165DF5]/10 hover:bg-[#165DF5]/15 text-[#0F50DC] text-[13px] font-semibold transition-colors"
            >
              <IdCard className="w-3.5 h-3.5" />
              <span>{t('View 3D Member ID Card')}</span>
            </Link>
            <Link
              to="/my-bookings"
              className="text-[13px] font-semibold text-[#165DF5] hover:text-[#0F50DC] transition-colors"
            >
              {t('View My Bookings →')}
            </Link>
          </div>
        </div>

        {loading || (authLoading && !liveMembership) ? (
          <PageLoader
            kind="wave"
            caption={t('Loading membership receipt...')}
          />
        ) : loadError && !liveMembership ? (
          <PortalErrorState
            variant="card"
            tone="error"
            className="max-w-lg mx-auto w-full"
            title={t('Unable to Load Membership Receipt')}
            description={loadError}
            onRetry={() => {
              setLoading(true);
              setReloadNonce((n) => n + 1);
            }}
            retryLabel={t('Try Again')}
          />
        ) : !liveMembership ? (
          <div className="rounded-[26px] bg-white/90 border border-slate-200/85 p-9 text-center max-w-lg mx-auto flex flex-col items-center gap-4">
            <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
              <ReceiptText className="w-6 h-6" />
            </span>
            <div>
              <h1 className="font-display text-[21px] font-bold text-[#0F172A]">
                {t('No Active Track Membership')}
              </h1>
              <p className="text-[13.5px] text-[#64748B] mt-1">
                {t('Enroll in a monthly Synthetic Track plan to receive your instant confirmation and GST fee receipt.')}
              </p>
            </div>
            <Link to="/membership" className="btn-primary !h-11 px-6 text-[14px] inline-flex items-center">
              {t('Get Track Membership')}
            </Link>
          </div>
        ) : (
          <article className="receipt-print-sheet w-full rounded-[26px] bg-white/95 backdrop-blur-2xl border border-slate-200/90 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.14)] overflow-hidden">
            <div className="h-1.5 w-full bg-gradient-to-r from-[#165DF5] via-[#3B82F6] to-emerald-500" />

            {/* Header */}
            <div className="px-6 py-6 sm:px-8 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <span className="w-11 h-11 rounded-2xl bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" strokeWidth={2.2} />
                </span>
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#165DF5]">
                    {t('Kannur City Police • Sports Complex')}
                  </p>
                  <h1 className="font-display text-[22px] sm:text-[25px] font-extrabold text-[#0F172A] tracking-[-0.025em] leading-tight mt-0.5">
                    {t('Track Membership Confirmation & Receipt')}
                  </h1>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11.5px] font-bold uppercase">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {liveMembership.status}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${isGovt
                      ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                      : 'bg-slate-100 border-slate-200 text-[#334155]'
                    }`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  {isGovt ? t('Govt / Police') : t('General Public')}
                </span>
              </div>
            </div>

            {/* Single Unified Official Receipt Header Strip (zero admin_receipt_no) */}
            <div className="px-6 py-4 sm:px-8 bg-slate-50/90 border-b border-slate-200/80 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
                  {t('Official Receipt ID')}
                </span>
                <span className="text-[11.5px] font-medium text-[#64748B] tabular-nums">
                  {fySerialCaption}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[16px] sm:text-[17.5px] font-extrabold text-[#0F172A] tracking-[0.02em] break-all">
                    {officialReceiptId}
                  </span>
                  {livePayment?.receipt_no && liveMembership.pass_code && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-slate-200/90 font-mono text-[11.5px] font-semibold text-[#475569]">
                      Pass {liveMembership.pass_code}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleCopyRef}
                  className="print:hidden inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#165DF5]/50 text-[11.5px] font-semibold text-[#475569] hover:text-[#165DF5] shadow-sm transition shrink-0"
                >
                  {copiedCode ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-emerald-700">{t('Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>{t('Copy')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Details Grid */}
            <div className="px-4 py-5 sm:px-8 sm:py-6 grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-slate-200/80">
              <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
                  <User className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Member')}
                  </span>
                  <p className="text-[15px] font-bold text-[#0F172A] mt-0.5 break-words">
                    {user?.full_name ?? liveMembership.user?.full_name ?? 'Registered Member'}
                  </p>
                  {user?.username && (
                    <p className="text-[12px] font-mono text-[#64748B] truncate">@{user.username}</p>
                  )}
                </div>
              </div>

              <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
                  <CalendarDays className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Validity Period')}
                  </span>
                  <p className="text-[14.5px] font-bold text-[#0F172A] mt-0.5 tabular-nums">
                    {formatPassDate(liveMembership.valid_from ?? liveMembership.start_date)} –{' '}
                    {formatPassDate(liveMembership.valid_until ?? liveMembership.end_date)}
                  </p>
                  <p className="text-[12px] font-semibold text-[#165DF5]">
                    {livePayment?.plan_label ??
                      `${liveMembership.duration_months} ${liveMembership.duration_months === 1 ? 'Month Plan' : 'Months Plan'
                      }`}
                  </p>
                </div>
              </div>

              <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Facility & Session Window')}
                  </span>
                  <p className="text-[14.5px] font-bold text-[#0F172A] mt-0.5 break-words">
                    {liveMembership.facility?.name ?? 'Synthetic 400m Athletic Track'}
                  </p>
                  <p className="text-[12px] text-[#475569] tabular-nums">
                    {sessionDisplay}
                  </p>
                </div>
              </div>

              <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
                  <CreditCard className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Payment Mode')}
                  </span>
                  <p className="text-[14.5px] font-bold text-[#0F172A] mt-0.5">
                    {livePayment?.payment_mode === 'OFFICE_RECEIPT'
                      ? t('Office Counter Receipt')
                      : t('Online Payment Settled')}
                  </p>
                  <div className="mt-2">
                    <GatewayReferenceStrip
                      gatewayPaymentId={livePayment?.gatewayPaymentId}
                      gatewayRefundId={livePayment?.gatewayRefundId}
                      refundStatus={livePayment?.refundStatus}
                      refundedAmount={livePayment?.refundedAmount}
                      compact
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Structured Pricing Breakdown */}
            {breakdown && (
              <div className="px-4 py-5 sm:px-8 sm:py-6">
                <h2 className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#64748B] mb-3.5">
                  {t('Official Fee Receipt Breakdown')}
                </h2>
                <div className="rounded-[18px] bg-slate-50/80 border border-slate-200/80 p-4 sm:p-5 flex flex-col gap-2.5 text-[14px]">
                  <div className="flex items-center justify-between gap-3 text-[#475569]">
                    <span>{t('Base Fee')}</span>
                    <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(breakdown.base_fee)}
                    </span>
                  </div>

                  {(concessionAmount > 0 || Boolean(liveMembership.is_police_waiver)) && (
                    <div className="flex items-center justify-between gap-3 text-emerald-700">
                      <span className="font-medium">
                        {liveMembership.is_police_waiver
                          ? t('Serving / Retired Police Fee Waiver')
                          : t('Govt / Police Concession')}
                        {breakdown.concession_percent > 0 ? ` (${breakdown.concession_percent}%)` : ''}
                      </span>
                      <span className="font-semibold tabular-nums shrink-0 whitespace-nowrap">
                        {concessionAmount > 0
                          ? `−${formatInr(breakdown.concession_discount)}`
                          : t('Waived')}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 text-[#475569]">
                    <span>{t('Taxable Subtotal')}</span>
                    <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(breakdown.taxable_subtotal)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3 text-[#475569]">
                    <span>
                      {(livePayment?.gst_mode ?? liveMembership.gst_mode) === 'INCLUSIVE'
                        ? `Incl. ${breakdown.gst_rate}% GST`
                        : `+ ${breakdown.gst_rate}% GST`}
                    </span>
                    <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(breakdown.gst_amount)}
                    </span>
                  </div>

                  <div className="mt-1.5 pt-3.5 border-t border-dashed border-slate-300 flex items-center justify-between gap-3">
                    <span className="font-bold text-[#0F172A]">
                      {t('Total Paid')}
                    </span>
                    <span className="font-display text-[25px] font-extrabold text-[#165DF5] tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(breakdown.final_total_paid)}
                    </span>
                  </div>
                </div>

                <div className="print:hidden mt-5 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="btn-primary w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] inline-flex items-center justify-center gap-2"
                  >
                    <Printer className="w-4 h-4 shrink-0" />
                    <span>{t('Print Receipt')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyRef}
                    className="btn-glass w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-4 text-[13.5px] inline-flex items-center justify-center gap-2"
                  >
                    {copiedCode ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4 text-[#475569]" />
                    )}
                    <span>{copiedCode ? t('Copied') : t('Copy ID')}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="px-6 py-4 sm:px-8 bg-slate-50/90 border-t border-slate-200/80 flex items-start gap-2.5 text-[12.5px] text-[#475569]">
              <Info className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {t('Please wear appropriate running shoes on the synthetic track surface and quote your Membership Reference ID if requested by ground staff.')}
              </p>
            </div>
          </article>
        )}
      </div>

      {toastMessage && (
        <div className="print:hidden fixed bottom-5 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 bookings-toast-enter">
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-[14px] bg-[#0F172A] text-white border border-white/10 shadow-xl sm:max-w-md">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-[13px] font-medium">{toastMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
}
