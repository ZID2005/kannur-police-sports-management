import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CalendarDays, CreditCard, ReceiptText, RefreshCw } from 'lucide-react';
import type { ApiMembership } from '@/api/client';
import { DitherButton } from '@/components/ui/DitherButton';
import { useLanguage } from '@/context/LanguageContext';
import { computeTrackMembershipProgress } from '@/utils/memberActivity';

interface TrackMembershipProgressCardProps {
  membership: ApiMembership;
  showReceiptLink?: boolean;
}

export function TrackMembershipProgressCard({
  membership,
  showReceiptLink = true,
}: TrackMembershipProgressCardProps) {
  const { t } = useLanguage();

  const progress = useMemo(() => computeTrackMembershipProgress(membership), [membership]);

  return (
    <section
      aria-label="Active Synthetic Athletic Track Membership"
      className="rounded-[22px] bg-gradient-to-r from-[#165DF5]/[0.06] via-white/95 to-emerald-50/60 backdrop-blur-xl border border-[#165DF5]/20 p-5 shadow-[0_12px_32px_-16px_rgba(15,23,42,0.1)] flex flex-col gap-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <span className="w-11 h-11 rounded-2xl bg-[#165DF5] text-white flex items-center justify-center shrink-0 shadow-[0_8px_20px_-6px_rgba(22,93,245,0.45)]">
            <CreditCard className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#165DF5]">
                {t('Synthetic Athletic Track Pass')}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10.5px] font-bold">
                ACTIVE
              </span>
              {progress.isExpiringSoon && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10.5px] font-bold">
                  {progress.daysRemaining <= 0
                    ? t('Expires Today')
                    : progress.daysRemaining === 1
                      ? t('Expiring Soon · 1 Day Left')
                      : t(`Expiring Soon · ${progress.daysRemaining} Days Left`)}
                </span>
              )}
            </div>

            <p className="font-display text-[17px] font-bold text-[#0F172A] leading-snug mt-0.5">
              {progress.facilityName}{' '}
              <span className="font-mono text-[12.5px] font-semibold text-[#64748B]">
                ({progress.passCode})
              </span>
            </p>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] mt-1">
              <span className="font-semibold text-[#0F172A] tabular-nums">
                {progress.daysRemaining} of {progress.totalDays} days remaining ·{' '}
                {progress.sessionLabel}
              </span>
              <span className="inline-flex items-center gap-1 text-[12.5px] text-[#64748B] tabular-nums">
                <CalendarDays className="w-3.5 h-3.5" />
                {t('Expires')} {progress.expiryDateLabel}
              </span>
            </div>
          </div>
        </div>

        <div
          className="w-full sm:w-auto shrink-0 self-start flex flex-col sm:flex-row sm:items-center gap-2.5"
        >
          {progress.isExpiringSoon ? (
            <DitherButton
              tone="warning"
              size="sm"
              to="/membership"
              className="w-full sm:w-auto whitespace-nowrap justify-center"
            >
              {progress.daysRemaining <= 0
                ? t('Expiring Today')
                : t(`Expiring Soon · ${progress.daysRemaining}d Left`)}
            </DitherButton>
          ) : (
            <Link
              to="/membership"
              className="btn-primary w-full sm:w-auto min-h-[44px] sm:min-h-0 !h-auto sm:!h-9 py-2.5 sm:py-0 px-3.5 sm:px-4 text-[12.5px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>{t('Renew Membership')}</span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
            </Link>
          )}

          {showReceiptLink && (
            <Link
              to="/membership/pass"
              className="btn-glass w-full sm:w-auto min-h-[44px] sm:min-h-0 !h-auto sm:!h-9 py-2.5 sm:py-0 px-3.5 text-[12.5px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <ReceiptText className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
              <span>{t('View Receipt')}</span>
            </Link>
          )}
        </div>
      </div>

      {/* Smooth Remaining-Validity Progress Bar */}
      <div className="flex flex-col gap-1.5">
        <div
          role="progressbar"
          aria-label="Track membership days remaining"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress.percentRemaining}
          className="h-2.5 w-full rounded-full bg-slate-200/80 overflow-hidden"
        >
          <div
            style={{ width: `${Math.max(progress.daysRemaining > 0 ? 4 : 0, progress.percentRemaining)}%` }}
            className={`h-full rounded-full transition-all duration-500 ${
              progress.isExpiringSoon
                ? 'bg-gradient-to-r from-amber-500 to-amber-400'
                : 'bg-gradient-to-r from-[#165DF5] via-[#3B82F6] to-emerald-500'
            }`}
          />
        </div>
        <div className="flex items-center justify-between text-[11.5px] text-[#64748B] tabular-nums">
          <span>
            {progress.durationMonths}{' '}
            {progress.durationMonths === 1 ? t('Month Plan') : t('Months Plan')}
          </span>
          <span className="font-semibold text-[#334155]">
            {progress.percentRemaining}% {t('validity remaining')}
          </span>
        </div>
      </div>
    </section>
  );
}
