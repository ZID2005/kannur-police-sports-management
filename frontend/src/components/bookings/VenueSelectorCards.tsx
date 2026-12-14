import { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronDown,
  Clock,
  Footprints,
  Info,
  ShieldCheck,
  Trophy,
  Users,
  Wrench,
} from 'lucide-react';
import { MaterialIcon } from '@/components/ui/MaterialIcon';
import { useLanguage } from '@/context/LanguageContext';
import type { BookingCourtOption, BookingVenue } from '@/types/bookings';
import { formatGstBadgeLabel } from '@/utils/gstCalc';

export type ParadeActivityMode = 'FOOTBALL' | 'WALKING_TRACK' | 'ATHLETIC_MEET';
export type BadmintonActivityMode = 'REGULAR' | 'TOURNAMENT_HIRE';

interface VenueSelectorCardsProps {
  venues: BookingVenue[];
  selectedVenueId: string;
  selectedCourtId: BookingCourtOption['id'];
  onSelectVenue: (venueId: string) => void;
  onSelectCourt: (courtId: BookingCourtOption['id']) => void;
  paradeActivityMode?: ParadeActivityMode;
  onSelectParadeActivityMode?: (mode: ParadeActivityMode) => void;
  badmintonActivityMode?: BadmintonActivityMode;
  onSelectBadmintonActivityMode?: (mode: BadmintonActivityMode) => void;
  turfRateSummaryText?: string | null;
  badmintonRateSummaryText?: string | null;
  selectedSlotPartitionRates?: { fullRate: number; halfRate: number } | null;
}

export function VenueSelectorCards({
  venues,
  selectedVenueId,
  selectedCourtId,
  onSelectVenue,
  onSelectCourt,
  paradeActivityMode = 'FOOTBALL',
  onSelectParadeActivityMode,
  badmintonActivityMode = 'REGULAR',
  onSelectBadmintonActivityMode,
  turfRateSummaryText = null,
  badmintonRateSummaryText = null,
  selectedSlotPartitionRates = null,
}: VenueSelectorCardsProps) {
  const { t } = useLanguage();
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const activeVenue = venues.find((v) => v.id === selectedVenueId) ?? venues[0];
  if (!activeVenue) return null;

  const isUnavailable = activeVenue.operationalStatus !== 'ACTIVE';

  const paradeHeaderCopy = (() => {
    if (activeVenue.code !== 'FOOTBALL_GROUND') return null;
    const meetPub = (activeVenue.athleticMeetPublicRate ?? 15000).toLocaleString('en-IN');
    const meetGov = (activeVenue.athleticMeetGovtRate ?? 7500).toLocaleString('en-IN');

    if (paradeActivityMode === 'WALKING_TRACK') {
      return {
        rateBannerText: t('6-Month Track Pass · Shared Track Access'),
        policyBadge: t('Shared Track'),
        operatingHoursText: t('Morning 5:30 AM – 9:00 AM & Evening 6:00 PM – 9:00 PM (Closed Fridays until 10:00 AM)'),
      };
    }

    if (paradeActivityMode === 'ATHLETIC_MEET') {
      const meetGstPct = activeVenue.athleticMeetGstRate ?? activeVenue.gstRate ?? 18;
      const meetGstBadge = formatGstBadgeLabel(meetGstPct, activeVenue.gstMode);
      return {
        rateBannerText: t('Full Day Event Hire · 9:00 AM – 6:00 PM'),
        policyBadge: t('Full-Day Event'),
        operatingHoursText: t(`Public ₹${meetPub}/day (${meetGstBadge} + ₹5,000 deposit) • Govt ₹${meetGov}/day (${meetGstBadge} + ₹2,500 deposit)`),
      };
    }

    return {
      rateBannerText: activeVenue.rateBannerText,
      policyBadge: t(`Max ${activeVenue.dailyUserHourCap} hrs/day`),
      operatingHoursText: t(`Operating Hours: 6:00 AM – 10:00 PM (Closed Fridays until 10:00 AM) • Max ${activeVenue.dailyUserHourCap} hrs/day`),
    };
  })();

  const badmintonHeaderCopy = (() => {
    if (activeVenue.code !== 'BADMINTON_COURT') return null;
    const pubTourn = (activeVenue.tournamentPublicRate ?? 3000).toLocaleString('en-IN');
    const govTourn = (activeVenue.tournamentGovtRate ?? 2000).toLocaleString('en-IN');
    const tournGstBadge = formatGstBadgeLabel(
      activeVenue.tournamentGstRate ?? activeVenue.gstRate ?? 18,
      activeVenue.gstMode,
    );

    if (badmintonActivityMode === 'TOURNAMENT_HIRE') {
      return {
        rateBannerText: t(`Tournament Hire: ₹${pubTourn} Public / ₹${govTourn} Govt · ${tournGstBadge}`),
        policyBadge: t('Up to 4 Hours · No Admission Fee'),
        operatingHoursText: t('Up to 4 Hours · Dedicated Window 11:00 AM – 5:30 PM (No Admission Fee)'),
      };
    }

    return {
      rateBannerText: badmintonRateSummaryText || activeVenue.rateBannerText,
      policyBadge: t('90-Min Batches · 8–10 Members'),
      operatingHoursText: t('90-Min Batches (8–10 members) · Morning 5:00–11:00 AM & Evening 5:30–10:00 PM'),
    };
  })();

  const turfHeaderCopy = (() => {
    if (activeVenue.code !== 'POLICE_TURF') return null;
    return {
      rateBannerText: turfRateSummaryText || activeVenue.rateBannerText,
      policyBadge: t('Full or Half Court'),
      operatingHoursText: activeVenue.operatingHoursText,
    };
  })();

  const displayedRateBannerText =
    paradeHeaderCopy?.rateBannerText ??
    badmintonHeaderCopy?.rateBannerText ??
    turfHeaderCopy?.rateBannerText ??
    activeVenue.rateBannerText;
  const displayedPolicyBadge =
    paradeHeaderCopy?.policyBadge ??
    badmintonHeaderCopy?.policyBadge ??
    turfHeaderCopy?.policyBadge ??
    activeVenue.policyBadge;
  const displayedOperatingHoursText =
    paradeHeaderCopy?.operatingHoursText ??
    badmintonHeaderCopy?.operatingHoursText ??
    turfHeaderCopy?.operatingHoursText ??
    activeVenue.operatingHoursText;

  return (
    <div className="flex flex-col gap-4">
      {/* 1. Dynamic Venue Selector Cards (supports 3 core + any Admin-added hourly venues) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {venues.map((venue, index) => {
          const isSelected = venue.id === activeVenue.id;
          const isMaintenance = venue.operationalStatus === 'MAINTENANCE';
          const isClosed = venue.operationalStatus === 'CLOSED';
          const venueUnavailable = isMaintenance || isClosed;

          return (
            <button
              key={venue.id}
              type="button"
              onClick={() => onSelectVenue(venue.id)}
              style={{ animationDelay: `${60 + index * 45}ms` }}
              className={`bookings-rise group relative flex items-center p-3 rounded-[20px] text-left transition-all duration-300 active:scale-[0.99] ${
                isSelected
                  ? venueUnavailable
                    ? 'bg-white border border-amber-400/90 ring-2 ring-amber-200/70 shadow-[0_14px_34px_-14px_rgba(245,158,11,0.25)]'
                    : 'bg-white border border-[#165DF5]/70 ring-2 ring-[#165DF5]/20 shadow-[0_14px_34px_-14px_rgba(22,93,245,0.24)]'
                  : 'bg-white/75 backdrop-blur-xl border border-slate-200/85 hover:bg-white hover:border-slate-300/90 hover:-translate-y-0.5 shadow-[0_6px_18px_-10px_rgba(15,23,42,0.08)]'
              }`}
            >
              {/* Venue Thumbnail or Custom Venue Gradient Tile */}
              <div className="relative w-[84px] h-[84px] rounded-[14px] overflow-hidden shrink-0 bg-gradient-to-br from-[#165DF5] via-[#1D4ED8] to-[#0F172A]">
                {venue.imageUrl ? (
                  <img
                    alt={venue.imageAlt}
                    className={`w-full h-full object-cover object-center transition-transform duration-500 ease-out group-hover:scale-[1.07] ${
                      venueUnavailable ? 'grayscale-[35%] opacity-85' : ''
                    }`}
                    src={venue.imageUrl}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-white/90">
                    <Building2 className="w-8 h-8" strokeWidth={1.7} />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/60 via-transparent to-transparent" />
                <span
                  className={`absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold tracking-[0.06em] uppercase backdrop-blur-md ${
                    isSelected && !venueUnavailable
                      ? 'bg-[#165DF5] text-white shadow-sm'
                      : 'bg-slate-900/75 text-white/95'
                  }`}
                >
                  {venue.badge}
                </span>
              </div>

              {/* Venue Copy */}
              <div className="flex flex-col justify-center ml-3.5 min-w-0 flex-1 pr-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[16px] font-bold text-[#0F172A] tracking-[-0.02em] truncate">
                    {venue.name}
                  </span>
                  {isSelected && (
                    <span
                      className={`bookings-pop w-5 h-5 rounded-full text-white flex items-center justify-center shrink-0 shadow-sm ${
                        venueUnavailable ? 'bg-amber-500' : 'bg-[#165DF5]'
                      }`}
                    >
                      <Check className="w-3 h-3" strokeWidth={3} />
                    </span>
                  )}
                </div>

                <p className="text-[12px] text-[#64748B] truncate mt-0.5">
                  {venue.subtitle}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  {isMaintenance ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10.5px] font-bold">
                      <Wrench className="w-3 h-3" />
                      {t('Under Maintenance')}
                    </span>
                  ) : isClosed ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[10.5px] font-bold">
                      <AlertTriangle className="w-3 h-3" />
                      {t('Closed')}
                    </span>
                  ) : (
                    <span
                      className={`text-[12.5px] font-semibold tabular-nums ${
                        isSelected ? 'text-[#165DF5]' : 'text-[#334155]'
                      }`}
                    >
                      {venue.priceLabel}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Operational Notice Banner when selected venue is Maintenance or Closed */}
      {isUnavailable && (
        <div
          role="status"
          className={`rounded-[18px] px-4 py-3.5 border flex items-start gap-3 ${
            activeVenue.operationalStatus === 'MAINTENANCE'
              ? 'bg-amber-50/95 border-amber-200 text-amber-900'
              : 'bg-rose-50/95 border-rose-200 text-rose-900'
          }`}
        >
          {activeVenue.operationalStatus === 'MAINTENANCE' ? (
            <Wrench className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="text-[13.5px] leading-snug">
            <p className="font-bold">
              {activeVenue.operationalStatus === 'MAINTENANCE'
                ? t(`${activeVenue.name} is currently under maintenance`)
                : t(`${activeVenue.name} is currently closed`)}
            </p>
            <p className="text-[12.5px] opacity-90 mt-0.5">
              {t('New slot bookings are temporarily paused by Kannur City Police Sports Administration. Please select another active facility above.')}
            </p>
          </div>
        </div>
      )}

      {/* 2. Selected Venue Policy & Court Configuration Strip */}
      <div
        style={{ animationDelay: '200ms' }}
        className="bookings-rise relative w-full rounded-[20px] bg-white/85 backdrop-blur-2xl border border-slate-200/85 px-4 py-4 md:px-5 md:py-4 shadow-[0_12px_32px_-16px_rgba(15,23,42,0.08)] flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4"
      >
        {/* Left: Rate & Operating Hours */}
        <div className="flex flex-col gap-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-2xl bg-[#165DF5]/10 text-[#0F50DC] text-[12px] font-semibold tracking-[-0.005em] tabular-nums">
              {displayedRateBannerText}
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200/70 text-[#475569] text-[11.5px] font-medium">
              <ShieldCheck className="w-3.5 h-3.5 text-[#64748B]" />
              {displayedPolicyBadge}
            </span>
          </div>
          <div className="flex items-start sm:items-center gap-2 text-[#475569] text-[13px] leading-snug mt-0.5">
            <Clock className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5 sm:mt-0" strokeWidth={2} />
            <span>{displayedOperatingHoursText}</span>
          </div>
        </div>

        {/* Right: Segmented Activity Mode / Court Partition Selector */}
        {activeVenue.code === 'FOOTBALL_GROUND' && onSelectParadeActivityMode ? (
          <div
            role="radiogroup"
            aria-label="Parade Ground Activity Mode"
            className={`grid grid-cols-1 sm:grid-cols-3 items-center gap-1 bg-slate-100/90 border border-slate-200/80 p-1 rounded-[14px] shrink-0 self-stretch lg:self-auto ${
              isUnavailable ? 'opacity-60 pointer-events-none' : ''
            }`}
          >
            {(
              [
                {
                  id: 'FOOTBALL' as const,
                  title: t('Football Ground'),
                  sub: t('Hourly Booking'),
                  icon: 'soccer',
                },
                {
                  id: 'WALKING_TRACK' as const,
                  title: t('Walking & Track'),
                  sub: t('6-Month Pass'),
                  icon: 'track',
                },
                {
                  id: 'ATHLETIC_MEET' as const,
                  title: t('Athletic Meet'),
                  sub: t('Full Day · 9 AM–6 PM'),
                  icon: 'trophy',
                },
              ] as const
            ).map((opt) => {
              const isChecked = paradeActivityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={isUnavailable}
                  onClick={() => onSelectParadeActivityMode(opt.id)}
                  className={`min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-[10px] flex items-center justify-center sm:justify-start gap-2 text-left transition-all duration-200 ${
                    isChecked
                      ? 'bg-[#165DF5] text-white shadow-[0_4px_12px_rgba(22,93,245,0.28)]'
                      : 'text-[#475569] hover:text-[#0F172A] hover:bg-white/70'
                  }`}
                >
                  {opt.icon === 'soccer' ? (
                    <MaterialIcon name="sports_soccer" className="text-[16px] shrink-0" />
                  ) : opt.icon === 'track' ? (
                    <Footprints className="w-4 h-4 shrink-0" />
                  ) : (
                    <Trophy className="w-4 h-4 shrink-0" />
                  )}
                  <span className="flex flex-col leading-tight">
                    <span className="text-[12px] font-bold whitespace-nowrap">{opt.title}</span>
                    <span
                      className={`text-[10px] font-medium whitespace-nowrap ${
                        isChecked ? 'text-blue-100' : 'text-[#64748B]'
                      }`}
                    >
                      {opt.sub}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : activeVenue.code === 'BADMINTON_COURT' && onSelectBadmintonActivityMode ? (
          <div
            role="radiogroup"
            aria-label="Badminton Court Activity Mode"
            className={`grid grid-cols-2 items-center gap-1 bg-slate-100/90 border border-slate-200/80 p-1 rounded-[14px] shrink-0 self-stretch lg:self-auto ${
              isUnavailable ? 'opacity-60 pointer-events-none' : ''
            }`}
          >
            {(
              [
                {
                  id: 'REGULAR' as const,
                  title: t('90-Min Batches'),
                  sub: t('Monthly Pass'),
                  icon: 'users',
                },
                {
                  id: 'TOURNAMENT_HIRE' as const,
                  title: t('Tournament Hire'),
                  sub: t('Up to 4 Hours'),
                  icon: 'trophy',
                },
              ] as const
            ).map((opt) => {
              const isChecked = badmintonActivityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={isUnavailable}
                  onClick={() => onSelectBadmintonActivityMode(opt.id)}
                  className={`min-h-[44px] px-2 sm:px-3 py-1.5 rounded-[10px] flex items-center justify-center sm:justify-start gap-1.5 sm:gap-2 text-left transition-all duration-200 min-w-0 ${
                    isChecked
                      ? 'bg-[#165DF5] text-white shadow-[0_4px_12px_rgba(22,93,245,0.28)]'
                      : 'text-[#475569] hover:text-[#0F172A] hover:bg-white/70'
                  }`}
                >
                  {opt.icon === 'users' ? (
                    <Users className="w-4 h-4 shrink-0" />
                  ) : (
                    <Trophy className="w-4 h-4 shrink-0" />
                  )}
                  <span className="flex flex-col leading-tight min-w-0">
                    <span className="text-[11.5px] sm:text-[12px] font-bold leading-tight sm:whitespace-nowrap">{opt.title}</span>
                    <span
                      className={`text-[10px] font-medium leading-tight sm:whitespace-nowrap ${
                        isChecked ? 'text-blue-100' : 'text-[#64748B]'
                      }`}
                    >
                      {opt.sub}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div
            className={`grid ${
              activeVenue.courtOptions.length > 1 ? 'grid-cols-3' : 'grid-cols-1'
            } sm:flex sm:flex-nowrap items-center gap-1 bg-slate-100/90 border border-slate-200/80 p-1 rounded-[14px] shrink-0 self-stretch lg:self-auto ${
              isUnavailable ? 'opacity-60 pointer-events-none' : ''
            }`}
          >
            {activeVenue.courtOptions.map((court) => {
              const isChecked = court.id === selectedCourtId;
              const isPoliceTurf = activeVenue.code === 'POLICE_TURF';
              const isHalfPartition = court.partition === 'HALF_A' || court.partition === 'HALF_B';
              const dynamicSlotRate = isPoliceTurf
                ? selectedSlotPartitionRates
                  ? isHalfPartition
                    ? selectedSlotPartitionRates.halfRate
                    : selectedSlotPartitionRates.fullRate
                  : null
                : court.hourlyRate;

              const cleanNoPriceLabel =
                court.partition === 'HALF_A'
                  ? 'Half A (5s)'
                  : court.partition === 'HALF_B'
                    ? 'Half B (5s)'
                    : 'Full Court (7s)';
              const baseCourtTitle =
                court.partition === 'HALF_A'
                  ? 'Half A'
                  : court.partition === 'HALF_B'
                    ? 'Half B'
                    : 'Full Court';

              const desktopLabel = isPoliceTurf
                ? dynamicSlotRate !== null
                  ? `${baseCourtTitle} • ₹${dynamicSlotRate.toLocaleString('en-IN')}/hr`
                  : cleanNoPriceLabel
                : court.label;
              const mobileShortLabel =
                isPoliceTurf && dynamicSlotRate === null ? cleanNoPriceLabel : baseCourtTitle;
              const mobileRateLabel =
                dynamicSlotRate !== null ? `₹${dynamicSlotRate.toLocaleString('en-IN')}/hr` : null;

              return (
                <label key={court.id} className="cursor-pointer sm:flex-initial min-w-0">
                  <input
                    checked={isChecked}
                    disabled={isUnavailable}
                    onChange={() => onSelectCourt(court.id)}
                    className="sr-only peer"
                    name="court_type"
                    type="radio"
                    value={court.id}
                  />
                  <span className="min-h-[44px] sm:h-10 px-2 sm:px-3.5 py-1.5 sm:py-0 rounded-[10px] flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 text-[12px] sm:text-[13px] font-semibold text-[#475569] hover:text-[#0F172A] peer-checked:bg-[#165DF5] peer-checked:text-white peer-checked:shadow-[0_4px_12px_rgba(22,93,245,0.28)] transition-all duration-200 sm:whitespace-nowrap tabular-nums text-center">
                    <MaterialIcon name={court.icon} className="hidden sm:inline-block text-[16px]" />
                    <span className="sm:hidden leading-tight">{mobileShortLabel}</span>
                    {mobileRateLabel && (
                      <span className="sm:hidden text-[10.5px] font-medium opacity-90 leading-tight">
                        {mobileRateLabel}
                      </span>
                    )}
                    <span className="hidden sm:inline">{desktopLabel}</span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Single-Line Indoor Badminton Court Rules Strip */}
      {activeVenue.code === 'BADMINTON_COURT' && (
        <div className="bookings-rise rounded-[16px] bg-gradient-to-r from-[#EFF5FF] via-white to-[#F8FAFC] border border-[#DCE8FE] px-4 py-2.5 shadow-[0_6px_18px_-12px_rgba(22,93,245,0.16)] flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[#1E293B] text-[12.5px] font-medium min-w-0">
              <Info className="w-4 h-4 text-[#165DF5] shrink-0" />
              <span className="leading-snug">
                {t(
                  `Court 1 reserved free for Police Staff · Court 2 for Public/Govt · ${formatGstBadgeLabel(
                    activeVenue.gstRate ?? activeVenue.courtOptions[0]?.gstRate ?? 18,
                    activeVenue.gstMode,
                  )}`,
                )}
              </span>
            </div>
            <button
              type="button"
              aria-expanded={rulesExpanded}
              onClick={() => setRulesExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-full bg-white hover:bg-[#EFF5FF] border border-slate-200/90 hover:border-[#165DF5]/40 text-[#0F50DC] text-[11.5px] font-semibold transition shrink-0"
            >
              <span>{t('Court Rules')}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  rulesExpanded ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
          {rulesExpanded && (
            <div className="pt-2 border-t border-slate-200/75 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#475569]">
              {[
                t('Non-marking shoes mandatory'),
                t('No floor markings or tape'),
                t('Monthly rent payable by 5th of every month'),
                t('Under-18 requires written guardian consent'),
                t('Bring own rackets & shuttles'),
              ].map((rule) => (
                <span
                  key={rule}
                  className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-white border border-slate-200/80 text-[#334155] font-medium"
                >
                  {rule}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
