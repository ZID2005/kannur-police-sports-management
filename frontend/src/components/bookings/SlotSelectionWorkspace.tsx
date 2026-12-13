import { useRef, type ReactNode } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Info,
  Lock,
  Moon,
  RotateCcw,
  ShieldAlert,
  Sun,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AvailabilityDayStatus,
  BackendUserRole,
  FacilityOperationalStatus,
} from '@/api/client';
import { DotMatrix } from '@/components/ui/DotMatrix';
import { useLanguage } from '@/context/LanguageContext';
import type {
  BookingDateOption,
  BookingPortalMeta,
  BookingTimeSlot,
} from '@/types/bookings';

interface SlotSelectionWorkspaceProps {
  meta: BookingPortalMeta;
  venueCode?: string;
  venueName: string;
  venueOperationalStatus: FacilityOperationalStatus;
  loadingSlots?: boolean;
  loadingSummary?: boolean;
  slotsError?: string | null;
  onRetryLoad?: () => void;
  dailyCapInfo?: { usedHours: number; capHours: number } | null;
  maxDurationHours?: number;
  remainingDailyHours?: number;
  selectedDurationHours?: number;
  onSelectDuration?: (hours: number) => void;
  showDurationSelector?: boolean;
  userRole?: BackendUserRole | null;
  customWorkspaceContent?: ReactNode;
  dates: BookingDateOption[];
  selectedDateId: string;
  minDateIso: string;
  tomorrowIso?: string;
  onSelectDate: (dateId: string) => void;
  slots: BookingTimeSlot[];
  selectedSlotId: string;
  selectedSlotIds?: Set<string>;
  validStartSlotIds?: Set<string>;
  onSelectSlot: (slotId: string) => void;
  hourlyRate: number;
  preferredTimeHint?: string | null;
  onDismissPreferredTimeHint?: () => void;
}

function addDaysToIso(isoDate: string, delta: number): string {
  const dt = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  dt.setDate(dt.getDate() + delta);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTime12hSimple(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function formatShortCustomDate(isoDate: string): string {
  const dt = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
  });
}

function getAvailabilityDotClasses(
  status: AvailabilityDayStatus | undefined,
  isSelected: boolean,
): string {
  switch (status) {
    case 'FILLING_FAST':
      return isSelected ? 'bg-amber-300 ring-2 ring-amber-200/40' : 'bg-amber-500';
    case 'FULL':
      return isSelected ? 'bg-rose-300 ring-2 ring-rose-200/40' : 'bg-rose-500';
    case 'UNAVAILABLE':
      return isSelected ? 'bg-slate-300' : 'bg-slate-400';
    case 'OPEN':
    default:
      return isSelected ? 'bg-emerald-300 ring-2 ring-emerald-200/40' : 'bg-emerald-500';
  }
}

function getAvailabilityTextClasses(
  status: AvailabilityDayStatus | undefined,
  isSelected: boolean,
): string {
  if (isSelected) return 'text-white/95';
  switch (status) {
    case 'FILLING_FAST':
      return 'text-amber-700';
    case 'FULL':
      return 'text-rose-600';
    case 'UNAVAILABLE':
      return 'text-[#64748B]';
    case 'OPEN':
    default:
      return 'text-emerald-700';
  }
}

function getMemberTierPillClasses(tierLabel: string | null, isSelected: boolean): string {
  if (isSelected) {
    return 'bg-white/20 text-white border border-white/25';
  }
  const lower = (tierLabel ?? '').toLowerCase();
  if (lower.includes('prime') || lower.includes('floodlight') || lower.includes('evening')) {
    return 'bg-indigo-50 text-indigo-700 border border-indigo-200/80';
  }
  if (lower.includes('off-peak') || lower.includes('off peak') || lower.includes('afternoon')) {
    return 'bg-emerald-50 text-emerald-700 border border-emerald-200/80';
  }
  if (lower.includes('morning')) {
    return 'bg-amber-50 text-amber-800 border border-amber-200/80';
  }
  return 'bg-[#EFF5FF] text-[#165DF5] border border-[#DCE8FE]';
}

export function SlotSelectionWorkspace({
  meta,
  venueCode,
  venueName,
  venueOperationalStatus,
  loadingSlots = false,
  loadingSummary = false,
  slotsError = null,
  onRetryLoad,
  dailyCapInfo,
  maxDurationHours = 1,
  remainingDailyHours,
  selectedDurationHours = 1,
  onSelectDuration,
  showDurationSelector = true,
  userRole = null,
  customWorkspaceContent = null,
  dates,
  selectedDateId,
  minDateIso,
  tomorrowIso,
  onSelectDate,
  slots,
  selectedSlotId,
  selectedSlotIds,
  validStartSlotIds,
  onSelectSlot,
  hourlyRate,
  preferredTimeHint = null,
  onDismissPreferredTimeHint,
}: SlotSelectionWorkspaceProps) {
  const { t } = useLanguage();
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const morningSlots = slots.filter((s) => s.session === 'morning');
  const eveningSlots = slots.filter((s) => s.session === 'evening');
  const formatSlotRate = (rate: number) => `₹${rate.toLocaleString('en-IN')}`;
  const isVenueUnavailable = venueOperationalStatus !== 'ACTIVE';
  const isBadmintonVenue = venueCode === 'BADMINTON_COURT';
  const allSlotsPassed =
    slots.length > 0 && !isVenueUnavailable && slots.every((s) => s.status === 'past');
  const isTodaySelected = selectedDateId === minDateIso;
  const resolvedTomorrowIso = tomorrowIso ?? addDaysToIso(minDateIso, 1);
  const capReached =
    Boolean(dailyCapInfo) &&
    (dailyCapInfo?.usedHours ?? 0) >= (dailyCapInfo?.capHours ?? Number.POSITIVE_INFINITY);

  const isCustomDateSelected = !dates.some((d) => d.id === selectedDateId);
  const canStepPrev = selectedDateId > minDateIso;

  const handlePrevDate = () => {
    if (!canStepPrev) return;
    const prevIso = addDaysToIso(selectedDateId, -1);
    if (prevIso >= minDateIso) {
      onSelectDate(prevIso);
    }
  };

  const handleNextDate = () => {
    onSelectDate(addDaysToIso(selectedDateId, 1));
  };

  const handleOpenDatePicker = () => {
    const input = dateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch {
        // Fall through to focus/click
      }
    }
    input.focus();
    input.click();
  };

  const preferredSlotMatch = preferredTimeHint
    ? slots.find((s) => s.startTime === preferredTimeHint)
    : undefined;

  const durationOptions = Array.from(
    { length: Math.max(1, Math.min(4, maxDurationHours)) },
    (_, idx) => idx + 1,
  );
  const effectiveSelectedSet =
    selectedSlotIds ?? new Set(selectedSlotId ? [selectedSlotId] : []);
  const orderedSelectedSlots = slots.filter((s) => effectiveSelectedSet.has(s.id));

  const renderSlotButton = (slot: BookingTimeSlot) => {
    const isInSelectedRange =
      effectiveSelectedSet.has(slot.id) && slot.status === 'available' && !isVenueUnavailable;
    const rangePositionIndex = isInSelectedRange
      ? orderedSelectedSlots.findIndex((s) => s.id === slot.id)
      : -1;
    const canStartDurationHere =
      slot.status === 'available' &&
      !isVenueUnavailable &&
      (validStartSlotIds ? validStartSlotIds.has(slot.id) : true);

    if (slot.status === 'blocked_maintenance') {
      return (
        <div
          key={slot.id}
          title={slot.operationalReason ?? slot.operationalLabel ?? 'Blocked for Maintenance'}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-amber-50/85 border border-amber-200/90 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-amber-900/80 tabular-nums tracking-[-0.01em]">
            {slot.timeLabel}
          </span>
          <div className="flex flex-col gap-0.5 mt-1">
            <div className="flex items-center gap-1.5 text-amber-800">
              <Wrench className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
              <span className="text-[10.5px] sm:text-[11px] font-bold truncate">
                {slot.operationalLabel || t('Blocked for Maintenance')}
              </span>
            </div>
            {slot.operationalReason && (
              <span className="text-[10px] sm:text-[10.5px] text-amber-700/90 line-clamp-2 sm:truncate">
                {slot.operationalReason}
              </span>
            )}
          </div>
        </div>
      );
    }

    if (slot.status === 'reserved_department') {
      return (
        <div
          key={slot.id}
          title={slot.operationalReason ?? slot.operationalLabel ?? 'Reserved for Department'}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-indigo-50/85 border border-indigo-200/90 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-indigo-900/80 tabular-nums tracking-[-0.01em]">
            {slot.timeLabel}
          </span>
          <div className="flex flex-col gap-0.5 mt-1">
            <div className="flex items-center gap-1.5 text-indigo-800">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
              <span className="text-[10.5px] sm:text-[11px] font-bold truncate">
                {slot.operationalLabel || t('Reserved for Department')}
              </span>
            </div>
            {slot.operationalReason && (
              <span className="text-[10px] sm:text-[10.5px] text-indigo-700/90 line-clamp-2 sm:truncate">
                {slot.operationalReason}
              </span>
            )}
          </div>
        </div>
      );
    }

    if (slot.status === 'facility_unavailable' || isVenueUnavailable) {
      return (
        <div
          key={slot.id}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-slate-100/85 border border-slate-200/80 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] opacity-75 select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-[#64748B] tabular-nums tracking-[-0.01em]">
            {slot.timeLabel}
          </span>
          <div className="flex items-center gap-1.5 text-[#64748B]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
            <span className="text-[10.5px] sm:text-[11px] font-semibold truncate">
              {venueOperationalStatus === 'CLOSED'
                ? t('Venue Closed')
                : t('Under Maintenance')}
            </span>
          </div>
        </div>
      );
    }

    if (slot.status === 'past') {
      return (
        <div
          key={slot.id}
          title={t('This session has already started or passed (IST).')}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-slate-50/90 border border-slate-200/75 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] opacity-65 select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-[#94A3B8] tabular-nums tracking-[-0.01em] line-through decoration-slate-300">
            {slot.timeLabel}
          </span>
          <div className="flex items-center justify-between gap-1.5 mt-1">
            <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
              <Clock className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
              <span className="text-[11px] sm:text-[11.5px] font-semibold truncate">
                {t('Passed')}
              </span>
            </span>
          </div>
        </div>
      );
    }

    if (slot.status === 'held') {
      return (
        <div
          key={slot.id}
          title={slot.operationalLabel || t('Payment in Progress (Held)')}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-amber-50/80 border border-amber-200/85 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-amber-900/80 tabular-nums tracking-[-0.01em]">
            {slot.timeLabel}
          </span>
          <div className="flex items-center gap-1.5 text-amber-800 mt-1">
            <Clock className="w-3.5 h-3.5 shrink-0 text-amber-600" strokeWidth={2.1} />
            <span className="text-[10.5px] sm:text-[11px] font-semibold truncate">
              {t('Payment in Progress (Held)')}
            </span>
          </div>
        </div>
      );
    }

    if (slot.status !== 'available') {
      return (
        <div
          key={slot.id}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-slate-100/80 border border-slate-200/75 flex flex-col justify-between min-h-[86px] sm:min-h-[88px] opacity-75 select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-[#94A3B8] tabular-nums tracking-[-0.01em]">
            {slot.timeLabel}
          </span>
          <div className="flex items-center gap-1.5 text-[#94A3B8]">
            <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
            <span className="text-[11px] sm:text-[11.5px] font-medium truncate">
              {t('Already Booked')}
            </span>
          </div>
        </div>
      );
    }

    const resolvedRate = Number.isFinite(slot.hourlyRate) ? slot.hourlyRate : hourlyRate;
    const slotRateFormatted = formatSlotRate(resolvedRate);
    const isGovtRestrictedSlot = slot.restrictedToRole === 'GOVT_PERSONNEL';
    const isBlockedByRoleRestriction = isGovtRestrictedSlot && userRole !== 'GOVT_PERSONNEL';
    const isBatchSharedSlot =
      slot.bookingLockMode === 'SHARED_CAPACITY' && Boolean(slot.minBatchMembers);
    const tierBadgeText = isGovtRestrictedSlot
      ? t('Govt Employees Only')
      : slot.isWeekendRateApplied
        ? slot.pricingTierLabel
          ? `${slot.pricingTierLabel} · Wknd`
          : t('Weekend Rate')
        : slot.isCustomSlotPrice && !isBatchSharedSlot
          ? slot.pricingTierLabel || t('Special Rate')
          : null;

    if (isBlockedByRoleRestriction) {
      return (
        <div
          key={slot.id}
          title={t('5:30 PM – 7:00 PM batch is reserved exclusively for Government Employees at ₹600/month (incl. 18% GST).')}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-indigo-50/75 border border-indigo-200/85 flex flex-col justify-between min-h-[96px] select-none cursor-not-allowed"
        >
          <div className="flex flex-col gap-1">
            <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-indigo-950/80 tabular-nums tracking-[-0.01em] whitespace-nowrap">
              {slot.timeLabel}
            </span>
            <span className="self-start inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200 text-[9.5px] font-bold">
              <Lock className="w-2.5 h-2.5 shrink-0" />
              {t('Govt Employees Only')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-1.5 w-full mt-1.5 text-indigo-800">
            <span className="text-[12px] font-bold tabular-nums">
              {slotRateFormatted}/mo
            </span>
            {isBatchSharedSlot && (
              <span className="text-[10px] font-medium tabular-nums text-indigo-700/85 truncate">
                {slot.bookedCount}/{slot.maxCapacity} enrolled · Min {slot.minBatchMembers} to activate
              </span>
            )}
          </div>
        </div>
      );
    }

    if (isInSelectedRange) {
      const isRangeStart = rangePositionIndex === 0;
      const isMultiRange = orderedSelectedSlots.length > 1;
      return (
        <button
          key={slot.id}
          type="button"
          onClick={() => {
            if (canStartDurationHere) onSelectSlot(slot.id);
          }}
          className={`relative px-3 sm:px-3.5 py-2.5 rounded-[14px] border text-white flex flex-col justify-between min-h-[88px] sm:min-h-[92px] text-left transition-all duration-200 active:scale-[0.99] ${
            isRangeStart
              ? 'bg-[#165DF5] border-[#0F49C7] shadow-[0_10px_24px_-8px_rgba(22,93,245,0.48),inset_0_1px_0_rgba(255,255,255,0.2)]'
              : 'bg-[#2563EB] border-[#1D4ED8] shadow-[0_8px_18px_-8px_rgba(22,93,245,0.36)] ring-2 ring-[#165DF5]/20'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5 w-full">
            <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-white tabular-nums tracking-[-0.01em] whitespace-nowrap">
              {slot.timeLabel}
            </span>
            {isMultiRange ? (
              <span className="bookings-pop px-1.5 h-[18px] rounded-full bg-white text-[#165DF5] text-[10px] font-extrabold inline-flex items-center justify-center shrink-0 tabular-nums">
                {rangePositionIndex + 1}/{orderedSelectedSlots.length}
              </span>
            ) : (
              <span className="bookings-pop w-[17px] h-[17px] sm:w-[18px] sm:h-[18px] rounded-full bg-white text-[#165DF5] flex items-center justify-center shrink-0">
                <Check className="w-3 h-3" strokeWidth={3} />
              </span>
            )}
          </div>
          <div className="flex items-center justify-between gap-1.5 w-full mt-1.5">
            {tierBadgeText ? (
              <span
                className={`inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[9.5px] sm:text-[10px] font-semibold truncate max-w-[92px] sm:max-w-[125px] ${getMemberTierPillClasses(
                  slot.pricingTierLabel,
                  true
                )}`}
              >
                {tierBadgeText}
              </span>
            ) : (
              <span className="text-[11px] sm:text-[11.5px] text-blue-100 font-medium truncate">
                {isMultiRange
                  ? isRangeStart
                    ? t('Start hour')
                    : t('Included hour')
                  : slot.sessionTag}
              </span>
            )}
            <span className="text-[12.5px] sm:text-[13px] font-bold text-white tabular-nums whitespace-nowrap shrink-0">
              {slotRateFormatted}
              {isBatchSharedSlot ? '/mo' : ''}
            </span>
          </div>
          {isBatchSharedSlot && (
            <span className="text-[10px] text-blue-100 font-medium mt-1 tabular-nums">
              {slot.bookedCount}/{slot.maxCapacity} enrolled · Min {slot.minBatchMembers} to activate
            </span>
          )}
        </button>
      );
    }

    if (!canStartDurationHere && selectedDurationHours > 1) {
      return (
        <div
          key={slot.id}
          title={t(`Cannot start a ${selectedDurationHours}-hour consecutive booking here (overlaps a booked/blocked hour or closing time).`)}
          className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-slate-50/90 border border-dashed border-slate-200 flex flex-col justify-between min-h-[88px] sm:min-h-[92px] opacity-65 select-none cursor-not-allowed"
        >
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-[#64748B] tabular-nums tracking-[-0.01em] whitespace-nowrap">
            {slot.timeLabel}
          </span>
          <div className="flex items-center justify-between gap-1.5 w-full mt-1.5">
            <span className="text-[11.5px] font-semibold text-[#64748B] tabular-nums">
              {slotRateFormatted}
            </span>
            <span className="text-[10px] font-semibold text-[#94A3B8] truncate">
              {t(`< ${selectedDurationHours}h open`)}
            </span>
          </div>
        </div>
      );
    }

    return (
      <button
        key={slot.id}
        type="button"
        onClick={() => onSelectSlot(slot.id)}
        className="px-3 sm:px-3.5 py-2.5 rounded-[14px] bg-white border border-slate-200/90 hover:border-[#165DF5]/70 hover:shadow-[0_8px_20px_-10px_rgba(22,93,245,0.26)] hover:-translate-y-0.5 transition-all duration-200 flex flex-col justify-between min-h-[88px] sm:min-h-[92px] text-left group active:scale-[0.99]"
      >
        <div className="flex flex-col gap-1 w-full">
          <span className="text-[11.5px] sm:text-[12.5px] font-semibold text-[#0F172A] group-hover:text-[#165DF5] transition-colors tabular-nums tracking-[-0.01em] whitespace-nowrap">
            {slot.timeLabel}
          </span>
          {tierBadgeText && (
            <span
              className={`self-start inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[9.5px] sm:text-[10px] font-semibold truncate max-w-full ${getMemberTierPillClasses(
                slot.pricingTierLabel,
                false
              )}`}
            >
              {tierBadgeText}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between gap-1.5 w-full mt-1.5">
          <span className="text-[12px] sm:text-[12.5px] font-bold text-[#0F172A] tabular-nums whitespace-nowrap">
            {slotRateFormatted}
            {isBatchSharedSlot ? '/mo' : ''}
          </span>
          {slot.bookingLockMode === 'SHARED_CAPACITY' && slot.maxCapacity > 1 ? (
            <span className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200/70 text-sky-700 text-[10px] sm:text-[10.5px] font-semibold whitespace-nowrap shrink-0 tabular-nums">
              <Users className="w-3 h-3 shrink-0" />
              <span>
                {isBatchSharedSlot
                  ? `${slot.bookedCount}/${slot.maxCapacity}`
                  : `${slot.remainingCapacity}/${slot.maxCapacity}`}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/70 text-emerald-700 text-[10px] sm:text-[11px] font-semibold whitespace-nowrap shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span className="sm:hidden">{t('Open')}</span>
              <span className="hidden sm:inline">{t('Available')}</span>
            </span>
          )}
        </div>
        {isBatchSharedSlot && (
          <span className="text-[10px] text-[#64748B] font-medium mt-1 tabular-nums">
            {slot.bookedCount}/{slot.maxCapacity} enrolled · Min {slot.minBatchMembers} to activate
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      style={{ animationDelay: '260ms' }}
      className="bookings-rise lg:col-span-8 flex flex-col"
    >
      {/* Unified Schedule & Slot Selection Card */}
      <div className="w-full rounded-[24px] bg-white/85 backdrop-blur-2xl border border-slate-200/85 shadow-[0_18px_44px_-18px_rgba(15,23,42,0.1)] overflow-hidden flex flex-col">
        {/* Section 1: Date Picker Header & 7-Day Calendar Strip */}
        <div className="p-4 sm:p-5 md:p-6 border-b border-slate-200/75 flex flex-col gap-3.5 sm:gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
                <CalendarDays className="w-[18px] h-[18px]" strokeWidth={2} />
              </span>
              <div>
                <h2 className="font-display text-[18px] md:text-[19px] font-bold text-[#0F172A] tracking-[-0.02em] leading-tight">
                  {t('Select Date & Playing Slot')}
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  {t('Pick a date below to view live court availability')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {loadingSlots && slots.length > 0 && (
                <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[11.5px] font-semibold text-[#165DF5]">
                  <DotMatrix
                    kind="scan"
                    size={6}
                    label={t('Checking live slot availability...')}
                  />
                  <span>{t('Checking slots...')}</span>
                </span>
              )}
              {dailyCapInfo && (
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11.5px] font-semibold tabular-nums ${
                    capReached
                      ? 'bg-rose-50 border-rose-200 text-rose-700'
                      : 'bg-slate-100 border-slate-200 text-[#334155]'
                  }`}
                >
                  {t('Daily cap:')} {dailyCapInfo.usedHours}/{dailyCapInfo.capHours}h
                </span>
              )}

              {/* Compact Calendar Date Picker Button for dates further out */}
              <div className="relative">
                <input
                  ref={dateInputRef}
                  type="date"
                  min={minDateIso}
                  value={selectedDateId}
                  onChange={(e) => {
                    if (e.target.value) {
                      onSelectDate(e.target.value);
                    }
                  }}
                  aria-label="Pick a specific date"
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={handleOpenDatePicker}
                  className={`h-9 px-3 rounded-full border text-[12px] font-semibold inline-flex items-center gap-1.5 transition-all ${
                    isCustomDateSelected
                      ? 'bg-[#165DF5] border-[#0F49C7] text-white shadow-[0_6px_16px_-4px_rgba(22,93,245,0.45)]'
                      : 'bg-white border-slate-200/90 text-[#334155] hover:border-[#165DF5]/60 hover:text-[#165DF5]'
                  }`}
                >
                  <CalendarRange className="w-3.5 h-3.5 shrink-0" />
                  <span className="tabular-nums">
                    {isCustomDateSelected
                      ? formatShortCustomDate(selectedDateId)
                      : t('More Dates')}
                  </span>
                </button>
              </div>

              {/* Month & Day Stepper Pill */}
              <div className="flex items-center gap-1.5 bg-slate-100/90 border border-slate-200/80 pl-3.5 pr-1.5 py-1 rounded-full">
                <span className="text-[13px] font-semibold text-[#0F172A] tabular-nums">
                  {meta.calendarMonthLabel}
                </span>
                <div className="flex items-center gap-0.5 ml-1">
                  <button
                    type="button"
                    aria-label="Previous day"
                    onClick={handlePrevDate}
                    disabled={!canStepPrev}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-white disabled:opacity-35 disabled:hover:bg-transparent transition-all"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next day"
                    onClick={handleNextDate}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-white transition-all"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Horizontal 7-Day Date Strip (swipeable single row on mobile, 7-column grid on sm+) */}
          <div className="flex sm:grid sm:grid-cols-7 gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-1 -mx-1 px-1 sm:mx-0 sm:px-0 sm:pb-0">
            {dates.map((date) => {
              const isSelected = date.id === selectedDateId;
              const dotClass = getAvailabilityDotClasses(date.availabilityStatus, isSelected);
              const statusTextClass = getAvailabilityTextClasses(
                date.availabilityStatus,
                isSelected,
              );

              return (
                <button
                  key={date.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectDate(date.id)}
                  className={`min-w-[78px] shrink-0 snap-start sm:min-w-0 sm:shrink flex flex-col items-center justify-center py-2.5 px-2 rounded-[14px] text-center transition-all duration-200 active:scale-[0.98] ${
                    isSelected
                      ? 'bg-[#165DF5] border border-[#0F49C7] text-white shadow-[0_10px_22px_-6px_rgba(22,93,245,0.48)] -translate-y-0.5'
                      : 'bg-white border border-slate-200/90 hover:border-[#165DF5]/60 hover:bg-blue-50/30 hover:-translate-y-0.5 text-[#0F172A]'
                  }`}
                >
                  <span
                    className={`text-[10.5px] font-semibold uppercase tracking-[0.04em] ${
                      isSelected ? 'text-blue-100' : date.isToday ? 'text-[#165DF5]' : 'text-[#64748B]'
                    }`}
                  >
                    {date.dayShort}
                  </span>
                  <span
                    className={`font-display text-[19px] font-bold tabular-nums mt-0.5 leading-none ${
                      isSelected ? 'text-white' : 'text-[#0F172A]'
                    }`}
                  >
                    {date.dateNum}
                  </span>
                  <span
                    className={`inline-flex items-center justify-center gap-1 text-[10.5px] font-semibold mt-1.5 whitespace-nowrap tabular-nums ${statusTextClass}`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        loadingSummary && !date.availabilityStatus ? 'bg-slate-300 animate-pulse' : dotClass
                      }`}
                    />
                    <span>{date.slotsCountLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Subtle Availability Dot Legend + Custom Date Indicator */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                {t('Open')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                {t('Filling Fast')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <span className="w-2 h-2 rounded-full bg-rose-500" />
                {t('Full')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <span className="w-2 h-2 rounded-full bg-slate-400" />
                {t('Unavailable')}
              </span>
            </div>

            {isCustomDateSelected && (
              <div className="inline-flex items-center gap-2 text-[#165DF5] font-semibold">
                <span className="tabular-nums">
                  {t('Viewing:')} {formatShortCustomDate(selectedDateId)}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectDate(minDateIso)}
                  className="underline underline-offset-2 hover:text-[#0F49C7]"
                >
                  {t('Back to Today')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Section 2: Custom Activity Mode Panel OR Duration Selector + Morning & Evening Time Slots */}
        {customWorkspaceContent ? (
          <div key={selectedDateId} className="p-4 sm:p-5 md:p-6 flex flex-col gap-5">
            {customWorkspaceContent}
          </div>
        ) : (
        <div key={selectedDateId} className="p-4 sm:p-5 md:p-6 flex flex-col gap-5 sm:gap-6">
          {/* Minimal Consecutive Duration Pill Bar (1 hr · 2 hrs · 3 hrs · 4 hrs) */}
          {showDurationSelector &&
            onSelectDuration &&
            durationOptions.length > 1 &&
            !isVenueUnavailable &&
            !allSlotsPassed && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-slate-50/90 border border-slate-200/80 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#165DF5] shrink-0" strokeWidth={2} />
                <span className="text-[12.5px] font-bold text-[#0F172A]">
                  {t('Session Duration')}
                </span>
                <span className="text-[11.5px] text-[#64748B] hidden sm:inline">
                  {t('(consecutive hours)')}
                </span>
              </div>
              <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Booking duration">
                {durationOptions.map((hrs) => {
                  const isActive = selectedDurationHours === hrs;
                  const exceedsRemaining =
                    remainingDailyHours !== undefined && hrs > remainingDailyHours;
                  return (
                    <button
                      key={hrs}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      disabled={exceedsRemaining}
                      onClick={() => onSelectDuration(hrs)}
                      title={
                        exceedsRemaining
                          ? t(`Exceeds your remaining daily cap (${remainingDailyHours} hr left)`)
                          : `${hrs} ${hrs === 1 ? 'hour' : 'hours'}`
                      }
                      className={`h-8 px-3 rounded-full text-[12px] font-semibold transition-all tabular-nums ${
                        isActive
                          ? 'bg-[#165DF5] text-white shadow-[0_4px_12px_-2px_rgba(22,93,245,0.42)]'
                          : exceedsRemaining
                            ? 'bg-slate-100 text-slate-400 border border-slate-200/70 cursor-not-allowed'
                            : 'bg-white text-[#334155] border border-slate-200/90 hover:border-[#165DF5]/60 hover:text-[#165DF5]'
                      }`}
                    >
                      {hrs} {hrs === 1 ? 'hr' : 'hrs'}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {allSlotsPassed && (
            <div
              role="status"
              className="rounded-[16px] bg-slate-50 border border-slate-200/90 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 text-[#334155]">
                <Clock className="w-4 h-4 text-[#64748B] shrink-0 mt-0.5" strokeWidth={2} />
                <div>
                  <p className="text-[13px] font-bold text-[#0F172A]">
                    {isTodaySelected
                      ? isBadmintonVenue
                        ? t("Today's batches have ended — pick tomorrow or another date above")
                        : t("Today's sessions have ended — pick tomorrow or another date above")
                      : isBadmintonVenue
                        ? t('All batches for this date have passed — pick an upcoming date above')
                        : t('All sessions for this date have passed — pick an upcoming date above')}
                  </p>
                  <p className="text-[12px] text-[#64748B] mt-0.5">
                    {t('Bookings follow strict IST (Asia/Kolkata) start times.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSelectDate(resolvedTomorrowIso)}
                className="btn-primary !h-9 px-3.5 text-[12.5px] inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
              >
                <span>{t('Jump to Tomorrow')}</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {preferredTimeHint && !isVenueUnavailable && !allSlotsPassed && (
            <div className="rounded-[14px] bg-[#EFF5FF] border border-[#DCE8FE] px-3.5 py-2.5 text-[12.5px] text-[#0F50DC] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <RotateCcw className="w-3.5 h-3.5 shrink-0 text-[#165DF5]" />
                <span className="font-medium leading-snug">
                  {preferredSlotMatch?.status === 'available'
                    ? t(`Rebook shortcut: your preferred ${formatTime12hSimple(preferredTimeHint)} slot is pre-selected below.`)
                    : t(`Rebook shortcut: ${formatTime12hSimple(preferredTimeHint)} is unavailable on this date — pick another open slot or date above.`)}
                </span>
              </div>
              {onDismissPreferredTimeHint && (
                <button
                  type="button"
                  aria-label="Dismiss rebooking hint"
                  onClick={onDismissPreferredTimeHint}
                  className="w-6 h-6 rounded-full hover:bg-[#165DF5]/10 text-[#0F50DC] flex items-center justify-center shrink-0 transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
          {capReached && !isVenueUnavailable && (
            <div className="rounded-[14px] bg-rose-50 border border-rose-200 px-4 py-3 text-[13px] text-rose-800 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>
                {t(`You have reached the daily booking limit (${dailyCapInfo?.capHours} hrs/day) for ${venueName} on this date. Choose another date or venue to book more hours.`)}
              </span>
            </div>
          )}

          {loadingSlots && slots.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3.5 text-[#64748B]">
              <DotMatrix
                kind="scan"
                size={18}
                label={t('Loading live time slots...')}
              />
              <span className="text-[13.5px] font-medium">
                {t('Loading live time slots...')}
              </span>
            </div>
          ) : slots.length === 0 ? (
            <div className="py-10 text-center rounded-[16px] bg-slate-50 border border-slate-200/80 px-4 flex flex-col items-center gap-2">
              <p className="font-display text-[15px] font-bold text-[#0F172A]">
                {slotsError
                  ? t('Unable to load live schedule right now')
                  : isBadmintonVenue
                    ? t('No 90-minute batches scheduled for this date')
                    : t('No hourly slots scheduled for this date')}
              </p>
              <p className="text-[13px] text-[#64748B]">
                {slotsError
                  ? slotsError
                  : t('Try selecting another date or another active sports venue.')}
              </p>
              {slotsError && onRetryLoad && (
                <button
                  type="button"
                  onClick={onRetryLoad}
                  className="btn-primary !h-9 px-4 text-[12.5px] mt-1 inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t('Retry Loading Schedule')}</span>
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Morning Session */}
              {morningSlots.length > 0 && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200/70 text-amber-600 flex items-center justify-center">
                        <Sun className="w-4 h-4" strokeWidth={2} />
                      </span>
                      <span className="font-display text-[15.5px] font-bold text-[#0F172A] tracking-[-0.015em]">
                        {t(meta.morningTitle)}
                      </span>
                      <span className="text-[12.5px] text-[#64748B] tabular-nums">
                        {meta.morningRange}
                      </span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-[#165DF5]/10 text-[#0F50DC] text-[11.5px] font-semibold tabular-nums">
                      {meta.morningBadge}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5 sm:gap-3">
                    {morningSlots.map(renderSlotButton)}
                  </div>
                </div>
              )}

              {morningSlots.length > 0 && eveningSlots.length > 0 && (
                <div className="h-px bg-slate-200/70" />
              )}

              {/* Afternoon & Evening Session */}
              {eveningSlots.length > 0 && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200/70 text-indigo-600 flex items-center justify-center">
                        <Moon className="w-4 h-4" strokeWidth={2} />
                      </span>
                      <span className="font-display text-[15.5px] font-bold text-[#0F172A] tracking-[-0.015em]">
                        {t(meta.eveningTitle)}
                      </span>
                      <span className="text-[12.5px] text-[#64748B] tabular-nums">
                        {meta.eveningRange}
                      </span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200/70 text-indigo-700 text-[11.5px] font-semibold">
                      {meta.eveningBadge}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5 sm:gap-3">
                    {eveningSlots.map(renderSlotButton)}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        )}

        {/* Section 3: Clean Integrated Policy Footer */}
        <div className="px-5 md:px-6 py-3.5 bg-slate-50/90 border-t border-slate-200/75 flex items-start sm:items-center gap-2.5 text-[#475569]">
          <Info className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5 sm:mt-0" strokeWidth={2} />
          <span className="text-[12.5px] leading-relaxed">{meta.slotPolicyNotice}</span>
        </div>
      </div>
    </div>
  );
}
