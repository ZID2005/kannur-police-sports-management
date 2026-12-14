import { Check, ReceiptText, ShieldCheck } from 'lucide-react';
import type { BackendGstMode } from '@/api/client';
import { useLanguage } from '@/context/LanguageContext';
import { membershipOnboardingSteps } from '@/data/mockData';
import type { MembershipOnboardingStep } from '@/types/membership';

interface MembershipStepperSidebarProps {
  currentStep: MembershipOnboardingStep;
  maxReachedStep: MembershipOnboardingStep;
  monthlyCap: number;
  isGovt: boolean;
  isPoliceWaiver?: boolean;
  concessionPercent?: number;
  sixMonthNet?: number;
  monthlyNet?: number;
  gstPercent?: number;
  gstMode?: BackendGstMode;
  tariffLoaded?: boolean;
  onSelectStep: (step: MembershipOnboardingStep) => void;
}

export function MembershipStepperSidebar({
  currentStep,
  maxReachedStep,
  monthlyCap,
  isGovt,
  isPoliceWaiver = false,
  concessionPercent = 0,
  sixMonthNet,
  monthlyNet,
  gstPercent,
  gstMode = 'EXCLUSIVE',
  tariffLoaded = false,
  onSelectStep,
}: MembershipStepperSidebarProps) {
  const { t } = useLanguage();

  return (
    <aside className="w-full lg:col-span-4 flex-shrink-0">
      {/* Mobile Progress Header */}
      <div className="lg:hidden rounded-[22px] bg-white/90 backdrop-blur-xl border border-slate-200/85 p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 w-full mb-3">
          <span className="text-[13px] font-bold text-[#0F172A]">
            {t('Membership Onboarding')}
          </span>
          <span className="text-[12.5px] font-bold text-[#165DF5]">
            {t(`Step ${currentStep} of 3`)}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 w-full">
          {membershipOnboardingSteps.map((item) => {
            const canClick = item.step <= maxReachedStep;
            const isActiveOrDone = item.step <= currentStep;
            const mobileShortLabel =
              item.step === 1 ? t('Details') : item.step === 2 ? t('Plan') : t('Review');
            return (
              <button
                key={item.step}
                type="button"
                disabled={!canClick}
                onClick={() => canClick && onSelectStep(item.step)}
                aria-label={`Step ${item.step}: ${item.label}`}
                className="min-w-0 overflow-hidden min-h-[40px] flex flex-col justify-center gap-1.5 text-left disabled:cursor-default"
              >
                <span
                  className={`h-1.5 w-full rounded-full transition-colors ${isActiveOrDone ? 'bg-[#165DF5]' : 'bg-slate-200'
                    }`}
                />
                <span
                  className={`text-[11px] font-semibold truncate w-full ${item.step === currentStep
                      ? 'text-[#0F172A]'
                      : isActiveOrDone
                        ? 'text-[#475569]'
                        : 'text-[#94A3B8]'
                    }`}
                >
                  <span className="sm:hidden">{item.step}. {mobileShortLabel}</span>
                  <span className="hidden sm:inline">{item.step}. {item.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Light-Surface Glass Stepper Card */}
      <div className="hidden lg:flex w-full rounded-[28px] p-7 bg-white/90 backdrop-blur-2xl border border-slate-200/85 shadow-[0_18px_46px_-20px_rgba(15,23,42,0.12)] flex-col sticky top-24">
        <div className="flex flex-col mb-7">
          <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
            {t('Synthetic 400m Track')}
          </span>
          <h2 className="font-display text-[21px] font-extrabold text-[#0F172A] tracking-[-0.02em] mt-1">
            {t('Membership Onboarding')}
          </h2>
          <p className="text-[13px] text-[#64748B] mt-1">
            {t(`Step ${currentStep} of 3 • ${monthlyCap}-Member Cap`)}
          </p>
        </div>

        <div className="relative flex flex-col gap-6">
          {/* Vertical Connecting Line */}
          <div className="absolute left-[19px] top-5 bottom-5 w-[2px] bg-slate-200/90" />

          {membershipOnboardingSteps.map((item) => {
            const isCompleted = item.step < currentStep;
            const isActive = item.step === currentStep;
            const canClick = item.step <= maxReachedStep;

            return (
              <button
                key={item.step}
                type="button"
                disabled={!canClick}
                onClick={() => canClick && onSelectStep(item.step)}
                className={`relative z-10 flex items-start gap-3.5 text-left group focus:outline-none ${canClick ? 'cursor-pointer' : 'cursor-default opacity-65'
                  }`}
              >
                {isCompleted ? (
                  <div className="w-10 h-10 rounded-full bg-[#165DF5] text-white flex items-center justify-center shadow-[0_6px_16px_-4px_rgba(22,93,245,0.45)] shrink-0 transition-transform group-hover:scale-105">
                    <Check className="w-5 h-5" strokeWidth={2.6} />
                  </div>
                ) : isActive ? (
                  <div className="w-10 h-10 rounded-full bg-white border-2 border-[#165DF5] flex items-center justify-center shadow-[0_0_0_4px_rgba(22,93,245,0.12)] shrink-0">
                    <span className="w-3 h-3 rounded-full bg-[#165DF5]" />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-full bg-slate-50 border border-slate-300 text-[#64748B] flex items-center justify-center shrink-0 text-[13px] font-bold">
                    {item.step}
                  </div>
                )}

                <div className="flex flex-col pt-0.5 min-w-0">
                  <span
                    className={`text-[14.5px] leading-snug ${isActive
                        ? 'font-bold text-[#0F172A]'
                        : isCompleted
                          ? 'font-semibold text-[#1E293B]'
                          : 'font-medium text-[#64748B]'
                      }`}
                  >
                    {item.label}
                  </span>
                  <span
                    className={`text-[12px] mt-0.5 leading-snug ${isActive ? 'text-[#165DF5] font-medium' : 'text-[#64748B]'
                      }`}
                  >
                    {isCompleted ? t('Completed') : item.subtitle}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Instant Activation Guarantee Plate */}
        <div className="mt-8 rounded-[18px] bg-slate-50/95 border border-slate-200/80 p-4 flex flex-col gap-3">
          <div className="flex items-start gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
              <ReceiptText className="w-4 h-4" />
            </span>
            <div className="flex flex-col">
              <span className="text-[12.5px] font-bold text-[#0F172A]">
                {t('Instant Self-Service Activation')}
              </span>
              <p className="text-[11.5px] text-[#64748B] mt-0.5 leading-relaxed">
                {t('Complete onboarding and settle your GST fee online for immediate active status with a printable official receipt.')}
              </p>
            </div>
          </div>

          <div className="pt-2.5 border-t border-slate-200/80 flex flex-col gap-1 text-[11.5px] font-semibold text-[#334155]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
              <span>
                {isPoliceWaiver
                  ? t('Serving / Retired Police Waiver (₹0)')
                  : isGovt
                    ? concessionPercent > 0
                      ? t(`Other Govt ${concessionPercent}% Concession Active`)
                      : t('Other Govt Personnel Track Tariff')
                    : t('Standard Public Track Tariff')}
              </span>
            </div>
            {tariffLoaded && gstPercent !== undefined && (
              <span className="pl-5.5 text-[11px] font-medium text-[#64748B] tabular-nums">
                {isPoliceWaiver
                  ? 'Free (₹0.00 · DO No. 704/2025/KC)'
                  : sixMonthNet !== undefined
                    ? `₹${sixMonthNet.toLocaleString('en-IN')}/6 mo ${
                        gstMode === 'INCLUSIVE' ? `Incl. ${gstPercent}% GST` : `+ ${gstPercent}% GST`
                      }`
                    : monthlyNet !== undefined
                      ? `₹${monthlyNet.toLocaleString('en-IN')}/mo ${
                          gstMode === 'INCLUSIVE' ? `Incl. ${gstPercent}% GST` : `+ ${gstPercent}% GST`
                        }`
                      : ''}
              </span>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
