import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Headphones,
  Loader2,
  Lock,
  ReceiptText,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { BackendGstMode } from '@/api/client';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';
import type {
  BookingCourtOption,
  BookingDateOption,
  BookingPortalMeta,
  BookingRegistrant,
  BookingTimeSlot,
  BookingVenue,
} from '@/types/bookings';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';

export interface CustomBookingSummaryOverride {
  modeLabel: string;
  timeSlotLabel: string;
  durationLabel: string;
  tierLabel?: string | null;
  standardBaseFee: number;
  netRentFee: number;
  gstRatePercent: number;
  securityDeposit?: number;
  admissionFee?: number;
  isOpen: boolean;
  statusBadgeLabel?: string;
}

interface BookingSummaryCardProps {
  meta: BookingPortalMeta;
  venue: BookingVenue;
  court: BookingCourtOption;
  date: BookingDateOption;
  slot: BookingTimeSlot | null;
  selectedSlots?: BookingTimeSlot[];
  durationHours?: number;
  gstMode?: BackendGstMode;
  registrant: BookingRegistrant;
  reserving?: boolean;
  disabledReason?: string | null;
  inlineError?: string | null;
  activeHoldCountdown?: {
    bookingCode: string;
    remainingLabel: string;
    expiresAtIstLabel: string;
  } | null;
  customSummary?: CustomBookingSummaryOverride | null;
  badmintonAdmissionFee?: number;
  badmintonAdmissionAlreadyPaid?: boolean;
  onProceedToPayment: () => void;
}

function formatTime12hLocal(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

export function BookingSummaryCard({
  meta,
  venue,
  court,
  date,
  slot,
  selectedSlots,
  durationHours = 1,
  gstMode,
  registrant,
  reserving = false,
  disabledReason = null,
  inlineError = null,
  activeHoldCountdown = null,
  customSummary = null,
  badmintonAdmissionFee = 0,
  badmintonAdmissionAlreadyPaid = false,
  onProceedToPayment,
}: BookingSummaryCardProps) {
  const { t } = useLanguage();
  const { bookingRefundsEnabled } = useFeatures();

  const slotsToPrice =
    selectedSlots && selectedSlots.length > 0 ? selectedSlots : slot ? [slot] : [];
  const effectiveHours = slotsToPrice.length > 0 ? slotsToPrice.length : Math.max(1, durationHours);
  const resolvedGstMode: BackendGstMode = gstMode ?? slot?.gstMode ?? venue.gstMode ?? 'EXCLUSIVE';
  const isBadmintonBatch = venue.code === 'BADMINTON_COURT' && !customSummary;

  const rentFeeSum = customSummary
    ? round2(customSummary.netRentFee)
    : slotsToPrice.length > 0
      ? round2(slotsToPrice.reduce((sum, s) => sum + s.hourlyRate, 0))
      : round2(court.hourlyRate * effectiveHours);

  const admissionFeeAmount = customSummary
    ? round2(customSummary.admissionFee ?? 0)
    : isBadmintonBatch && !badmintonAdmissionAlreadyPaid
      ? round2(badmintonAdmissionFee)
      : 0;

  const securityDepositAmount = customSummary ? round2(customSummary.securityDeposit ?? 0) : 0;

  const netFeeSum = round2(rentFeeSum + admissionFeeAmount);

  const standardRentFee = customSummary
    ? round2(customSummary.standardBaseFee)
    : slotsToPrice.length > 0
      ? round2(slotsToPrice.reduce((sum, s) => sum + s.standardHourlyRate, 0))
      : round2(
          (Number.isFinite(court.standardHourlyRate)
            ? court.standardHourlyRate
            : court.hourlyRate) * effectiveHours,
        );

  const concessionDiscount = customSummary
    ? round2(Math.max(0, customSummary.standardBaseFee - customSummary.netRentFee))
    : registrant.isGovt && standardRentFee > rentFeeSum
      ? round2(standardRentFee - rentFeeSum)
      : slotsToPrice.length > 0
        ? round2(slotsToPrice.reduce((sum, s) => sum + s.concessionDiscount, 0))
        : round2((Number.isFinite(court.concessionDiscount) ? court.concessionDiscount : 0) * effectiveHours);

  const concessionPercent =
    standardRentFee > 0 && concessionDiscount > 0
      ? Math.round((concessionDiscount / standardRentFee) * 1000) / 10
      : court.concessionPercent;

  const gstRatePercent = customSummary
    ? customSummary.gstRatePercent
    : slotsToPrice[0] && Number.isFinite(slotsToPrice[0].gstRate)
      ? slotsToPrice[0].gstRate
      : Number.isFinite(court.gstRate)
        ? court.gstRate
        : Math.round(meta.gstRate * 100);

  const { taxableSubtotal, gstAmount, totalPayable: rentPlusGst } = computeClientGst(
    netFeeSum,
    gstRatePercent,
    resolvedGstMode,
  );
  const totalAmount = round2(rentPlusGst + securityDepositAmount);

  const hasMixedHourlyRates =
    !customSummary &&
    slotsToPrice.length > 1 &&
    new Set(slotsToPrice.map((s) => `${s.hourlyRate}-${s.pricingTierLabel ?? ''}`)).size > 1;

  const combinedTimeLabel = customSummary
    ? customSummary.timeSlotLabel
    : slotsToPrice.length > 0
      ? `${formatTime12hLocal(slotsToPrice[0].startTime)} – ${formatTime12hLocal(
          slotsToPrice[slotsToPrice.length - 1].endTime,
        )}`
      : null;

  const combinedTierLabel = customSummary
    ? customSummary.tierLabel ?? null
    : (() => {
        const labels: string[] = [];
        let hasCustom = false;
        for (const s of slotsToPrice) {
          if (s.isCustomSlotPrice || s.isWeekendRateApplied) hasCustom = true;
          const lbl = s.pricingTierLabel
            ? s.isWeekendRateApplied
              ? `${s.pricingTierLabel} (Weekend)`
              : s.pricingTierLabel
            : s.isWeekendRateApplied
              ? 'Weekend Rate'
              : 'Base Tariff';
          if (!labels.includes(lbl)) labels.push(lbl);
        }
        return hasCustom ? labels.join(' + ') : null;
      })();

  const isDisabled = customSummary
    ? Boolean(disabledReason) || reserving || !customSummary.isOpen
    : Boolean(disabledReason) ||
      reserving ||
      slotsToPrice.length === 0 ||
      slotsToPrice.some((s) => s.status !== 'available');

  const formatInr = (val: number) =>
    `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div
      id="booking-summary"
      style={{ animationDelay: '310ms' }}
      className="bookings-rise lg:col-span-4 w-full scroll-mt-24 lg:sticky lg:top-24 flex flex-col gap-3.5"
    >
      {/* Main Receipt-Style Summary Card */}
      <div className="w-full rounded-[24px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 md:p-6 shadow-[0_20px_48px_-18px_rgba(15,23,42,0.12)] flex flex-col gap-5">
        {/* Card Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-[19px] font-bold text-[#0F172A] tracking-[-0.02em]">
            {t('Booking Summary')}
          </h2>
          {venue.operationalStatus !== 'ACTIVE' ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold uppercase tracking-[0.05em] shrink-0 whitespace-nowrap">
              {venue.operationalStatus === 'CLOSED' ? t('Closed') : t('Maintenance')}
            </span>
          ) : (customSummary ? customSummary.isOpen : slot?.status === 'available') ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/70 text-emerald-700 text-[11px] font-bold uppercase tracking-[0.05em] shrink-0 whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
              {customSummary?.statusBadgeLabel ?? t('Open Slot')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-bold uppercase tracking-[0.05em] shrink-0 whitespace-nowrap">
              {t('Unavailable')}
            </span>
          )}
        </div>

        {/* Structured Selection Details Box */}
        <div className="rounded-[16px] bg-slate-50/90 border border-slate-200/75 p-4 flex flex-col gap-3.5">
          <div>
            <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
              {t('Facility')}
            </span>
            <p className="font-display text-[15px] font-bold text-[#0F172A] mt-0.5 leading-snug">
              {venue.name}{' '}
              <span className="font-medium text-[#475569]">
                — {customSummary ? customSummary.modeLabel : court.shortName}
              </span>
            </p>
          </div>

          <div className="h-px bg-slate-200/75" />

          <div>
            <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
              {t('Date & Time Slot')}
            </span>
            <p className="text-[14px] font-semibold text-[#165DF5] mt-0.5 tabular-nums leading-snug">
              {date.fullDateLabel}
              {combinedTimeLabel
                ? ` • ${combinedTimeLabel}`
                : ` • ${t('No open slot selected')}`}
            </p>
            {(customSummary || slotsToPrice.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <div className="inline-flex items-center gap-1.5 text-[12px] text-[#64748B]">
                  <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>
                    {customSummary
                      ? customSummary.durationLabel
                      : isBadmintonBatch
                        ? '90 Minutes · Monthly Batch (Court 2)'
                        : `${effectiveHours} ${effectiveHours === 1 ? 'Hour' : 'Hours'} · ${court.shortName}`}
                  </span>
                </div>
                {combinedTierLabel && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[10.5px] font-semibold">
                    {combinedTierLabel}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="h-px bg-slate-200/75" />

          <div>
            <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
              {t('Member Account')}
            </span>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className="text-[13.5px] font-semibold text-[#0F172A]">
                {registrant.name}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-mono text-[#475569]">
                {registrant.registrantId}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  registrant.isGovt
                    ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                    : 'bg-slate-100 border-slate-200 text-[#475569]'
                }`}
              >
                {registrant.accountBadge}
              </span>
            </div>
          </div>
        </div>

        {/* Structured Backend-Aligned Price Breakdown */}
        <div className="flex flex-col gap-2.5 text-[13.5px]">
          {/* Itemized Hour-by-Hour Breakdown when multi-hour spans mixed rates */}
          {slotsToPrice.length > 1 && hasMixedHourlyRates && (
            <div className="rounded-[12px] bg-slate-50/90 border border-slate-200/75 px-3 py-2.5 flex flex-col gap-1.5">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                {t('Hourly Rate Breakdown')}
              </span>
              {slotsToPrice.map((seg) => (
                <div
                  key={seg.id}
                  className="flex items-center justify-between gap-2 text-[12px] text-[#334155]"
                >
                  <span className="tabular-nums truncate">
                    {seg.startTime}–{seg.endTime}{' '}
                    <span className="text-[#64748B]">
                      (
                      {seg.pricingTierLabel ??
                        (seg.isWeekendRateApplied ? 'Weekend Rate' : 'Base Tariff')}
                      )
                    </span>
                  </span>
                  <span className="font-semibold text-[#0F172A] tabular-nums shrink-0">
                    {formatInr(seg.hourlyRate)}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span>
              {customSummary
                ? t('Base Rent Fee')
                : isBadmintonBatch
                  ? t('Monthly Batch Rent')
                  : t('Base Fee')}
              {!customSummary && !isBadmintonBatch && effectiveHours > 1
                ? ` (${effectiveHours} hrs)`
                : ''}
            </span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(standardRentFee)}
            </span>
          </div>

          {admissionFeeAmount > 0 && (
            <div className="flex items-center justify-between gap-3 text-[#475569]">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span>{t('One-Time Admission Fee')}</span>
                <span className="px-1.5 py-0.5 rounded bg-blue-50 text-[#165DF5] text-[10px] font-bold whitespace-nowrap">
                  1st Enrollment
                </span>
              </span>
              <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
                {formatInr(admissionFeeAmount)}
              </span>
            </div>
          )}

          {isBadmintonBatch && badmintonAdmissionAlreadyPaid && (
            <div className="flex items-center justify-between gap-3 text-emerald-700 text-[12px] bg-emerald-50/75 border border-emerald-200/75 rounded-lg px-2.5 py-1.5">
              <span className="font-medium">
                {t('One-Time Admission Paid')}
              </span>
              <span className="font-bold tabular-nums shrink-0 whitespace-nowrap">₹0.00</span>
            </div>
          )}

          {concessionDiscount > 0 && (
            <div className="flex items-center justify-between gap-3 text-emerald-700">
              <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                <span>{t('Govt / Police Concession')}</span>
                {concessionPercent > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold whitespace-nowrap">
                    {concessionPercent}%
                  </span>
                )}
              </span>
              <span className="font-semibold tabular-nums shrink-0 whitespace-nowrap">
                −{formatInr(concessionDiscount)}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span>
              {resolvedGstMode === 'INCLUSIVE'
                ? t('Taxable Value')
                : t('Taxable Subtotal')}
            </span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(taxableSubtotal)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 text-[#475569]">
            <span className="inline-flex items-center gap-1.5">
              <span>
                {resolvedGstMode === 'INCLUSIVE'
                  ? `Incl. ${gstRatePercent}% GST`
                  : `+ ${gstRatePercent}% GST`}
              </span>
            </span>
            <span className="font-semibold text-[#0F172A] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(gstAmount)}
            </span>
          </div>

          {securityDepositAmount > 0 && (
            <div className="flex items-center justify-between gap-2 text-amber-800 bg-amber-50/85 border border-amber-200/80 rounded-[12px] px-3 py-2 text-[12.5px]">
              <span className="font-medium leading-tight">
                {t('Refundable Security Deposit')}{' '}
                <span className="text-[10.5px] font-bold uppercase text-amber-700">(0% GST)</span>
              </span>
              <span className="font-bold tabular-nums shrink-0 whitespace-nowrap">
                + {formatInr(securityDepositAmount)}
              </span>
            </div>
          )}

          {/* Dashed Receipt Total Divider */}
          <div className="mt-1.5 pt-3.5 border-t border-dashed border-slate-300/90 flex items-center justify-between gap-2">
            <div className="flex flex-col min-w-0">
              <span className="text-[13px] font-semibold text-[#0F172A]">
                {t('Total Payable')}
              </span>
              <span className="text-[11.5px] text-[#64748B]">
                {securityDepositAmount > 0
                  ? `Incl. ${gstRatePercent}% GST on rent + refundable deposit`
                  : formatGstBadgeLabel(gstRatePercent, resolvedGstMode)}
              </span>
            </div>
            <span className="font-display text-[25px] font-extrabold text-[#165DF5] tracking-[-0.03em] tabular-nums shrink-0 whitespace-nowrap">
              {formatInr(totalAmount)}
            </span>
          </div>
        </div>

        {/* Active 10-Minute Payment Hold Live Countdown */}
        {activeHoldCountdown && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-[14px] bg-amber-50 border border-amber-200/90 text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px]"
          >
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
              <div className="min-w-0">
                <p className="font-bold break-words">
                  {t('Hold Active')} ({activeHoldCountdown.bookingCode})
                </p>
                {activeHoldCountdown.expiresAtIstLabel && (
                  <p className="text-[11px] text-amber-800/90 tabular-nums">
                    {t('Expires')} {activeHoldCountdown.expiresAtIstLabel} IST
                  </p>
                )}
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-white border border-amber-300 font-mono text-[11.5px] font-extrabold text-amber-900 tabular-nums self-start sm:self-auto shrink-0 whitespace-nowrap">
              {activeHoldCountdown.remainingLabel}
            </span>
          </div>
        )}

        {/* Inline Error Alert */}
        {inlineError && (
          <div
            role="alert"
            className="px-3.5 py-3 rounded-[14px] bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2.5 text-[12.5px] font-medium"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span className="leading-snug">{inlineError}</span>
          </div>
        )}

        {/* Instant Booking Confirmation & Receipt Policy Callout */}
        <div className="px-3.5 py-3 rounded-[14px] bg-[#165DF5]/[0.06] border border-[#165DF5]/15 flex items-start gap-2.5">
          <ReceiptText className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" strokeWidth={2} />
          <div className="text-[12px] text-[#334155] leading-relaxed">
            <p>
              {bookingRefundsEnabled
                ? t(meta.cancellationNotice)
                : t(
                    'Official Booking Confirmation & Fee Receipt issued immediately upon payment. All confirmed bookings are final and non-refundable.'
                  )}
            </p>
            <Link
              to="/cancellation-policy"
              className="inline-block mt-1 text-[11.5px] font-semibold text-[#165DF5] hover:underline"
            >
              {t('View Booking & Cancellation Policy')}
            </Link>
          </div>
        </div>

        {/* Primary Confirm & Pay Action Button */}
        <button
          type="button"
          disabled={isDisabled}
          onClick={onProceedToPayment}
          className={`btn-primary !h-auto min-h-[48px] px-4 py-2.5 w-full inline-flex items-center justify-center gap-2 text-center group ${
            isDisabled ? 'opacity-55 cursor-not-allowed pointer-events-none' : ''
          }`}
        >
          {reserving ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>{t('Confirming Booking...')}</span>
            </>
          ) : disabledReason ? (
            <>
              <Lock className="w-4 h-4 shrink-0" strokeWidth={2} />
              <span>{disabledReason}</span>
            </>
          ) : (
            <>
              <Lock className="w-4 h-4 shrink-0" strokeWidth={2} />
              <span className="tabular-nums">
                {t('Confirm & Pay')} ({formatInr(totalAmount)})
              </span>
              <ArrowRight className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
            </>
          )}
        </button>
      </div>

      {/* Compact On-Site Helpdesk Strip */}
      <div className="w-full rounded-[18px] bg-white/80 backdrop-blur-xl border border-slate-200/85 px-4 py-3.5 shadow-[0_6px_18px_-10px_rgba(15,23,42,0.06)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-slate-100 border border-slate-200/70 text-[#165DF5] flex items-center justify-center shrink-0">
            <Headphones className="w-4 h-4" strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-[#0F172A] truncate">
              {t(meta.supportDeskTitle)}
            </p>
            <p className="text-[11.5px] text-[#64748B] truncate">
              {t(meta.supportDeskSubtitle)}
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200/80 text-[#334155] text-[11.5px] font-semibold whitespace-nowrap shrink-0">
          {meta.supportBadge}
        </span>
      </div>
    </div>
  );
}
