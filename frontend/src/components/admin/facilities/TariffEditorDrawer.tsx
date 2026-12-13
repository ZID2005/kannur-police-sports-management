import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ApiError,
  adminApi,
  type ApiAdminFacility,
  type ApiAdminTariffRow,
  type BackendBookingType,
  type BackendGstMode,
  type UpdateFacilityTariffsPayload,
  type UpdateFacilityTariffsResponse,
} from '@/api/client';
import { MaterialIcon } from '@/components/ui/MaterialIcon';
import { computeClientGst, formatGstBadgeLabel, round2 } from '@/utils/gstCalc';

type EditableBookingType = BackendBookingType;

interface EditableTierState {
  bookingType: EditableBookingType;
  publicId?: string;
  govtId?: string;
  publicBase: string;
  govtBase: string;
  gstPercent: string;
  separateGovtGst: boolean;
  govtGstPercent: string;
  isActive: boolean;
}

interface TariffEditorDrawerProps {
  facility: ApiAdminFacility;
  onClose: () => void;
  onSaved: (response: UpdateFacilityTariffsResponse) => Promise<void> | void;
}

const INPUT_CLASS =
  'w-full h-11 px-3.5 rounded-2xl bg-white/95 border border-slate-200/90 text-[#0F172A] text-[13.5px] font-semibold placeholder:text-slate-400 outline-none shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] focus:bg-white focus:border-[#165DF5] focus:ring-2 focus:ring-[#165DF5]/15 transition-all tabular-nums';

const GST_PRESETS = [0, 5, 12, 18] as const;
const CONCESSION_PRESETS = [25, 40, 50] as const;
const MONTHLY_DURATIONS = [1, 2, 3, 6] as const;
const REVISION_REASON_PRESETS = [
  'Annual Fee Revision 2027',
  'Dept. Order / GO Circular',
  'GST Slab Revision',
  'Police Welfare Concession Update',
];

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getTierMeta(
  bookingType: EditableBookingType,
  facility: ApiAdminFacility
): {
  title: string;
  subtitle: string;
  unitLabel: string;
  icon: string;
  badge: string;
} {
  if (bookingType === 'SIX_MONTH_PASS') {
    return {
      title: 'Official 6-Month Track Pass (DO No. 704/2025/KC)',
      subtitle: 'Primary 6-month Synthetic Track registration rate (Serving/Retired Police Free ₹0)',
      unitLabel: '/6 mo',
      icon: 'directions_run',
      badge: '6-MONTH PASS',
    };
  }
  if (bookingType === 'MONTHLY_PASS') {
    return {
      title: 'Monthly Membership Rate',
      subtitle:
        facility.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY'
          ? 'Used for 1, 2, and 3 month plans (6-month plan uses Official 6-Month Pass rate)'
          : 'Optional monthly recurring membership pass rate for this venue',
      unitLabel: '/mo',
      icon: 'card_membership',
      badge: 'MONTHLY PASS',
    };
  }
  if (bookingType === 'ATHLETIC_MEET') {
    return {
      title: 'Athletic Meet Full-Day Hire (09:00–18:00)',
      subtitle: 'Exclusive full-day Parade Ground hire (+ separate tax-free refundable security deposit)',
      unitLabel: '/day',
      icon: 'emoji_events',
      badge: 'ATHLETIC MEET',
    };
  }
  if (bookingType === 'ADMISSION_FEE') {
    return {
      title: 'One-Time Admission Fee (DO No. 734/2026/KC)',
      subtitle: 'Auto-charged once on first Indoor Badminton batch enrollment (never double-charged on renewal)',
      unitLabel: '/once',
      icon: 'how_to_reg',
      badge: 'ADMISSION FEE',
    };
  }
  if (bookingType === 'TOURNAMENT_HIRE') {
    return {
      title: 'Tournament Hire (Up to 4 Hours · Exclusive)',
      subtitle: 'Off-slot exclusive Indoor Badminton tournament rate (11:00 AM – 05:30 PM)',
      unitLabel: '/event',
      icon: 'emoji_events',
      badge: 'TOURNAMENT HIRE',
    };
  }
  if (bookingType === 'HALF_COURT') {
    return {
      title: 'Half-Court / Partition Rate',
      subtitle: 'Applies to Half Court A & Half Court B independent slot bookings',
      unitLabel: '/hr',
      icon: 'crop_free',
      badge: 'HALF COURT',
    };
  }
  return {
    title:
      facility.code === 'BADMINTON_COURT'
        ? 'Regular 90-Min Monthly Batch Rate (Court 2)'
        : 'Standard Full-Court / Hourly Rate',
    subtitle:
      facility.code === 'BADMINTON_COURT'
        ? 'Monthly fee per member for Court 2 90-minute batches (17:30–19:00 Govt slot overridden to ₹600/mo)'
        : 'Primary hourly session rate for Public and Govt / Police bookings',
    unitLabel: facility.code === 'BADMINTON_COURT' ? '/mo' : '/hr',
    icon: 'schedule',
    badge: 'FULL COURT',
  };
}

function buildInitialTiers(
  facility: ApiAdminFacility,
  rows?: ApiAdminTariffRow[]
): EditableTierState[] {
  const sourceRows = rows && rows.length > 0 ? rows : facility.tariffs ?? [];
  const rowMap = new Map<string, ApiAdminTariffRow>();
  for (const r of sourceRows) {
    rowMap.set(`${r.user_category}|${r.booking_type}`, r);
  }

  const orderedTypes: EditableBookingType[] = [];
  const pushUnique = (bt: EditableBookingType) => {
    if (!orderedTypes.includes(bt)) orderedTypes.push(bt);
  };

  if (facility.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY') {
    if (
      sourceRows.some((r) => r.booking_type === 'SIX_MONTH_PASS') ||
      facility.pricing.six_month_public_rate != null ||
      facility.code === 'SYNTHETIC_TRACK'
    ) {
      pushUnique('SIX_MONTH_PASS');
    }
    pushUnique('MONTHLY_PASS');
  } else {
    pushUnique('FULL_COURT');
    if (facility.is_partitionable) {
      pushUnique('HALF_COURT');
    }
    if (
      sourceRows.some((r) => r.booking_type === 'ATHLETIC_MEET') ||
      facility.pricing.athletic_meet_public_rate != null ||
      facility.code === 'FOOTBALL_GROUND'
    ) {
      pushUnique('ATHLETIC_MEET');
    }
    if (
      sourceRows.some((r) => r.booking_type === 'ADMISSION_FEE') ||
      facility.pricing.admission_fee_public_rate != null ||
      facility.code === 'BADMINTON_COURT'
    ) {
      pushUnique('ADMISSION_FEE');
    }
    if (
      sourceRows.some((r) => r.booking_type === 'TOURNAMENT_HIRE') ||
      facility.pricing.tournament_public_rate != null ||
      facility.code === 'BADMINTON_COURT'
    ) {
      pushUnique('TOURNAMENT_HIRE');
    }
    if (
      sourceRows.some((r) => r.booking_type === 'MONTHLY_PASS') ||
      facility.pricing.monthly_public_rate != null ||
      facility.pricing.monthly_govt_rate != null
    ) {
      pushUnique('MONTHLY_PASS');
    }
  }

  return orderedTypes.map((bookingType) => {
    const pubRow = rowMap.get(`PUBLIC|${bookingType}`);
    const govRow = rowMap.get(`GOVT_PERSONNEL|${bookingType}`);

    const defaultPub =
      bookingType === 'SIX_MONTH_PASS'
        ? (facility.pricing.six_month_public_rate ?? 2000)
        : bookingType === 'ATHLETIC_MEET'
          ? (facility.pricing.athletic_meet_public_rate ?? 15000)
          : bookingType === 'ADMISSION_FEE'
            ? (facility.pricing.admission_fee_public_rate ?? 1000)
            : bookingType === 'TOURNAMENT_HIRE'
              ? (facility.pricing.tournament_public_rate ?? 3000)
              : bookingType === 'HALF_COURT'
                ? (facility.pricing.half_court_public_rate ?? Math.round(facility.pricing.public_rate / 2))
                : bookingType === 'MONTHLY_PASS' && facility.booking_mode !== 'MONTHLY_MEMBERSHIP_ONLY'
                  ? (facility.pricing.monthly_public_rate ?? facility.pricing.public_rate)
                  : facility.pricing.public_rate;

    const defaultGov =
      bookingType === 'SIX_MONTH_PASS'
        ? (facility.pricing.six_month_govt_rate ?? 1500)
        : bookingType === 'ATHLETIC_MEET'
          ? (facility.pricing.athletic_meet_govt_rate ?? 7500)
          : bookingType === 'ADMISSION_FEE'
            ? (facility.pricing.admission_fee_govt_rate ?? 1000)
            : bookingType === 'TOURNAMENT_HIRE'
              ? (facility.pricing.tournament_govt_rate ?? 2000)
              : bookingType === 'HALF_COURT'
                ? (facility.pricing.half_court_govt_rate ?? Math.round(facility.pricing.govt_rate / 2))
                : bookingType === 'MONTHLY_PASS' && facility.booking_mode !== 'MONTHLY_MEMBERSHIP_ONLY'
                  ? (facility.pricing.monthly_govt_rate ?? facility.pricing.govt_rate)
                  : facility.pricing.govt_rate;

    const fallbackGst =
      bookingType === 'HALF_COURT' && facility.pricing.half_court_gst_percent != null
        ? facility.pricing.half_court_gst_percent
        : facility.pricing.gst_percent;

    const pubGst = pubRow ? pubRow.gst_percent : fallbackGst;
    const govGst = govRow ? govRow.gst_percent : pubGst;
    const differs = Math.abs(pubGst - govGst) > 0.001;

    return {
      bookingType,
      publicId: pubRow?.id,
      govtId: govRow?.id,
      publicBase: String(pubRow ? pubRow.base_price : defaultPub),
      govtBase: String(govRow ? govRow.base_price : defaultGov),
      gstPercent: String(pubGst),
      separateGovtGst: differs,
      govtGstPercent: String(govGst),
      isActive: (pubRow?.is_active ?? true) && (govRow?.is_active ?? true),
    };
  });
}

export function TariffEditorDrawer({ facility, onClose, onSaved }: TariffEditorDrawerProps) {
  const [tiers, setTiers] = useState<EditableTierState[]>(() => buildInitialTiers(facility));
  const [gstMode, setGstMode] = useState<BackendGstMode>(
    facility.gst_mode ?? facility.pricing.gst_mode ?? 'EXCLUSIVE'
  );
  const [loadingTariffs, setLoadingTariffs] = useState<boolean>(true);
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

  useEffect(() => {
    let active = true;
    setLoadingTariffs(true);
    adminApi
      .getFacilityTariffs(facility.id)
      .then((res) => {
        if (!active) return;
        setTiers(buildInitialTiers(facility, res.tariffs));
        const resolvedMode = res.facility.gst_mode ?? res.pricing.gst_mode;
        if (resolvedMode) setGstMode(resolvedMode);
      })
      .catch(() => {
        // Fallback already hydrated from facility directory payload
      })
      .finally(() => {
        if (active) setLoadingTariffs(false);
      });
    return () => {
      active = false;
    };
  }, [facility]);

  const updateTier = (
    bookingType: EditableBookingType,
    patch: Partial<EditableTierState>
  ) => {
    setErrorMessage(null);
    setTiers((prev) =>
      prev.map((tier) => (tier.bookingType === bookingType ? { ...tier, ...patch } : tier))
    );
  };

  const applyConcessionPercent = (bookingType: EditableBookingType, percent: number) => {
    const tier = tiers.find((t) => t.bookingType === bookingType);
    if (!tier) return;
    const pub = Number.parseFloat(tier.publicBase);
    if (!Number.isFinite(pub) || pub < 0) return;
    const discounted = round2(pub * (1 - percent / 100));
    updateTier(bookingType, { govtBase: String(discounted) });
  };

  const previewRows = useMemo(() => {
    return tiers.map((tier) => {
      const pubBase = Number.parseFloat(tier.publicBase);
      const govBase = Number.parseFloat(tier.govtBase);
      const pubGstPct = Number.parseFloat(tier.gstPercent);
      const govGstPct = tier.separateGovtGst
        ? Number.parseFloat(tier.govtGstPercent)
        : pubGstPct;

      const valid =
        Number.isFinite(pubBase) &&
        pubBase >= 0 &&
        Number.isFinite(govBase) &&
        govBase >= 0 &&
        Number.isFinite(pubGstPct) &&
        pubGstPct >= 0 &&
        pubGstPct <= 100 &&
        Number.isFinite(govGstPct) &&
        govGstPct >= 0 &&
        govGstPct <= 100;

      const safePub = Number.isFinite(pubBase) && pubBase >= 0 ? pubBase : 0;
      const safeGov = Number.isFinite(govBase) && govBase >= 0 ? govBase : 0;
      const safePubGst = Number.isFinite(pubGstPct) ? Math.min(100, Math.max(0, pubGstPct)) : 0;
      const safeGovGst = Number.isFinite(govGstPct) ? Math.min(100, Math.max(0, govGstPct)) : 0;

      const pubCalc = computeClientGst(safePub, safePubGst, gstMode);
      const govCalc = computeClientGst(safeGov, safeGovGst, gstMode);

      const concessionAmt = round2(Math.max(0, safePub - safeGov));
      const concessionPct = safePub > 0 ? Math.round((concessionAmt / safePub) * 100) : 0;

      return {
        tier,
        valid,
        safePub,
        safeGov,
        safePubGst,
        safeGovGst,
        pubTaxable: pubCalc.taxableSubtotal,
        pubGstAmt: pubCalc.gstAmount,
        pubTotal: pubCalc.totalPayable,
        concessionAmt,
        concessionPct,
        govTaxable: govCalc.taxableSubtotal,
        govGstAmt: govCalc.gstAmount,
        govTotal: govCalc.totalPayable,
      };
    });
  }, [tiers, gstMode]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const payloadTariffs: UpdateFacilityTariffsPayload['tariffs'] = [];

    for (const tier of tiers) {
      const meta = getTierMeta(tier.bookingType, facility);
      const pubBase = Number.parseFloat(tier.publicBase);
      const govBase = Number.parseFloat(tier.govtBase);
      const pubGst = Number.parseFloat(tier.gstPercent);
      const govGst = tier.separateGovtGst ? Number.parseFloat(tier.govtGstPercent) : pubGst;

      if (!Number.isFinite(pubBase) || pubBase < 0 || pubBase > 500000) {
        setErrorMessage(`${meta.title}: Public base fee must be ₹0 or greater.`);
        return;
      }
      if (!Number.isFinite(govBase) || govBase < 0 || govBase > 500000) {
        setErrorMessage(`${meta.title}: Govt / Police fee must be ₹0 or greater.`);
        return;
      }
      if (!Number.isFinite(pubGst) || pubGst < 0 || pubGst > 100) {
        setErrorMessage(`${meta.title}: GST percentage must be between 0% and 100%.`);
        return;
      }
      if (!Number.isFinite(govGst) || govGst < 0 || govGst > 100) {
        setErrorMessage(`${meta.title}: Govt / Police GST percentage must be between 0% and 100%.`);
        return;
      }

      payloadTariffs.push({
        ...(tier.publicId ? { id: tier.publicId } : {}),
        user_category: 'PUBLIC',
        booking_type: tier.bookingType,
        base_price: round2(pubBase),
        gst_percent: round2(pubGst),
        is_active: tier.isActive,
      });

      payloadTariffs.push({
        ...(tier.govtId ? { id: tier.govtId } : {}),
        user_category: 'GOVT_PERSONNEL',
        booking_type: tier.bookingType,
        base_price: round2(govBase),
        gst_percent: round2(govGst),
        is_active: tier.isActive,
      });
    }

    setErrorMessage(null);
    setSubmitting(true);

    try {
      const response = await adminApi.updateFacilityTariffs(facility.id, {
        tariffs: payloadTariffs,
        gst_mode: gstMode,
        ...(revisionReason.trim() ? { revision_reason: revisionReason.trim() } : {}),
      });
      await onSaved(response);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to save tariff revisions.'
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
        aria-labelledby="tariff-editor-title"
        onClick={(e) => e.stopPropagation()}
        className="admin-modal-enter admin-glass-modal relative w-full max-w-[780px] max-h-[88vh] rounded-[30px] flex flex-col overflow-hidden"
      >
        {/* Ambient Specular Glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 right-10 w-64 h-44 rounded-full bg-[#60A5FA]/20 blur-[70px]"
        />

        {/* Pinned Header */}
        <div className="relative z-10 px-6 py-[18px] bg-white/80 backdrop-blur-xl border-b border-slate-200/70 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-[16px] bg-gradient-to-br from-[#2476FF] to-[#004EC9] text-white flex items-center justify-center shadow-[0_10px_24px_-6px_rgba(22,93,245,0.52),inset_0_1px_1px_rgba(255,255,255,0.4)] shrink-0">
              <MaterialIcon name="payments" className="text-[22px]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="tariff-editor-title"
                  className="font-display text-[19px] font-extrabold text-[#0F172A] tracking-[-0.025em] truncate"
                >
                  Edit Pricing &amp; Tariffs
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] font-mono text-[10.5px] font-bold">
                  {facility.code}
                </span>
              </div>
              <p className="text-[12.5px] text-slate-500 font-medium truncate mt-0.5">
                {facility.name} ·{' '}
                {facility.booking_mode === 'MONTHLY_MEMBERSHIP_ONLY'
                  ? 'Monthly Membership Pass'
                  : facility.is_partitionable
                    ? 'Hourly Full & Half-Court Tariffs'
                    : 'Hourly Slot Tariffs'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close tariff editor"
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
                className="admin-panel-expand rounded-2xl bg-rose-50/95 border border-rose-200 px-4 py-3 text-rose-800 text-[13px] font-medium flex items-center gap-2.5 shadow-xs"
              >
                <MaterialIcon name="error" className="text-[19px] text-rose-600 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Historical Snapshot Protection Banner */}
            <div className="rounded-2xl bg-[#EFF5FF]/85 border border-[#DCE8FE] px-4 py-3 flex items-start gap-2.5 text-[12.5px] text-slate-700">
              <MaterialIcon
                name="verified_user"
                className="text-[18px] text-[#165DF5] shrink-0 mt-0.5"
              />
              <div className="leading-relaxed">
                <strong className="text-[#0F172A]">Instant Sync &amp; Historical Protection:</strong>{' '}
                Revised fees, GST slabs, and GST billing mode apply immediately to new bookings,
                memberships, and office receipts. Previously settled transactions retain their exact
                historical receipt snapshot.
              </div>
            </div>

            {/* GST Billing Mode Selector */}
            <div className="admin-glass-section rounded-[22px] p-4 sm:p-5 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MaterialIcon name="receipt_long" className="text-[18px] text-[#165DF5]" />
                  <span className="font-display text-[13.5px] font-bold text-[#0F172A]">
                    GST Billing Mode
                  </span>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                    gstMode === 'INCLUSIVE'
                      ? 'bg-emerald-50 border-emerald-200/80 text-emerald-700'
                      : 'bg-[#EFF5FF] border-[#DCE8FE] text-[#165DF5]'
                  }`}
                >
                  {gstMode === 'INCLUSIVE' ? 'Inclusive (Incl. GST)' : 'Exclusive (+GST)'}
                </span>
              </div>

              <div
                role="radiogroup"
                aria-label="GST Billing Mode"
                className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={gstMode === 'EXCLUSIVE'}
                  onClick={() => setGstMode('EXCLUSIVE')}
                  className={`p-3 rounded-2xl border text-left transition-all ${
                    gstMode === 'EXCLUSIVE'
                      ? 'bg-[#EFF5FF]/90 border-[#165DF5]/70 ring-2 ring-[#165DF5]/15'
                      : 'bg-white/80 border-slate-200/80 hover:border-slate-300'
                  }`}
                >
                  <div className="font-display text-[13px] font-bold text-[#0F172A]">
                    Exclusive (+GST)
                  </div>
                  <div className="text-[11.5px] text-slate-500 mt-0.5">
                    GST is added on top of listed tariff at checkout
                  </div>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={gstMode === 'INCLUSIVE'}
                  onClick={() => setGstMode('INCLUSIVE')}
                  className={`p-3 rounded-2xl border text-left transition-all ${
                    gstMode === 'INCLUSIVE'
                      ? 'bg-emerald-50/90 border-emerald-500/70 ring-2 ring-emerald-500/15'
                      : 'bg-white/80 border-slate-200/80 hover:border-slate-300'
                  }`}
                >
                  <div className="font-display text-[13px] font-bold text-[#0F172A]">
                    Inclusive (Incl. GST)
                  </div>
                  <div className="text-[11.5px] text-slate-500 mt-0.5">
                    Listed tariff is final; taxable value &amp; GST are back-calculated
                  </div>
                </button>
              </div>
            </div>

            {loadingTariffs && (
              <div className="flex items-center gap-2 text-[12px] font-medium text-slate-500 px-1">
                <MaterialIcon
                  name="progress_activity"
                  className="text-[15px] text-[#165DF5] animate-spin"
                />
                <span>Syncing latest tariff rows from server...</span>
              </div>
            )}

            {/* Editable Tariff Tier Sections */}
            {previewRows.map((item, idx) => {
              const { tier } = item;
              const meta = getTierMeta(tier.bookingType, facility);

              return (
                <div
                  key={tier.bookingType}
                  style={{ animationDelay: `${40 + idx * 50}ms` }}
                  className="admin-row-enter admin-glass-section rounded-[22px] p-5 flex flex-col gap-4"
                >
                  {/* Tier Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-[#EFF5FF] border border-[#DCE8FE] text-[#165DF5] flex items-center justify-center shrink-0">
                        <MaterialIcon name={meta.icon} className="text-[19px]" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                            {meta.title}
                          </h3>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/80 text-slate-600 font-mono text-[10px] font-bold">
                            {meta.badge}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-slate-500 mt-0.5">{meta.subtitle}</p>
                      </div>
                    </div>

                    {item.concessionPct > 0 && (
                      <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/80 text-emerald-700 text-[11px] font-bold tabular-nums">
                        {item.concessionPct}% Govt Concession
                      </span>
                    )}
                  </div>

                  {/* Fee & GST Inputs */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    {/* Public Base Fee */}
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor={`tariff-pub-${tier.bookingType}`}
                        className="text-[12px] font-semibold text-slate-700"
                      >
                        Public Base Fee ({meta.unitLabel})
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[14px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id={`tariff-pub-${tier.bookingType}`}
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          required
                          value={tier.publicBase}
                          onChange={(e) =>
                            updateTier(tier.bookingType, { publicBase: e.target.value })
                          }
                          className={`${INPUT_CLASS} pl-8 font-bold`}
                        />
                      </div>
                    </div>

                    {/* Govt / Police Rate */}
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor={`tariff-gov-${tier.bookingType}`}
                        className="text-[12px] font-semibold text-[#165DF5]"
                      >
                        Govt / Police Rate ({meta.unitLabel})
                      </label>
                      <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#165DF5] font-bold text-[14px] pointer-events-none">
                          ₹
                        </span>
                        <input
                          id={`tariff-gov-${tier.bookingType}`}
                          type="number"
                          min={0}
                          max={500000}
                          step="0.01"
                          required
                          value={tier.govtBase}
                          onChange={(e) =>
                            updateTier(tier.bookingType, { govtBase: e.target.value })
                          }
                          className={`${INPUT_CLASS} pl-8 font-bold text-[#165DF5]`}
                        />
                      </div>
                    </div>

                    {/* GST Percentage */}
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor={`tariff-gst-${tier.bookingType}`}
                        className="text-[12px] font-semibold text-slate-700 flex items-center justify-between"
                      >
                        <span>
                          {tier.separateGovtGst ? 'Public GST (%)' : 'GST Rate (%)'}
                        </span>
                        <span className="text-[10.5px] font-medium text-slate-400">0–100%</span>
                      </label>
                      <div className="relative">
                        <input
                          id={`tariff-gst-${tier.bookingType}`}
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          required
                          value={tier.gstPercent}
                          onChange={(e) =>
                            updateTier(tier.bookingType, {
                              gstPercent: e.target.value,
                              ...(tier.separateGovtGst ? {} : { govtGstPercent: e.target.value }),
                            })
                          }
                          className={`${INPUT_CLASS} pr-8 font-bold`}
                        />
                        <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-[13px] pointer-events-none">
                          %
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quick Helper Controls: Concession % presets + GST presets */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-400">
                        Set Govt discount:
                      </span>
                      {CONCESSION_PRESETS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => applyConcessionPercent(tier.bookingType, pct)}
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums transition-colors ${
                            item.concessionPct === pct
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'admin-glass-chip text-slate-600 hover:text-emerald-700'
                          }`}
                        >
                          {pct}% off
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-400">GST presets:</span>
                      {GST_PRESETS.map((slab) => {
                        const active = Math.abs(item.safePubGst - slab) < 0.001;
                        return (
                          <button
                            key={slab}
                            type="button"
                            onClick={() =>
                              updateTier(tier.bookingType, {
                                gstPercent: String(slab),
                                ...(tier.separateGovtGst ? {} : { govtGstPercent: String(slab) }),
                              })
                            }
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums transition-colors ${
                              active
                                ? 'bg-[#165DF5] text-white shadow-2xs'
                                : 'admin-glass-chip text-slate-600 hover:text-[#165DF5]'
                            }`}
                          >
                            {slab}%
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() =>
                          updateTier(tier.bookingType, {
                            separateGovtGst: !tier.separateGovtGst,
                            govtGstPercent: tier.gstPercent,
                          })
                        }
                        className="ml-1 text-[11px] font-semibold text-slate-500 hover:text-[#165DF5] underline underline-offset-2"
                      >
                        {tier.separateGovtGst ? 'Use same GST' : 'Split Govt GST'}
                      </button>
                    </div>
                  </div>

                  {tier.separateGovtGst && (
                    <div className="flex items-center gap-3 rounded-2xl bg-white/80 border border-slate-200/80 px-3.5 py-2.5">
                      <label
                        htmlFor={`tariff-gov-gst-${tier.bookingType}`}
                        className="text-[12px] font-semibold text-[#165DF5] shrink-0"
                      >
                        Govt / Police GST (%):
                      </label>
                      <input
                        id={`tariff-gov-gst-${tier.bookingType}`}
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        required
                        value={tier.govtGstPercent}
                        onChange={(e) =>
                          updateTier(tier.bookingType, { govtGstPercent: e.target.value })
                        }
                        className="w-28 h-9 px-3 rounded-xl bg-white border border-slate-200 text-[#0F172A] text-[13px] font-bold tabular-nums outline-none focus:border-[#165DF5]"
                      />
                      <span className="text-[11.5px] text-slate-500">
                        Overrides GST slab specifically for Govt / Police category
                      </span>
                    </div>
                  )}

                  {/* Live Read-Only Checkout Preview */}
                  <div className="rounded-2xl bg-white/90 border border-slate-200/85 p-3.5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-slate-400 flex items-center gap-1.5">
                        <MaterialIcon name="visibility" className="text-[14px] text-[#165DF5]" />
                        Live Checkout Total Preview (Read-Only)
                      </span>
                      <span className="text-[11px] font-semibold text-slate-400">
                        Calculated before saving
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums">
                      {/* Public Total Preview */}
                      <div className="rounded-xl bg-slate-50/90 border border-slate-200/75 p-3 flex flex-col gap-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-slate-500">
                            General Public Total
                          </span>
                          <span className="text-[10.5px] font-semibold text-slate-500">
                            {formatGstBadgeLabel(item.safePubGst, gstMode)}
                          </span>
                        </div>
                        <div className="text-[18px] font-extrabold text-[#0F172A] font-display">
                          {formatInr(item.pubTotal)}
                          <span className="text-[11.5px] font-medium text-slate-400 ml-1">
                            {meta.unitLabel}
                          </span>
                        </div>
                        <span className="text-[11.5px] text-slate-500">
                          {gstMode === 'INCLUSIVE'
                            ? `Taxable ${formatInr(item.pubTaxable)} + Included GST ${formatInr(item.pubGstAmt)}`
                            : `Base ${formatInr(item.pubTaxable)} + GST ${formatInr(item.pubGstAmt)}`}
                        </span>
                      </div>

                      {/* Govt / Police Total Preview */}
                      <div className="rounded-xl bg-[#EFF5FF]/85 border border-[#DCE8FE] p-3 flex flex-col gap-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#165DF5]">
                            Govt / Police Total
                          </span>
                          <span className="text-[10.5px] font-semibold text-[#165DF5]">
                            {formatGstBadgeLabel(item.safeGovGst, gstMode)}
                          </span>
                        </div>
                        <div className="text-[18px] font-extrabold text-[#165DF5] font-display">
                          {formatInr(item.govTotal)}
                          <span className="text-[11.5px] font-medium text-blue-400 ml-1">
                            {meta.unitLabel}
                          </span>
                        </div>
                        <span className="text-[11.5px] text-slate-600">
                          {gstMode === 'INCLUSIVE'
                            ? `Taxable ${formatInr(item.govTaxable)} + Included GST ${formatInr(item.govGstAmt)}`
                            : `Subtotal ${formatInr(item.govTaxable)} + GST ${formatInr(item.govGstAmt)}`}
                          {item.concessionAmt > 0 ? ` · Saved ${formatInr(item.concessionAmt)}` : ''}
                        </span>
                      </div>
                    </div>

                    {/* Auto-Scaled 1/2/3/6 Month Preview for Monthly Pass Tiers */}
                    {tier.bookingType === 'MONTHLY_PASS' && (
                      <div className="pt-2.5 border-t border-slate-200/75 flex flex-col gap-2">
                        <span className="text-[11px] font-bold text-slate-600">
                          Auto-Scaled Membership Plan Totals ({gstMode === 'INCLUSIVE' ? 'Incl. GST' : '+GST'})
                        </span>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                          {MONTHLY_DURATIONS.map((months) => {
                            const mPubCalc = computeClientGst(
                              round2(item.safePub * months),
                              item.safePubGst,
                              gstMode
                            );
                            const mGovCalc = computeClientGst(
                              round2(item.safeGov * months),
                              item.safeGovGst,
                              gstMode
                            );

                            return (
                              <div
                                key={months}
                                className="rounded-xl bg-slate-50 border border-slate-200/80 px-2.5 py-2 flex flex-col gap-0.5"
                              >
                                <span className="text-[10.5px] font-bold uppercase text-slate-400">
                                  {months} {months === 1 ? 'Month' : 'Months'}
                                </span>
                                <span className="text-[12.5px] font-bold text-[#0F172A]">
                                  Pub: {formatInr(mPubCalc.totalPayable)}
                                </span>
                                <span className="text-[12px] font-semibold text-[#165DF5]">
                                  Govt: {formatInr(mGovCalc.totalPayable)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Revision Reason / Dept. Order Reference */}
            <div className="admin-glass-section rounded-[22px] p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="tariff-revision-reason"
                  className="text-[12.5px] font-bold text-[#0F172A] flex items-center gap-1.5"
                >
                  <MaterialIcon name="description" className="text-[17px] text-[#165DF5]" />
                  <span>Revision Reason / Dept. Order Ref</span>
                </label>
                <span className="text-[11px] font-medium text-slate-400">
                  Optional · Recorded in Immutable Audit Log
                </span>
              </div>

              <input
                id="tariff-revision-reason"
                type="text"
                maxLength={500}
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder='e.g., "Annual Fee Revision 2027" or "GO Ref #142"'
                className={INPUT_CLASS}
              />

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-400">Quick refs:</span>
                {REVISION_REASON_PRESETS.map((preset) => (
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
          <div className="shrink-0 px-6 py-4 bg-white/85 backdrop-blur-xl border-t border-slate-200/70 flex items-center justify-between gap-3">
            <span className="text-[12px] text-slate-500 hidden sm:inline-flex items-center gap-1.5">
              <MaterialIcon name="lock" className="text-[15px] text-emerald-600" />
              Appends before → after tariff diff to Audit Log
            </span>
            <div className="flex items-center gap-2.5 ml-auto">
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
                  name={submitting ? 'progress_activity' : 'save'}
                  className={`text-[18px] ${submitting ? 'animate-spin' : ''}`}
                />
                <span>{submitting ? 'Saving Tariffs...' : 'Save Tariff Revision'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
