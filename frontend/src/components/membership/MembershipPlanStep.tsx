import { ArrowLeft, ArrowRight, Check, Clock, Info, ShieldCheck } from 'lucide-react';
import type { BackendSessionWindow } from '@/api/client';
import { useLanguage } from '@/context/LanguageContext';
import { membershipDurationOptions, membershipSessionOptions } from '@/data/mockData';
import type {
  MembershipDurationMonths,
  MembershipOnboardingFormData,
  MembershipPricingSummary,
} from '@/types/membership';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';

interface MembershipPlanStepProps {
  formData: MembershipOnboardingFormData;
  pricing: MembershipPricingSummary;
  sixMonthNet?: number;
  isGovt: boolean;
  isTrackUnavailable: boolean;
  tariffLoading?: boolean;
  onSelectMonths: (months: MembershipDurationMonths) => void;
  onSelectSession: (session: BackendSessionWindow) => void;
  onTogglePoliceWaiver?: (waived: boolean) => void;
  onBack: () => void;
  onContinue: () => void;
}

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function MembershipPlanStep({
  formData,
  pricing,
  sixMonthNet = 2000,
  isGovt,
  isTrackUnavailable,
  tariffLoading = false,
  onSelectMonths,
  onSelectSession,
  onTogglePoliceWaiver,
  onBack,
  onContinue,
}: MembershipPlanStepProps) {
  const { t } = useLanguage();

  return (
    <section className="lg:col-span-8 w-full flex flex-col gap-5 membership-step-enter">
      {/* Header */}
      <div className="flex flex-col gap-1.5">
        <p className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
          {t('Step 2 of 3 • Plan & Daily Session')}
        </p>
        <h1 className="font-display text-[28px] sm:text-[34px] font-extrabold text-[#0F172A] tracking-[-0.03em] leading-[1.1]">
          {t('Choose Plan & Daily Track Session')}
        </h1>
        <p className="text-[14px] text-[#475569]">
          {t('Select your membership duration and preferred daily training window. Your official GST fee breakdown updates live below.')}
        </p>
      </div>

      {/* Card 1: Duration Selection */}
      <div className="rounded-[24px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
          <h2 className="font-display text-[18px] font-bold text-[#0F172A]">
            {t('1. Membership Duration')}
          </h2>
          {!tariffLoading && (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[11.5px] font-bold tabular-nums">
              {formData.isPoliceWaiver
                ? 'Serving / Retired Police • Free (₹0)'
                : `Official 6-Mo Pass: ₹${sixMonthNet.toLocaleString('en-IN')} ${formatGstBadgeLabel(pricing.gstPercent, pricing.gstMode)}`}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {membershipDurationOptions.map((opt) => {
            const isSelected = formData.selectedMonths === opt.months;
            const estNet = formData.isPoliceWaiver
              ? 0
              : opt.months === 6
                ? round2(sixMonthNet)
                : round2(pricing.monthlyNet * opt.months);
            const { totalPayable: estTotal } = computeClientGst(
              estNet,
              pricing.gstPercent,
              pricing.gstMode,
            );
            return (
              <button
                key={opt.months}
                type="button"
                disabled={isTrackUnavailable}
                onClick={() => onSelectMonths(opt.months)}
                className={`relative p-4 rounded-[18px] border text-left transition-all flex flex-col justify-between gap-2 ${
                  isSelected
                    ? 'bg-[#165DF5] border-[#0F49C7] text-white shadow-[0_10px_24px_-8px_rgba(22,93,245,0.45)]'
                    : 'bg-white border-slate-200/90 hover:border-[#165DF5]/60 text-[#0F172A]'
                } ${isTrackUnavailable ? 'opacity-55 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-display text-[16px] font-bold">
                    {opt.label}
                  </span>
                  {isSelected && (
                    <span className="w-5 h-5 rounded-full bg-white text-[#165DF5] flex items-center justify-center shrink-0 membership-pop">
                      <Check className="w-3 h-3" strokeWidth={3} />
                    </span>
                  )}
                </div>

                <div>
                  <p className={`text-[11.5px] ${isSelected ? 'text-blue-100' : 'text-[#64748B]'}`}>
                    {opt.daysLabel}
                    {opt.recommended ? ` • ${t('Official DO Plan')}` : ''}
                  </p>
                  {tariffLoading ? (
                    <div className="h-5 w-20 rounded bg-slate-200/70 animate-pulse mt-1" />
                  ) : (
                    <>
                      <p
                        className={`text-[14.5px] font-bold tabular-nums mt-1 ${
                          isSelected ? 'text-white' : 'text-[#165DF5]'
                        }`}
                      >
                        {formData.isPoliceWaiver ? 'Free (₹0)' : `₹${estNet.toLocaleString('en-IN')}`}
                      </p>
                      <p
                        className={`text-[10.5px] tabular-nums ${
                          isSelected ? 'text-blue-100/90' : 'text-[#64748B]'
                        }`}
                      >
                        {formData.isPoliceWaiver
                          ? 'Police Fee Waiver'
                          : pricing.gstMode === 'INCLUSIVE'
                            ? `Incl. ${pricing.gstPercent}% GST`
                            : `₹${estTotal.toLocaleString('en-IN')} (+ ${pricing.gstPercent}% GST)`}
                      </p>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Optional Serving / Retired Police Personnel Fee Waiver (DO No. 704/2025/KC — Zero Document Uploads) */}
        {onTogglePoliceWaiver && (
          <div className="mt-4 rounded-[16px] bg-emerald-50/75 border border-emerald-200/85 p-3.5 flex flex-col gap-2">
            <label className="flex items-start gap-3 cursor-pointer select-none">
              <span className="relative flex items-center justify-center mt-0.5 shrink-0">
                <input
                  type="checkbox"
                  checked={formData.isPoliceWaiver}
                  disabled={isTrackUnavailable}
                  onChange={(e) => onTogglePoliceWaiver(e.target.checked)}
                  className="peer sr-only"
                />
                <span className="w-[20px] h-[20px] rounded-[6px] border border-emerald-400 bg-white peer-checked:bg-emerald-600 peer-checked:border-emerald-600 transition-all flex items-center justify-center">
                  <Check
                    className={`w-3.5 h-3.5 text-white transition-transform ${
                      formData.isPoliceWaiver ? 'scale-100 opacity-100' : 'scale-50 opacity-0'
                    }`}
                    strokeWidth={3}
                  />
                </span>
              </span>
              <span className="text-[13px] text-emerald-950 leading-snug">
                <strong className="font-bold">
                  {t('Serving / Retired Police Personnel Fee Waiver (Free — ₹0.00)')}
                </strong>
                <span className="block text-[11.5px] text-emerald-800/90 mt-0.5">
                  {isGovt
                    ? t('Verified Govt / Police account (DO No. 704/2025/KC) — activates immediately at ₹0.00 with instant Digital Member ID Card & Gate QR. No document upload required.')
                    : t('Available for Serving & Retired Police per DO No. 704/2025/KC (no document upload required). Selecting this waiver submits your application for Admin Verification (PENDING_APPROVAL) before your pass and Gate QR activate.')}
                </span>
              </span>
            </label>
            {formData.isPoliceWaiver && !isGovt && (
              <div
                role="status"
                className="mt-1 rounded-[12px] bg-amber-50/95 border border-amber-200 px-3 py-2 text-[11.5px] font-medium text-amber-900 leading-relaxed"
              >
                {t('Admin Verification Required (PENDING_APPROVAL): Your pass and Gate QR will activate once approved by Sports Complex Admin.')}
              </div>
            )}
          </div>
        )}

        {/* Official DO No. 704/2025/KC Policy Note */}
        <div className="mt-3 rounded-[14px] bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 flex items-start gap-2 text-[11.5px] text-[#475569]">
          <Info className="w-3.5 h-3.5 text-[#165DF5] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <strong>DO No. 704/2025/KC:</strong> Official 6-month pass — Public ₹2,000, Other Govt Personnel ₹1,500, Serving/Retired Police Free (all +18% GST). Daily walk-in rent is <strong>NA</strong>. Retired Govt Personnel &amp; Co-op Society Staff are billed at the General Public rate. Closed Fridays until 10:00 AM.
          </p>
        </div>
      </div>

      {/* Card 2: Daily Session Window */}
      <div className="rounded-[24px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)]">
        <h2 className="font-display text-[18px] font-bold text-[#0F172A] mb-3.5">
          {t('2. Daily Track Session Window')}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {membershipSessionOptions.map((opt) => {
            const isSelected = formData.sessionWindow === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={isTrackUnavailable}
                onClick={() => onSelectSession(opt.id)}
                className={`p-4 rounded-[18px] border text-left transition-all flex flex-col gap-1.5 ${
                  isSelected
                    ? 'bg-[#165DF5]/8 border-[#165DF5] ring-2 ring-[#165DF5]/15'
                    : 'bg-white border-slate-200/90 hover:border-slate-300'
                } ${isTrackUnavailable ? 'opacity-55 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[14.5px] font-bold text-[#0F172A]">
                    {opt.label}
                  </span>
                  {isSelected && <Check className="w-4 h-4 text-[#165DF5]" strokeWidth={2.5} />}
                </div>
                <span className="inline-flex items-center gap-1.5 text-[12px] text-[#64748B] tabular-nums">
                  <Clock className="w-3.5 h-3.5 text-[#165DF5]" />
                  {opt.hoursLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Card 3: Live Fee Summary */}
      <div className="rounded-[24px] bg-white/95 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-display text-[18px] font-bold text-[#0F172A]">
            {t('Live Fee Summary')}
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-bold border ${
              isGovt
                ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                : 'bg-slate-100 border-slate-200 text-[#334155]'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {isGovt ? t('Govt / Police') : t('General Public')}
          </span>
        </div>

        <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/75 p-4 flex flex-col gap-2.5 text-[13.5px]">
          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span>
              {t('Base Fee')} ({formData.selectedMonths}{' '}
              {formData.selectedMonths === 1 ? 'mo' : 'mos'})
            </span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(pricing.baseFee)}
            </span>
          </div>

          {(pricing.concessionDiscount > 0 || Boolean(formData.isPoliceWaiver)) && (
            <div className="flex items-center justify-between gap-3 text-emerald-700">
              <span className="font-medium">
                {formData.isPoliceWaiver
                  ? t('Serving / Retired Police Fee Waiver')
                  : t('Govt / Police Concession')}{' '}
                ({pricing.concessionPercent}%)
              </span>
              <span className="font-semibold tabular-nums shrink-0 whitespace-nowrap">
                {pricing.concessionDiscount > 0
                  ? `−${formatInr(pricing.concessionDiscount)}`
                  : t('Waived')}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span>
              {pricing.gstMode === 'INCLUSIVE'
                ? t('Taxable Value')
                : t('Taxable Subtotal')}
            </span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(pricing.taxableSubtotal)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span>{formatGstBadgeLabel(pricing.gstPercent, pricing.gstMode)}</span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(pricing.gstAmount)}
            </span>
          </div>

          <div className="mt-1 pt-3 border-t border-dashed border-slate-300 flex items-center justify-between gap-3">
            <span className="font-bold text-[#0F172A]">
              {t('Total Payable')}
            </span>
            <span className="font-display text-[24px] font-extrabold text-[#165DF5] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(pricing.totalPayable)}
            </span>
          </div>
        </div>
      </div>

      {/* Action Row */}
      <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
        <button
          type="button"
          onClick={onBack}
          className="btn-glass min-h-[48px] !h-auto py-2.5 px-6 text-[14px] inline-flex items-center justify-center gap-2 text-center"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span>{t('Back to Details')}</span>
        </button>

        <button
          type="button"
          disabled={isTrackUnavailable}
          onClick={onContinue}
          className={`btn-primary min-h-[48px] !h-auto py-2.5 px-6 sm:px-7 text-[14.5px] inline-flex items-center justify-center gap-2 text-center ${
            isTrackUnavailable ? 'opacity-55 cursor-not-allowed' : ''
          }`}
        >
          <span>
            {formData.isPoliceWaiver && !isGovt
              ? t('Review & Submit Waiver')
              : t('Review & Activate')}
          </span>
          <ArrowRight className="w-4 h-4 shrink-0" />
        </button>
      </div>
    </section>
  );
}
