import { useState } from 'react';
import {
  Building2,
  CalendarDays,
  CalendarPlus,
  Check,
  Clock,
  Copy,
  CreditCard,
  Info,
  Printer,
  ReceiptText,
  ShieldCheck,
  User,
} from 'lucide-react';
import type { BackendSlotBookingStatus } from '@/api/client';
import {
  GatewayReferenceStrip,
  normalizeRefundStatus,
} from '@/components/payments/RefundStatusBadge';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';
import type { BookingReceiptData } from '@/types/bookings';
import { downloadBookingIcs } from '@/utils/calendarExport';
import { formatFyGstCaption, resolveEffectiveTotalPaid } from '@/utils/gstCalc';
import { formatIstDateTime } from '@/utils/istDate';

interface BookingReceiptCardProps {
  receipt: BookingReceiptData;
  compact?: boolean;
  onActionToast?: (message: string) => void;
  onPrint?: () => void;
}

function formatInr(amount?: string | number | null): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return '₹0.00';
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const formatted = formatIstDateTime(
    iso,
    {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    },
    '',
  );
  return formatted ? `${formatted} IST` : null;
}

function getStatusBadgeStyles(
  status: BackendSlotBookingStatus,
  isHoldExpired?: boolean,
): {
  label: string;
  classes: string;
  dot: string;
} {
  if (isHoldExpired) {
    return {
      label: 'HOLD EXPIRED',
      classes: 'bg-amber-50 border-amber-300 text-amber-900',
      dot: 'bg-amber-500',
    };
  }
  switch (status) {
    case 'CONFIRMED':
      return {
        label: 'CONFIRMED',
        classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        dot: 'bg-emerald-500',
      };
    case 'PENDING_PAYMENT':
      return {
        label: 'PENDING PAYMENT',
        classes: 'bg-amber-50 border-amber-200 text-amber-800',
        dot: 'bg-amber-500',
      };
    case 'REFUNDED':
    case 'CANCELLED':
    default:
      return {
        label: 'CANCELLED',
        classes: 'bg-rose-50 border-rose-200 text-rose-700',
        dot: 'bg-rose-500',
      };
  }
}

export function BookingReceiptCard({
  receipt,
  compact = false,
  onActionToast,
  onPrint,
}: BookingReceiptCardProps) {
  const { t } = useLanguage();
  const { bookingRefundsEnabled } = useFeatures();
  const [copiedRef, setCopiedRef] = useState(false);

  const isHoldExpired = Boolean(receipt.isHoldExpired);
  const statusBadge = getStatusBadgeStyles(receipt.status, isHoldExpired);
  const isCancelled = receipt.status === 'CANCELLED' || receipt.status === 'REFUNDED';
  const refundKind = bookingRefundsEnabled
    ? normalizeRefundStatus(receipt.refundStatus)
    : 'NONE';
  const hasRefundRecord =
    bookingRefundsEnabled && (refundKind !== 'NONE' || Boolean(receipt.gatewayRefundId));
  const effectiveTotalPaid = resolveEffectiveTotalPaid(receipt.pricingBreakdown);
  const effectiveRefundAmount = receipt.refundedAmount ?? effectiveTotalPaid;
  const hasSettledPayment =
    receipt.hasSettledPayment !== undefined
      ? receipt.hasSettledPayment
      : receipt.paymentStatus === 'SETTLED' ||
        receipt.paymentStatus === 'REFUNDED' ||
        receipt.status === 'CONFIRMED' ||
        receipt.status === 'REFUNDED';
  const concessionAmount = Number(receipt.pricingBreakdown.concession_discount ?? 0);
  const hasConcession = concessionAmount > 0;
  const paidAtFormatted = formatTimestamp(receipt.paidAt);
  const refundedAtFormatted = bookingRefundsEnabled ? formatTimestamp(receipt.refundedAt) : null;
  const unifiedId = receipt.bookingReference || receipt.receiptNo || '';
  const fySerialCaption = formatFyGstCaption(unifiedId);

  const settlementHeadline = (() => {
    if (isCancelled || isHoldExpired) {
      if (refundKind === 'REFUND_PROCESSED') {
        return {
          text: `Refund Processed: ${formatInr(effectiveRefundAmount)}`,
          toneClass: 'text-emerald-700',
        };
      }
      if (hasRefundRecord && (refundKind === 'REFUND_INITIATED' || receipt.gatewayRefundId)) {
        return {
          text: `Refund Initiated: ${formatInr(effectiveRefundAmount)}`,
          toneClass: 'text-amber-800',
        };
      }
      if (refundKind === 'REFUND_FAILED') {
        return {
          text: `Refund Failed: ${formatInr(effectiveRefundAmount)}`,
          toneClass: 'text-rose-700',
        };
      }
      if (isHoldExpired && !hasSettledPayment) {
        return {
          text: t('Payment Hold Expired · No Charge Collected'),
          toneClass: 'text-amber-800',
        };
      }
      if (hasSettledPayment && receipt.paymentMode === 'OFFICE_RECEIPT') {
        return {
          text: t('Cancelled · Office Counter Receipt'),
          toneClass: 'text-[#0F172A]',
        };
      }
      if (hasSettledPayment && receipt.paymentMode === 'ONLINE_GATEWAY') {
        return {
          text: t('Cancelled · Online Payment'),
          toneClass: 'text-[#0F172A]',
        };
      }
      return {
        text: t('Cancelled · No Payment Settled'),
        toneClass: 'text-slate-600',
      };
    }

    if (hasSettledPayment && receipt.paymentMode === 'OFFICE_RECEIPT') {
      return { text: t('Office Counter Receipt'), toneClass: 'text-[#0F172A]' };
    }
    if (hasSettledPayment && receipt.paymentMode === 'ONLINE_GATEWAY') {
      return { text: t('Online Payment Settled'), toneClass: 'text-[#0F172A]' };
    }
    if (!hasSettledPayment || receipt.status === 'PENDING_PAYMENT') {
      return { text: t('Awaiting Payment'), toneClass: 'text-amber-800' };
    }
    return { text: t('Departmental Ledger'), toneClass: 'text-[#0F172A]' };
  })();

  const handleCopyRef = async () => {
    try {
      if (navigator.clipboard?.writeText && unifiedId) {
        await navigator.clipboard.writeText(unifiedId);
      }
      setCopiedRef(true);
      onActionToast?.(`Copied Booking & Receipt ID ${unifiedId}`);
      window.setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      onActionToast?.(`Booking & Receipt ID: ${unifiedId}`);
    }
  };

  const handlePrint = () => {
    if (onPrint) {
      onPrint();
      return;
    }
    window.print();
  };

  const handleAddToCalendar = () => {
    const exported = downloadBookingIcs({
      bookingReference: receipt.bookingReference,
      venueName: receipt.venueName,
      courtModeLabel: receipt.courtModeLabel,
      courtPartition: receipt.courtPartition,
      bookingDateIso: receipt.bookingDateIso,
      startTime: receipt.startTime,
      endTime: receipt.endTime,
      dateLabel: receipt.dateLabel,
      timeSlotLabel: receipt.timeSlotLabel,
      receiptNo: receipt.receiptNo,
      status: receipt.status,
    });
    if (exported) {
      onActionToast?.(`Calendar invite (.ics) downloaded for ${receipt.bookingReference}`);
    }
  };

  return (
    <div className="w-full flex flex-col gap-5">
      {/* Official Printable Booking Confirmation & Fee Receipt Sheet */}
      <article
        className={`receipt-print-sheet w-full rounded-[26px] bg-white/95 backdrop-blur-2xl border border-slate-200/90 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.14)] overflow-hidden ${
          compact ? '' : 'max-w-[760px] mx-auto'
        }`}
      >
        {/* Top Accent Ribbon */}
        <div
          className={`h-1.5 w-full ${
            isHoldExpired
              ? 'bg-gradient-to-r from-amber-500 via-amber-400 to-slate-500'
              : isCancelled
                ? 'bg-gradient-to-r from-slate-700 via-rose-500 to-amber-500'
                : 'bg-gradient-to-r from-[#165DF5] via-[#3B82F6] to-emerald-500'
          }`}
        />

        {/* Receipt Header */}
        <div
          className={`${
            compact ? 'px-4 sm:px-5 py-5' : 'px-4 py-5 sm:px-8 sm:py-7'
          } border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-start justify-between gap-4`}
        >
          <div className="flex items-start gap-3.5">
            <span
              className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                isHoldExpired
                  ? 'bg-amber-50 text-amber-700'
                  : isCancelled
                    ? 'bg-rose-50 text-rose-700'
                    : 'bg-[#165DF5]/10 text-[#165DF5]'
              }`}
            >
              {isHoldExpired ? (
                <Clock className="w-5 h-5" strokeWidth={2.1} />
              ) : (
                <ReceiptText className="w-5 h-5" strokeWidth={2.1} />
              )}
            </span>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#165DF5]">
                {t('Kannur City Police • Sports Complex')}
              </p>
              <h2 className="font-display text-[20px] sm:text-[23px] font-extrabold text-[#0F172A] tracking-[-0.025em] leading-tight mt-0.5">
                {isHoldExpired
                  ? t('Expired Hold Summary')
                  : isCancelled
                    ? hasRefundRecord
                      ? t('Cancelled Booking & Refund Receipt')
                      : t('Cancelled Booking Summary')
                    : receipt.status === 'PENDING_PAYMENT'
                      ? t('Pending Payment Reservation Summary')
                      : t('Booking Confirmation & Fee Receipt')}
              </h2>
              <p className="text-[12.5px] text-[#64748B] mt-1">
                {isHoldExpired
                  ? t('Payment hold window expired prior to settlement — no fee collected')
                  : isCancelled
                    ? hasRefundRecord
                      ? t('Official electronic cancellation & refund summary')
                      : t('Official electronic cancellation summary')
                    : t('Official electronic reservation confirmation and tax fee summary')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11.5px] font-bold uppercase tracking-[0.05em] ${statusBadge.classes}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
              {statusBadge.label}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                receipt.userCategory === 'GOVT_PERSONNEL'
                  ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                  : 'bg-slate-100 border-slate-200 text-[#334155]'
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              {receipt.userCategory === 'GOVT_PERSONNEL'
                ? t('Govt / Police')
                : t('General Public')}
            </span>
          </div>
        </div>

        {/* Single Unified Booking & Receipt Header Strip */}
        <div
          className={`${
            compact ? 'px-4 sm:px-5 py-3.5' : 'px-4 py-4 sm:px-8'
          } bg-slate-50/90 border-b border-slate-200/80 flex flex-col gap-1.5`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
              {t('Booking & Receipt ID')}
            </span>
            <span className="text-[11.5px] font-medium text-[#64748B] tabular-nums">
              {fySerialCaption}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="font-mono text-[16px] sm:text-[17.5px] font-extrabold text-[#0F172A] tracking-[0.02em] break-all">
              {unifiedId}
            </span>
            <button
              type="button"
              onClick={handleCopyRef}
              className="print:hidden inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#165DF5]/50 text-[11.5px] font-semibold text-[#475569] hover:text-[#165DF5] shadow-sm transition shrink-0"
            >
              {copiedRef ? (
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

        {/* Booking Details Grid */}
        <div
          className={`${
            compact ? 'px-4 sm:px-5 py-5' : 'px-4 py-5 sm:px-8 sm:py-6'
          } grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-slate-200/80`}
        >
          <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Venue & Court Mode')}
              </span>
              <p className="font-display text-[15px] font-bold text-[#0F172A] leading-snug mt-0.5">
                {receipt.venueName}
              </p>
              <p className="text-[12.5px] font-semibold text-[#165DF5] mt-0.5">
                {receipt.courtModeLabel}
              </p>
            </div>
          </div>

          <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
              <CalendarDays className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Date & Time Slot')}
              </span>
              <p className="font-display text-[15px] font-bold text-[#0F172A] leading-snug mt-0.5 tabular-nums">
                {receipt.dateLabel}
              </p>
              <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#334155] mt-0.5 tabular-nums flex-wrap">
                <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                <span>{receipt.timeSlotLabel}</span>
                {receipt.durationHours && receipt.durationHours > 1 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-slate-200/75 text-[#334155] text-[10.5px] font-bold">
                    {receipt.durationHours} hrs
                  </span>
                )}
              </p>
              {receipt.pricingTierLabel && (
                <div className="mt-1.5">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[10.5px] font-semibold">
                    {receipt.pricingTierLabel}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
              <User className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Booked By')}
              </span>
              <p className="text-[14.5px] font-bold text-[#0F172A] leading-snug mt-0.5 truncate">
                {receipt.memberName}
              </p>
              {receipt.memberUsername && (
                <p className="text-[12px] font-mono text-[#64748B] mt-0.5 truncate">
                  @{receipt.memberUsername}
                </p>
              )}
            </div>
          </div>

          <div className="rounded-[16px] bg-slate-50/75 border border-slate-200/70 p-4 flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0">
              <CreditCard className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Settlement Details')}
              </span>
              <p className={`text-[14px] font-bold leading-snug mt-0.5 ${settlementHeadline.toneClass}`}>
                {settlementHeadline.text}
              </p>
              {refundedAtFormatted ? (
                <p className="text-[12px] text-[#64748B] mt-0.5 tabular-nums">
                  Refunded: {refundedAtFormatted}
                </p>
              ) : (
                paidAtFormatted &&
                hasSettledPayment && (
                  <p className="text-[12px] text-[#64748B] mt-0.5 tabular-nums">{paidAtFormatted}</p>
                )
              )}
              <div className="mt-1.5">
                <GatewayReferenceStrip
                  gatewayPaymentId={receipt.gatewayPaymentId}
                  gatewayRefundId={receipt.gatewayRefundId}
                  refundStatus={receipt.refundStatus}
                  refundedAmount={receipt.refundedAmount}
                  compact
                />
              </div>
            </div>
          </div>
        </div>

        {/* Structured Fee & Tax Breakdown */}
        <div className={`${compact ? 'px-4 sm:px-5 py-5' : 'px-4 py-5 sm:px-8 sm:py-6'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
            <h3 className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
              {t('Official Fee Receipt Breakdown')}
            </h3>
            <span className="text-[11.5px] font-medium text-[#64748B]">
              {t('Currency: INR (₹)')}
            </span>
          </div>

          <div className="rounded-[18px] bg-slate-50/80 border border-slate-200/80 p-4 sm:p-5 flex flex-col gap-2.5 text-[14px]">
            <div className="flex items-center justify-between gap-3 text-[#475569]">
              <span>{t('Base Fee')}</span>
              <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                {formatInr(receipt.pricingBreakdown.base_fee)}
              </span>
            </div>

            {hasConcession && (
              <div className="flex items-center justify-between gap-3 text-emerald-700">
                <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                  <span>{t('Govt / Police Concession')}</span>
                  {receipt.pricingBreakdown.concession_percent > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10.5px] font-bold tabular-nums whitespace-nowrap">
                      {receipt.pricingBreakdown.concession_percent}% OFF
                    </span>
                  )}
                </span>
                <span className="font-semibold tabular-nums shrink-0 whitespace-nowrap">
                  −{formatInr(receipt.pricingBreakdown.concession_discount)}
                </span>
              </div>
            )}

            {Number(receipt.pricingBreakdown.admission_fee ?? 0) > 0 && (
              <div className="flex items-center justify-between gap-3 text-[#475569]">
                <span>{t('One-Time Admission Fee (Included)')}</span>
                <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                  {formatInr(receipt.pricingBreakdown.admission_fee)}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 text-[#475569]">
              <span>{t('Taxable Subtotal')}</span>
              <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                {formatInr(receipt.pricingBreakdown.taxable_subtotal)}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 text-[#475569]">
              <span>
                {receipt.gstMode === 'INCLUSIVE'
                  ? `Incl. ${receipt.pricingBreakdown.gst_rate}% GST`
                  : `+ ${receipt.pricingBreakdown.gst_rate}% GST`}
              </span>
              <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                {formatInr(receipt.pricingBreakdown.gst_amount)}
              </span>
            </div>

            {Number(receipt.pricingBreakdown.security_deposit ?? 0) > 0 && (
              <div className="flex items-center justify-between gap-3 text-amber-800 bg-amber-50/75 border border-amber-200/70 rounded-xl px-3 py-2">
                <span className="font-medium">
                  {t('Refundable Security Deposit (Tax-Free)')}
                </span>
                <span className="font-bold tabular-nums shrink-0 whitespace-nowrap">
                  {formatInr(receipt.pricingBreakdown.security_deposit)}
                </span>
              </div>
            )}

            <div className="mt-1.5 pt-3.5 border-t border-dashed border-slate-300 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-[#0F172A]">
                  {!hasSettledPayment
                    ? isCancelled || isHoldExpired
                      ? t('Unpaid Total')
                      : t('Total Payable')
                    : t('Total Paid')}
                </p>
                <p className="text-[11.5px] text-[#64748B]">
                  {Number(receipt.pricingBreakdown.security_deposit ?? 0) > 0
                    ? t(`Incl. ${receipt.pricingBreakdown.gst_rate}% GST on rent + refundable deposit`)
                    : receipt.gstMode === 'INCLUSIVE'
                      ? t(`Incl. ${receipt.pricingBreakdown.gst_rate}% GST (reverse-calculated)`)
                      : t(`+ ${receipt.pricingBreakdown.gst_rate}% GST (exclusive billing)`)}
                </p>
              </div>
              <span className="font-display text-[24px] sm:text-[26px] font-extrabold text-[#165DF5] tracking-[-0.03em] tabular-nums shrink-0 whitespace-nowrap">
                {formatInr(effectiveTotalPaid)}
              </span>
            </div>

            {hasRefundRecord && Number(effectiveRefundAmount) > 0 && (
              <div
                className={`mt-1 rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px] ${
                  refundKind === 'REFUND_PROCESSED'
                    ? 'bg-emerald-50/90 border-emerald-200 text-emerald-800'
                    : refundKind === 'REFUND_FAILED'
                      ? 'bg-rose-50/90 border-rose-200 text-rose-800'
                      : 'bg-amber-50/90 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex flex-col min-w-0">
                  <span className="font-bold">
                    {refundKind === 'REFUND_PROCESSED'
                      ? 'Refund Processed'
                      : refundKind === 'REFUND_FAILED'
                        ? 'Refund Failed'
                        : 'Refund Initiated'}
                  </span>
                  {(receipt.gatewayPaymentId || receipt.gatewayRefundId) && (
                    <span className="font-mono text-[11.5px] opacity-90 break-all">
                      {[receipt.gatewayPaymentId, receipt.gatewayRefundId]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>
                <span className="font-display text-[16px] font-extrabold tabular-nums shrink-0 whitespace-nowrap">
                  {formatInr(effectiveRefundAmount)}
                </span>
              </div>
            )}
          </div>

          {/* Action Row (hidden in print) */}
          <div className="print:hidden mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handlePrint}
              className="btn-primary !h-11 min-h-[44px] w-full sm:w-auto px-5 text-[13.5px] inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>{t('Print Receipt')}</span>
            </button>

            {!isCancelled && !isHoldExpired && (
              <button
                type="button"
                onClick={handleAddToCalendar}
                className="btn-glass !h-11 min-h-[44px] w-full sm:w-auto px-4 text-[13.5px] inline-flex items-center justify-center gap-2 text-[#0F50DC] hover:border-[#165DF5]/45 whitespace-nowrap"
              >
                <CalendarPlus className="w-4 h-4 text-[#165DF5] shrink-0" />
                <span>{t('Add to Calendar')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Clean Facility Arrival & Cancellation Note */}
        <div
          className={`${
            compact ? 'px-4 sm:px-5 py-4' : 'px-4 py-4 sm:px-8'
          } bg-slate-50/90 border-t border-slate-200/80 flex items-start gap-2.5 text-[12.5px] text-[#475569]`}
        >
          <Info className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            {isHoldExpired && !hasSettledPayment
              ? t('This reservation hold expired before payment settlement. No charges were collected and the slot was released automatically.')
              : isCancelled
                ? hasRefundRecord
                  ? t('This booking has been cancelled. Your refund status and Razorpay reference IDs (pay_... / rfnd_...) are recorded above for your financial records.')
                  : !hasSettledPayment
                    ? t('This reservation hold was cancelled prior to payment settlement. No charges were collected.')
                    : t('This booking reservation has been cancelled.')
                : bookingRefundsEnabled
                  ? t('Please arrive 10 minutes before your scheduled slot with appropriate sports footwear and quote your Booking & Receipt ID if requested by ground staff. Free cancellation is available up to 4 hours before slot start.')
                  : t('Please arrive 10 minutes before your scheduled slot with appropriate sports footwear and quote your Booking & Receipt ID if requested by ground staff. All confirmed bookings are final and non-refundable.')}
          </p>
        </div>
      </article>
    </div>
  );
}
