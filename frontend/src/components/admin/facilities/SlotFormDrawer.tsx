import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  ApiAdminFacility,
  ApiManagedSlot,
  CreateSlotPayload,
  ManagedSlotStatus,
  UpdateSlotPayload,
} from '@/api/client';
import { MaterialIcon } from '@/components/ui/MaterialIcon';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';
import { getConciseFacilityName } from './FacilityDirectoryCard';

interface SlotFormDrawerProps {
  mode: 'create' | 'edit';
  facility: ApiAdminFacility;
  selectedDate: string;
  slot?: ApiManagedSlot | null;
  onClose: () => void;
  onSubmit: (payload: CreateSlotPayload | UpdateSlotPayload) => Promise<void>;
}

const QUICK_REASONS = ['Court resurfacing', 'Police event', 'Equipment maintenance'];

const PRICING_TIER_PRESETS: Array<{
  id: string;
  label: string;
  tierValue: string | null;
}> = [
  { id: 'base', label: 'Base Tariff', tierValue: null },
  { id: 'morning', label: 'Morning', tierValue: 'Morning' },
  { id: 'offpeak', label: 'Afternoon Off-Peak', tierValue: 'Afternoon Off-Peak' },
  { id: 'prime', label: 'Evening Prime / Floodlight', tierValue: 'Evening Prime' },
];

function formatInr(val: number): string {
  return `₹${(Number.isFinite(val) ? val : 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const INPUT_CLASS =
  'w-full h-11 px-3.5 rounded-2xl bg-white/90 border border-slate-200/90 text-[#0F172A] text-[13.5px] font-medium placeholder:text-slate-400 outline-none shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] focus:bg-white focus:border-[#165DF5] focus:ring-2 focus:ring-[#165DF5]/15 transition-all';

const SLOT_STATUS_OPTIONS: Array<{
  value: ManagedSlotStatus;
  label: string;
  dotClass: string;
  activeClass: string;
}> = [
  {
    value: 'OPEN',
    label: 'Open',
    dotClass: 'bg-emerald-500',
    activeClass:
      'bg-white/95 text-emerald-700 shadow-[0_4px_12px_-4px_rgba(16,185,129,0.28),inset_0_1px_0_rgba(255,255,255,1)] ring-1 ring-emerald-200/90',
  },
  {
    value: 'BLOCKED_MAINTENANCE',
    label: 'Maintenance',
    dotClass: 'bg-amber-500',
    activeClass:
      'bg-white/95 text-amber-800 shadow-[0_4px_12px_-4px_rgba(245,158,11,0.28),inset_0_1px_0_rgba(255,255,255,1)] ring-1 ring-amber-200/90',
  },
  {
    value: 'RESERVED_DEPARTMENT',
    label: 'Dept Reserved',
    dotClass: 'bg-indigo-500',
    activeClass:
      'bg-white/95 text-indigo-700 shadow-[0_4px_12px_-4px_rgba(99,102,241,0.28),inset_0_1px_0_rgba(255,255,255,1)] ring-1 ring-indigo-200/90',
  },
];

function normalizeTimeInputValue(hhmm?: string | null, fallback = '23:00'): string {
  if (!hhmm) return fallback;
  const trimmed = hhmm.trim();
  if (trimmed === '24:00' || trimmed === '24:00:00') return '00:00';
  return trimmed.slice(0, 5);
}

function computeDurationMins(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(sm)) {
    return 0;
  }
  const startMins = sh * 60 + sm;
  const trimmedEnd = end.trim();
  if (
    trimmedEnd === '24:00' ||
    trimmedEnd === '24:00:00' ||
    trimmedEnd === '00:00' ||
    trimmedEnd === '00:00:00'
  ) {
    return startMins > 0 ? 1440 - startMins : 0;
  }
  const [eh, em] = trimmedEnd.split(':').map(Number);
  if (!Number.isFinite(eh) || !Number.isFinite(em)) {
    return 0;
  }
  return eh * 60 + em - startMins;
}

export function SlotFormDrawer({
  mode,
  facility,
  selectedDate,
  slot,
  onClose,
  onSubmit,
}: SlotFormDrawerProps) {
  const [startTime, setStartTime] = useState(normalizeTimeInputValue(slot?.start_time, '22:00'));
  const [endTime, setEndTime] = useState(normalizeTimeInputValue(slot?.end_time, '23:00'));
  const [maxCapacity, setMaxCapacity] = useState(
    String(slot?.max_capacity ?? facility.max_capacity_per_slot)
  );
  const [scope, setScope] = useState<'RECURRING' | 'DATE_ONLY'>(
    slot?.slot_date ? 'DATE_ONLY' : 'RECURRING'
  );
  const [status, setStatus] = useState<ManagedSlotStatus>(
    slot?.status === 'BLOCKED_MAINTENANCE' || slot?.status === 'RESERVED_DEPARTMENT'
      ? slot.status
      : 'OPEN'
  );
  const [blockReason, setBlockReason] = useState(slot?.block_reason ?? '');
  const [pricingTierLabel, setPricingTierLabel] = useState(slot?.pricing_tier_label ?? '');
  const [publicRateOverride, setPublicRateOverride] = useState(
    slot?.public_rate_override != null ? String(slot.public_rate_override) : ''
  );
  const [govtRateOverride, setGovtRateOverride] = useState(
    slot?.govt_rate_override != null ? String(slot.govt_rate_override) : ''
  );
  const [halfCourtPublicOverride, setHalfCourtPublicOverride] = useState(
    slot?.half_court_public_override != null ? String(slot.half_court_public_override) : ''
  );
  const [halfCourtGovtOverride, setHalfCourtGovtOverride] = useState(
    slot?.half_court_govt_override != null ? String(slot.half_court_govt_override) : ''
  );
  const [weekendPublicOverride, setWeekendPublicOverride] = useState(
    slot?.weekend_public_rate_override != null ? String(slot.weekend_public_rate_override) : ''
  );
  const [weekendGovtOverride, setWeekendGovtOverride] = useState(
    slot?.weekend_govt_rate_override != null ? String(slot.weekend_govt_rate_override) : ''
  );
  const [weekendHalfPublicOverride, setWeekendHalfPublicOverride] = useState(
    slot?.weekend_half_court_public_override != null
      ? String(slot.weekend_half_court_public_override)
      : ''
  );
  const [weekendHalfGovtOverride, setWeekendHalfGovtOverride] = useState(
    slot?.weekend_half_court_govt_override != null
      ? String(slot.weekend_half_court_govt_override)
      : ''
  );
  const [revisionReason, setRevisionReason] = useState('');
  const [resetToBaseRequested, setResetToBaseRequested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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

  const durationMins = useMemo(() => computeDurationMins(startTime, endTime), [startTime, endTime]);

  const fullConcessionRatio =
    facility.pricing.public_rate > 0
      ? Math.max(0, facility.pricing.govt_rate / facility.pricing.public_rate)
      : 1;
  const halfConcessionRatio =
    facility.is_partitionable &&
    facility.pricing.half_court_public_rate != null &&
    facility.pricing.half_court_public_rate > 0 &&
    facility.pricing.half_court_govt_rate != null
      ? Math.max(0, facility.pricing.half_court_govt_rate / facility.pricing.half_court_public_rate)
      : fullConcessionRatio;

  const hasCustomOverrideInputs = Boolean(
    pricingTierLabel.trim() ||
      publicRateOverride.trim() ||
      govtRateOverride.trim() ||
      halfCourtPublicOverride.trim() ||
      halfCourtGovtOverride.trim() ||
      weekendPublicOverride.trim() ||
      weekendGovtOverride.trim() ||
      weekendHalfPublicOverride.trim() ||
      weekendHalfGovtOverride.trim()
  );

  const gstMode = facility.gst_mode ?? facility.pricing.gst_mode ?? 'EXCLUSIVE';

  const pricingPreview = useMemo(() => {
    const gstPct = facility.pricing.gst_percent ?? 18;
    const parseNonNeg = (raw: string): number | null => {
      if (raw.trim() === '') return null;
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) && n >= 0 ? round2(n) : null;
    };

    const validPub = parseNonNeg(publicRateOverride);
    const validGov = parseNonNeg(govtRateOverride);

    const effectivePub = validPub !== null ? validPub : facility.pricing.public_rate;
    const govAutoDerived = validGov === null && validPub !== null;
    const effectiveGov =
      validGov !== null
        ? validGov
        : govAutoDerived
          ? round2(validPub * fullConcessionRatio)
          : facility.pricing.govt_rate;

    const validHalfPub = facility.is_partitionable ? parseNonNeg(halfCourtPublicOverride) : null;
    const validHalfGov = facility.is_partitionable ? parseNonNeg(halfCourtGovtOverride) : null;
    const halfGovAutoDerived = validHalfGov === null && validHalfPub !== null;
    const autoHalfGov =
      halfGovAutoDerived && validHalfPub !== null
        ? round2(validHalfPub * halfConcessionRatio)
        : facility.pricing.half_court_govt_rate;

    const validWkndPub = parseNonNeg(weekendPublicOverride);
    const validWkndGov = parseNonNeg(weekendGovtOverride);
    const hasWeekendInput =
      validWkndPub !== null ||
      validWkndGov !== null ||
      (facility.is_partitionable &&
        (parseNonNeg(weekendHalfPublicOverride) !== null ||
          parseNonNeg(weekendHalfGovtOverride) !== null));

    const effectiveWkndPub = validWkndPub !== null ? validWkndPub : effectivePub;
    const wkndGovAutoDerived = validWkndGov === null && validWkndPub !== null;
    const effectiveWkndGov =
      validWkndGov !== null
        ? validWkndGov
        : wkndGovAutoDerived
          ? round2(validWkndPub * fullConcessionRatio)
          : effectiveGov;

    const validWkndHalfPub = facility.is_partitionable
      ? parseNonNeg(weekendHalfPublicOverride)
      : null;
    const validWkndHalfGov = facility.is_partitionable
      ? parseNonNeg(weekendHalfGovtOverride)
      : null;
    const wkndHalfGovAutoDerived = validWkndHalfGov === null && validWkndHalfPub !== null;
    const autoWkndHalfGov =
      wkndHalfGovAutoDerived && validWkndHalfPub !== null
        ? round2(validWkndHalfPub * halfConcessionRatio)
        : autoHalfGov;

    const pubCalc = computeClientGst(effectivePub, gstPct, gstMode);
    const govCalc = computeClientGst(effectiveGov, gstPct, gstMode);
    const wkndPubCalc = computeClientGst(effectiveWkndPub, gstPct, gstMode);
    const wkndGovCalc = computeClientGst(effectiveWkndGov, gstPct, gstMode);

    return {
      gstPct,
      effectivePub,
      effectiveGov,
      govAutoDerived,
      pubTotal: pubCalc.totalPayable,
      govTotal: govCalc.totalPayable,
      halfGovAutoDerived,
      autoHalfGov,
      hasWeekendInput,
      effectiveWkndPub,
      effectiveWkndGov,
      wkndGovAutoDerived,
      wkndPubTotal: wkndPubCalc.totalPayable,
      wkndGovTotal: wkndGovCalc.totalPayable,
      wkndHalfGovAutoDerived,
      autoWkndHalfGov,
    };
  }, [
    facility.is_partitionable,
    facility.pricing,
    gstMode,
    fullConcessionRatio,
    halfConcessionRatio,
    publicRateOverride,
    govtRateOverride,
    halfCourtPublicOverride,
    halfCourtGovtOverride,
    weekendPublicOverride,
    weekendGovtOverride,
    weekendHalfPublicOverride,
    weekendHalfGovtOverride,
  ]);

  const handleResetToBase = () => {
    setPricingTierLabel('');
    setPublicRateOverride('');
    setGovtRateOverride('');
    setHalfCourtPublicOverride('');
    setHalfCourtGovtOverride('');
    setWeekendPublicOverride('');
    setWeekendGovtOverride('');
    setWeekendHalfPublicOverride('');
    setWeekendHalfGovtOverride('');
    setResetToBaseRequested(true);
    setErrorMessage(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    if (durationMins <= 0) {
      setErrorMessage('End time must be strictly after start time.');
      return;
    }

    const parsedCap = Number.parseInt(maxCapacity, 10);
    if (!Number.isFinite(parsedCap) || parsedCap < 1 || parsedCap > 500) {
      setErrorMessage('Max capacity must be between 1 and 500.');
      return;
    }

    if (mode === 'edit' && slot && parsedCap < slot.active_bookings_count) {
      setErrorMessage(
        `Capacity cannot be lower than the ${slot.active_bookings_count} active booking(s) on this slot.`
      );
      return;
    }

    const trimmedLabel = pricingTierLabel.trim();
    if (trimmedLabel && (trimmedLabel.length < 2 || trimmedLabel.length > 64)) {
      setErrorMessage('Pricing tier label must be between 2 and 64 characters.');
      return;
    }

    const parseOptionalNum = (raw: string, label: string): number | null | 'INVALID' => {
      if (raw.trim() === '') return null;
      const num = Number.parseFloat(raw);
      if (!Number.isFinite(num) || num < 0 || num > 500000) {
        setErrorMessage(`${label} must be ₹0 or greater (max ₹5,00,000).`);
        return 'INVALID';
      }
      return round2(num);
    };

    const pubOv = parseOptionalNum(publicRateOverride, 'Public Rate override');
    if (pubOv === 'INVALID') return;
    const govOv = parseOptionalNum(govtRateOverride, 'Govt / Police Rate override');
    if (govOv === 'INVALID') return;
    const halfPubOv = facility.is_partitionable
      ? parseOptionalNum(halfCourtPublicOverride, 'Half-Court Public override')
      : null;
    if (halfPubOv === 'INVALID') return;
    const halfGovOv = facility.is_partitionable
      ? parseOptionalNum(halfCourtGovtOverride, 'Half-Court Govt override')
      : null;
    if (halfGovOv === 'INVALID') return;
    const wkndPubOv = parseOptionalNum(weekendPublicOverride, 'Weekend Public Rate override');
    if (wkndPubOv === 'INVALID') return;
    const wkndGovOv = parseOptionalNum(weekendGovtOverride, 'Weekend Govt Rate override');
    if (wkndGovOv === 'INVALID') return;
    const wkndHalfPubOv = facility.is_partitionable
      ? parseOptionalNum(weekendHalfPublicOverride, 'Weekend Half-Court Public override')
      : null;
    if (wkndHalfPubOv === 'INVALID') return;
    const wkndHalfGovOv = facility.is_partitionable
      ? parseOptionalNum(weekendHalfGovtOverride, 'Weekend Half-Court Govt override')
      : null;
    if (wkndHalfGovOv === 'INVALID') return;

    setErrorMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'create') {
        const payload: CreateSlotPayload = {
          start_time: startTime,
          end_time: endTime,
          max_capacity: parsedCap,
          slot_date: scope === 'DATE_ONLY' ? selectedDate : null,
          status,
          block_reason: status === 'OPEN' ? null : blockReason.trim() || null,
          pricing_tier_label: trimmedLabel || null,
          public_rate_override: pubOv,
          govt_rate_override: govOv,
          weekend_public_rate_override: wkndPubOv,
          weekend_govt_rate_override: wkndGovOv,
          ...(facility.is_partitionable
            ? {
                half_court_public_override: halfPubOv,
                half_court_govt_override: halfGovOv,
                weekend_half_court_public_override: wkndHalfPubOv,
                weekend_half_court_govt_override: wkndHalfGovOv,
              }
            : {}),
          ...(revisionReason.trim() ? { revision_reason: revisionReason.trim() } : {}),
        };
        await onSubmit(payload);
      } else {
        const isClearingAllToBase =
          resetToBaseRequested &&
          !trimmedLabel &&
          pubOv === null &&
          govOv === null &&
          halfPubOv === null &&
          halfGovOv === null &&
          wkndPubOv === null &&
          wkndGovOv === null &&
          wkndHalfPubOv === null &&
          wkndHalfGovOv === null;

        const payload: UpdateSlotPayload = {
          start_time: startTime,
          end_time: endTime,
          max_capacity: parsedCap,
          status,
          block_reason: status === 'OPEN' ? null : blockReason.trim() || null,
          date: selectedDate,
          ...(isClearingAllToBase
            ? { reset_to_base: true }
            : {
                pricing_tier_label: trimmedLabel || null,
                public_rate_override: pubOv,
                govt_rate_override: govOv,
                weekend_public_rate_override: wkndPubOv,
                weekend_govt_rate_override: wkndGovOv,
                ...(facility.is_partitionable
                  ? {
                      half_court_public_override: halfPubOv,
                      half_court_govt_override: halfGovOv,
                      weekend_half_court_public_override: wkndHalfPubOv,
                      weekend_half_court_govt_override: wkndHalfGovOv,
                    }
                  : {}),
              }),
          ...(revisionReason.trim() ? { revision_reason: revisionReason.trim() } : {}),
        };
        await onSubmit(payload);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save time slot.');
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
        aria-labelledby="slot-drawer-title"
        onClick={(e) => e.stopPropagation()}
        className="admin-modal-enter admin-glass-modal relative w-full max-w-[540px] max-h-[86vh] rounded-[30px] flex flex-col overflow-hidden"
      >
        {/* Soft Ambient Specular Glow inside Glass Modal */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 right-8 w-56 h-40 rounded-full bg-[#60A5FA]/20 blur-[70px]"
        />

        {/* Pinned Header */}
        <div className="relative z-10 px-6 py-[18px] bg-white/75 backdrop-blur-xl border-b border-slate-200/70 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-[16px] bg-gradient-to-br from-[#2476FF] to-[#004EC9] text-white flex items-center justify-center shadow-[0_10px_24px_-6px_rgba(22,93,245,0.52),inset_0_1px_1px_rgba(255,255,255,0.4)] shrink-0">
              <MaterialIcon
                name={mode === 'create' ? 'more_time' : 'edit_calendar'}
                className="text-[22px]"
              />
            </div>
            <div className="min-w-0">
              <h2
                id="slot-drawer-title"
                className="font-display text-[18.5px] font-extrabold text-[#0F172A] tracking-[-0.02em]"
              >
                {mode === 'create' ? 'Add Time Slot' : 'Edit Slot Window'}
              </h2>
              <p className="text-[12.5px] text-slate-500 font-medium truncate">
                {getConciseFacilityName(facility)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="admin-glass-btn w-9 h-9 rounded-full flex items-center justify-center text-slate-500 hover:text-[#0F172A] shrink-0"
          >
            <MaterialIcon name="close" className="text-[19px]" />
          </button>
        </div>

        {/* Form Shell: Scrollable Body + Pinned Liquid Glass Footer */}
        <form onSubmit={handleSubmit} className="relative z-10 flex-1 flex flex-col min-h-0 overflow-hidden">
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

            {/* Timing & Capacity */}
            <div
              style={{ animationDelay: '40ms' }}
              className="admin-row-enter admin-glass-section rounded-[22px] p-5 flex flex-col gap-4"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                  Window &amp; Capacity
                </span>
                {durationMins > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] text-[11px] font-bold tabular-nums">
                    {durationMins} min window
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3.5">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="slot-start-time"
                    className="text-[12.5px] font-semibold text-slate-700"
                  >
                    Start Time
                  </label>
                  <input
                    id="slot-start-time"
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="slot-end-time"
                    className="text-[12.5px] font-semibold text-slate-700"
                  >
                    End Time
                  </label>
                  <input
                    id="slot-end-time"
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="slot-max-capacity"
                  className="text-[12.5px] font-semibold text-slate-700"
                >
                  Max Capacity for This Slot
                </label>
                <input
                  id="slot-max-capacity"
                  type="number"
                  min={mode === 'edit' && slot ? Math.max(1, slot.active_bookings_count) : 1}
                  max={500}
                  required
                  value={maxCapacity}
                  onChange={(e) => setMaxCapacity(e.target.value)}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
                {mode === 'edit' && slot && slot.active_bookings_count > 0 && (
                  <span className="text-[12px] text-slate-500">
                    {slot.active_bookings_count} active booking(s) currently occupy this window on{' '}
                    {selectedDate}.
                  </span>
                )}
              </div>
            </div>

            {/* Schedule Scope (Create mode only) */}
            {mode === 'create' && (
              <div
                style={{ animationDelay: '85ms' }}
                className="admin-row-enter admin-glass-section rounded-[22px] p-5 flex flex-col gap-3"
              >
                <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                  Schedule Scope
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setScope('RECURRING')}
                    className={`p-3.5 rounded-2xl text-left border transition-all duration-200 ${
                      scope === 'RECURRING'
                        ? 'bg-[#EFF5FF]/90 border-[#165DF5]/65 ring-2 ring-[#165DF5]/15 shadow-[0_8px_20px_-10px_rgba(22,93,245,0.35)] text-[#0F172A]'
                        : 'admin-glass-chip text-slate-600'
                    }`}
                  >
                    <div className="font-display text-[13px] font-bold">Daily Schedule</div>
                    <div className="text-[11.5px] text-slate-500 mt-0.5">Repeats every day</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope('DATE_ONLY')}
                    className={`p-3.5 rounded-2xl text-left border transition-all duration-200 ${
                      scope === 'DATE_ONLY'
                        ? 'bg-[#EFF5FF]/90 border-[#165DF5]/65 ring-2 ring-[#165DF5]/15 shadow-[0_8px_20px_-10px_rgba(22,93,245,0.35)] text-[#0F172A]'
                        : 'admin-glass-chip text-slate-600'
                    }`}
                  >
                    <div className="font-display text-[13px] font-bold">Selected Date Only</div>
                    <div className="text-[11.5px] text-slate-500 mt-0.5 tabular-nums">
                      {selectedDate}
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* Availability Status */}
            <div
              style={{ animationDelay: '130ms' }}
              className="admin-row-enter admin-glass-section rounded-[22px] p-5 flex flex-col gap-3.5"
            >
              <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                Availability Status
              </span>

              <div
                role="group"
                aria-label="Slot availability status"
                className="grid grid-cols-3 gap-1 p-1 rounded-full bg-slate-200/55 border border-white/80 shadow-inner"
              >
                {SLOT_STATUS_OPTIONS.map((opt) => {
                  const active = status === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setStatus(opt.value)}
                      className={`h-9 rounded-full text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all duration-200 ${
                        active
                          ? opt.activeClass
                          : 'text-slate-500 hover:text-slate-800 hover:bg-white/50'
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${opt.dotClass}`} />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {status !== 'OPEN' && (
                <div className="admin-panel-expand flex flex-col gap-2 pt-1">
                  <label
                    htmlFor="slot-block-reason"
                    className="text-[12.5px] font-semibold text-slate-700"
                  >
                    Block / Reservation Reason (Optional)
                  </label>
                  <input
                    id="slot-block-reason"
                    type="text"
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                    placeholder="e.g., Court resurfacing or Police event"
                    className={`${INPUT_CLASS} h-10`}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_REASONS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBlockReason(preset)}
                        className="admin-glass-chip px-3 py-1 rounded-full text-slate-600 hover:text-[#165DF5] text-[11px] font-semibold"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Optional Slot Pricing Override */}
            {facility.booking_mode !== 'MONTHLY_MEMBERSHIP_ONLY' && (
              <div
                style={{ animationDelay: '170ms' }}
                className="admin-row-enter admin-glass-section rounded-[22px] p-5 flex flex-col gap-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
                      Slot Pricing Override (Optional)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                        hasCustomOverrideInputs
                          ? 'bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5]'
                          : 'bg-slate-100 border border-slate-200/80 text-slate-500'
                      }`}
                    >
                      {hasCustomOverrideInputs
                        ? pricingTierLabel.trim() || 'Custom Rate'
                        : 'Base Tariff'}
                    </span>
                  </div>

                  {(hasCustomOverrideInputs || slot?.is_custom_slot_price) && (
                    <button
                      type="button"
                      onClick={handleResetToBase}
                      className="text-[11.5px] font-semibold text-slate-500 hover:text-[#165DF5] inline-flex items-center gap-1 transition-colors"
                    >
                      <MaterialIcon name="restart_alt" className="text-[15px]" />
                      <span>Reset to Facility Base Rate</span>
                    </button>
                  )}
                </div>

                {/* Quick Tier Presets */}
                <div className="flex flex-wrap gap-1.5">
                  {PRICING_TIER_PRESETS.map((preset) => {
                    const isBasePreset = preset.tierValue === null;
                    const active = isBasePreset
                      ? !hasCustomOverrideInputs
                      : pricingTierLabel === preset.tierValue;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          if (isBasePreset) {
                            handleResetToBase();
                          } else {
                            setPricingTierLabel(preset.tierValue ?? '');
                            setResetToBaseRequested(false);
                          }
                        }}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all ${
                          active
                            ? 'bg-[#165DF5] text-white shadow-2xs'
                            : 'admin-glass-chip text-slate-600 hover:text-[#165DF5]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {/* Custom Tier Label */}
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="slot-pricing-tier-label"
                    className="text-[12px] font-semibold text-slate-700"
                  >
                    Tier Label (Optional)
                  </label>
                  <input
                    id="slot-pricing-tier-label"
                    type="text"
                    maxLength={64}
                    value={pricingTierLabel}
                    onChange={(e) => {
                      setPricingTierLabel(e.target.value);
                      setResetToBaseRequested(false);
                    }}
                    placeholder='Leave blank for "Base Tariff" or enter e.g. "Evening Prime"'
                    className={`${INPUT_CLASS} h-10`}
                  />
                </div>

                {/* Public & Govt/Police Rate Overrides */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="slot-public-override"
                      className="text-[12px] font-semibold text-slate-700"
                    >
                      Public Rate (/hr)
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                        ₹
                      </span>
                      <input
                        id="slot-public-override"
                        type="number"
                        min={0}
                        max={500000}
                        step="0.01"
                        value={publicRateOverride}
                        onChange={(e) => {
                          setPublicRateOverride(e.target.value);
                          setResetToBaseRequested(false);
                        }}
                        placeholder={`Base: ${facility.pricing.public_rate}`}
                        className={`${INPUT_CLASS} h-10 pl-8 tabular-nums`}
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="slot-govt-override"
                      className="text-[12px] font-semibold text-[#165DF5] flex items-center justify-between gap-1"
                    >
                      <span>Govt Rate</span>
                      {pricingPreview.govAutoDerived && (
                        <span className="text-[10px] font-semibold text-emerald-600">
                          Auto ratio
                        </span>
                      )}
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                        ₹
                      </span>
                      <input
                        id="slot-govt-override"
                        type="number"
                        min={0}
                        max={500000}
                        step="0.01"
                        value={govtRateOverride}
                        onChange={(e) => {
                          setGovtRateOverride(e.target.value);
                          setResetToBaseRequested(false);
                        }}
                        placeholder={
                          pricingPreview.govAutoDerived
                            ? `Auto: ₹${pricingPreview.effectiveGov.toFixed(2)}`
                            : `Base: ${facility.pricing.govt_rate}`
                        }
                        className={`${INPUT_CLASS} h-10 pl-8 tabular-nums text-[#165DF5]`}
                      />
                    </div>
                  </div>
                </div>

                {/* Conditional Half-Court Overrides for Partitionable Venues */}
                {facility.is_partitionable && (
                  <div className="grid grid-cols-2 gap-3 pt-1 border-t border-slate-200/70">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="slot-half-pub-override"
                        className="text-[11.5px] font-semibold text-slate-600"
                      >
                        Half-Court Public (/hr)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="slot-half-pub-override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={halfCourtPublicOverride}
                          onChange={(e) => {
                            setHalfCourtPublicOverride(e.target.value);
                            setResetToBaseRequested(false);
                          }}
                          placeholder={`Base: ${facility.pricing.half_court_public_rate ?? '—'}`}
                          className={`${INPUT_CLASS} h-10 pl-8 tabular-nums`}
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="slot-half-gov-override"
                        className="text-[11.5px] font-semibold text-[#165DF5]"
                      >
                        Half-Court Govt (/hr)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="slot-half-gov-override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={halfCourtGovtOverride}
                          onChange={(e) => {
                            setHalfCourtGovtOverride(e.target.value);
                            setResetToBaseRequested(false);
                          }}
                          placeholder={
                            pricingPreview.halfGovAutoDerived &&
                            pricingPreview.autoHalfGov !== null
                              ? `Auto: ₹${pricingPreview.autoHalfGov.toFixed(2)}`
                              : `Base: ${facility.pricing.half_court_govt_rate ?? '—'}`
                          }
                          className={`${INPUT_CLASS} h-10 pl-8 tabular-nums text-[#165DF5]`}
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
                      Weekend (Sat–Sun) Rate Overrides
                    </span>
                    <span className="text-[10.5px] font-medium text-slate-500">
                      Optional · Fallback to Weekday
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="slot-weekend-public-override"
                        className="text-[11.5px] font-semibold text-slate-700"
                      >
                        Sat–Sun Public (/hr)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="slot-weekend-public-override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={weekendPublicOverride}
                          onChange={(e) => {
                            setWeekendPublicOverride(e.target.value);
                            setResetToBaseRequested(false);
                          }}
                          placeholder={`Same: ${pricingPreview.effectivePub}`}
                          className={`${INPUT_CLASS} h-10 pl-8 tabular-nums`}
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="slot-weekend-govt-override"
                        className="text-[11.5px] font-semibold text-[#165DF5] flex items-center justify-between gap-1"
                      >
                        <span>Sat–Sun Govt</span>
                        {pricingPreview.wkndGovAutoDerived && (
                          <span className="text-[10px] font-semibold text-emerald-600">
                            Auto ratio
                          </span>
                        )}
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[13px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id="slot-weekend-govt-override"
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          value={weekendGovtOverride}
                          onChange={(e) => {
                            setWeekendGovtOverride(e.target.value);
                            setResetToBaseRequested(false);
                          }}
                          placeholder={
                            pricingPreview.wkndGovAutoDerived
                              ? `Auto: ₹${pricingPreview.effectiveWkndGov.toFixed(2)}`
                              : `Same: ${pricingPreview.effectiveGov}`
                          }
                          className={`${INPUT_CLASS} h-10 pl-8 tabular-nums text-[#165DF5]`}
                        />
                      </div>
                    </div>
                  </div>

                  {facility.is_partitionable && (
                    <div className="grid grid-cols-2 gap-3 pt-2 border-t border-indigo-200/60">
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="slot-weekend-half-pub-override"
                          className="text-[11px] font-semibold text-slate-600"
                        >
                          Sat–Sun Half Public
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[12px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            id="slot-weekend-half-pub-override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={weekendHalfPublicOverride}
                            onChange={(e) => {
                              setWeekendHalfPublicOverride(e.target.value);
                              setResetToBaseRequested(false);
                            }}
                            placeholder="Same as weekday"
                            className={`${INPUT_CLASS} h-9 pl-7 text-[12.5px] tabular-nums`}
                          />
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="slot-weekend-half-gov-override"
                          className="text-[11px] font-semibold text-[#165DF5]"
                        >
                          Sat–Sun Half Govt
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[12px] pointer-events-none">
                            ₹
                          </span>
                          <input
                            id="slot-weekend-half-gov-override"
                            type="number"
                            min={0}
                            max={500000}
                            step="0.01"
                            value={weekendHalfGovtOverride}
                            onChange={(e) => {
                              setWeekendHalfGovtOverride(e.target.value);
                              setResetToBaseRequested(false);
                            }}
                            placeholder={
                              pricingPreview.wkndHalfGovAutoDerived &&
                              pricingPreview.autoWkndHalfGov !== null
                                ? `Auto: ₹${pricingPreview.autoWkndHalfGov.toFixed(2)}`
                                : 'Same as weekday'
                            }
                            className={`${INPUT_CLASS} h-9 pl-7 text-[12.5px] tabular-nums text-[#165DF5]`}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Effective Rate Readout */}
                <div className="rounded-xl bg-white/85 border border-slate-200/80 px-3.5 py-2.5 flex flex-col gap-1.5 text-[11.5px] tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-600">
                      <span className="font-semibold text-slate-500">Mon–Fri:</span>{' '}
                      <strong className="text-[#0F172A]">
                        ₹{pricingPreview.effectivePub.toLocaleString('en-IN')}
                      </strong>{' '}
                      <span className="text-slate-400">
                        ({formatInr(pricingPreview.pubTotal)} ·{' '}
                        {formatGstBadgeLabel(pricingPreview.gstPct, gstMode)})
                      </span>
                    </span>
                    <span className="text-slate-600">
                      Govt:{' '}
                      <strong className="text-[#165DF5]">
                        ₹{pricingPreview.effectiveGov.toLocaleString('en-IN')}
                      </strong>{' '}
                      <span className="text-slate-400">
                        ({formatInr(pricingPreview.govTotal)})
                      </span>
                    </span>
                  </div>
                  {pricingPreview.hasWeekendInput && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                      <span className="text-indigo-700">
                        <span className="font-semibold">Sat–Sun:</span>{' '}
                        <strong>
                          ₹{pricingPreview.effectiveWkndPub.toLocaleString('en-IN')}
                        </strong>{' '}
                        <span className="text-indigo-500">
                          ({formatInr(pricingPreview.wkndPubTotal)})
                        </span>
                      </span>
                      <span className="text-indigo-700">
                        Govt:{' '}
                        <strong>
                          ₹{pricingPreview.effectiveWkndGov.toLocaleString('en-IN')}
                        </strong>{' '}
                        <span className="text-indigo-500">
                          ({formatInr(pricingPreview.wkndGovTotal)})
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                {/* Optional Audit Revision Reason */}
                {(hasCustomOverrideInputs || resetToBaseRequested) && (
                  <input
                    type="text"
                    maxLength={500}
                    value={revisionReason}
                    onChange={(e) => setRevisionReason(e.target.value)}
                    placeholder="Optional revision reason for Audit Log (e.g., Floodlight prime rate)"
                    className={`${INPUT_CLASS} h-9 text-[12.5px]`}
                  />
                )}
              </div>
            )}
          </div>

          {/* Pinned Liquid Glass Footer */}
          <div className="shrink-0 px-6 py-4 bg-white/80 backdrop-blur-xl border-t border-slate-200/70 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="admin-glass-btn h-11 px-5 rounded-full text-[13.5px] font-semibold inline-flex items-center justify-center"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="admin-glass-btn-primary h-11 px-6 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              <MaterialIcon
                name={submitting ? 'progress_activity' : mode === 'create' ? 'add_circle' : 'save'}
                className={`text-[18px] ${submitting ? 'animate-spin' : ''}`}
              />
              <span>
                {submitting
                  ? 'Saving...'
                  : mode === 'create'
                    ? 'Add Time Slot'
                    : 'Save Changes'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
