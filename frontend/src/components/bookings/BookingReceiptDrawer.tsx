import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Building2,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Info,
  Printer,
  ReceiptText,
  ShieldCheck,
  User,
  X,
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

interface BookingReceiptDrawerProps {
  receipt: BookingReceiptData | null;
  onClose: () => void;
  onActionToast?: (message: string) => void;
}

function formatInr(amount?: string | number | null): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return '₹0.00';
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatIstTimestamp(iso?: string | null): string | null {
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

/**
 * Top-level portal slide-over Booking Receipt Drawer (`createPortal(..., document.body)`).
 * - Renders at `z-[100]` / `z-[101]` cleanly above PublicLayout's `z-50` navbar with zero clipping.
 * - Locks body scroll while open, closes reliably via top Close/Back buttons, backdrop click, Escape, or back navigation.
 * - Uses a 3-section full-height flex layout: Fixed Top Bar + Scrollable Single-Card Receipt + Sticky Bottom Action Bar.
 * - Strictly excludes Admin-only `admin_receipt_no`.
 */
export function BookingReceiptDrawer({
  receipt,
  onClose,
  onActionToast,
}: BookingReceiptDrawerProps) {
  // Lock page scroll & tag body for clean `@media print` isolation while open
  useEffect(() => {
    if (!receipt) return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('kcp-receipt-drawer-open');

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    const handlePopState = () => {
      onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('popstate', handlePopState);

    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.classList.remove('kcp-receipt-drawer-open');
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [receipt, onClose]);

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <AnimatePresence>
      {receipt ? (
        <BookingReceiptDrawerPanel
          key={receipt.bookingReference || receipt.receiptNo || 'receipt-drawer'}
          receipt={receipt}
          onClose={onClose}
          onActionToast={onActionToast}
        />
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function BookingReceiptDrawerPanel({
  receipt,
  onClose,
  onActionToast,
}: {
  receipt: BookingReceiptData;
  onClose: () => void;
  onActionToast?: (message: string) => void;
}) {
  const { t } = useLanguage();
  const { bookingRefundsEnabled } = useFeatures();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [copiedRef, setCopiedRef] = useState(false);

  // Reset copied visual state whenever a different receipt opens
  useEffect(() => {
    setCopiedRef(false);
  }, [receipt.bookingReference]);

  const handleCopyRef = useCallback(async () => {
    const unifiedId = receipt.bookingReference || receipt.receiptNo || '';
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
  }, [receipt, onActionToast]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const handleAddToCalendar = useCallback(() => {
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
  }, [receipt, onActionToast]);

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
  const paidAtFormatted = formatIstTimestamp(receipt.paidAt);
  const refundedAtFormatted = bookingRefundsEnabled ? formatIstTimestamp(receipt.refundedAt) : null;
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

  const backdropVariants = {
    closed: {
      opacity: 0,
      transition: { duration: prefersReducedMotion ? 0 : 0.2 },
    },
    open: {
      opacity: 1,
      transition: { duration: prefersReducedMotion ? 0 : 0.2 },
    },
  };

  const panelVariants = {
    closed: prefersReducedMotion
      ? { opacity: 0, transition: { duration: 0 } }
      : { x: '100%', transition: { duration: 0.22, ease: [0.4, 0, 1, 1] as const } },
    open: prefersReducedMotion
      ? { opacity: 1, transition: { duration: 0 } }
      : { x: 0, transition: { duration: 0.26, ease: [0.16, 1, 0.3, 1] as const } },
  };

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-receipt-drawer-title"
      initial="closed"
      animate="open"
      exit="closed"
      className="kcp-receipt-portal fixed inset-0 z-[100] flex justify-end antialiased text-[#0F172A]"
    >
      {/* Clickable Blurred Backdrop (z-[100]) */}
      <motion.div
        aria-hidden="true"
        variants={backdropVariants}
        onClick={onClose}
        className="print:hidden fixed inset-0 z-[100] bg-slate-950/55 backdrop-blur-[3px] touch-none"
      />

      {/* Slide-Over Receipt Drawer Panel (z-[101], full-height flex column) */}
      <motion.aside
        variants={panelVariants}
        onClick={(e) => e.stopPropagation()}
        className="kcp-receipt-drawer-panel relative z-[101] w-full sm:max-w-[520px] h-[100dvh] bg-white sm:border-l border-slate-200/90 shadow-[0_24px_70px_-12px_rgba(15,23,42,0.34)] flex flex-col overflow-hidden"
      >
        {/* 1. FIXED TOP DRAWER BAR (non-scrolling, hidden on print) */}
        <header className="print:hidden shrink-0 h-16 px-4 sm:px-6 bg-white border-b border-slate-200/85 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex w-8 h-8 rounded-xl bg-[#165DF5]/10 text-[#165DF5] items-center justify-center shrink-0">
              <ReceiptText className="w-4 h-4" />
            </span>
            <h2
              id="booking-receipt-drawer-title"
              className="font-display text-[17px] font-extrabold text-[#0F172A] tracking-[-0.015em] truncate"
            >
              {t('Booking Receipt')}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-full bg-slate-100 hover:bg-slate-200/85 active:scale-95 text-[#334155] hover:text-[#0F172A] flex items-center justify-center transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        {/* 2. SCROLLABLE SINGLE-CARD RECEIPT CONTENT */}
        <div className="kcp-receipt-drawer-body flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white">
          <article className="receipt-print-sheet w-full bg-white flex flex-col">
            {/* Subtle Official Navy/Blue Top Accent Strip */}
            <div
              className={`h-1.5 w-full ${
                isHoldExpired
                  ? 'bg-gradient-to-r from-amber-500 via-amber-400 to-slate-500'
                  : isCancelled
                    ? 'bg-gradient-to-r from-slate-700 via-rose-500 to-amber-500'
                    : 'bg-gradient-to-r from-[#0B1E47] via-[#165DF5] to-[#2563EB]'
              }`}
            />

            {/* Official Header Banner */}
            <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-slate-200/80 flex flex-col gap-3.5">
              <div className="flex items-start gap-3">
                <span
                  className={`w-10 h-10 rounded-xl text-white flex items-center justify-center shrink-0 shadow-sm ${
                    isHoldExpired
                      ? 'bg-amber-600'
                      : isCancelled
                        ? 'bg-slate-800'
                        : 'bg-[#0B1E47]'
                  }`}
                >
                  {isHoldExpired ? (
                    <Clock className="w-5 h-5" />
                  ) : (
                    <ShieldCheck className="w-5 h-5" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
                    {t('Kannur City Police · Sports Complex')}
                  </p>
                  <h3 className="font-display text-[19px] font-extrabold text-[#0F172A] tracking-[-0.02em] leading-snug mt-0.5">
                    {isHoldExpired
                      ? t('Expired Hold Summary')
                      : isCancelled
                        ? hasRefundRecord
                          ? t('Cancelled Booking & Refund Receipt')
                          : t('Cancelled Booking Summary')
                        : receipt.status === 'PENDING_PAYMENT'
                          ? t('Pending Payment Reservation Summary')
                          : t('Booking Confirmation & Fee Receipt')}
                  </h3>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold uppercase tracking-[0.05em] ${statusBadge.classes}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
                  {statusBadge.label}
                </span>

                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                    receipt.userCategory === 'GOVT_PERSONNEL'
                      ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                      : 'bg-slate-100 border-slate-200 text-[#334155]'
                  }`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  {receipt.userCategory === 'GOVT_PERSONNEL'
                    ? t('Govt Personnel')
                    : t('General Public')}
                </span>

                {receipt.pricingTierLabel && (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[11px] font-semibold">
                    {receipt.pricingTierLabel}
                  </span>
                )}
              </div>
            </div>

            {/* Single Unified GST Booking & Receipt Header Strip (zero admin_receipt_no) */}
            <div className="px-5 sm:px-6 py-4 bg-slate-50/90 border-b border-slate-200/80 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
                  {t('Booking & Receipt ID')}
                </span>
                <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                  {fySerialCaption}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="font-mono text-[16px] sm:text-[17px] font-extrabold text-[#0F172A] tracking-[0.02em] break-all">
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

            {/* Clean 2x2 Metadata Grid */}
            <div className="px-5 sm:px-6 py-5 border-b border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Venue & Court Mode */}
              <div className="rounded-2xl bg-slate-50/75 border border-slate-200/75 p-3.5 flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                  <Building2 className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                  <span>{t('Venue & Court Mode')}</span>
                </span>
                <p className="font-display text-[14px] font-bold text-[#0F172A] leading-snug">
                  {receipt.venueName}
                </p>
                <p className="text-[12.5px] font-semibold text-[#165DF5]">
                  {receipt.courtModeLabel}
                </p>
              </div>

              {/* Date & Time Slot (IST) */}
              <div className="rounded-2xl bg-slate-50/75 border border-slate-200/75 p-3.5 flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                  <CalendarDays className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                  <span>{t('Date & Time Slot (IST)')}</span>
                </span>
                <p className="font-display text-[14px] font-bold text-[#0F172A] leading-snug tabular-nums">
                  {receipt.dateLabel}
                </p>
                <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#334155] tabular-nums flex-wrap">
                  <Clock className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                  <span>{receipt.timeSlotLabel} IST</span>
                  {receipt.durationHours && receipt.durationHours > 1 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-slate-200/80 text-[#334155] text-[10.5px] font-bold">
                      {receipt.durationHours} hrs
                    </span>
                  )}
                </p>
              </div>

              {/* Booked By */}
              <div className="rounded-2xl bg-slate-50/75 border border-slate-200/75 p-3.5 flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                  <User className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                  <span>{t('Booked By')}</span>
                </span>
                <p className="text-[14px] font-bold text-[#0F172A] leading-snug truncate">
                  {receipt.memberName}
                </p>
                {receipt.memberUsername && (
                  <p className="text-[12px] font-mono text-[#64748B] truncate">
                    @{receipt.memberUsername}
                  </p>
                )}
              </div>

              {/* Settlement Details */}
              <div className="rounded-2xl bg-slate-50/75 border border-slate-200/75 p-3.5 flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                  <CreditCard className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                  <span>{t('Settlement Details')}</span>
                </span>
                <p className={`text-[13.5px] font-bold leading-snug ${settlementHeadline.toneClass}`}>
                  {settlementHeadline.text}
                </p>
                {refundedAtFormatted ? (
                  <p className="text-[11.5px] text-[#64748B] tabular-nums">
                    Refunded: {refundedAtFormatted}
                  </p>
                ) : (
                  paidAtFormatted &&
                  hasSettledPayment && (
                    <p className="text-[11.5px] text-[#64748B] tabular-nums">{paidAtFormatted}</p>
                  )
                )}
                <div className="mt-1">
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

            {/* Official Fee Receipt Breakdown */}
            <div className="px-5 sm:px-6 py-5 border-b border-slate-200/80">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h4 className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
                  {t('Official Fee Receipt Breakdown')}
                </h4>
                <span className="text-[11px] font-semibold text-[#64748B]">INR (₹)</span>
              </div>

              <div className="rounded-2xl bg-slate-50/85 border border-slate-200/80 p-4 flex flex-col gap-2.5 text-[13.5px]">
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
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold tabular-nums whitespace-nowrap">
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
                    <span>{t('One-Time Admission Fee')}</span>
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
                  <div className="flex items-center justify-between gap-3 text-amber-800 bg-amber-50/80 border border-amber-200/75 rounded-xl px-3 py-2 text-[12.5px]">
                    <span className="font-medium">
                      {t('Refundable Security Deposit (Tax-Free)')}
                    </span>
                    <span className="font-bold tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(receipt.pricingBreakdown.security_deposit)}
                    </span>
                  </div>
                )}

                <div className="mt-1 pt-3 border-t border-dashed border-slate-300 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[14px] font-bold text-[#0F172A]">
                      {!hasSettledPayment
                        ? isCancelled || isHoldExpired
                          ? t('Unpaid Total')
                          : t('Total Payable')
                        : t('Total Paid')}
                    </p>
                    <p className="text-[11px] text-[#64748B]">
                      {Number(receipt.pricingBreakdown.security_deposit ?? 0) > 0
                        ? t(`Incl. ${receipt.pricingBreakdown.gst_rate}% GST on rent + refundable deposit`)
                        : receipt.gstMode === 'INCLUSIVE'
                          ? t(`Inclusive of ${receipt.pricingBreakdown.gst_rate}% GST`)
                          : t(`Exclusive billing (+${receipt.pricingBreakdown.gst_rate}% GST)`)}
                    </p>
                  </div>
                  <span className="font-display text-[23px] font-extrabold text-[#165DF5] tracking-[-0.025em] tabular-nums shrink-0 whitespace-nowrap">
                    {formatInr(effectiveTotalPaid)}
                  </span>
                </div>

                {hasRefundRecord && Number(effectiveRefundAmount) > 0 && (
                  <div
                    className={`mt-1 rounded-xl border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px] ${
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
                        <span className="font-mono text-[11px] opacity-90 break-all">
                          {[receipt.gatewayPaymentId, receipt.gatewayRefundId]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                    <span className="font-display text-[15px] font-extrabold tabular-nums shrink-0 whitespace-nowrap">
                      {formatInr(effectiveRefundAmount)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Concise Arrival & Cancellation Note */}
            <div className="px-5 sm:px-6 py-4">
              <div className="rounded-xl bg-slate-50 border border-slate-200/75 px-3.5 py-3 flex items-start gap-2.5 text-[12px] text-[#475569]">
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
                        ? t('Please arrive 10 minutes before your scheduled slot in appropriate sports footwear and quote your Booking & Receipt ID at the ground desk. Free cancellation is available up to 4 hours before slot start.')
                        : t('Please arrive 10 minutes before your scheduled slot in appropriate sports footwear and quote your Booking & Receipt ID at the ground desk. All confirmed bookings are final and non-refundable.')}
                </p>
              </div>
            </div>
          </article>
        </div>

        {/* 3. STICKY BOTTOM ACTION BAR (non-scrolling, hidden on print) */}
        <footer className="print:hidden shrink-0 px-4 sm:px-6 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-white border-t border-slate-200/85 shadow-[0_-8px_24px_-14px_rgba(15,23,42,0.12)]">
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5">
            <button
              type="button"
              onClick={handlePrint}
              className="col-span-2 sm:flex-1 btn-primary !h-11 px-4 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>{t('Print Receipt')}</span>
            </button>

            {!isCancelled && !isHoldExpired && (
              <button
                type="button"
                onClick={handleAddToCalendar}
                className="h-11 px-2.5 sm:px-3.5 rounded-full bg-white hover:bg-slate-50 border border-slate-200/90 hover:border-[#165DF5]/45 text-[#0F50DC] text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition"
              >
                <CalendarPlus className="w-4 h-4 text-[#165DF5] shrink-0" />
                <span>{t('Add to Calendar')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCopyRef}
              className={`${
                isCancelled || isHoldExpired ? 'col-span-2 sm:col-span-1' : ''
              } h-11 px-3.5 rounded-full bg-white hover:bg-slate-50 border border-slate-200/90 text-[#334155] hover:text-[#0F172A] text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition`}
            >
              {copiedRef ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Copy className="w-4 h-4 text-[#475569] shrink-0" />
              )}
              <span>
                {copiedRef
                  ? t('Copied')
                  : t('Copy ID')}
              </span>
            </button>
          </div>
        </footer>
      </motion.aside>
    </motion.div>
  );
}
