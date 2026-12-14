import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  CalendarCheck2,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import type { ApiMembership, ApiSlotBooking, BackendUserRole } from '@/api/client';
import { useLanguage } from '@/context/LanguageContext';
import { computeMemberActivityInsights } from '@/utils/memberActivity';

interface MemberActivityInsightsProps {
  bookings: ApiSlotBooking[];
  memberships: ApiMembership[];
  userRole?: BackendUserRole | null;
  loading?: boolean;
}

type BarMetricMode = 'bookings' | 'hours';

function formatHoursShort(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded.toFixed(1)}h`;
}

function formatHoursLong(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  const numStr = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${numStr} ${rounded === 1 ? 'hr' : 'hrs'}`;
}

function formatInrCompact(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '₹0';
  const hasDecimals = Math.abs(amount - Math.round(amount)) > 0.005;
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  })}`;
}

export function MemberActivityInsights({
  bookings,
  memberships,
  userRole,
  loading = false,
}: MemberActivityInsightsProps) {
  const { t } = useLanguage();

  const [metricMode, setMetricMode] = useState<BarMetricMode>('bookings');
  const [activeMonthIdx, setActiveMonthIdx] = useState<number | null>(null);
  const [activeVenueCode, setActiveVenueCode] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : true,
  );

  const insights = useMemo(
    () =>
      computeMemberActivityInsights({
        bookings,
        memberships,
        userRole,
      }),
    [bookings, memberships, userRole],
  );

  const chartMax = useMemo(() => {
    const rawMax =
      metricMode === 'bookings' ? insights.maxMonthlyBookings : insights.maxMonthlyHours;
    return Math.max(1, rawMax);
  }, [metricMode, insights.maxMonthlyBookings, insights.maxMonthlyHours]);

  if (loading) {
    return (
      <section
        id="activity-insights"
        aria-label="Member Activity Insights"
        className="rounded-[24px] bg-white/85 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] animate-pulse"
      >
        <div className="h-5 w-44 rounded-lg bg-slate-200/80" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
          <div className="h-16 rounded-2xl bg-slate-100" />
          <div className="h-16 rounded-2xl bg-slate-100" />
          <div className="h-16 rounded-2xl bg-slate-100" />
        </div>
      </section>
    );
  }

  const activeBucket =
    activeMonthIdx !== null ? (insights.monthlyActivity[activeMonthIdx] ?? null) : null;

  // SVG coordinate constants for 6-Month Activity Bar Chart
  const svgWidth = 360;
  const svgHeight = 120;
  const plotTop = 18;
  const plotBottom = 114;
  const plotHeight = plotBottom - plotTop;
  const colWidth = svgWidth / 6;
  const barWidth = 22;

  return (
    <section
      id="activity-insights"
      aria-label="Member Activity Insights"
      className="rounded-[24px] bg-white/88 backdrop-blur-2xl border border-slate-200/85 p-4 sm:p-6 shadow-[0_14px_38px_-18px_rgba(15,23,42,0.1)] flex flex-col gap-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
            <Activity className="w-[18px] h-[18px]" strokeWidth={2.1} />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-[17px] sm:text-[18px] font-bold text-[#0F172A] tracking-[-0.02em] leading-tight">
              {t('Activity Insights')}
            </h2>
            <p className="text-[12px] text-[#64748B] mt-0.5 truncate">
              {t('Last 6 months · Live booking & pass summary')}
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="h-9 sm:h-8 px-3 rounded-full bg-slate-100/90 hover:bg-slate-200/70 border border-slate-200/80 text-[12px] font-semibold text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1.5 transition"
        >
          <span>
            {expanded
              ? t('Hide Charts')
              : t('Show Charts')}
          </span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* 3 Compact Micro-KPI Pills (2+1 bento on mobile, 3-up on sm+) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
        {/* Pill 1: Total Hours Booked */}
        <div className="rounded-[18px] bg-slate-50/90 border border-slate-200/80 px-2.5 sm:px-4 py-2.5 sm:py-3 flex items-center gap-2 sm:gap-3">
          <span className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white border border-slate-200/80 text-[#0F172A] flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(15,23,42,0.04)]">
            <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#165DF5]" strokeWidth={2.1} />
          </span>
          <div className="min-w-0">
            <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-[0.03em] sm:tracking-[0.05em] text-[#64748B] leading-tight">
              {t('Hours Booked')}
            </p>
            <p className="font-display text-[19px] sm:text-[20px] font-extrabold text-[#0F172A] tabular-nums leading-tight mt-0.5">
              {formatHoursShort(insights.totalHoursBooked)}
            </p>
          </div>
        </div>

        {/* Pill 2: Upcoming Active Bookings */}
        <div className="rounded-[18px] bg-[#165DF5]/[0.04] border border-[#165DF5]/15 px-2.5 sm:px-4 py-2.5 sm:py-3 flex items-center gap-2 sm:gap-3">
          <span className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white border border-[#165DF5]/20 text-[#165DF5] flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(22,93,245,0.08)]">
            <CalendarCheck2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.1} />
          </span>
          <div className="min-w-0">
            <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-[0.03em] sm:tracking-[0.05em] text-[#475569] leading-tight">
              {t('Upcoming Active')}
            </p>
            <p className="font-display text-[19px] sm:text-[20px] font-extrabold text-[#165DF5] tabular-nums leading-tight mt-0.5">
              {insights.upcomingActiveBookings}
            </p>
          </div>
        </div>

        {/* Pill 3: Role-Aware — Govt/Police Concession Saved OR Completed Sessions */}
        {insights.isGovtAccount ? (
          <div className="col-span-2 sm:col-span-1 rounded-[18px] bg-emerald-50/75 border border-emerald-200/80 px-2.5 sm:px-4 py-2.5 sm:py-3 flex items-center gap-2 sm:gap-3">
            <span className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(16,185,129,0.08)]">
              <ShieldCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.1} />
            </span>
            <div className="min-w-0">
              <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-[0.03em] sm:tracking-[0.05em] text-emerald-800/80 leading-tight">
                {t('Govt / Police Saved')}
              </p>
              <p className="font-display text-[19px] sm:text-[20px] font-extrabold text-emerald-700 tabular-nums leading-tight mt-0.5">
                {formatInrCompact(insights.concessionSavedInr)}
              </p>
            </div>
          </div>
        ) : (
          <div className="col-span-2 sm:col-span-1 rounded-[18px] bg-emerald-50/65 border border-emerald-200/75 px-2.5 sm:px-4 py-2.5 sm:py-3 flex items-center gap-2 sm:gap-3">
            <span className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(16,185,129,0.08)]">
              <CheckCircle2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.1} />
            </span>
            <div className="min-w-0">
              <p className="text-[9.5px] sm:text-[11px] font-bold uppercase tracking-[0.03em] sm:tracking-[0.05em] text-emerald-800/80 leading-tight">
                {t('Completed Sessions')}
              </p>
              <p className="font-display text-[19px] sm:text-[20px] font-extrabold text-emerald-700 tabular-nums leading-tight mt-0.5">
                {insights.completedSessions}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Expandable Visuals Area */}
      {expanded &&
        (!insights.hasActivity ? (
          <div className="rounded-[18px] bg-gradient-to-br from-slate-50/90 via-white to-[#EFF5FF]/60 border border-slate-200/80 px-5 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5">
              {/* Minimal Zero-State SVG Bar Silhouette */}
              <svg
                width="48"
                height="40"
                viewBox="0 0 48 40"
                fill="none"
                aria-hidden="true"
                className="shrink-0"
              >
                <rect x="3" y="24" width="6" height="12" rx="3" fill="#CBD5E1" />
                <rect x="13" y="16" width="6" height="20" rx="3" fill="#93C5FD" />
                <rect x="23" y="20" width="6" height="16" rx="3" fill="#CBD5E1" />
                <rect x="33" y="8" width="6" height="28" rx="3" fill="#165DF5" fillOpacity="0.8" />
              </svg>
              <div>
                <h3 className="font-display text-[15px] font-bold text-[#0F172A]">
                  {insights.pendingPaymentBookingsCount > 0
                    ? t('Confirm your pending booking to unlock insights')
                    : t('Your 6-month activity chart will appear here')}
                </h3>
                <p className="text-[12.5px] text-[#64748B] mt-0.5 leading-relaxed max-w-lg">
                  {insights.pendingPaymentBookingsCount > 0
                    ? t('Complete payment on your reserved slot below to track monthly sessions, hours booked, and venue mix.')
                    : t('Book your first hourly court or turf slot to track monthly sessions, playing hours, and favourite venues automatically.')}
                </p>
              </div>
            </div>
            <Link
              to="/bookings"
              className="btn-primary !h-9 px-4 text-[12.5px] inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap shrink-0"
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              <span>{t('Book First Slot')}</span>
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-1">
            {/* Left: 6-Month Activity Bar Chart */}
            <div className="lg:col-span-7 rounded-[18px] bg-slate-50/75 border border-slate-200/80 p-4 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[13px] font-bold text-[#0F172A] tracking-[-0.01em]">
                    {t('6-Month Activity')}
                  </h3>
                  <p className="text-[11.5px] text-[#64748B]">
                    {activeBucket ? (
                      <span className="font-semibold text-[#165DF5] tabular-nums">
                        {activeBucket.fullLabel} · {activeBucket.bookingsCount}{' '}
                        {activeBucket.bookingsCount === 1 ? 'session' : 'sessions'} ·{' '}
                        {formatHoursLong(activeBucket.hoursBooked)}
                      </span>
                    ) : (
                      t('Tap or hover any bar for exact sessions & hours')
                    )}
                  </p>
                </div>

                {/* Bookings / Hours Compact Toggle */}
                <div
                  role="group"
                  aria-label="Chart metric mode"
                  className="inline-flex items-center p-0.5 rounded-full bg-white border border-slate-200/90 text-[11px] font-semibold"
                >
                  <button
                    type="button"
                    onClick={() => setMetricMode('bookings')}
                    className={`px-3 py-1.5 rounded-full transition ${
                      metricMode === 'bookings'
                        ? 'bg-[#165DF5] text-white shadow-sm'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {t('Bookings')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMetricMode('hours')}
                    className={`px-3 py-1.5 rounded-full transition ${
                      metricMode === 'hours'
                        ? 'bg-[#165DF5] text-white shadow-sm'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {t('Hours')}
                  </button>
                </div>
              </div>

              {/* Responsive Custom SVG Bar Chart with Edge-Clamped Tooltip */}
              <div className="relative pt-1">
                {activeBucket && activeMonthIdx !== null && (
                  <div
                    role="tooltip"
                    style={
                      activeMonthIdx === 0
                        ? { left: 0 }
                        : activeMonthIdx === 1
                          ? { left: '6%' }
                          : activeMonthIdx === 4
                            ? { right: '6%' }
                            : activeMonthIdx === 5
                              ? { right: 0 }
                              : { left: `${((activeMonthIdx + 0.5) / 6) * 100}%` }
                    }
                    className={`pointer-events-none absolute -top-1 z-10 px-2.5 py-1.5 rounded-xl bg-[#0F172A] text-white shadow-[0_10px_24px_-8px_rgba(15,23,42,0.45)] whitespace-nowrap text-[11px] leading-tight ${
                      activeMonthIdx === 2 || activeMonthIdx === 3 ? '-translate-x-1/2' : ''
                    }`}
                  >
                    <p className="font-bold text-white">{activeBucket.fullLabel}</p>
                    <p className="text-slate-300 tabular-nums mt-0.5">
                      {activeBucket.bookingsCount}{' '}
                      {activeBucket.bookingsCount === 1 ? 'session' : 'sessions'} ·{' '}
                      {formatHoursLong(activeBucket.hoursBooked)}
                    </p>
                  </div>
                )}

                <svg
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  className="w-full h-[124px] overflow-visible select-none"
                  role="img"
                  aria-label={`6-month ${metricMode} bar chart`}
                >
                  <defs>
                    <linearGradient id="kcpBarGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#3B82F6" />
                      <stop offset="100%" stopColor="#165DF5" />
                    </linearGradient>
                    <linearGradient id="kcpBarGradActive" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#165DF5" />
                      <stop offset="100%" stopColor="#0F49C7" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal subtle grid lines */}
                  {[0, 0.5, 1].map((ratio) => {
                    const y = plotBottom - ratio * plotHeight;
                    return (
                      <line
                        key={ratio}
                        x1={8}
                        x2={svgWidth - 8}
                        y1={y}
                        y2={y}
                        stroke={ratio === 0 ? '#CBD5E1' : '#E2E8F0'}
                        strokeWidth={1}
                        strokeDasharray={ratio === 0 ? undefined : '3 4'}
                      />
                    );
                  })}

                  {/* Bars & Interactive Focusable Columns */}
                  {insights.monthlyActivity.map((bucket, idx) => {
                    const val =
                      metricMode === 'bookings' ? bucket.bookingsCount : bucket.hoursBooked;
                    const centerX = idx * colWidth + colWidth / 2;
                    const isFocused = activeMonthIdx === idx;
                    const barHeight =
                      val > 0 ? Math.max(12, Math.round((val / chartMax) * (plotHeight - 4))) : 4;
                    const barY = plotBottom - barHeight;
                    const valueLabel =
                      metricMode === 'bookings'
                        ? String(bucket.bookingsCount)
                        : formatHoursShort(bucket.hoursBooked);

                    return (
                      <g
                        key={bucket.monthKey}
                        tabIndex={0}
                        role="button"
                        aria-label={`${bucket.fullLabel}: ${bucket.bookingsCount} ${
                          bucket.bookingsCount === 1 ? 'session' : 'sessions'
                        }, ${formatHoursLong(bucket.hoursBooked)}`}
                        onPointerEnter={(e) => {
                          if (e.pointerType === 'mouse') setActiveMonthIdx(idx);
                        }}
                        onPointerLeave={(e) => {
                          if (e.pointerType === 'mouse') {
                            setActiveMonthIdx((prev) => (prev === idx ? null : prev));
                          }
                        }}
                        onClick={() =>
                          setActiveMonthIdx((prev) => (prev === idx ? null : idx))
                        }
                        onFocus={() => setActiveMonthIdx(idx)}
                        onBlur={() => setActiveMonthIdx((prev) => (prev === idx ? null : prev))}
                        className="cursor-pointer outline-none focus:outline-none"
                      >
                        {/* Subtle column hover highlight */}
                        <rect
                          x={idx * colWidth + 6}
                          y={plotTop - 4}
                          width={colWidth - 12}
                          height={plotHeight + 10}
                          rx={10}
                          fill={isFocused ? '#165DF5' : 'transparent'}
                          fillOpacity={isFocused ? 0.06 : 0}
                        />

                        {/* Slim vertical bar */}
                        <rect
                          x={centerX - barWidth / 2}
                          y={barY}
                          width={barWidth}
                          height={barHeight}
                          rx={val > 0 ? 6 : 2}
                          fill={
                            val === 0
                              ? '#E2E8F0'
                              : isFocused
                                ? 'url(#kcpBarGradActive)'
                                : 'url(#kcpBarGrad)'
                          }
                          className="transition-all duration-200"
                        />

                        {/* Value caption above active/non-zero bars */}
                        {val > 0 && (
                          <text
                            x={centerX}
                            y={barY - 5}
                            textAnchor="middle"
                            fontSize="12"
                            fontWeight={isFocused ? '700' : '600'}
                            fill={isFocused ? '#165DF5' : '#475569'}
                          >
                            {valueLabel}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>

                <div className="grid grid-cols-6 mt-1.5 text-center">
                  {insights.monthlyActivity.map((bucket, idx) => {
                    const isFocused = activeMonthIdx === idx;
                    return (
                      <button
                        key={bucket.monthKey}
                        type="button"
                        onPointerEnter={(e) => {
                          if (e.pointerType === 'mouse') setActiveMonthIdx(idx);
                        }}
                        onPointerLeave={(e) => {
                          if (e.pointerType === 'mouse') {
                            setActiveMonthIdx((prev) => (prev === idx ? null : prev));
                          }
                        }}
                        onClick={() =>
                          setActiveMonthIdx((prev) => (prev === idx ? null : idx))
                        }
                        className={`py-1 text-[11px] leading-none transition-colors ${
                          isFocused
                            ? 'font-bold text-[#0F172A]'
                            : 'font-semibold text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {bucket.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right: Venue Mix Strip */}
            <div className="lg:col-span-5 rounded-[18px] bg-slate-50/75 border border-slate-200/80 p-4 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-bold text-[#0F172A] tracking-[-0.01em]">
                    {t('Venue Mix')}
                  </h3>
                  <span className="text-[11.5px] font-semibold text-[#64748B] tabular-nums">
                    {insights.totalConfirmedBookings}{' '}
                    {insights.totalConfirmedBookings === 1
                      ? t('session')
                      : t('sessions')}
                  </span>
                </div>
                <p className="text-[11.5px] text-[#64748B] mt-0.5">
                  {t('Share of confirmed bookings across complex venues')}
                </p>

                {/* Single Horizontal Segmented Progress Bar */}
                <div
                  role="img"
                  aria-label="Booking share across venues"
                  className="mt-4 h-3 w-full rounded-full bg-slate-200/75 overflow-hidden flex gap-[2px] p-[1px]"
                >
                  {insights.venueMix.map((venue) => {
                    const isHighlighted =
                      activeVenueCode === null || activeVenueCode === venue.facilityCode;
                    return (
                      <div
                        key={venue.facilityCode}
                        style={{
                          width: `${Math.max(4, venue.percentage)}%`,
                          backgroundColor: venue.color,
                          opacity: isHighlighted ? 1 : 0.35,
                        }}
                        title={`${venue.shortLabel}: ${venue.bookingsCount} (${venue.percentage}%)`}
                        onPointerEnter={(e) => {
                          if (e.pointerType === 'mouse') setActiveVenueCode(venue.facilityCode);
                        }}
                        onPointerLeave={(e) => {
                          if (e.pointerType === 'mouse') setActiveVenueCode(null);
                        }}
                        onClick={() =>
                          setActiveVenueCode((prev) =>
                            prev === venue.facilityCode ? null : venue.facilityCode,
                          )
                        }
                        className="h-full first:rounded-l-full last:rounded-r-full transition-all duration-200 cursor-pointer"
                      />
                    );
                  })}
                </div>
              </div>

              {/* Minimal Legend Dots */}
              <ul className="flex flex-col gap-2">
                {insights.venueMix.map((venue) => {
                  const isActive = activeVenueCode === venue.facilityCode;
                  return (
                    <li
                      key={venue.facilityCode}
                      onPointerEnter={(e) => {
                        if (e.pointerType === 'mouse') setActiveVenueCode(venue.facilityCode);
                      }}
                      onPointerLeave={(e) => {
                        if (e.pointerType === 'mouse') setActiveVenueCode(null);
                      }}
                      onClick={() =>
                        setActiveVenueCode((prev) =>
                          prev === venue.facilityCode ? null : venue.facilityCode,
                        )
                      }
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[12.5px] transition-colors cursor-pointer ${
                        isActive ? 'bg-white shadow-sm' : 'hover:bg-white/70'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: venue.color }}
                        />
                        <span className="font-semibold text-[#0F172A] truncate">
                          {venue.shortLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="text-[11.5px] text-[#64748B]">
                          {venue.bookingsCount} · {formatHoursShort(venue.hoursBooked)}
                        </span>
                        <span className="font-bold text-[#0F172A] w-11 text-right">
                          {Math.round(venue.percentage)}%
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ))}
    </section>
  );
}
