import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ApiError,
  adminApi,
  type ApiAdminFacility,
  type BulkSlotPricingPayload,
  type BulkSlotPricingResponse,
  type SlotTimeBand,
} from '@/api/client';
import { MaterialIcon } from '@/components/ui/MaterialIcon';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';
import { getConciseFacilityName } from './FacilityDirectoryCard';

interface BulkSlotPricingDrawerProps {
  facility: ApiAdminFacility;
  selectedDate: string;
  onClose: () => void;
  onSaved: (response: BulkSlotPricingResponse) => Promise<void> | void;
}

const INPUT_CLASS =
  'w-full h-11 px-3.5 rounded-2xl bg-white/95 border border-slate-200/90 text-[#0F172A] text-[13.5px] font-semibold placeholder:text-slate-400 outline-none shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] focus:bg-white focus:border-[#165DF5] focus:ring-2 focus:ring-[#165DF5]/15 transition-all tabular-nums';

function buildTimeBandOptions(operatingEnd?: string): Array<{
  id: SlotTimeBand;
  label: string;
  range: string;
  icon: string;
}> {
  const eveningEnd = (operatingEnd || '22:00').trim() || '22:00';
  return [
    { id: 'MORNING', label: 'Morning', range: '05:00 – 12:00', icon: 'wb_twilight' },
    { id: 'AFTERNOON', label: 'Afternoon', range: '12:00 – 17:00', icon: 'light_mode' },
    { id: 'EVENING', label: 'Evening', range: `17:00 – ${eveningEnd}`, icon: 'nights_stay' },
    { id: 'ALL', label: 'All Slots', range: 'Full Day', icon: 'schedule' },
  ];
}

const TIER_LABEL_PRESETS = [
  { label: 'Morning', value: 'Morning' },
  { label: 'Afternoon Off-Peak', value: 'Afternoon Off-Peak' },
  { label: 'Evening Prime', value: 'Evening Prime' },
  { label: 'Floodlight', value: 'Floodlight' },
];

const REASON_PRESETS = [
  'Seasonal Floodlight Prime Revision',
  'Off-Peak Midday Concession',
  'Dept. Order / GO Circular',
  'Restored Standard Base Tariff',
];

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTime12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const normalizedH = h % 24;
  const suffix = normalizedH >= 12 ? 'PM' : 'AM';
  const hour12 = normalizedH % 12 || 12;
  return `${String(hour12).padStart(2, '0')}:${mStr ?? '00'} ${suffix}`;
}

function slotMatchesBand(startHhmm: string, band: SlotTimeBand): boolean {
  if (band === 'ALL') return true;
  const hour = Number.parseInt(startHhmm.split(':')[0] ?? '0', 10);
  if (band === 'MORNING') return hour < 12;
  if (band === 'AFTERNOON') return hour >= 12 && hour < 17;
  return hour >= 17;
}

export function BulkSlotPricingDrawer({
  facility,
  selectedDate,
  onClose,
  onSaved,
}: BulkSlotPricingDrawerProps) {
  const [selectionMode, setSelectionMode] = useState<'BAND' | 'CUSTOM'>('BAND');
  const [timeBand, setTimeBand] = useState<SlotTimeBand>('EVENING');
  const [selectedSlotIds, setSelectedSlotIds] = useState<string[]>([]);
  const [actionMode, setActionMode] = useState<'OVERRIDE' | 'RESET'>('OVERRIDE');

  const [tierLabel, setTierLabel] = useState<string>('Evening Prime');
  const [publicRate, setPublicRate] = useState<string>('');
  const [govtRate, setGovtRate] = useState<string>('');
  const [halfPublicRate, setHalfPublicRate] = useState<string>('');
  const [halfGovtRate, setHalfGovtRate] = useState<string>('');
  const [weekendPublicRate, setWeekendPublicRate] = useState<string>('');
  const [weekendGovtRate, setWeekendGovtRate] = useState<string>('');
  const [weekendHalfPublicRate, setWeekendHalfPublicRate] = useState<string>('');
  const [weekendHalfGovtRate, setWeekendHalfGovtRate] = useState<string>('');
  const [revisionReason, setRevisionReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const affectedSlots = useMemo(() => {
    if (selectionMode === 'BAND') {
      return facility.slots.filter((s) => slotMatchesBand(s.start_time, timeBand));
    }
    const idSet = new Set(selectedSlotIds);
    return facility.slots.filter((s) => idSet.has(s.id));
  }, [facility.slots, selectionMode, timeBand, selectedSlotIds]);

  const toggleSlotSelection = (slotId: string) => {
    setErrorMessage(null);
    setSelectedSlotIds((prev) =>
      prev.includes(slotId) ? prev.filter((id) => id !== slotId) : [...prev, slotId]
    );
  };

  const handleSelectBandQuick = (band: SlotTimeBand) => {
    setTimeBand(band);
    setErrorMessage(null);
    if (band === 'MORNING' && !tierLabel.trim()) setTierLabel('Morning');
    if (band === 'AFTERNOON') setTierLabel('Afternoon Off-Peak');
    if (band === 'EVENING') setTierLabel('Evening Prime');
  };

  const fullRatio =
    facility.pricing.public_rate > 0
      ? Math.max(0, facility.pricing.govt_rate / facility.pricing.public_rate)
      : 1;
  const halfRatio =
    facility.is_partitionable &&
    facility.pricing.half_court_public_rate != null &&
    facility.pricing.half_court_public_rate > 0 &&
    facility.pricing.half_court_govt_rate != null
      ? Math.max(0, facility.pricing.half_court_govt_rate / facility.pricing.half_court_public_rate)
      : fullRatio;

  const gstMode = facility.gst_mode ?? facility.pricing.gst_mode ?? 'EXCLUSIVE';

  const preview = useMemo(() => {
    const gstPct = facility.pricing.gst_percent ?? 18;
    const halfGstPct = facility.pricing.half_court_gst_percent ?? gstPct;
    const parseNonNeg = (raw: string): number | null => {
      if (raw.trim() === '') return null;
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) && n >= 0 ? round2(n) : null;
    };

    if (actionMode === 'RESET') {
      const pubBase = facility.pricing.public_rate;
      const govBase = facility.pricing.govt_rate;
      const pubCalc = computeClientGst(pubBase, gstPct, gstMode);
      const govCalc = computeClientGst(govBase, gstPct, gstMode);
      const halfPub = facility.pricing.half_court_public_rate;
      const halfGov = facility.pricing.half_court_govt_rate;
      const halfPubCalc = halfPub !== null ? computeClientGst(halfPub, halfGstPct, gstMode) : null;
      const halfGovCalc = halfGov !== null ? computeClientGst(halfGov, halfGstPct, gstMode) : null;

      return {
        pubBase: pubCalc.taxableSubtotal,
        govBase: govCalc.taxableSubtotal,
        govAutoDerived: false,
        gstPct,
        pubGst: pubCalc.gstAmount,
        pubTotal: pubCalc.totalPayable,
        govGst: govCalc.gstAmount,
        govTotal: govCalc.totalPayable,
        halfPub,
        halfGov,
        halfGovAutoDerived: false,
        halfGstPct,
        halfPubTotal: halfPubCalc?.totalPayable ?? null,
        halfGovTotal: halfGovCalc?.totalPayable ?? null,
        hasWeekend: false,
        wkndPubBase: pubBase,
        wkndGovBase: govBase,
        wkndGovAutoDerived: false,
        wkndPubTotal: pubCalc.totalPayable,
        wkndGovTotal: govCalc.totalPayable,
      };
    }

    const validPub = parseNonNeg(publicRate);
    const validGov = parseNonNeg(govtRate);

    const effPub = validPub !== null ? validPub : facility.pricing.public_rate;
    const govAutoDerived = validGov === null && validPub !== null;
    const effGov =
      validGov !== null
        ? validGov
        : govAutoDerived
          ? round2(validPub * fullRatio)
          : facility.pricing.govt_rate;

    const pubCalc = computeClientGst(effPub, gstPct, gstMode);
    const govCalc = computeClientGst(effGov, gstPct, gstMode);

    let effHalfPub: number | null = null;
    let effHalfGov: number | null = null;
    let halfGovAutoDerived = false;

    if (facility.is_partitionable) {
      const validHalfPub = parseNonNeg(halfPublicRate);
      const validHalfGov = parseNonNeg(halfGovtRate);

      effHalfPub = validHalfPub !== null ? validHalfPub : facility.pricing.half_court_public_rate;
      halfGovAutoDerived = validHalfGov === null && validHalfPub !== null;
      effHalfGov =
        validHalfGov !== null
          ? validHalfGov
          : validHalfPub !== null
            ? round2(validHalfPub * halfRatio)
            : facility.pricing.half_court_govt_rate;
    }

    const validWkndPub = parseNonNeg(weekendPublicRate);
    const validWkndGov = parseNonNeg(weekendGovtRate);
    const hasWeekend =
      validWkndPub !== null ||
      validWkndGov !== null ||
      (facility.is_partitionable &&
        (parseNonNeg(weekendHalfPublicRate) !== null ||
          parseNonNeg(weekendHalfGovtRate) !== null));

    const effWkndPub = validWkndPub !== null ? validWkndPub : effPub;
    const wkndGovAutoDerived = validWkndGov === null && validWkndPub !== null;
    const effWkndGov =
      validWkndGov !== null
        ? validWkndGov
        : wkndGovAutoDerived
          ? round2(validWkndPub * fullRatio)
          : effGov;

    const wkndPubCalc = computeClientGst(effWkndPub, gstPct, gstMode);
    const wkndGovCalc = computeClientGst(effWkndGov, gstPct, gstMode);
    const halfPubCalc =
      effHalfPub !== null ? computeClientGst(effHalfPub, halfGstPct, gstMode) : null;
    const halfGovCalc =
      effHalfGov !== null ? computeClientGst(effHalfGov, halfGstPct, gstMode) : null;

    return {
      pubBase: pubCalc.taxableSubtotal,
      govBase: govCalc.taxableSubtotal,
      govAutoDerived,
      gstPct,
      pubGst: pubCalc.gstAmount,
      pubTotal: pubCalc.totalPayable,
      govGst: govCalc.gstAmount,
      govTotal: govCalc.totalPayable,
      halfPub: effHalfPub,
      halfGov: effHalfGov,
      halfGovAutoDerived,
      halfGstPct,
      halfPubTotal: halfPubCalc?.totalPayable ?? null,
      halfGovTotal: halfGovCalc?.totalPayable ?? null,
      hasWeekend,
      wkndPubBase: effWkndPub,
      wkndGovBase: effWkndGov,
      wkndGovAutoDerived,
      wkndPubTotal: wkndPubCalc.totalPayable,
      wkndGovTotal: wkndGovCalc.totalPayable,
    };
  }, [
    actionMode,
    facility.is_partitionable,
    facility.pricing,
    gstMode,
    fullRatio,
    halfRatio,
    publicRate,
    govtRate,
    halfPublicRate,
    halfGovtRate,
    weekendPublicRate,
    weekendGovtRate,
    weekendHalfPublicRate,
    weekendHalfGovtRate,
  ]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    if (affectedSlots.length === 0) {
      setErrorMessage(
        selectionMode === 'CUSTOM'
          ? 'Please select at least one time slot to update.'
          : 'No time slots found in the selected time-of-day band.'
      );
      return;
    }

    const payload: BulkSlotPricingPayload = {
      date: selectedDate,
      ...(selectionMode === 'BAND' ? { time_band: timeBand } : { slot_ids: selectedSlotIds }),
      ...(revisionReason.trim() ? { revision_reason: revisionReason.trim() } : {}),
    };

    if (actionMode === 'RESET') {
      payload.reset_to_base = true;
    } else {
      const trimmedLabel = tierLabel.trim();
      if (trimmedLabel && (trimmedLabel.length < 2 || trimmedLabel.length > 64)) {
        setErrorMessage('Pricing tier label must be between 2 and 64 characters.');
        return;
      }

      const parseRateField = (raw: string, fieldLabel: string): number | null | 'INVALID' => {
        if (raw.trim() === '') return null;
        const parsed = Number.parseFloat(raw);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500000) {
          setErrorMessage(`${fieldLabel} must be ₹0 or greater (max ₹5,00,000).`);
          return 'INVALID';
        }
        return round2(parsed);
      };

      const pubVal = parseRateField(publicRate, 'Public Rate override');
      if (pubVal === 'INVALID') return;
      const govVal = parseRateField(govtRate, 'Govt / Police Rate override');
      if (govVal === 'INVALID') return;
      const halfPubVal = facility.is_partitionable
        ? parseRateField(halfPublicRate, 'Half-Court Public override')
        : null;
      if (halfPubVal === 'INVALID') return;
      const halfGovVal = facility.is_partitionable
        ? parseRateField(halfGovtRate, 'Half-Court Govt override')
        : null;
      if (halfGovVal === 'INVALID') return;
      const wkndPubVal = parseRateField(weekendPublicRate, 'Weekend Public Rate override');
      if (wkndPubVal === 'INVALID') return;
      const wkndGovVal = parseRateField(weekendGovtRate, 'Weekend Govt Rate override');
      if (wkndGovVal === 'INVALID') return;
      const wkndHalfPubVal = facility.is_partitionable
        ? parseRateField(weekendHalfPublicRate, 'Weekend Half-Court Public override')
        : null;
      if (wkndHalfPubVal === 'INVALID') return;
      const wkndHalfGovVal = facility.is_partitionable
        ? parseRateField(weekendHalfGovtRate, 'Weekend Half-Court Govt override')
        : null;
      if (wkndHalfGovVal === 'INVALID') return;

      if (
        !trimmedLabel &&
        pubVal === null &&
        govVal === null &&
        halfPubVal === null &&
        halfGovVal === null &&
        wkndPubVal === null &&
        wkndGovVal === null &&
        wkndHalfPubVal === null &&
        wkndHalfGovVal === null
      ) {
        setErrorMessage(
          'Enter at least one rate override or tier label, or switch to "Reset to Base Tariff".'
        );
        return;
      }

      payload.pricing_tier_label = trimmedLabel || null;
      payload.public_rate_override = pubVal;
      payload.govt_rate_override = govVal;
      payload.weekend_public_rate_override = wkndPubVal;
      payload.weekend_govt_rate_override = wkndGovVal;
      if (facility.is_partitionable) {
        payload.half_court_public_override = halfPubVal;
        payload.half_court_govt_override = halfGovVal;
        payload.weekend_half_court_public_override = wkndHalfPubVal;
        payload.weekend_half_court_govt_override = wkndHalfGovVal;
      }
    }

    setErrorMessage(null);
    setSubmitting(true);

    try {
      const res = await adminApi.bulkUpdateSlotPricing(facility.id, payload);
      await onSaved(res);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to update bulk slot pricing.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const modalContent = (
    <div
      className="admin-backdrop-enter fixed inset-0 z-[90] flex items-center justify-center p-4 sm:p-6 md:p-8 bg-slate-900/32 backdrop-blur-[8px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-slot-pricing-title"
        onClick={(e) => e.stopPropagation()}
        className="admin-modal-enter admin-glass-modal relative w-full max-w-[740px] max-h-[88vh] rounded-[30px] flex flex-col overflow-hidden"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 right-10 w-64 h-44 rounded-full bg-[#60A5FA]/20 blur-[70px]"
        />

        {/* Pinned Header */}
        <div className="relative z-10 px-6 py-[18px] bg-white/80 backdrop-blur-xl border-b border-slate-200/70 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-[16px] bg-gradient-to-br from-[#2476FF] to-[#004EC9] text-white flex items-center justify-center shadow-[0_10px_24px_-6px_rgba(22,93,245,0.52),inset_0_1px_1px_rgba(255,255,255,0.4)] shrink-0">
              <MaterialIcon name="sell" className="text-[22px]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="bulk-slot-pricing-title"
                  className="font-display text-[19px] font-extrabold text-[#0F172A] tracking-[-0.025em] truncate"
                >
                  Bulk Slot Pricing
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] font-mono text-[10.5px] font-bold">
                  {facility.code}
                </span>
              </div>
              <p className="text-[12.5px] text-slate-500 font-medium truncate mt-0.5">
                {getConciseFacilityName(facility)} · Base Public ₹
                {facility.pricing.public_rate.toLocaleString('en-IN')} / Govt ₹
                {facility.pricing.govt_rate.toLocaleString('en-IN')} (
                {formatGstBadgeLabel(facility.pricing.gst_percent, gstMode)})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close bulk slot pricing drawer"
            className="admin-glass-btn w-9 h-9 rounded-full flex items-center justify-center text-slate-500 hover:text-[#0F172A] shrink-0"
          >
            <MaterialIcon name="close" className="text-[19px]" />
          </button>
        </div>

        {/* Form Body + Pinned Footer */}
        <form
          onSubmit={handleSubmit}
          className="relative z-10 flex-1 flex flex-col min-h-0 overflow-hidden"
        >
          <div className="admin-modal-scroll flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-4">
            {errorMessage && (
              <div
                role="alert"
                className="admin-panel-expand rounded-2xl bg-rose-50/95 border border-rose-200 px-4 py-3 text-rose-800 text-[13px] font-medium flex items-center gap-2.5"
              >
                <MaterialIcon name="error" className="text-[19px] text-rose-600 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Step 1: Target Slots Selector */}
            <div className="admin-glass-section rounded-[22px] p-5 flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                  1. Target Time Slots
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[11.5px] font-bold tabular-nums">
                  {affectedSlots.length} {affectedSlots.length === 1 ? 'slot' : 'slots'} targeted
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-slate-200/55 border border-white/80">
                <button
                  type="button"
                  onClick={() => {
                    setSelectionMode('BAND');
                    setErrorMessage(null);
                  }}
                  className={`h-9 rounded-full text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    selectionMode === 'BAND'
                      ? 'bg-white text-[#165DF5] shadow-xs ring-1 ring-[#DCE8FE]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MaterialIcon name="wb_twilight" className="text-[16px]" />
                  <span>By Time-of-Day Band</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectionMode('CUSTOM');
                    setErrorMessage(null);
                  }}
                  className={`h-9 rounded-full text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    selectionMode === 'CUSTOM'
                      ? 'bg-white text-[#165DF5] shadow-xs ring-1 ring-[#DCE8FE]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MaterialIcon name="checklist" className="text-[16px]" />
                  <span>Select Specific Slots</span>
                </button>
              </div>

              {selectionMode === 'BAND' ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {buildTimeBandOptions(facility.operating_end).map((band) => {
                    const count = facility.slots.filter((s) =>
                      slotMatchesBand(s.start_time, band.id)
                    ).length;
                    const active = timeBand === band.id;
                    return (
                      <button
                        key={band.id}
                        type="button"
                        onClick={() => handleSelectBandQuick(band.id)}
                        className={`p-3 rounded-2xl text-left border transition-all duration-200 ${
                          active
                            ? 'bg-[#EFF5FF]/95 border-[#165DF5]/70 ring-2 ring-[#165DF5]/15 shadow-xs'
                            : 'bg-white/80 border-slate-200/80 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <MaterialIcon
                            name={band.icon}
                            className={`text-[17px] ${active ? 'text-[#165DF5]' : 'text-slate-400'}`}
                          />
                          <span className="text-[11px] font-bold text-slate-400 tabular-nums">
                            {count}
                          </span>
                        </div>
                        <div className="font-display text-[13px] font-bold text-[#0F172A] mt-1.5">
                          {band.label}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">{band.range}</div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-slate-500 font-medium">
                      Check one or more slot windows below
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedSlotIds(facility.slots.map((s) => s.id))}
                        className="font-semibold text-[#165DF5] hover:underline"
                      >
                        Select all
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setSelectedSlotIds([])}
                        className="font-semibold text-slate-500 hover:text-slate-800"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="max-h-44 overflow-y-auto rounded-2xl bg-white/85 border border-slate-200/80 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {facility.slots.map((slot) => {
                      const checked = selectedSlotIds.includes(slot.id);
                      return (
                        <label
                          key={slot.id}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition-all text-[12px] ${
                            checked
                              ? 'bg-[#EFF5FF]/90 border-[#165DF5]/60 text-[#0F172A]'
                              : 'bg-slate-50/70 border-slate-200/70 text-slate-700 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSlotSelection(slot.id)}
                              className="rounded border-slate-300 text-[#165DF5] focus:ring-[#165DF5]"
                            />
                            <span className="font-semibold tabular-nums truncate">
                              {formatTime12h(slot.start_time)} – {formatTime12h(slot.end_time)}
                            </span>
                          </div>
                          <span className="text-[11px] font-semibold text-slate-500 tabular-nums shrink-0">
                            ₹{slot.effective_public_rate.toLocaleString('en-IN')}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: Pricing Action & Overrides */}
            <div className="admin-glass-section rounded-[22px] p-5 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                  2. Pricing Rule to Apply
                </span>

                <div className="inline-flex items-center p-1 rounded-full bg-slate-200/60 border border-white/80">
                  <button
                    type="button"
                    onClick={() => setActionMode('OVERRIDE')}
                    className={`h-7 px-3 rounded-full text-[11.5px] font-semibold transition-all ${
                      actionMode === 'OVERRIDE'
                        ? 'bg-white text-[#165DF5] shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Custom Tier &amp; Rate
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionMode('RESET')}
                    className={`h-7 px-3 rounded-full text-[11.5px] font-semibold transition-all ${
                      actionMode === 'RESET'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Reset to Base Tariff
                  </button>
                </div>
              </div>

              {actionMode === 'RESET' ? (
                <div className="rounded-2xl bg-slate-50/90 border border-slate-200/80 px-4 py-3.5 flex items-start gap-2.5 text-[12.5px] text-slate-600">
                  <MaterialIcon name="restart_alt" className="text-[19px] text-[#165DF5] shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    Clears custom slot rate overrides and tier labels on all{' '}
                    <strong className="text-[#0F172A]">{affectedSlots.length} targeted slot(s)</strong>,
                    restoring live fallback to the facility&apos;s base Tariff (Public{' '}
                    <strong>₹{facility.pricing.public_rate.toLocaleString('en-IN')}</strong> / Govt{' '}
                    <strong>₹{facility.pricing.govt_rate.toLocaleString('en-IN')}</strong>).
                  </p>
                </div>
              ) : (
                <>
                  {/* Tier Label + Quick Presets */}
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor="bulk-slot-tier-label"
                      className="text-[12px] font-semibold text-slate-700"
                    >
                      Pricing Tier Label (Optional · 2–64 chars)
                    </label>
                    <input
                      id="bulk-slot-tier-label"
                      type="text"
                      maxLength={64}
                      value={tierLabel}
                      onChange={(e) => setTierLabel(e.target.value)}
                      placeholder='e.g., "Afternoon Off-Peak" or "Evening Prime"'
                      className={INPUT_CLASS}
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-400">Presets:</span>
                      {TIER_LABEL_PRESETS.map((preset) => (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => setTierLabel(preset.value)}
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold transition-colors ${
                            tierLabel === preset.value
                              ? 'bg-[#165DF5] text-white'
                              : 'admin-glass-chip text-slate-600 hover:text-[#165DF5]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Full Court Rate Overrides */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="bulk-slot-public-rate"
                        className="text-[12px] font-semibold text-slate-700"
                      >
                        Public Rate Override (/hr)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[14px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="bulk-slot-public-rate"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={publicRate}
                          onChange={(e) => setPublicRate(e.target.value)}
                          placeholder={`Base: ${facility.pricing.public_rate}`}
                          className={`${INPUT_CLASS} pl-8`}
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="bulk-slot-govt-rate"
                        className="text-[12px] font-semibold text-[#165DF5] flex items-center justify-between"
                      >
                        <span>Govt / Police Rate (Optional)</span>
                        {preview.govAutoDerived && (
                          <span className="text-[10.5px] font-semibold text-emerald-600">
                            Auto-derived
                          </span>
                        )}
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[14px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="bulk-slot-govt-rate"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={govtRate}
                          onChange={(e) => setGovtRate(e.target.value)}
                          placeholder={
                            preview.govAutoDerived
                              ? `Auto: ₹${preview.govBase.toFixed(2)}`
                              : `Base: ${facility.pricing.govt_rate}`
                          }
                          className={`${INPUT_CLASS} pl-8 text-[#165DF5]`}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Conditional Half-Court Overrides for Partitionable Venues */}
                  {facility.is_partitionable && (
                    <div className="rounded-2xl bg-slate-50/85 border border-slate-200/80 p-3.5 flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">
                          Half-Court Partition Overrides (Optional)
                        </span>
                        <span className="text-[11px] text-slate-400">
                          Leave blank to use Base Half-Court Tariff
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="relative">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            aria-label="Half-court public rate override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={halfPublicRate}
                            onChange={(e) => setHalfPublicRate(e.target.value)}
                            placeholder={`Half Public (Base: ${facility.pricing.half_court_public_rate ?? '—'})`}
                            className={`${INPUT_CLASS} h-10 pl-8 text-[13px]`}
                          />
                        </div>
                        <div className="relative">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            aria-label="Half-court govt rate override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={halfGovtRate}
                            onChange={(e) => setHalfGovtRate(e.target.value)}
                            placeholder={
                              preview.halfGovAutoDerived && preview.halfGov !== null
                                ? `Auto Half Govt: ₹${preview.halfGov.toFixed(2)}`
                                : `Half Govt (Base: ${facility.pricing.half_court_govt_rate ?? '—'})`
                            }
                            className={`${INPUT_CLASS} h-10 pl-8 text-[13px] text-[#165DF5]`}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                  {/* Optional Weekend (Sat–Sun) Rate Overrides */}
                  <div className="rounded-2xl bg-indigo-50/45 border border-indigo-200/70 p-3.5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-indigo-700 flex items-center gap-1.5">
                        <MaterialIcon name="weekend" className="text-[15px]" />
                        Weekend (Sat–Sun) Rate Overrides (Optional)
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Leave blank to use Mon–Fri rate
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          aria-label="Weekend public rate override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={weekendPublicRate}
                          onChange={(e) => setWeekendPublicRate(e.target.value)}
                          placeholder="Sat–Sun Public Rate (/hr)"
                          className={`${INPUT_CLASS} h-10 pl-8 text-[13px]`}
                        />
                      </div>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          aria-label="Weekend govt rate override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={weekendGovtRate}
                          onChange={(e) => setWeekendGovtRate(e.target.value)}
                          placeholder={
                            preview.wkndGovAutoDerived
                              ? `Auto Sat–Sun Govt: ₹${preview.wkndGovBase.toFixed(2)}`
                              : 'Sat–Sun Govt Rate (Optional)'
                          }
                          className={`${INPUT_CLASS} h-10 pl-8 text-[13px] text-[#165DF5]`}
                        />
                      </div>
                    </div>

                    {facility.is_partitionable && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-indigo-200/60">
                        <div className="relative">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            aria-label="Weekend half-court public rate override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={weekendHalfPublicRate}
                            onChange={(e) => setWeekendHalfPublicRate(e.target.value)}
                            placeholder="Sat–Sun Half Public (Optional)"
                            className={`${INPUT_CLASS} h-9 pl-8 text-[12.5px]`}
                          />
                        </div>
                        <div className="relative">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            aria-label="Weekend half-court govt rate override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={weekendHalfGovtRate}
                            onChange={(e) => setWeekendHalfGovtRate(e.target.value)}
                            placeholder="Sat–Sun Half Govt (Optional)"
                            className={`${INPUT_CLASS} h-9 pl-8 text-[12.5px] text-[#165DF5]`}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Live Checkout Preview */}
              <div className="rounded-2xl bg-white/90 border border-slate-200/85 p-3.5 flex flex-col gap-2.5 tabular-nums">
                <div className="flex items-center justify-between text-[10.5px] font-bold uppercase tracking-[0.07em] text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <MaterialIcon name="visibility" className="text-[14px] text-[#165DF5]" />
                    Effective Checkout Preview ({formatGstBadgeLabel(preview.gstPct, gstMode)})
                  </span>
                  <span>
                    {actionMode === 'RESET'
                      ? 'Facility Base Tariff'
                      : tierLabel.trim() || 'Custom Slot Rate'}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-slate-50 border border-slate-200/75 px-3 py-2.5">
                    <div className="text-[10.5px] font-bold uppercase text-slate-500">
                      Public Total (Mon–Fri)
                    </div>
                    <div className="font-display text-[17px] font-extrabold text-[#0F172A]">
                      {formatInr(preview.pubTotal)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {gstMode === 'INCLUSIVE'
                        ? `Taxable ${formatInr(preview.pubBase)} + Incl. GST ${formatInr(preview.pubGst)}`
                        : `Base ${formatInr(preview.pubBase)} + GST ${formatInr(preview.pubGst)}`}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#EFF5FF]/85 border border-[#DCE8FE] px-3 py-2.5">
                    <div className="text-[10.5px] font-bold uppercase text-[#165DF5]">
                      Govt / Police Total (Mon–Fri)
                    </div>
                    <div className="font-display text-[17px] font-extrabold text-[#165DF5]">
                      {formatInr(preview.govTotal)}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {gstMode === 'INCLUSIVE' ? 'Taxable' : 'Subtotal'} {formatInr(preview.govBase)}
                      {preview.govAutoDerived ? ' (auto ratio)' : ''} + GST{' '}
                      {formatInr(preview.govGst)}
                    </div>
                  </div>
                </div>
                {preview.hasWeekend && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-indigo-100 text-[11.5px] text-indigo-700">
                    <span>
                      Sat–Sun Public:{' '}
                      <strong className="text-indigo-900">
                        {formatInr(preview.wkndPubTotal)}
                      </strong>
                    </span>
                    <span>
                      Sat–Sun Govt:{' '}
                      <strong className="text-[#165DF5]">
                        {formatInr(preview.wkndGovTotal)}
                      </strong>
                      {preview.wkndGovAutoDerived ? ' (auto ratio)' : ''}
                    </span>
                  </div>
                )}
                {facility.is_partitionable &&
                  preview.halfPubTotal !== null &&
                  preview.halfGovTotal !== null && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11.5px] text-slate-600">
                      <span>
                        Half Court Public:{' '}
                        <strong className="text-[#0F172A]">
                          {formatInr(preview.halfPubTotal)}
                        </strong>{' '}
                        (base ₹{preview.halfPub?.toLocaleString('en-IN')})
                      </span>
                      <span>
                        Half Court Govt:{' '}
                        <strong className="text-[#165DF5]">
                          {formatInr(preview.halfGovTotal)}
                        </strong>{' '}
                        (base ₹{preview.halfGov?.toLocaleString('en-IN')}
                        {preview.halfGovAutoDerived ? ' · auto' : ''})
                      </span>
                    </div>
                  )}
              </div>
            </div>

            {/* Step 3: Optional Revision Reason */}
            <div className="admin-glass-section rounded-[22px] p-5 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="bulk-slot-revision-reason"
                  className="text-[12.5px] font-bold text-[#0F172A] flex items-center gap-1.5"
                >
                  <MaterialIcon name="description" className="text-[17px] text-[#165DF5]" />
                  <span>Revision Reason / Dept. Order Ref</span>
                </label>
                <span className="text-[11px] font-medium text-slate-400">
                  Optional · Immutable Audit Log
                </span>
              </div>
              <input
                id="bulk-slot-revision-reason"
                type="text"
                maxLength={500}
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder='e.g., "Floodlight evening surcharge circular #12"'
                className={INPUT_CLASS}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {REASON_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setRevisionReason(preset)}
                    className="admin-glass-chip px-2.5 py-0.5 rounded-full text-[11px] font-semibold text-slate-600 hover:text-[#165DF5]"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Pinned Footer */}
          <div className="shrink-0 px-6 py-4 bg-white/85 backdrop-blur-xl border-t border-slate-200/70 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="admin-glass-btn h-11 px-5 rounded-full text-[13.5px] font-semibold inline-flex items-center justify-center"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || affectedSlots.length === 0}
              className="admin-glass-btn-primary h-11 px-6 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              <MaterialIcon
                name={submitting ? 'progress_activity' : actionMode === 'RESET' ? 'restart_alt' : 'check_circle'}
                className={`text-[18px] ${submitting ? 'animate-spin' : ''}`}
              />
              <span>
                {submitting
                  ? 'Applying...'
                  : actionMode === 'RESET'
                    ? `Reset ${affectedSlots.length} Slot${affectedSlots.length === 1 ? '' : 's'} to Base`
                    : `Apply to ${affectedSlots.length} Slot${affectedSlots.length === 1 ? '' : 's'}`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
