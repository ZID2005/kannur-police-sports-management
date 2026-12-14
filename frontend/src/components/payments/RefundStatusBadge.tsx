import { createPortal } from 'react-dom';
import { CheckCircle2, Clock, Copy, CreditCard, RotateCcw, XCircle } from 'lucide-react';
import { DotMatrix } from '@/components/ui/DotMatrix';
import { useFeatures } from '@/context/FeaturesContext';

export type RefundStatusKind =
  | 'NONE'
  | 'REFUND_INITIATED'
  | 'REFUND_PROCESSED'
  | 'REFUND_FAILED'
  | 'PENDING'
  | 'PROCESSED'
  | 'FAILED'
  | string
  | null
  | undefined;

export function normalizeRefundStatus(
  status: RefundStatusKind
): 'NONE' | 'REFUND_INITIATED' | 'REFUND_PROCESSED' | 'REFUND_FAILED' {
  const normalized = String(status ?? '').trim().toUpperCase();
  if (!normalized || normalized === 'NONE') return 'NONE';
  if (normalized === 'REFUND_PROCESSED' || normalized === 'PROCESSED') return 'REFUND_PROCESSED';
  if (normalized === 'REFUND_FAILED' || normalized === 'FAILED') return 'REFUND_FAILED';
  return 'REFUND_INITIATED';
}

export function getRefundStatusMeta(status: RefundStatusKind): {
  kind: 'REFUND_INITIATED' | 'REFUND_PROCESSED' | 'REFUND_FAILED';
  label: string;
  badgeClass: string;
  dotClass: string;
} | null {
  const kind = normalizeRefundStatus(status);
  if (kind === 'NONE') return null;
  if (kind === 'REFUND_PROCESSED') {
    return {
      kind,
      label: 'Refund Processed',
      badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      dotClass: 'bg-emerald-500',
    };
  }
  if (kind === 'REFUND_FAILED') {
    return {
      kind,
      label: 'Refund Failed',
      badgeClass: 'bg-rose-50 text-rose-700 border border-rose-200',
      dotClass: 'bg-rose-500',
    };
  }
  return {
    kind,
    label: 'Refund Initiated',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
    dotClass: 'bg-amber-500',
  };
}

export function RefundStatusBadge({
  status,
  refundedAmount,
  compact = false,
}: {
  status: RefundStatusKind;
  refundedAmount?: string | number | null;
  compact?: boolean;
}) {
  const { bookingRefundsEnabled } = useFeatures();
  if (!bookingRefundsEnabled) return null;

  const meta = getRefundStatusMeta(status);
  if (!meta) return null;

  const amountNum =
    refundedAmount !== null && refundedAmount !== undefined ? Number(refundedAmount) : NaN;
  const amountSuffix =
    Number.isFinite(amountNum) && amountNum > 0
      ? ` (₹${amountNum.toLocaleString('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })})`
      : '';

  return (
    <span
      className={`inline-flex items-center gap-1.5 max-w-full rounded-xl sm:rounded-full font-semibold leading-snug text-left ${meta.badgeClass} ${
        compact ? 'px-2 py-0.5 text-[10.5px]' : 'px-2.5 py-0.5 text-[11px]'
      }`}
    >
      {meta.kind === 'REFUND_PROCESSED' ? (
        <CheckCircle2 className="w-3 h-3 shrink-0" />
      ) : meta.kind === 'REFUND_FAILED' ? (
        <XCircle className="w-3 h-3 shrink-0" />
      ) : (
        <Clock className="w-3 h-3 shrink-0" />
      )}
      <span className="min-w-0 break-words">
        {meta.label}
        {amountSuffix}
      </span>
    </span>
  );
}

export function GatewayReferenceStrip({
  gatewayPaymentId,
  gatewayRefundId,
  refundStatus,
  refundedAmount,
  compact = false,
}: {
  gatewayPaymentId?: string | null;
  gatewayRefundId?: string | null;
  refundStatus?: RefundStatusKind;
  refundedAmount?: string | number | null;
  compact?: boolean;
}) {
  const { bookingRefundsEnabled } = useFeatures();
  const visibleRefundId = bookingRefundsEnabled ? gatewayRefundId : null;
  const visibleRefundStatus = bookingRefundsEnabled ? refundStatus : undefined;
  const hasRefundBadge = Boolean(visibleRefundStatus && visibleRefundStatus !== 'NONE');
  if (!gatewayPaymentId && !visibleRefundId && !hasRefundBadge) {
    return null;
  }

  return (
    <div
      className={`flex flex-wrap items-center gap-2 ${
        compact ? 'text-[11px]' : 'text-[12px]'
      }`}
    >
      {gatewayPaymentId && (
        <span className="inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/90 font-mono text-[#334155]">
          <CreditCard className="w-3 h-3 text-[#165DF5] shrink-0" />
          <span className="min-w-0 break-all">{gatewayPaymentId}</span>
        </span>
      )}
      {visibleRefundId && (
        <span className="inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/90 font-mono text-[#334155]">
          <RotateCcw className="w-3 h-3 text-slate-500 shrink-0" />
          <span className="min-w-0 break-all">{visibleRefundId}</span>
        </span>
      )}
      <RefundStatusBadge
        status={visibleRefundStatus}
        refundedAmount={refundedAmount}
        compact={compact}
      />
    </div>
  );
}

export function RazorpayVerifyingOverlay({
  open,
  title = 'Verifying Razorpay Payment',
  subtitle = 'Confirming payment signature and issuing your official GST receipt...',
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
}) {
  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[70] bg-slate-950/45 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div className="w-full max-w-sm rounded-[24px] bg-white/95 backdrop-blur-2xl border border-slate-200/90 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.28)] p-7 flex flex-col items-center text-center gap-4">
        <div className="w-16 h-16 rounded-2xl bg-[#165DF5]/10 border border-[#165DF5]/20 flex items-center justify-center">
          <DotMatrix kind="spiral" size={30} color="#165DF5" />
        </div>
        <div className="space-y-1.5">
          <h3 className="font-display text-[19px] font-extrabold text-[#0F172A] tracking-[-0.02em]">
            {title}
          </h3>
          <p className="text-[13px] text-[#475569] leading-relaxed">{subtitle}</p>
        </div>
        <p className="text-[11.5px] font-medium text-[#64748B]">
          Please do not refresh or close this tab.
        </p>
      </div>
    </div>,
    document.body
  );
}

export { Copy };
