import { Link } from 'react-router-dom';
import { ArrowUpRight, CalendarCheck2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import type { HomeActivitySummary } from '@/types/home';

interface ActivitySummaryCardProps {
  summary: HomeActivitySummary;
  animationDelayMs?: number;
  loading?: boolean;
}

export function ActivitySummaryCard({
  summary,
  animationDelayMs = 320,
  loading = false,
}: ActivitySummaryCardProps) {
  const { t } = useLanguage();

  const translateStatLabel = (id: string, fallback: string) => {
    if (id === 'bookings') return t('Bookings');
    if (id === 'hours-played') return t('Hours booked');
    if (id === 'coming-up') return t('Coming up');
    return fallback;
  };

  return (
    <div
      style={{ animationDelay: `${animationDelayMs}ms` }}
      className="animate-fade-rise col-span-1 sm:col-span-2 lg:col-span-1 lg:col-start-3 lg:row-start-2 liquid-glass rounded-[28px] md:rounded-[32px] p-5 md:p-6 flex flex-col justify-between border border-white/90 shadow-[0_16px_38px_-16px_rgba(31,111,255,0.12)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#0053CD]">
            <CalendarCheck2 className="w-3.5 h-3.5" />
            {t(summary.periodLabel)}
          </span>
          <h3 className="font-display text-[19px] md:text-[21px] font-bold text-[#111418] tracking-[-0.02em] mt-1 leading-tight">
            {t(summary.title)}
          </h3>
        </div>
        <Link
          to="/my-bookings"
          className="text-[12.5px] font-semibold text-[#1F6FFF] hover:text-[#0053CD] inline-flex items-center gap-0.5 bg-[#1F6FFF]/10 hover:bg-[#1F6FFF]/15 px-3 py-1.5 rounded-full transition whitespace-nowrap"
        >
          <span>{t('My Bookings')}</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Inset Glass Stat Tiles */}
      <div className="grid grid-cols-3 gap-2.5 mt-4 md:mt-0">
        {summary.stats.map((stat) => (
          <div
            key={stat.id}
            className="min-w-0 rounded-[18px] bg-white/75 border border-white/90 px-2 sm:px-3 py-3 flex flex-col justify-start gap-1.5 shadow-[0_4px_14px_-6px_rgba(15,23,42,0.06)]"
          >
            <p
              className={`font-display text-[28px] md:text-[32px] font-bold text-[#111418] leading-none tracking-[-0.03em] tabular-nums ${
                loading ? 'animate-pulse motion-reduce:animate-none text-slate-400' : ''
              }`}
            >
              {loading ? '—' : stat.value}
            </p>
            <p className="text-[11.5px] md:text-[12px] font-medium text-[#6B7280] leading-tight">
              {translateStatLabel(stat.id, stat.label)}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
