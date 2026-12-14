import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Footprints,
  Info,
  Loader2,
  Phone,
  Printer,
  QrCode,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import {
  authApi,
  type ApiFacility,
  type ApiMembership,
  type ApiPaymentRecord,
  type ApiRecoveryConfig,
  type AuthUser,
} from '@/api/client';
import { GatewayReferenceStrip } from '@/components/payments/RefundStatusBadge';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import { useLanguage } from '@/context/LanguageContext';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';
import { formatIstDate } from '@/utils/istDate';
import { computeTrackMembershipProgress } from '@/utils/memberActivity';
import { isVerifiedGovtUser } from '@/utils/userAccess';

interface ActiveMemberHubProps {
  user: AuthUser | null;
  membership: ApiMembership;
  trackFacility: ApiFacility | null;
  tariffLoading: boolean;
  isTrackUnavailable: boolean;
  membershipPayments: ApiPaymentRecord[];
  paymentsLoading: boolean;
  paymentsError?: string | null;
  onRetryPayments?: () => void;
  renewModalOpen: boolean;
  renewSubmitting: boolean;
  renewError: string | null;
  onOpenRenewModal: () => void;
  onCloseRenewModal: () => void;
  onRenewOnline: (durationMonths: 1 | 6) => Promise<boolean>;
}

const DEFAULT_HELPLINE_PHONE = '0497-2763333';
const DEFAULT_HELPLINE_HOURS = 'Mon–Sat, 09:30 AM – 05:00 PM IST';

interface PlanTariffPreview {
  months: 1 | 6;
  bookingType: 'MONTHLY_PASS' | 'SIX_MONTH_PASS';
  title: string;
  badge: string;
  standardBase: number;
  concessionDiscount: number;
  concessionPercent: number;
  taxableSubtotal: number;
  gstPercent: number;
  gstMode: 'EXCLUSIVE' | 'INCLUSIVE';
  gstAmount: number;
  totalPayable: number;
  isPoliceWaiver: boolean;
  projectedValidUntilIso: string | null;
}

function addCalendarMonthsIso(
  isoDate: string | null | undefined,
  monthsToAdd: number,
): string | null {
  if (!isoDate) return null;
  const clean = isoDate.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const monthIdx = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  const totalMonths = year * 12 + monthIdx + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function formatDateDisplay(dateStr?: string | null): string {
  return formatIstDate(
    dateStr,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    '—',
  );
}

function formatPaymentIstDate(isoTimestamp?: string | null): string {
  return formatIstDate(
    isoTimestamp,
    {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    },
    '—',
  );
}

function formatInr(value?: string | number | null): string {
  const num = Number(value ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatSessionDisplay(
  membership: Pick<ApiMembership, 'session_slot' | 'session_window' | 'facility_code'> & {
    facility?: { code?: string | null } | null;
  },
  t: (en: string) => string,
): string {
  if (membership.session_slot?.trim()) {
    return membership.session_slot.trim();
  }
  const facilityCode = membership.facility_code ?? membership.facility?.code;
  if (facilityCode === 'BADMINTON_COURT') {
    if (membership.session_window === 'MORNING') {
      return `${t('Morning Session')} (05:00 AM – 11:00 AM)`;
    }
    if (membership.session_window === 'EVENING') {
      return `${t('Evening Session')} (05:30 PM – 10:00 PM)`;
    }
    return t('Allotted Indoor Batch');
  }
  if (membership.session_window === 'MORNING') {
    return `${t('Morning Session')} (05:30 AM – 09:00 AM)`;
  }
  if (membership.session_window === 'EVENING') {
    return `${t('Evening Session')} (06:00 PM – 09:00 PM)`;
  }
  return `${t('Morning & Evening')} (05:30 AM – 09:00 AM & 06:00 PM – 09:00 PM)`;
}

function formatShortHelpline(config: ApiRecoveryConfig | null): { phone: string; hours: string } {
  const rawPhone = config?.desk_phone?.trim();
  const rawHours = config?.desk_hours?.trim();
  const cleanPhone = rawPhone
    ? rawPhone.replace(/\s*\([^)]*\)\s*$/, '').trim()
    : DEFAULT_HELPLINE_PHONE;
  const cleanHours = rawHours
    ? rawHours
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/^Monday\s*[–-]\s*Saturday/i, 'Mon–Sat')
        .trim()
    : DEFAULT_HELPLINE_HOURS;
  return {
    phone: cleanPhone || DEFAULT_HELPLINE_PHONE,
    hours: cleanHours || DEFAULT_HELPLINE_HOURS,
  };
}

function resolveReceiptPlanLabel(
  payment: ApiPaymentRecord,
  t: (en: string) => string,
): string {
  if (payment.plan_label) {
    if (/^6-Month/i.test(payment.plan_label)) {
      return t('6-Month Synthetic Track Pass');
    }
    if (/^1-Month/i.test(payment.plan_label)) {
      return t('1-Month Synthetic Track Pass');
    }
    return payment.plan_label;
  }
  const refDetails = payment.reference_details as
    | { plan_label?: string; duration_months?: number }
    | null
    | undefined;
  if (refDetails?.plan_label) {
    return refDetails.plan_label;
  }
  const months = Number(refDetails?.duration_months ?? 0);
  if (months === 1) return t('1-Month Synthetic Track Pass');
  if (months === 6) return t('6-Month Synthetic Track Pass');
  if (months > 1) return `${months} ${t('Months Track Pass')}`;
  return payment.facility_name ?? t('Synthetic Track Pass');
}

/**
 * Clean, calm 3-card Active Member Hub for `/membership`:
 * - Card 1 (Full Width): Active Pass Hero + Validity Progress + single `Renew / Extend Early` CTA
 * - Card 2 (Left 7 cols): Membership Receipt & Renewal History + subtle Account footer link
 * - Card 3 (Right 5 cols): Official Track Rules & Helpline
 * - Centered Modal: Extend / Renew Track Pass (live 6-Mo & 1-Mo tariffs, Escape/backdrop/X closable)
 * Strictly zero duplicate buttons, zero nested box clutter, real DB records only, zero admin_receipt_no.
 */
export function ActiveMemberHub({
  user,
  membership,
  trackFacility,
  tariffLoading,
  isTrackUnavailable,
  membershipPayments,
  paymentsLoading,
  paymentsError = null,
  onRetryPayments,
  renewModalOpen,
  renewSubmitting,
  renewError,
  onOpenRenewModal,
  onCloseRenewModal,
  onRenewOnline,
}: ActiveMemberHubProps) {
  const { t } = useLanguage();

  const isBadmintonPass = membership.facility?.code === 'BADMINTON_COURT';
  const [selectedMonths, setSelectedMonths] = useState<1 | 6>(isBadmintonPass ? 1 : 6);
  const [recoveryConfig, setRecoveryConfig] = useState<ApiRecoveryConfig | null>(null);

  useEffect(() => {
    setSelectedMonths(isBadmintonPass ? 1 : 6);
  }, [isBadmintonPass]);

  useEffect(() => {
    let active = true;
    authApi
      .getRecoveryConfig()
      .then((cfg) => {
        if (active) setRecoveryConfig(cfg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Accessible modal keyboard (`Escape`) & body scroll lock handling
  useEffect(() => {
    if (!renewModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !renewSubmitting) {
        onCloseRenewModal();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [renewModalOpen, renewSubmitting, onCloseRenewModal]);

  const progress = useMemo(() => computeTrackMembershipProgress(membership), [membership]);
  const isGovt =
    membership.user_category === 'GOVT_PERSONNEL' || isVerifiedGovtUser(user);
  const isPoliceWaiver = Boolean(
    membership.renewal_fee_preview?.is_police_waiver ?? membership.is_police_waiver,
  );
  const currentExpiryIso = membership.valid_until ?? membership.end_date ?? null;
  const facilityTitle =
    membership.facility?.name ??
    trackFacility?.name ??
    'Kannur City Police 8-Lane Synthetic Athletic Track';

  // Live 6-Month & 1-Month tariff plans for the logged-in user's category
  const renewalPlans = useMemo<PlanTariffPreview[]>(() => {
    const gstMode: 'EXCLUSIVE' | 'INCLUSIVE' =
      trackFacility?.gst_mode === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';

    const buildTrackPlan = (
      months: 1 | 6,
      bookingType: 'MONTHLY_PASS' | 'SIX_MONTH_PASS',
    ): PlanTariffPreview => {
      const matched = trackFacility?.tariffs.find((item) => item.booking_type === bookingType);
      const fallbackNet =
        bookingType === 'SIX_MONTH_PASS'
          ? isGovt
            ? 1500
            : 2000
          : isGovt
            ? 250
            : 333.33;
      const fallbackStandard = bookingType === 'SIX_MONTH_PASS' ? 2000 : 333.33;

      const netBase = matched ? round2(Number(matched.base_price)) : fallbackNet;
      const standardBase = matched?.standard_base_price
        ? round2(Number(matched.standard_base_price))
        : Math.max(netBase, fallbackStandard);
      const gstPercent = matched ? Number(matched.gst_percent) : 18;
      const effectiveGstMode = matched?.gst_mode === 'INCLUSIVE' ? 'INCLUSIVE' : gstMode;

      if (isPoliceWaiver) {
        return {
          months,
          bookingType,
          title: months === 6 ? '6-Month Track Pass' : '1-Month Track Pass',
          badge: months === 6 ? 'Official DO Plan' : 'Monthly Option',
          standardBase,
          concessionDiscount: standardBase,
          concessionPercent: standardBase > 0 ? 100 : 0,
          taxableSubtotal: 0,
          gstPercent,
          gstMode: effectiveGstMode,
          gstAmount: 0,
          totalPayable: 0,
          isPoliceWaiver: true,
          projectedValidUntilIso: addCalendarMonthsIso(currentExpiryIso, months),
        };
      }

      const concessionDiscount = round2(Math.max(0, standardBase - netBase));
      const concessionPercent =
        standardBase > 0 && concessionDiscount > 0
          ? Math.round((concessionDiscount / standardBase) * 1000) / 10
          : 0;
      const { taxableSubtotal, gstAmount, totalPayable } = computeClientGst(
        netBase,
        gstPercent,
        effectiveGstMode,
      );

      return {
        months,
        bookingType,
        title: months === 6 ? '6-Month Track Pass' : '1-Month Track Pass',
        badge: months === 6 ? 'Recommended · Best Value' : 'Flexible 1-Month',
        standardBase,
        concessionDiscount,
        concessionPercent,
        taxableSubtotal,
        gstPercent,
        gstMode: effectiveGstMode,
        gstAmount,
        totalPayable,
        isPoliceWaiver: false,
        projectedValidUntilIso: addCalendarMonthsIso(currentExpiryIso, months),
      };
    };

    if (isBadmintonPass && membership.renewal_fee_preview) {
      const preview = membership.renewal_fee_preview;
      const b = preview.pricing_breakdown;
      return [
        {
          months: 1,
          bookingType: 'MONTHLY_PASS',
          title: preview.plan_label || 'Monthly Indoor Badminton Batch',
          badge: 'Monthly Renewal',
          standardBase: Number(b.base_fee),
          concessionDiscount: Number(b.concession_discount),
          concessionPercent: b.concession_percent,
          taxableSubtotal: Number(b.taxable_subtotal),
          gstPercent: b.gst_rate,
          gstMode: preview.gst_mode === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE',
          gstAmount: Number(b.gst_amount),
          totalPayable: Number(b.final_total_paid),
          isPoliceWaiver: preview.is_police_waiver,
          projectedValidUntilIso:
            preview.projected_valid_until ?? addCalendarMonthsIso(currentExpiryIso, 1),
        },
      ];
    }

    return [buildTrackPlan(6, 'SIX_MONTH_PASS'), buildTrackPlan(1, 'MONTHLY_PASS')];
  }, [trackFacility, isGovt, isPoliceWaiver, currentExpiryIso, isBadmintonPass, membership]);

  const activePlan =
    renewalPlans.find((p) => p.months === selectedMonths) ?? renewalPlans[0];

  const helpline = useMemo(() => formatShortHelpline(recoveryConfig), [recoveryConfig]);

  const daysLeftText =
    progress.daysRemaining <= 0
      ? t('Expires Today')
      : progress.daysRemaining === 1
        ? t('1 Day Left')
        : t(`${progress.daysRemaining} Days Left`);

  const handleModalSubmit = async () => {
    const ok = await onRenewOnline(activePlan.months);
    if (ok) {
      onCloseRenewModal();
    }
  };

  return (
    <div className="flex flex-col gap-6 membership-step-enter">
      {/* CARD 1 (Full Width): Simplified Active Pass Hero */}
      <section
        aria-label={t('Active Membership Pass Summary')}
        className="rounded-[26px] bg-white/95 backdrop-blur-2xl border border-emerald-200/90 shadow-[0_18px_46px_-22px_rgba(16,185,129,0.2)] overflow-hidden"
      >
        <div className="h-1.5 w-full bg-gradient-to-r from-emerald-500 via-[#165DF5] to-emerald-400" />

        <div className="p-6 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* Left: Status Pills, Monospace Pass Code, Facility Title, Single Expiry + Session Line */}
          <div className="lg:col-span-7 flex items-start gap-4 min-w-0">
            <span className="w-12 h-12 rounded-2xl bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-[0_10px_24px_-8px_rgba(16,185,129,0.45)]">
              <CheckCircle2 className="w-6 h-6" strokeWidth={2.2} />
            </span>

            <div className="min-w-0 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold uppercase tracking-[0.06em]">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {t('ACTIVE MEMBERSHIP')}
                </span>

                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                    isGovt
                      ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                      : 'bg-slate-100 border-slate-200 text-[#334155]'
                  }`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  {isGovt
                    ? t('Govt / Police')
                    : t('General Public')}
                </span>

                {membership.renewal_status === 'EXPIRING_SOON' && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                    <Clock className="w-3 h-3" />
                    {t('Expiring Soon')} · {daysLeftText}
                  </span>
                )}
              </div>

              <h1 className="font-mono text-[19px] sm:text-[28px] font-extrabold text-[#0F172A] tracking-[-0.02em] leading-tight break-all">
                {membership.pass_code}
              </h1>

              <p className="font-display text-[15.5px] sm:text-[16.5px] font-bold text-[#1E293B] leading-snug">
                {facilityTitle}
              </p>

              <p className="text-[13.5px] text-[#475569] flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#334155]">
                  <CalendarDays className="w-3.5 h-3.5 text-[#165DF5]" />
                  {t('Valid through')}{' '}
                  <strong className="text-[#0F172A] tabular-nums">
                    {formatDateDisplay(currentExpiryIso)}
                  </strong>
                </span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="inline-flex items-center gap-1.5 text-[#475569]">
                  <Clock className="w-3.5 h-3.5 text-emerald-600" />
                  {formatSessionDisplay(membership, t)}
                </span>
              </p>
            </div>
          </div>

          {/* Right: Validity Progress Bar + Single Primary CTA (`Renew / Extend Early`) */}
          <div className="lg:col-span-5 flex flex-col gap-4 lg:pl-6 lg:border-l lg:border-slate-200/75">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span
                  className={`font-bold tabular-nums ${
                    progress.isExpiringSoon ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {daysLeftText}
                </span>
                <span className="text-[12px] font-semibold text-[#64748B] tabular-nums">
                  {progress.percentRemaining}% {t('remaining')}
                </span>
              </div>

              <div
                role="progressbar"
                aria-label={t('Membership validity progress')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percentRemaining}
                className="h-2.5 w-full rounded-full bg-slate-200/85 overflow-hidden"
              >
                <div
                  style={{
                    width: `${Math.max(progress.daysRemaining > 0 ? 4 : 0, progress.percentRemaining)}%`,
                  }}
                  className={`h-full rounded-full transition-all duration-500 ${
                    progress.isExpiringSoon
                      ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                      : 'bg-gradient-to-r from-[#165DF5] via-[#3B82F6] to-emerald-500'
                  }`}
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[#64748B] tabular-nums">
                <span>{progress.startDateLabel}</span>
                <span className="text-slate-400" aria-hidden="true">
                  →
                </span>
                <span className="font-semibold text-[#334155]">{progress.expiryDateLabel}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenRenewModal}
              className="btn-primary !h-11 w-full px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <RefreshCw className="w-4 h-4 shrink-0" />
              <span>{t('Renew / Extend Early')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* 2-COLUMN ROW BELOW: Strictly 2 Aligned-Height Cards (`lg:grid-cols-12`) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* CARD 2 (Left 7 cols): Membership Receipt & Renewal History */}
        <section
          aria-labelledby="membership-receipt-history-heading"
          className="lg:col-span-7 h-full rounded-[24px] bg-white/95 backdrop-blur-xl border border-slate-200/85 p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.08)] flex flex-col gap-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
                <ReceiptText className="w-4 h-4" />
              </span>
              <div>
                <h2
                  id="membership-receipt-history-heading"
                  className="font-display text-[17.5px] font-extrabold text-[#0F172A] leading-snug"
                >
                  {t('Membership Receipt & Renewal History')}
                </h2>
                <p className="text-[12px] text-[#64748B]">
                  {t('Official GST receipts issued for your settled membership payments.')}
                </p>
              </div>
            </div>

            {!paymentsLoading && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-200/80 text-[11.5px] font-bold text-[#334155] tabular-nums">
                {membershipPayments.length}{' '}
                {membershipPayments.length === 1
                  ? t('Receipt')
                  : t('Receipts')}
              </span>
            )}
          </div>

          <div className="flex-1 flex flex-col">
            {paymentsLoading ? (
              <div className="flex flex-col gap-3">
                <div className="h-[68px] rounded-[16px] bg-slate-100 animate-pulse" />
                <div className="h-[68px] rounded-[16px] bg-slate-100 animate-pulse" />
              </div>
            ) : paymentsError ? (
              <PortalErrorState
                variant="card"
                tone="error"
                className="flex-1 !p-6 !rounded-[16px]"
                title={t('Unable to load receipt history')}
                description={paymentsError}
                onRetry={onRetryPayments}
                retryLabel={t('Try Again')}
              />
            ) : membershipPayments.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-4 gap-1.5">
                <ReceiptText className="w-5 h-5 text-slate-400" />
                <p className="text-[13.5px] font-semibold text-[#334155]">
                  {t('No settled membership receipts recorded yet.')}
                </p>
                <p className="text-[12px] text-[#64748B]">
                  {t('Official GST receipts appear here immediately after online or desk settlement.')}
                </p>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-slate-200/75 border-t border-b border-slate-200/75">
                {membershipPayments.map((payment) => {
                  const isOfficeCounter = payment.payment_mode === 'OFFICE_RECEIPT';
                  const planName = resolveReceiptPlanLabel(payment, t);
                  const totalPaid =
                    payment.pricing_breakdown?.final_total_paid ?? payment.total_amount;

                  return (
                    <div
                      key={payment.id}
                      className="py-3.5 first:pt-3 last:pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[13.5px] font-extrabold text-[#0F172A] tracking-[0.01em]">
                            {payment.receipt_no}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${
                              isOfficeCounter
                                ? 'bg-amber-50 border-amber-200 text-amber-800'
                                : 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                            }`}
                          >
                            {isOfficeCounter
                              ? t('Office Counter')
                              : t('Online')}
                          </span>
                        </div>
                        <p className="text-[13px] font-semibold text-[#334155] truncate">
                          {planName}
                        </p>
                        <p className="text-[11.5px] text-[#64748B] tabular-nums">
                          {formatPaymentIstDate(payment.created_at)} IST
                        </p>
                        <GatewayReferenceStrip
                          gatewayPaymentId={payment.gatewayPaymentId}
                          gatewayRefundId={payment.gatewayRefundId}
                          refundStatus={payment.refundStatus}
                          refundedAmount={payment.refundedAmount}
                          compact
                        />
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                        <div className="text-left sm:text-right tabular-nums">
                          <span className="block text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#64748B]">
                            {t('Total Paid')}
                          </span>
                          <span className="font-display text-[15.5px] font-extrabold text-[#0F172A]">
                            {formatInr(totalPaid)}
                          </span>
                        </div>

                        <Link
                          to={`/membership/pass?receipt=${encodeURIComponent(payment.receipt_no)}`}
                          state={{ membership, payment }}
                          className="btn-glass !h-9 px-3.5 text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Printer className="w-3.5 h-3.5 text-[#165DF5]" />
                          <span>{t('View / Print')}</span>
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Subtle plain-text footer link to Account Page (zero nested boxes) */}
          <p className="mt-auto pt-3 border-t border-slate-100 text-[12.5px] text-[#64748B] flex flex-wrap items-center justify-between gap-2">
            <span>
              {t('Need to update address or personal details?')}
            </span>
            <Link
              to="/account"
              className="font-semibold text-[#165DF5] hover:text-[#0F50DC] hover:underline whitespace-nowrap"
            >
              {t('Manage on Account →')}
            </Link>
          </p>
        </section>

        {/* CARD 3 (Right 5 cols): Official Track Rules & Helpline */}
        <section
          aria-labelledby="official-track-rules-heading"
          className="lg:col-span-5 h-full rounded-[24px] bg-white/95 backdrop-blur-xl border border-slate-200/85 p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.08)] flex flex-col gap-5"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/12 text-emerald-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <h2
              id="official-track-rules-heading"
              className="font-display text-[17.5px] font-extrabold text-[#0F172A] leading-snug"
            >
              {t('Official Track Rules & Helpline')}
            </h2>
          </div>

          <ul className="flex-1 flex flex-col gap-3.5 text-[13.5px] text-[#334155]">
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0 mt-0.5">
                <Footprints className="w-3.5 h-3.5" />
              </span>
              <span className="leading-relaxed">
                {t('Appropriate non-marking running footwear required (no spikes or street shoes on synthetic surface).')}
              </span>
            </li>

            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-emerald-500/12 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                <UserCheck className="w-3.5 h-3.5" />
              </span>
              <span className="leading-relaxed">
                {t('Pass is strictly personal and non-transferable.')}
              </span>
            </li>

            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-indigo-500/12 text-indigo-700 flex items-center justify-center shrink-0 mt-0.5">
                <QrCode className="w-3.5 h-3.5" />
              </span>
              <span className="leading-relaxed">
                {t('Present your digital QR ID card (or downloaded PDF) at the Sports Complex Gate for verification.')}
              </span>
            </li>

            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-lg bg-amber-500/12 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                <Clock className="w-3.5 h-3.5" />
              </span>
              <span className="leading-relaxed">
                {t('Closed Fridays until 10:00 AM for Police Parade · DO No. 704/2025/KC.')}
              </span>
            </li>
          </ul>

          {/* Sports Complex Desk Helpline Footer */}
          <div className="mt-auto pt-4 border-t border-slate-200/75 flex items-start gap-2.5 text-[12.5px] text-[#475569]">
            <span className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0 mt-0.5">
              <Phone className="w-3.5 h-3.5" />
            </span>
            <div className="leading-snug">
              <span className="block text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                {t('Sports Complex Desk Helpline')}
              </span>
              <p className="font-semibold text-[#0F172A] tabular-nums mt-0.5">
                <a
                  href={`tel:${helpline.phone.replace(/[^+\d]/g, '') || '04972763333'}`}
                  className="underline hover:text-[#165DF5] transition-colors"
                >
                  {helpline.phone}
                </a>{' '}
                · <span className="font-medium text-[#475569]">{helpline.hours}</span>
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* ACCESSIBLE CENTERED PORTAL MODAL: Extend / Renew Track Pass */}
      {renewModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="active-hub-renewal-modal-title"
            onClick={(event) => {
              if (event.target === event.currentTarget && !renewSubmitting) {
                onCloseRenewModal();
              }
            }}
            className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          >
            <div className="relative w-full max-w-xl max-h-[92dvh] rounded-2xl bg-white shadow-2xl overflow-hidden flex flex-col text-[#0F172A]">
              {/* 1. Header */}
              <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3.5 sm:pb-4 border-b border-slate-100 flex items-start justify-between gap-3 shrink-0">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
                    <RefreshCw className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <h2
                      id="active-hub-renewal-modal-title"
                      className="font-display text-[18px] sm:text-[19px] font-extrabold text-[#0F172A] leading-tight"
                    >
                      {t('Extend / Renew Track Pass')}
                    </h2>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[12px]">
                      <span className="font-mono font-bold text-[#334155] break-all">
                        {membership.pass_code}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          isPoliceWaiver
                            ? 'text-emerald-700'
                            : isGovt
                              ? 'text-[#0F50DC]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {isPoliceWaiver
                          ? t('Police Fee Waiver')
                          : isGovt
                            ? t('Govt / Police Rate')
                            : t('General Public Rate')}
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={renewSubmitting}
                  onClick={onCloseRenewModal}
                  aria-label={t('Close renewal modal')}
                  className="w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full bg-slate-100 hover:bg-slate-200/80 text-slate-500 hover:text-slate-800 flex items-center justify-center transition disabled:opacity-50 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* 2. Body (no full-width horizontal divider lines) */}
              <div className="p-4 sm:p-6 space-y-5 overflow-y-auto overscroll-contain">
                {/* Live 6-Month & 1-Month Plan Cards */}
                {tariffLoading ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="h-[140px] rounded-xl bg-slate-100 animate-pulse" />
                    <div className="h-[140px] rounded-xl bg-slate-100 animate-pulse" />
                  </div>
                ) : (
                  <div
                    className={`grid grid-cols-1 ${
                      renewalPlans.length > 1 ? 'sm:grid-cols-2' : ''
                    } gap-3.5`}
                  >
                    {renewalPlans.map((plan) => {
                      const isSelected = activePlan.months === plan.months;
                      return (
                        <button
                          key={plan.bookingType}
                          type="button"
                          disabled={renewSubmitting || isTrackUnavailable}
                          onClick={() => setSelectedMonths(plan.months)}
                          className={`relative rounded-xl border p-4 text-left transition-all flex flex-col justify-between gap-3.5 ${
                            isSelected
                              ? 'bg-[#165DF5]/[0.05] border-[#165DF5] ring-2 ring-[#165DF5]/15 shadow-sm'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          } ${isTrackUnavailable ? 'opacity-60 cursor-not-allowed' : ''}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                                  plan.months === 6
                                    ? 'bg-[#165DF5]/10 text-[#0F50DC]'
                                    : 'bg-slate-100 text-[#475569]'
                                }`}
                              >
                                {plan.months === 6 && <Sparkles className="w-3 h-3" />}
                                {plan.badge}
                              </span>
                              <p className="font-display text-[15.5px] font-extrabold text-[#0F172A] mt-1.5">
                                {plan.title}
                              </p>
                            </div>

                            <span
                              className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border transition ${
                                isSelected
                                  ? 'bg-[#165DF5] border-[#165DF5] text-white'
                                  : 'border-slate-300 bg-white'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                            </span>
                          </div>

                          <div className="flex flex-col gap-1 text-[12px] tabular-nums">
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="text-[#64748B]">
                                {t('Base Fee')}
                              </span>
                              <span className="font-semibold text-[#334155] shrink-0 whitespace-nowrap">
                                {plan.isPoliceWaiver ? '₹0.00' : formatInr(plan.taxableSubtotal)}
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="text-[#64748B]">
                                {formatGstBadgeLabel(plan.gstPercent, plan.gstMode)}
                              </span>
                              <span className="font-semibold text-[#334155] shrink-0 whitespace-nowrap">
                                {plan.isPoliceWaiver ? '₹0.00' : formatInr(plan.gstAmount)}
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-3 pt-2 mt-1 border-t border-dashed border-slate-200">
                              <span className="font-bold text-[#0F172A]">
                                {t('Total Payable')}
                              </span>
                              <span className="font-display text-[17.5px] font-extrabold text-[#165DF5] shrink-0 whitespace-nowrap">
                                {plan.isPoliceWaiver
                                  ? t('Free (₹0)')
                                  : formatInr(plan.totalPayable)}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Single Self-Contained Soft Summary Panel */}
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 tabular-nums">
                    <div>
                      <span className="block text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                        {t('Current Expiry')}
                      </span>
                      <span className="font-display text-[14.5px] font-bold text-[#0F172A]">
                        {formatDateDisplay(currentExpiryIso)}
                      </span>
                    </div>

                    <ArrowRight className="w-4 h-4 text-[#165DF5] shrink-0 self-center rotate-90 sm:rotate-0" />

                    <div className="text-left sm:text-right">
                      <span className="block text-[10.5px] font-bold uppercase tracking-[0.06em] text-emerald-700">
                        {t(`New Valid Until (+${activePlan.months} ${activePlan.months === 1 ? 'Mo' : 'Mos'})`)}
                      </span>
                      <span className="font-display text-[14.5px] font-extrabold text-emerald-800">
                        {formatDateDisplay(activePlan.projectedValidUntilIso)}
                      </span>
                    </div>
                  </div>

                  {activePlan.concessionDiscount > 0 && (
                    <div className="flex items-center justify-between gap-3 text-[12px] text-emerald-700 tabular-nums">
                      <span className="font-medium">
                        {activePlan.isPoliceWaiver
                          ? t('Serving / Retired Police Waiver (100%)')
                          : t(`Govt / Police Concession (${activePlan.concessionPercent}%)`)}
                      </span>
                      <span className="font-bold shrink-0 whitespace-nowrap">−{formatInr(activePlan.concessionDiscount)}</span>
                    </div>
                  )}

                  <p className="text-[12px] text-slate-600 flex items-start gap-2 leading-relaxed">
                    <Info className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>
                      {t('Renewing early extends seamlessly without losing remaining days and preserves your permanent ')}
                      <span className="font-mono font-bold text-slate-800">
                        {membership.pass_code}
                      </span>
                      {t(' pass code while issuing the next consecutive GST receipt.')}
                    </span>
                  </p>
                </div>

                {renewError && (
                  <div
                    role="alert"
                    className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[12.5px] font-medium text-rose-800 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{renewError}</span>
                  </div>
                )}
              </div>

              {/* 3. Footer */}
              <div className="px-4 sm:px-6 py-4 bg-slate-50/70 border-t border-slate-100 flex flex-col gap-3 shrink-0">
                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={renewSubmitting}
                    onClick={onCloseRenewModal}
                    className="w-full sm:w-auto btn-glass min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold"
                  >
                    {t('Cancel')}
                  </button>

                  <button
                    type="button"
                    disabled={renewSubmitting || isTrackUnavailable}
                    onClick={handleModalSubmit}
                    className="w-full sm:w-auto btn-primary min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 text-center sm:whitespace-nowrap disabled:opacity-60"
                  >
                    {renewSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{t('Renewing...')}</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4" />
                        <span>
                          {activePlan.isPoliceWaiver
                            ? t(`Extend Free (+${activePlan.months} ${activePlan.months === 1 ? 'Mo' : 'Mos'})`)
                            : t(`Renew Online · ${formatInr(activePlan.totalPayable)}`)}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex justify-center">
                  <p className="inline-flex items-center justify-center gap-2 text-xs text-slate-500 text-center">
                    <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>
                      {t('Prefer to pay in person? Renew via Department UPI QR or Cash at the Sports Complex office desk.')}
                    </span>
                  </p>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
