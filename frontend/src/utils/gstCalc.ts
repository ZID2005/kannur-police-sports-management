import type { BackendGstMode } from '@/api/client';

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Computes taxable subtotal, GST amount, and final payable total for both billing modes:
 * - EXCLUSIVE (+GST): taxableSubtotal = netFee; gstAmount = round2(taxableSubtotal * rate/100); totalPayable = taxableSubtotal + gstAmount.
 * - INCLUSIVE (Incl. GST): totalPayable = netFee; taxableSubtotal = round2(totalPayable / (1 + rate/100)); gstAmount = totalPayable - taxableSubtotal.
 */
export function computeClientGst(
  netFee: number,
  gstPercent: number,
  gstMode: BackendGstMode = 'EXCLUSIVE',
): {
  taxableSubtotal: number;
  gstAmount: number;
  totalPayable: number;
} {
  const cleanNet = round2(Math.max(0, netFee));
  const cleanRate = round2(Math.max(0, gstPercent));

  if (gstMode === 'INCLUSIVE') {
    const totalPayable = cleanNet;
    const taxableSubtotal =
      cleanRate > 0 ? round2(totalPayable / (1 + cleanRate / 100)) : totalPayable;
    const gstAmount = round2(totalPayable - taxableSubtotal);
    return { taxableSubtotal, gstAmount, totalPayable };
  }

  const taxableSubtotal = cleanNet;
  const gstAmount = round2(taxableSubtotal * (cleanRate / 100));
  const totalPayable = round2(taxableSubtotal + gstAmount);
  return { taxableSubtotal, gstAmount, totalPayable };
}

export function formatGstBadgeLabel(
  gstPercent: number,
  gstMode: BackendGstMode = 'EXCLUSIVE',
): string {
  return gstMode === 'INCLUSIVE' ? `Incl. ${gstPercent}% GST` : `+ ${gstPercent}% GST`;
}

/**
 * Formats an Indian Financial Year GST serial caption from a unified GST ID (`KCP-2627-000001`),
 * e.g., `"FY 2026–27 · GST Serial"`. Falls back to the current IST Financial Year (Apr 1 – Mar 31).
 */
export function formatFyGstCaption(code?: string | null, now: Date = new Date()): string {
  const match =
    typeof code === 'string' ? /^KCP-(\d{2})(\d{2})-\d{6,}$/i.exec(code.trim()) : null;
  if (match) {
    return `FY 20${match[1]}–${match[2]} · GST Serial`;
  }
  const istShifted = new Date(now.getTime() + 330 * 60 * 1000);
  const year = istShifted.getUTCFullYear();
  const month = istShifted.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY ${startYear}–${endShort} · GST Serial`;
}

/**
 * Resolves the authoritative non-zero payable/paid total (`final_total_paid`) for booking receipts,
 * falling back to settled `total_amount` or `taxable_subtotal + gst_amount + security_deposit`
 * if `final_total_paid` was unset or saved as `'0.00'` while payable charges exist.
 */
export function resolveEffectiveTotalPaid(
  breakdown: {
    final_total_paid?: string | number | null;
    taxable_subtotal?: string | number | null;
    gst_amount?: string | number | null;
    security_deposit?: string | number | null;
  },
  fallbackTotalAmount?: string | number | null,
): string {
  const explicitFinal = Number(breakdown.final_total_paid ?? 0);
  if (Number.isFinite(explicitFinal) && explicitFinal > 0) {
    return round2(explicitFinal).toFixed(2);
  }
  const fallbackNum = Number(fallbackTotalAmount ?? 0);
  if (Number.isFinite(fallbackNum) && fallbackNum > 0) {
    return round2(fallbackNum).toFixed(2);
  }
  const computedSum = round2(
    Number(breakdown.taxable_subtotal ?? 0) +
      Number(breakdown.gst_amount ?? 0) +
      Math.max(0, Number(breakdown.security_deposit ?? 0)),
  );
  if (Number.isFinite(computedSum) && computedSum > 0) {
    return computedSum.toFixed(2);
  }
  return '0.00';
}
