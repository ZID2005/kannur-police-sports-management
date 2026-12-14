import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Footprints,
  Info,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import type { ApiMembership } from '@/api/client';
import { useLanguage } from '@/context/LanguageContext';
import type { BookingDateOption } from '@/types/bookings';
import { formatIstDate, getTodayIstIso } from '@/utils/istDate';

function formatTime12hPanel(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function formatExpiryDate(isoDate?: string | null): string {
  return formatIstDate(
    isoDate,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    'Active',
  );
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minsToHhmm(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

type TrackWindowLiveState = 'OPEN_NOW' | 'UPCOMING' | 'ENDED' | 'CLOSED_FRIDAY' | 'OPEN_FUTURE';

function resolveTrackWindowState(params: {
  windowKind: 'MORNING' | 'EVENING';
  isToday: boolean;
  isPastDate: boolean;
  isFriday: boolean;
  nowIstMinutes: number;
}): TrackWindowLiveState {
  if (params.isPastDate) return 'ENDED';
  if (params.windowKind === 'MORNING' && params.isFriday) return 'CLOSED_FRIDAY';
  if (!params.isToday) return 'OPEN_FUTURE';
  const startMins = params.windowKind === 'MORNING' ? 5 * 60 + 30 : 18 * 60;
  const endMins = params.windowKind === 'MORNING' ? 9 * 60 : 21 * 60;
  if (params.nowIstMinutes >= endMins) return 'ENDED';
  if (params.nowIstMinutes >= startMins) return 'OPEN_NOW';
  return 'UPCOMING';
}

function getTrackWindowBadge(state: TrackWindowLiveState): {
  label: string;
  classes: string;
  textClass: string;
} {
  switch (state) {
    case 'OPEN_NOW':
      return {
        label: 'Open Now',
        classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        textClass: 'text-emerald-700',
      };
    case 'UPCOMING':
      return {
        label: 'Upcoming',
        classes: 'bg-sky-50 border-sky-200 text-sky-700',
        textClass: 'text-sky-700',
      };
    case 'ENDED':
      return {
        label: 'Ended',
        classes: 'bg-slate-100 border-slate-200 text-slate-500',
        textClass: 'text-slate-500',
      };
    case 'CLOSED_FRIDAY':
      return {
        label: 'Closed (Friday Parade)',
        classes: 'bg-rose-50 border-rose-200 text-rose-700',
        textClass: 'text-rose-600',
      };
    case 'OPEN_FUTURE':
    default:
      return {
        label: 'Open',
        classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        textClass: 'text-emerald-700',
      };
  }
}

interface WalkingTrackPanelProps {
  selectedDate: BookingDateOption;
  isToday: boolean;
  isPastDate: boolean;
  nowIstMinutes: number;
  isFriday: boolean;
  athleticMeetScheduled: boolean;
  athleticMeetAdvisory: string | null;
  activeTrackPass: ApiMembership | null;
  isSignedIn: boolean;
  trackSessionChoice: 'MORNING' | 'EVENING';
  onSelectTrackSession: (win: 'MORNING' | 'EVENING') => void;
  checkingIn: boolean;
  lastCheckInCode: string | null;
  checkInError: string | null;
  onLogTrackCheckIn: () => void;
  onSelectTomorrow?: () => void;
}

export function WalkingTrackPanel({
  selectedDate,
  isToday,
  isPastDate,
  nowIstMinutes,
  isFriday,
  athleticMeetScheduled,
  athleticMeetAdvisory,
  activeTrackPass,
  isSignedIn,
  trackSessionChoice,
  onSelectTrackSession,
  checkingIn,
  lastCheckInCode,
  checkInError,
  onLogTrackCheckIn,
  onSelectTomorrow,
}: WalkingTrackPanelProps) {
  const { t } = useLanguage();
  const morningState = resolveTrackWindowState({
    windowKind: 'MORNING',
    isToday,
    isPastDate,
    isFriday,
    nowIstMinutes,
  });
  const eveningState = resolveTrackWindowState({
    windowKind: 'EVENING',
    isToday,
    isPastDate,
    isFriday,
    nowIstMinutes,
  });
  const morningBadge = getTrackWindowBadge(morningState);
  const eveningBadge = getTrackWindowBadge(eveningState);
  const morningDisabled = morningState === 'ENDED' || morningState === 'CLOSED_FRIDAY';
  const eveningDisabled = eveningState === 'ENDED';
  const selectedWindowDisabled =
    trackSessionChoice === 'MORNING' ? morningDisabled : eveningDisabled;
  const bothWindowsEnded = morningDisabled && eveningDisabled;
  const isSelectedDateTodayIst = selectedDate.id === getTodayIstIso();
  const checkInCtaLabel = isSelectedDateTodayIst
    ? t("Log Today's Visit")
    : t(
        `Schedule Visit for ${formatIstDate(
          selectedDate.id,
          { day: 'numeric', month: 'short' },
          selectedDate.fullDateLabel,
        )}`,
      );

  return (
    <div className="flex flex-col gap-4">
      {/* Shared Track Intro Strip */}
      <div className="rounded-[18px] bg-gradient-to-r from-emerald-50 via-white to-[#EFF5FF] border border-emerald-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <Footprints className="w-5 h-5" strokeWidth={2} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-[16px] font-bold text-[#0F172A]">
                {t('Synthetic Walking & Running Track')}
              </h3>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10.5px] font-bold uppercase tracking-[0.04em]">
                {t('Shared Track')}
              </span>
            </div>
            <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
              {t('Open shared access for active 6-Month Track Pass holders during official morning and evening hours.')}
            </p>
          </div>
        </div>
      </div>

      {/* Live Date Advisories: Friday Parade & Athletic Meet */}
      {isFriday && (
        <div className="rounded-[14px] bg-indigo-50/90 border border-indigo-200 px-4 py-3 flex items-start gap-2.5 text-indigo-900 text-[12.5px]">
          <AlertTriangle className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {t(`Friday Morning Closure (${selectedDate.fullDateLabel})`)}
            </p>
            <p className="text-indigo-800/90 mt-0.5">
              Weekly Friday Police Parade — Track &amp; Parade Ground entry prohibited until 10:00 AM (DO No. 704/2025/KC). Evening window (06:00 PM – 09:00 PM) remains open.
            </p>
          </div>
        </div>
      )}

      {athleticMeetScheduled && (
        <div
          role="status"
          className="rounded-[14px] bg-amber-50/95 border border-amber-300 px-4 py-3 flex items-start gap-2.5 text-amber-900 text-[12.5px]"
        >
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {athleticMeetAdvisory ||
                'Athletic Meet Scheduled (09:00–18:00) — Individual track access may have variations'}
            </p>
            <p className="text-amber-800/90 mt-0.5">
              {t('A full-day Athletic Meet is confirmed on this date. Morning (05:30–09:00 AM) and Evening (06:00–09:00 PM) windows remain open subject to event setup clearances.')}
            </p>
          </div>
        </div>
      )}

      {/* Official Windows & Lane Guidance Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/80 p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[#0F172A] font-bold text-[13.5px]">
            <Clock className="w-4 h-4 text-[#165DF5]" />
            <span>{t('Official Shared Track Windows')}</span>
          </div>
          <div className="flex flex-col gap-1.5 text-[12.5px] text-[#334155]">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200/75 rounded-xl px-3 py-2">
              <div className="flex flex-col">
                <span className="font-semibold">Morning Session</span>
                <span className="font-mono text-[11.5px] font-bold text-[#165DF5]">
                  5:30 AM – 9:00 AM
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full border text-[10.5px] font-bold whitespace-nowrap shrink-0 ${morningBadge.classes}`}
              >
                {morningBadge.label}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200/75 rounded-xl px-3 py-2">
              <div className="flex flex-col">
                <span className="font-semibold">Evening Session</span>
                <span className="font-mono text-[11.5px] font-bold text-[#165DF5]">
                  6:00 PM – 9:00 PM
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full border text-[10.5px] font-bold whitespace-nowrap shrink-0 ${eveningBadge.classes}`}
              >
                {eveningBadge.label}
              </span>
            </div>
          </div>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">
            Closed every Friday morning until 10:00 AM for Weekly Police Parade.
          </p>
        </div>

        <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/80 p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[#0F172A] font-bold text-[13.5px]">
            <Users className="w-4 h-4 text-[#165DF5]" />
            <span>{t('Lane Guidance & Track Rules')}</span>
          </div>
          <ul className="flex flex-col gap-1.5 text-[12px] text-[#334155] leading-snug">
            <li className="flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[#165DF5] mt-1.5 shrink-0" />
              <span>
                <strong>Inner Tracks 1–4:</strong> Reserved for active sportspersons &amp; runners.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
              <span>
                <strong>Outer Tracks 5–8:</strong> Designated for walking &amp; light exercise.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400 mt-1.5 shrink-0" />
              <span>
                <strong>Footwear &amp; Water Only:</strong> Proper athletic/running shoes mandatory; carry water only (no eatables/bags on synthetic surface).
              </span>
            </li>
          </ul>
        </div>
      </div>

      {/* Active Pass Member Visit Log OR Official 6-Month Registration Tiers */}
      {isSignedIn && activeTrackPass ? (
        <div className="rounded-[18px] bg-white border border-emerald-200/90 shadow-sm p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center">
                <ShieldCheck className="w-5 h-5" />
              </span>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-emerald-700">
                  {t('Active Synthetic Track 6-Month Pass')}
                </p>
                <p className="font-mono text-[14.5px] font-bold text-[#0F172A]">
                  {activeTrackPass.pass_code}{' '}
                  <span className="font-sans text-[12px] font-medium text-[#64748B]">
                    · Valid until{' '}
                    {formatExpiryDate(activeTrackPass.valid_until ?? activeTrackPass.end_date)}
                  </span>
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t('Included in Pass')}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={morningDisabled}
                onClick={() => onSelectTrackSession('MORNING')}
                className={`px-3 py-2 rounded-xl text-[12px] font-semibold border transition ${
                  trackSessionChoice === 'MORNING' && !morningDisabled
                    ? 'bg-[#165DF5] border-[#0F49C7] text-white'
                    : morningDisabled
                      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                      : 'bg-slate-50 border-slate-200 text-[#334155] hover:border-[#165DF5]/60'
                }`}
              >
                Morning (5:30 AM – 9:00 AM)
                {morningState === 'CLOSED_FRIDAY'
                  ? ' · Closed Fri'
                  : morningState === 'ENDED'
                    ? ' · Ended'
                    : morningState === 'OPEN_NOW'
                      ? ' · Open Now'
                      : morningState === 'UPCOMING'
                        ? ' · Upcoming'
                        : ''}
              </button>
              <button
                type="button"
                disabled={eveningDisabled}
                onClick={() => onSelectTrackSession('EVENING')}
                className={`px-3 py-2 rounded-xl text-[12px] font-semibold border transition ${
                  trackSessionChoice === 'EVENING' && !eveningDisabled
                    ? 'bg-[#165DF5] border-[#0F49C7] text-white'
                    : eveningDisabled
                      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                      : 'bg-slate-50 border-slate-200 text-[#334155] hover:border-[#165DF5]/60'
                }`}
              >
                Evening (6:00 PM – 9:00 PM)
                {eveningState === 'ENDED'
                  ? ' · Ended'
                  : eveningState === 'OPEN_NOW'
                    ? ' · Open Now'
                    : eveningState === 'UPCOMING'
                      ? ' · Upcoming'
                      : ''}
              </button>
            </div>

            <button
              type="button"
              disabled={checkingIn || selectedWindowDisabled}
              onClick={onLogTrackCheckIn}
              title={
                selectedWindowDisabled
                  ? 'This session window has ended or is closed'
                  : 'Optional: saves your track visit to My Bookings'
              }
              className="btn-primary !h-11 min-h-[44px] px-4 text-[13px] inline-flex items-center justify-center gap-2 disabled:opacity-55 disabled:cursor-not-allowed shrink-0"
            >
              {checkingIn ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Logging Visit...</span>
                </>
              ) : selectedWindowDisabled ? (
                <>
                  <Clock className="w-4 h-4" />
                  <span>{t('Window Ended')}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>{checkInCtaLabel}</span>
                </>
              )}
            </button>
          </div>

          {bothWindowsEnded ? (
            <div className="rounded-xl bg-slate-50 border border-slate-200/85 px-3.5 py-2.5 text-[12.5px] text-[#475569] flex flex-wrap items-center justify-between gap-2">
              <span>
                {t("Today's track sessions have ended — pick tomorrow or another date above to log a visit.")}
              </span>
              {onSelectTomorrow && (
                <button
                  type="button"
                  onClick={onSelectTomorrow}
                  className="text-[12px] font-bold text-[#165DF5] hover:underline inline-flex items-center gap-1"
                >
                  <span>Jump to Tomorrow</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ) : (
            <p className="text-[11.5px] text-[#64748B] -mt-1">
              {t('Optional visit log — saves this session to your My Bookings activity history.')}
            </p>
          )}

          {lastCheckInCode && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-[12.5px] text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                Track visit saved to My Bookings (Ref: <strong className="font-mono">{lastCheckInCode}</strong>) — Included in Pass.
              </span>
            </div>
          )}

          {checkInError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[12.5px] text-rose-800">
              {checkInError}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-[18px] bg-white border border-slate-200/90 p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-display text-[15.5px] font-bold text-[#0F172A]">
                {t('Official 6-Month Synthetic Track Pass Tiers (DO No. 704/2025/KC)')}
              </h4>
              <p className="text-[12px] text-[#64748B] mt-0.5">
                Daily walk-in rent: <strong>NA</strong> per DO No. 704/2025/KC · All paid tiers attract +18% GST.
              </p>
            </div>
            <Link
              to="/membership"
              className="btn-primary !h-11 min-h-[44px] px-4 text-[13px] inline-flex items-center gap-1.5"
            >
              <span>{t('Enroll in 6-Month Pass')}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="rounded-[14px] bg-slate-50 border border-slate-200/80 p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#64748B]">
                General Public
              </span>
              <p className="font-display text-[20px] font-extrabold text-[#0F172A] mt-0.5 tabular-nums">
                ₹2,000 <span className="text-[11.5px] font-semibold text-[#64748B]">/ 6 mo</span>
              </p>
              <p className="text-[11px] text-[#475569] mt-1">
                +18% GST (₹2,360 total). Includes Retired Govt Personnel &amp; Co-op Society Staff.
              </p>
            </div>

            <div className="rounded-[14px] bg-[#EFF5FF] border border-[#DCE8FE] p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#0F50DC]">
                Other Govt Personnel
              </span>
              <p className="font-display text-[20px] font-extrabold text-[#165DF5] mt-0.5 tabular-nums">
                ₹1,500 <span className="text-[11.5px] font-semibold text-[#475569]">/ 6 mo</span>
              </p>
              <p className="text-[11px] text-[#334155] mt-1">
                +18% GST (₹1,770 total). Concession for serving State/Central Govt employees.
              </p>
            </div>

            <div className="rounded-[14px] bg-emerald-50/80 border border-emerald-200/80 p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-emerald-700">
                Serving / Retired Police
              </span>
              <p className="font-display text-[20px] font-extrabold text-emerald-700 mt-0.5 tabular-nums">
                Free <span className="text-[11.5px] font-semibold text-emerald-600">(₹0)</span>
              </p>
              <p className="text-[11px] text-emerald-800/90 mt-1">
                100% fee waiver on 6-month pass registration — zero document uploads required.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface WalkingTrackSidebarCardProps {
  activeTrackPass: ApiMembership | null;
  selectedDate: BookingDateOption;
  isToday: boolean;
  isPastDate: boolean;
  nowIstMinutes: number;
  isFriday: boolean;
  athleticMeetScheduled: boolean;
}

export function WalkingTrackSidebarCard({
  activeTrackPass,
  selectedDate,
  isToday,
  isPastDate,
  nowIstMinutes,
  isFriday,
  athleticMeetScheduled,
}: WalkingTrackSidebarCardProps) {
  const { t } = useLanguage();
  const morningState = resolveTrackWindowState({
    windowKind: 'MORNING',
    isToday,
    isPastDate,
    isFriday,
    nowIstMinutes,
  });
  const eveningState = resolveTrackWindowState({
    windowKind: 'EVENING',
    isToday,
    isPastDate,
    isFriday,
    nowIstMinutes,
  });
  const morningBadge = getTrackWindowBadge(morningState);
  const eveningBadge = getTrackWindowBadge(eveningState);
  const allEnded =
    (morningState === 'ENDED' || morningState === 'CLOSED_FRIDAY') && eveningState === 'ENDED';
  const isOpenNow = morningState === 'OPEN_NOW' || eveningState === 'OPEN_NOW';

  const statusBadge = allEnded
    ? {
        label: t('Ended Today'),
        classes: 'bg-slate-100 border-slate-200 text-slate-600',
      }
    : athleticMeetScheduled
      ? {
          label: t('Event Notice'),
          classes: 'bg-amber-50 border-amber-200 text-amber-800',
        }
      : isOpenNow
        ? {
            label: t('Open Now'),
            classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
          }
        : isFriday
          ? {
              label: t('Closed Fri AM'),
              classes: 'bg-indigo-50 border-indigo-200 text-indigo-700',
            }
          : {
              label: isToday ? t('Open Today') : t('Open'),
              classes: 'bg-emerald-50 border-emerald-200 text-emerald-700',
            };

  return (
    <div className="bookings-rise lg:col-span-4 w-full lg:sticky lg:top-24 flex flex-col gap-3.5">
      <div className="w-full rounded-[24px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 md:p-6 shadow-[0_20px_48px_-18px_rgba(15,23,42,0.12)] flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-[18px] font-bold text-[#0F172A]">
            {t('Track Access Status')}
          </h2>
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10.5px] font-bold uppercase ${statusBadge.classes}`}
          >
            {statusBadge.label}
          </span>
        </div>

        <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/75 p-4 flex flex-col gap-2.5 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <span className="text-[#64748B]">Selected Date</span>
            <span className="font-semibold text-[#0F172A] text-right">{selectedDate.fullDateLabel}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <span className="text-[#64748B]">Morning (5:30 AM – 9:00 AM)</span>
            <span className={`font-bold text-right ${morningBadge.textClass}`}>{morningBadge.label}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <span className="text-[#64748B]">Evening (6:00 PM – 9:00 PM)</span>
            <span className={`font-bold text-right ${eveningBadge.textClass}`}>{eveningBadge.label}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <span className="text-[#64748B]">Athletic Meet Notice</span>
            <span className={`font-semibold text-right ${athleticMeetScheduled ? 'text-amber-700' : 'text-[#475569]'}`}>
              {athleticMeetScheduled ? 'Scheduled (9:00 AM – 6:00 PM)' : 'None'}
            </span>
          </div>
        </div>

        {activeTrackPass ? (
          <div className="rounded-[14px] bg-emerald-50 border border-emerald-200 p-3.5 text-[12.5px] text-emerald-900 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span className="leading-relaxed">
              <strong className="font-bold">Active Pass: {activeTrackPass.pass_code}</strong> · Valid until{' '}
              {formatExpiryDate(activeTrackPass.valid_until ?? activeTrackPass.end_date)}. You&apos;re all set for today&apos;s sessions.
            </span>
          </div>
        ) : (
          <Link
            to="/membership"
            className="btn-primary !h-auto min-h-[48px] px-4 py-2.5 w-full inline-flex items-center justify-center gap-2"
          >
            <Award className="w-4 h-4" />
            <span>Enroll in 6-Month Track Pass</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        )}
      </div>
    </div>
  );
}

interface AthleticMeetPanelProps {
  selectedDate: BookingDateOption;
  isFriday: boolean;
  isPastWindow: boolean;
  isPastDate: boolean;
  isGovt: boolean;
  publicRent: number;
  govtRent: number;
  gstRatePercent?: number;
  isWindowOpen: boolean;
  conflictDetails: string[];
  onSelectTomorrow?: () => void;
}

export function AthleticMeetPanel({
  selectedDate,
  isFriday,
  isPastWindow,
  isPastDate,
  isGovt,
  publicRent,
  govtRent,
  gstRatePercent = 18,
  isWindowOpen,
  conflictDetails,
  onSelectTomorrow,
}: AthleticMeetPanelProps) {
  const { t } = useLanguage();

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[18px] bg-gradient-to-r from-[#EFF5FF] via-white to-amber-50/60 border border-[#DCE8FE] p-4 flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
          <Trophy className="w-5 h-5" strokeWidth={2} />
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-[16px] font-bold text-[#0F172A]">
              {t('Athletic Meet — Full Day Hire (9:00 AM – 6:00 PM)')}
            </h3>
            <span className="px-2 py-0.5 rounded-full bg-[#165DF5]/10 text-[#0F50DC] text-[10.5px] font-bold uppercase">
              {t('Full-Day Event')}
            </span>
          </div>
          <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
            Full-day booking of the Parade Ground &amp; Synthetic Track from 9:00 AM to 6:00 PM. {gstRatePercent}% GST applies strictly to rent — the refundable security deposit is tax-free.
          </p>
        </div>
      </div>

      {/* Availability Status Card for Selected Date */}
      <div
        className={`rounded-[16px] border p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
          isWindowOpen
            ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
            : isPastWindow
              ? 'bg-slate-50 border-slate-200/90 text-[#334155]'
              : 'bg-rose-50/85 border-rose-200 text-rose-900'
        }`}
      >
        <div className="flex items-start gap-3">
          {isWindowOpen ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : isPastWindow ? (
            <Clock className="w-5 h-5 text-[#64748B] shrink-0 mt-0.5" />
          ) : (
            <Lock className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="text-[13px]">
            <p className="font-bold">
              {isWindowOpen
                ? `Available for full-day booking (9:00 AM – 6:00 PM) on ${selectedDate.fullDateLabel}.`
                : isPastWindow
                  ? isPastDate
                    ? `Past date (${selectedDate.fullDateLabel}) cannot be booked.`
                    : "Today's 9:00 AM – 6:00 PM window has already started."
                  : isFriday
                    ? `Unavailable on ${selectedDate.fullDateLabel} — Weekly Friday Parade Overlap`
                    : `9:00 AM – 6:00 PM has scheduling conflicts on ${selectedDate.fullDateLabel}`}
            </p>
            {isWindowOpen ? (
              <p className="text-[12px] opacity-90 mt-0.5">
                The Parade Ground and Synthetic Track will be reserved for the event during these hours.
              </p>
            ) : isPastWindow ? (
              <p className="text-[12px] text-[#64748B] mt-0.5">
                Today&apos;s 9:00 AM – 6:00 PM window has already started. Please select a future date.
              </p>
            ) : isFriday && conflictDetails.length <= 1 ? (
              <p className="text-[12px] opacity-90 mt-0.5">
                9:00 AM – 10:00 AM overlaps the Weekly Friday Parade (closed until 10:00 AM). Please choose another date for a full-day Athletic Meet.
              </p>
            ) : (
              <ul className="mt-1.5 flex flex-col gap-1 text-[12px]">
                {conflictDetails.slice(0, 4).map((c) => (
                  <li key={c}>• {c}</li>
                ))}
                {conflictDetails.length > 4 && (
                  <li>• +{conflictDetails.length - 4} more conflicting slots</li>
                )}
              </ul>
            )}
          </div>
        </div>
        {isPastWindow && onSelectTomorrow && (
          <button
            type="button"
            onClick={onSelectTomorrow}
            className="btn-primary !h-10 sm:!h-9 px-3.5 text-[12.5px] inline-flex items-center justify-center gap-1.5 shrink-0 self-start"
          >
            <span>Jump to Tomorrow</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Official Tariff Comparison Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div
          className={`rounded-[16px] border p-4 ${
            !isGovt
              ? 'bg-[#EFF5FF] border-[#165DF5]/50 ring-1 ring-[#165DF5]/20'
              : 'bg-slate-50 border-slate-200/80'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#475569]">
              Public (Unaided Schools / NGOs)
            </span>
            {!isGovt && (
              <span className="px-2 py-0.5 rounded-full bg-[#165DF5] text-white text-[10px] font-bold shrink-0 whitespace-nowrap">
                Your Tier
              </span>
            )}
          </div>
          <p className="font-display text-[22px] font-extrabold text-[#0F172A] mt-1 tabular-nums">
            ₹{publicRent.toLocaleString('en-IN')}{' '}
            <span className="text-[12px] font-semibold text-[#64748B]">/ day (+{gstRatePercent}% GST)</span>
          </p>
          <p className="text-[12px] text-amber-800 font-semibold mt-1">
            + ₹5,000 Refundable Security Deposit (Tax-Free)
          </p>
        </div>

        <div
          className={`rounded-[16px] border p-4 ${
            isGovt
              ? 'bg-[#EFF5FF] border-[#165DF5]/50 ring-1 ring-[#165DF5]/20'
              : 'bg-slate-50 border-slate-200/80'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#0F50DC]">
              Govt Depts, Govt &amp; Aided Schools, Co-op
            </span>
            {isGovt && (
              <span className="px-2 py-0.5 rounded-full bg-[#165DF5] text-white text-[10px] font-bold shrink-0 whitespace-nowrap">
                Your Tier
              </span>
            )}
          </div>
          <p className="font-display text-[22px] font-extrabold text-[#165DF5] mt-1 tabular-nums">
            ₹{govtRent.toLocaleString('en-IN')}{' '}
            <span className="text-[12px] font-semibold text-[#475569]">/ day (+{gstRatePercent}% GST)</span>
          </p>
          <p className="text-[12px] text-amber-800 font-semibold mt-1">
            + ₹2,500 Refundable Security Deposit (Tax-Free)
          </p>
        </div>
      </div>
    </div>
  );
}

interface BadmintonTournamentPanelProps {
  selectedDate: BookingDateOption;
  isToday: boolean;
  isPastDate: boolean;
  nowIstMinutes: number;
  isSelectionPast: boolean;
  allWindowsPast: boolean;
  isGovt: boolean;
  publicRate: number;
  govtRate: number;
  gstRatePercent?: number;
  startTime: string;
  durationHours: number;
  onSelectStartTime: (hhmm: string) => void;
  onSelectDurationHours: (hrs: number) => void;
  bookedWindows: Array<{ start_time: string; end_time: string }>;
  isSelectionConflicting: boolean;
  onSelectTomorrow?: () => void;
}

const TOURNAMENT_START_OPTIONS = [
  '11:00',
  '11:30',
  '12:00',
  '12:30',
  '13:00',
  '13:30',
  '14:00',
  '14:30',
  '15:00',
  '15:30',
  '16:00',
  '16:30',
];

export function BadmintonTournamentPanel({
  selectedDate,
  isToday,
  isPastDate,
  nowIstMinutes,
  isSelectionPast,
  allWindowsPast,
  isGovt,
  publicRate,
  govtRate,
  gstRatePercent = 18,
  startTime,
  durationHours,
  onSelectStartTime,
  onSelectDurationHours,
  bookedWindows,
  isSelectionConflicting,
  onSelectTomorrow,
}: BadmintonTournamentPanelProps) {
  const startMins = toMins(startTime);
  const maxAllowedEnd = 17 * 60 + 30; // 17:30
  const endTime = minsToHhmm(startMins + durationHours * 60);

  // Determine whether ANY valid (non-past) start time exists for each duration (1–4 hrs)
  const canFitDuration = (hrs: number) =>
    TOURNAMENT_START_OPTIONS.some((opt) => {
      const optMins = toMins(opt);
      const isPastOption = isPastDate || (isToday && optMins <= nowIstMinutes);
      return !isPastOption && optMins + hrs * 60 <= maxAllowedEnd;
    });

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[18px] bg-gradient-to-r from-[#EFF5FF] via-white to-indigo-50/50 border border-[#DCE8FE] p-4 flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
          <Trophy className="w-5 h-5" strokeWidth={2} />
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-[16px] font-bold text-[#0F172A]">
              Tournament Hire (Up to 4 Hours)
            </h3>
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10.5px] font-bold">
              Incl. {gstRatePercent}% GST · No Admission Fee
            </span>
          </div>
          <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
            Dedicated <strong>11:00 AM – 5:30 PM</strong> window so regular morning (5:00–11:00 AM) and evening (5:30–10:00 PM) 90-minute batches are never disrupted.
          </p>
        </div>
      </div>

      {allWindowsPast && (
        <div
          role="status"
          className="rounded-[16px] bg-slate-50 border border-slate-200/90 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-[#334155]">
            <Clock className="w-4 h-4 text-[#64748B] shrink-0 mt-0.5" />
            <div className="text-[12.5px]">
              <p className="font-bold text-[#0F172A]">
                Today&apos;s 11:00 AM – 5:30 PM tournament window has already started or passed.
              </p>
              <p className="text-[#64748B] mt-0.5">
                Please select tomorrow or another future date above to reserve Tournament Hire.
              </p>
            </div>
          </div>
          {onSelectTomorrow && (
            <button
              type="button"
              onClick={onSelectTomorrow}
              className="btn-primary !h-10 sm:!h-9 px-3.5 text-[12.5px] inline-flex items-center justify-center gap-1.5 shrink-0 self-start"
            >
              <span>Jump to Tomorrow</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Duration & Start Time Selectors */}
      <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/80 p-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12.5px] font-bold text-[#0F172A]">
            1. Select Tournament Duration (Up to 4 Hours)
          </span>
          <div className="flex items-center gap-1.5">
            {[1, 2, 3, 4].map((hrs) => {
              const disabled = allWindowsPast || !canFitDuration(hrs);
              const active = durationHours === hrs && !allWindowsPast;
              return (
                <button
                  key={hrs}
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectDurationHours(hrs)}
                  className={`h-10 sm:h-8 px-3.5 sm:px-3 rounded-full text-[12px] font-semibold transition tabular-nums ${
                    active
                      ? 'bg-[#165DF5] text-white shadow-sm'
                      : disabled
                        ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                        : 'bg-white border border-slate-200 text-[#334155] hover:border-[#165DF5]'
                  }`}
                >
                  {hrs} {hrs === 1 ? 'hr' : 'hrs'}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] font-bold text-[#0F172A]">
              2. Choose Start Time (11:00 AM – 5:30 PM Window)
            </span>
            {!allWindowsPast && (
              <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                Latest start for {durationHours} {durationHours === 1 ? 'hr' : 'hrs'}:{' '}
                {formatTime12hPanel(minsToHhmm(maxAllowedEnd - durationHours * 60))}
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
            {TOURNAMENT_START_OPTIONS.map((opt) => {
              const optMins = toMins(opt);
              const isPastOption = isPastDate || (isToday && optMins <= nowIstMinutes);
              const exceedsWindowEnd = optMins + durationHours * 60 > maxAllowedEnd;
              const fits = !isPastOption && !exceedsWindowEnd;
              const active = startTime === opt && fits;
              return (
                <button
                  key={opt}
                  type="button"
                  disabled={!fits}
                  title={
                    isPastOption
                      ? 'This start time has already passed (IST)'
                      : exceedsWindowEnd
                        ? `A ${durationHours}-hour tournament starting at ${formatTime12hPanel(opt)} would run past 5:30 PM`
                        : undefined
                  }
                  onClick={() => onSelectStartTime(opt)}
                  className={`min-h-[40px] py-2 px-2 rounded-xl text-[12px] font-semibold tabular-nums border transition ${
                    active
                      ? 'bg-[#165DF5] border-[#0F49C7] text-white shadow-sm'
                      : !fits
                        ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                        : 'bg-white border-slate-200 text-[#0F172A] hover:border-[#165DF5]/60'
                  }`}
                >
                  {formatTime12hPanel(opt)}
                </button>
              );
            })}
          </div>
        </div>

        {!allWindowsPast && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-[12.5px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 border ${
              isSelectionPast
                ? 'bg-slate-100 border-slate-200 text-[#475569]'
                : isSelectionConflicting
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <span className="font-semibold">
              {isSelectionPast
                ? `Selected start time (${formatTime12hPanel(startTime)}) has already passed. Pick an upcoming start time above.`
                : isSelectionConflicting
                  ? `Selected window (${formatTime12hPanel(startTime)} – ${formatTime12hPanel(endTime)}) overlaps an existing tournament booking on ${selectedDate.fullDateLabel}.`
                  : `Available: ${formatTime12hPanel(startTime)} – ${formatTime12hPanel(endTime)} (${durationHours} ${durationHours === 1 ? 'hr' : 'hrs'})`}
            </span>
            <span className="font-bold tabular-nums shrink-0 whitespace-nowrap">
              ₹{(isGovt ? govtRate : publicRate).toLocaleString('en-IN')} incl. GST
            </span>
          </div>
        )}

        {bookedWindows.length > 0 && (
          <div className="flex items-center gap-2 text-[11.5px] text-[#64748B]">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>
              Booked tournament windows on this date:{' '}
              {bookedWindows
                .map((w) => `${formatTime12hPanel(w.start_time)}–${formatTime12hPanel(w.end_time)}`)
                .join(', ')}
            </span>
          </div>
        )}
      </div>

      {/* Official Rate Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
        <div
          className={`rounded-[14px] border p-3.5 ${
            !isGovt ? 'bg-[#EFF5FF] border-[#165DF5]/40' : 'bg-slate-50 border-slate-200/80'
          }`}
        >
          <span className="text-[11px] font-bold uppercase text-[#64748B]">General Public</span>
          <p className="font-display text-[19px] font-extrabold text-[#0F172A] mt-0.5 tabular-nums">
            ₹{publicRate.toLocaleString('en-IN')}{' '}
            <span className="text-[11.5px] font-semibold text-[#64748B]">/ event (Incl. {gstRatePercent}% GST)</span>
          </p>
        </div>
        <div
          className={`rounded-[14px] border p-3.5 ${
            isGovt ? 'bg-[#EFF5FF] border-[#165DF5]/40' : 'bg-slate-50 border-slate-200/80'
          }`}
        >
          <span className="text-[11px] font-bold uppercase text-[#0F50DC]">Govt Personnel</span>
          <p className="font-display text-[19px] font-extrabold text-[#165DF5] mt-0.5 tabular-nums">
            ₹{govtRate.toLocaleString('en-IN')}{' '}
            <span className="text-[11.5px] font-semibold text-[#475569]">/ event (Incl. {gstRatePercent}% GST)</span>
          </p>
        </div>
      </div>
    </div>
  );
}
