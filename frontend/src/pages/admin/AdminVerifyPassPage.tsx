import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertOctagon,
  ArrowRight,
  Banknote,
  CalendarDays,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Lock,
  Loader2,
  Mail,
  MapPin,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  User,
  X,
} from 'lucide-react';
import {
  ApiError,
  adminApi,
  type ApiAdminVerifyPassResponse,
  type BackendOnSitePaymentMethod,
} from '@/api/client';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { DitherButton } from '@/components/ui/DitherButton';
import { DotMatrix } from '@/components/ui/DotMatrix';
import { PageLoader } from '@/components/ui/PageLoader';
import { formatIstDate, formatIstDateTime } from '@/utils/istDate';
import '@/styles/adminOps.css';

interface BrowserBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BrowserBarcodeDetector;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const win = window as unknown as { BarcodeDetector?: BarcodeDetectorCtor };
  return typeof win.BarcodeDetector === 'function' ? win.BarcodeDetector : null;
}

/**
 * Parses a full verification URL (`http://.../admin/verify-pass?token=kcp1...`),
 * a raw compact signed token (`kcp1.<passCode>.<16-char sig>`), a legacy JWT token,
 * or a plain Pass Code (`KCP-MEM-000001`).
 */
function parseGateInput(raw: string): { token?: string; code?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};

  // Full URL or query containing token= or code=
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('verify-pass') || trimmed.includes('token=')) {
    try {
      const normalized = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://local.kcp${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
      const url = new URL(normalized);
      const tokenParam = url.searchParams.get('token')?.trim();
      const codeParam = url.searchParams.get('code')?.trim();
      if (tokenParam) return { token: tokenParam };
      if (codeParam) return { code: codeParam.toUpperCase() };
    } catch {
      const tokenMatch = trimmed.match(/[?&]token=([^&\s]+)/i);
      if (tokenMatch?.[1]) return { token: decodeURIComponent(tokenMatch[1]) };
      const codeMatch = trimmed.match(/[?&]code=([^&\s]+)/i);
      if (codeMatch?.[1]) return { code: decodeURIComponent(codeMatch[1]).toUpperCase() };
    }
  }

  // Compact signed QR token (`kcp1.<passCode>.<sig>`) or legacy 3-part JWT (`header.payload.signature`)
  if (
    /^kcp1\.[A-Za-z0-9-]+\.[A-Za-z0-9_-]+$/.test(trimmed) ||
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)
  ) {
    return { token: trimmed };
  }

  return { code: trimmed.toUpperCase() };
}

function getInitials(name?: string | null): string {
  if (!name) return 'KP';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDate(dateStr?: string | null): string {
  if (!dateStr) return 'Not Provided';
  return formatIstDate(
    dateStr,
    { day: '2-digit', month: 'short', year: 'numeric' },
    dateStr
  );
}

function formatInactiveMembershipStatusLabel(status?: string | null): string {
  switch (status) {
    case 'PENDING_APPROVAL':
      return 'Pending Approval';
    case 'APPROVED_UNPAID':
      return 'Approved — Unpaid';
    case 'REJECTED':
      return 'Rejected';
    case 'SUSPENDED':
      return 'Suspended';
    default:
      return status ? status.replace(/_/g, ' ') : 'Inactive';
  }
}

function formatInr(raw?: string | number | null): string {
  const num = Number(raw ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatGender(gender?: string | null): string {
  if (!gender) return 'Not Provided';
  if (gender === 'MALE') return 'Male';
  if (gender === 'FEMALE') return 'Female';
  if (gender === 'TRANSGENDER') return 'Transgender';
  return gender;
}

/**
 * Staff/Officer Admin Gate Verification page (`/admin/verify-pass`).
 * - Auto-verifies scanned Member ID Card QR links (`/admin/verify-pass?token=...`).
 * - Supports in-app Camera QR scanning (BarcodeDetector) with graceful fallback to manual Pass Code / QR Token lookup.
 * - Allows immediate On-Site Renewal (Department UPI / Cash) with real-time Gate Banner synchronization.
 */
export default function AdminVerifyPassPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialToken = searchParams.get('token')?.trim() ?? '';
  const initialCode = searchParams.get('code')?.trim() ?? '';

  const [manualInput, setManualInput] = useState(initialCode || initialToken);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiAdminVerifyPassResponse | null>(null);
  const [lastQuery, setLastQuery] = useState<{ token?: string; code?: string } | null>(null);

  // Camera Scanner state
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [scannerStatus, setScannerStatus] = useState<string | null>(null);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  // On-Site Renewal modal state
  const [renewModalOpen, setRenewModalOpen] = useState<boolean>(false);
  const [renewMethod, setRenewMethod] = useState<BackendOnSitePaymentMethod>('UPI_ONSITE');
  const [renewReferenceNo, setRenewReferenceNo] = useState('');
  const [renewNotes, setRenewNotes] = useState('');
  const [renewSubmitting, setRenewSubmitting] = useState<boolean>(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const [renewSuccessToast, setRenewSuccessToast] = useState<string | null>(null);

  const stopCameraScanner = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScannerOpen(false);
    setScannerStatus(null);
  }, []);

  useEffect(() => {
    return () => {
      stopCameraScanner();
    };
  }, [stopCameraScanner]);

  const runVerification = useCallback(async (query: { token?: string; code?: string }) => {
    if (!query.token && !query.code) {
      setVerifyError('Enter a Pass Code (e.g., KCP-MEM-000001) or scan a Member ID Card QR.');
      return;
    }

    setVerifying(true);
    setVerifyError(null);
    setLastQuery(query);

    try {
      const data = await adminApi.verifyPass(query);
      setResult(data);
    } catch (error) {
      setResult(null);
      setVerifyError(
        error instanceof ApiError
          ? error.message
          : 'Unable to verify pass right now. Please try again.'
      );
    } finally {
      setVerifying(false);
    }
  }, []);

  // Auto-verify when opened via scanned QR link (?token=...) or direct code link (?code=...)
  useEffect(() => {
    const tokenParam = searchParams.get('token')?.trim() ?? '';
    const codeParam = searchParams.get('code')?.trim() ?? '';
    if (tokenParam) {
      setManualInput(tokenParam);
      void runVerification({ token: tokenParam });
    } else if (codeParam) {
      setManualInput(codeParam);
      void runVerification({ code: codeParam });
    }
  }, [searchParams, runVerification]);

  const handleManualSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = parseGateInput(manualInput);
    if (!parsed.token && !parsed.code) {
      setVerifyError('Please enter a valid Pass Code (e.g. KCP-MEM-000001) or signed QR token.');
      return;
    }
    setRenewSuccessToast(null);
    const nextParams = new URLSearchParams();
    if (parsed.token) nextParams.set('token', parsed.token);
    else if (parsed.code) nextParams.set('code', parsed.code);
    setSearchParams(nextParams, { replace: true });
    void runVerification(parsed);
  };

  const handleStartCameraScanner = async () => {
    setScannerError(null);
    setScannerStatus(null);

    const DetectorCtor = getBarcodeDetectorCtor();
    if (!DetectorCtor) {
      setScannerError(
        'Live camera QR scanning (BarcodeDetector API) is not supported in this browser. Please scan with your phone camera directly or enter the Pass Code below.'
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setScannerError(
        'Camera access is unavailable in this browser context. Please type the Pass Code manually below.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setScannerOpen(true);
      setScannerStatus('Align the Member ID Card QR code inside the camera frame...');

      // Wait a tick for video element mount
      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => {});

        const detector = new DetectorCtor({ formats: ['qr_code'] });
        scanTimerRef.current = window.setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const barcodes = await detector.detect(videoRef.current);
            const firstRaw = barcodes.find((b) => b.rawValue)?.rawValue;
            if (firstRaw) {
              stopCameraScanner();
              const parsed = parseGateInput(firstRaw);
              setManualInput(parsed.code ?? parsed.token ?? firstRaw);
              const nextParams = new URLSearchParams();
              if (parsed.token) nextParams.set('token', parsed.token);
              else if (parsed.code) nextParams.set('code', parsed.code);
              setSearchParams(nextParams, { replace: true });
              void runVerification(parsed);
            }
          } catch {
            // Ignore transient frame decode errors
          }
        }, 320);
      }, 60);
    } catch (err) {
      stopCameraScanner();
      setScannerError(
        err instanceof Error
          ? `Could not access camera (${err.message}). Use manual Pass Code lookup below.`
          : 'Camera permission was denied. Please use manual Pass Code lookup below.'
      );
    }
  };

  const handleConfirmOnSiteRenewal = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!result || renewSubmitting) return;

    setRenewSubmitting(true);
    setRenewError(null);
    try {
      const renewed = await adminApi.renewMembershipOnSite(result.membership.membership_id, {
        payment_method: renewMethod,
        reference_no: renewReferenceNo.trim() || undefined,
        notes:
          renewNotes.trim() ||
          `On-site gate renewal recorded during ${
            result.verification_method === 'SIGNED_QR' ? 'QR verification' : 'pass lookup'
          }`,
      });

      setRenewModalOpen(false);
      setRenewReferenceNo('');
      setRenewNotes('');
      setRenewSuccessToast(
        `On-site renewal settled (${renewed.renewal.payment_method_label}) for Locked Receipt #${renewed.renewal.admin_receipt_no}. Valid until ${formatDate(
          renewed.renewal.new_valid_until
        )}.`
      );

      // Re-verify LIVE from backend so the Gate Entry Banner flips immediately to GREEN ENTRY APPROVED
      const requery = lastQuery ?? { code: result.membership.pass_code };
      await runVerification(requery);
    } catch (error) {
      setRenewError(
        error instanceof ApiError
          ? error.message
          : 'Unable to record on-site renewal right now.'
      );
    } finally {
      setRenewSubmitting(false);
    }
  };

  const renderGateBanner = (data: ApiAdminVerifyPassResponse) => {
    const {
      gate_decision,
      membership,
      member,
      closure_reason,
      closure_window,
      expected_session_window,
      current_ist_time,
    } = data;
    const isApproved = gate_decision === 'ENTRY_APPROVED';
    const isExpiringSoon = gate_decision === 'EXPIRING_SOON';
    const isBlocked = gate_decision === 'ACCESS_HOLD_ACCOUNT_BLOCKED';
    const isFacilityClosed = gate_decision === 'ACCESS_HOLD_FACILITY_CLOSED';
    const isWrongSession = gate_decision === 'ACCESS_HOLD_WRONG_SESSION';
    const isInactivePass = gate_decision === 'ACCESS_HOLD_INACTIVE';
    const daysLeft = membership.days_remaining ?? 0;

    if (isApproved) {
      return (
        <div
          role="status"
          data-gate-decision="ENTRY_APPROVED"
          className="rounded-[26px] bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-500 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(16,185,129,0.45)] flex flex-col md:flex-row md:items-center justify-between gap-4"
        >
          <div className="flex items-start sm:items-center gap-4">
            <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-8 h-8 text-white" />
            </span>
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-emerald-100">
                OFFICIAL GATE VERIFICATION · LIVE STATUS
              </p>
              <h2 className="font-display text-[24px] sm:text-[28px] font-extrabold tracking-tight leading-tight mt-0.5">
                ENTRY APPROVED — ACTIVE
              </h2>
              <p className="text-[13.5px] text-emerald-50/95 mt-1">
                Pass <strong>{membership.pass_code}</strong> is valid through{' '}
                <strong>{formatDate(membership.valid_until)}</strong> ({daysLeft} days remaining).
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/20 border border-white/30 text-[12px] font-bold self-start md:self-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
            {data.verification_method === 'SIGNED_QR' ? 'Verified Signed QR' : 'Manual Pass Lookup'}
          </span>
        </div>
      );
    }

    if (isExpiringSoon) {
      const dayTitle =
        daysLeft <= 0
          ? 'ACTIVE — EXPIRES TODAY'
          : daysLeft === 1
            ? 'ACTIVE — EXPIRING IN 1 DAY'
            : `ACTIVE — EXPIRING IN ${daysLeft} DAYS`;
      return (
        <div
          role="alert"
          data-gate-decision="EXPIRING_SOON"
          className="rounded-[26px] bg-gradient-to-r from-amber-600 via-amber-500 to-orange-500 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(217,119,6,0.42)] flex flex-col lg:flex-row lg:items-center justify-between gap-5"
        >
          <div className="flex items-start sm:items-center gap-4">
            <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
              <Clock className="w-8 h-8 text-white" />
            </span>
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-amber-100">
                OFFICIAL GATE VERIFICATION · EXPIRING SOON
              </p>
              <h2 className="font-display text-[23px] sm:text-[27px] font-extrabold tracking-tight leading-tight mt-0.5">
                {dayTitle}
              </h2>
              <p className="text-[13.5px] text-amber-50/95 mt-1">
                Entry allowed today. Valid through{' '}
                <strong>{formatDate(membership.valid_until)}</strong> — advise member or record
                on-site renewal now.
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <DitherButton
              tone="warning"
              arrow={false}
              onClick={() => {
                setRenewError(null);
                setRenewModalOpen(true);
              }}
              className="text-[13.5px] whitespace-nowrap"
            >
              Renew On-Site (UPI / Cash)
            </DitherButton>
          </div>
        </div>
      );
    }

    if (isWrongSession) {
      return (
        <div
          role="alert"
          data-gate-decision="ACCESS_HOLD_WRONG_SESSION"
          className="rounded-[26px] bg-gradient-to-r from-amber-700 via-orange-600 to-rose-600 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(217,119,6,0.45)] flex flex-col lg:flex-row lg:items-center justify-between gap-5"
        >
          <div className="flex items-start sm:items-center gap-4">
            <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
              <Clock className="w-8 h-8 text-white" />
            </span>
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-amber-100">
                OFFICIAL GATE VERIFICATION · SESSION MISMATCH
              </p>
              <h2 className="font-display text-[23px] sm:text-[27px] font-extrabold tracking-tight leading-tight mt-0.5">
                ACCESS HOLD — OUTSIDE ALLOTTED SESSION
              </h2>
              <p className="text-[13.5px] text-amber-50/95 mt-1">
                Pass <strong>{membership.pass_code}</strong> is allotted for the{' '}
                <strong>{expected_session_window ?? membership.session_window}</strong> session (
                {membership.session_slot}). Current scan time is{' '}
                <strong>{current_ist_time ?? 'outside window'} IST</strong>.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/20 border border-white/30 text-[12px] font-bold self-start lg:self-center shrink-0">
            <Clock className="w-4 h-4" />
            <span>
              Expected: {expected_session_window ?? membership.session_window}
            </span>
          </span>
        </div>
      );
    }

    if (isFacilityClosed) {
      return (
        <div
          role="alert"
          data-gate-decision="ACCESS_HOLD_FACILITY_CLOSED"
          className="rounded-[26px] bg-gradient-to-r from-red-700 via-red-600 to-rose-600 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(220,38,38,0.45)] flex flex-col lg:flex-row lg:items-center justify-between gap-5"
        >
          <div className="flex items-start sm:items-center gap-4">
            <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
              <AlertOctagon className="w-8 h-8 text-white" />
            </span>
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-red-100">
                OFFICIAL GATE VERIFICATION · FACILITY CLOSED
              </p>
              <h2 className="font-display text-[23px] sm:text-[27px] font-extrabold tracking-tight leading-tight mt-0.5">
                ACCESS HOLD — FACILITY CLOSED
              </h2>
              <p className="text-[13.5px] text-red-50/95 mt-1">
                {closure_reason || 'Facility entry is temporarily closed for department duties.'}
                {closure_window ? ` Closure window: ${closure_window} IST.` : ''}
              </p>
            </div>
          </div>
          {closure_window && (
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/20 border border-white/30 text-[12px] font-bold self-start lg:self-center shrink-0">
              <Clock className="w-4 h-4" />
              <span>{closure_window} IST</span>
            </span>
          )}
        </div>
      );
    }

    if (isInactivePass) {
      const inactiveStatusLabel = formatInactiveMembershipStatusLabel(membership.status);
      return (
        <div
          role="alert"
          data-gate-decision="ACCESS_HOLD_INACTIVE"
          className="rounded-[26px] bg-gradient-to-r from-red-700 via-red-600 to-rose-600 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(220,38,38,0.45)] flex flex-col lg:flex-row lg:items-center justify-between gap-5"
        >
          <div className="flex items-start sm:items-center gap-4">
            <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
              <AlertOctagon className="w-8 h-8 text-white" />
            </span>
            <div>
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-red-100">
                OFFICIAL GATE VERIFICATION · PASS INACTIVE
              </p>
              <h2 className="font-display text-[23px] sm:text-[27px] font-extrabold tracking-tight leading-tight mt-0.5">
                ACCESS HOLD — PASS INACTIVE ({inactiveStatusLabel.toUpperCase()})
              </h2>
              <p className="text-[13.5px] text-red-50/95 mt-1">
                Pass <strong>{membership.pass_code}</strong> currently has status{' '}
                <strong>{inactiveStatusLabel}</strong> and has not been activated for ground entry.
              </p>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        role="alert"
        data-gate-decision={gate_decision}
        className="rounded-[26px] bg-gradient-to-r from-red-700 via-red-600 to-rose-600 text-white p-6 sm:p-7 shadow-[0_20px_48px_-14px_rgba(220,38,38,0.45)] flex flex-col lg:flex-row lg:items-center justify-between gap-5"
      >
        <div className="flex items-start sm:items-center gap-4">
          <span className="w-14 h-14 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
            {isBlocked ? (
              <ShieldAlert className="w-8 h-8 text-white" />
            ) : (
              <AlertOctagon className="w-8 h-8 text-white" />
            )}
          </span>
          <div>
            <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-red-100">
              OFFICIAL GATE VERIFICATION · ACCESS HOLD
            </p>
            <h2 className="font-display text-[23px] sm:text-[27px] font-extrabold tracking-tight leading-tight mt-0.5">
              {isBlocked
                ? `ACCESS HOLD — ACCOUNT ${member.account_status}`
                : 'ACCESS HOLD — RENEWAL NEEDED'}
            </h2>
            <p className="text-[13.5px] text-red-50/95 mt-1">
              {isBlocked
                ? member.ban_reason || 'Account is currently restricted by Sports Administration.'
                : `Subscription expired on ${formatDate(membership.valid_until)}${
                    membership.days_overdue > 0
                      ? ` (${membership.days_overdue} ${
                          membership.days_overdue === 1 ? 'day' : 'days'
                        } overdue)`
                      : ''
                  }. Record on-site payment (UPI / Cash) to reactivate entry immediately.`}
            </p>
          </div>
        </div>

        {!isBlocked && (
          <div className="shrink-0">
            <DitherButton
              tone="danger"
              arrow={false}
              onClick={() => {
                setRenewError(null);
                setRenewModalOpen(true);
              }}
              className="text-[13.5px] whitespace-nowrap"
            >
              Record On-Site Renewal
            </DitherButton>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full max-w-[1220px] mx-auto px-4 md:px-6 pt-4 md:pt-7 pb-16 flex flex-col gap-6">
      <AdminPageHeader
        shiftBadge="Sports Complex Gate Control"
        groundsBadge="Kannur City Police Parade Ground"
        title="Gate Pass & QR Verification"
        subtitle="Scan an official Member ID Card QR code or look up a Pass Code to verify live membership status, locked 6-digit Admin Receipt No., and record immediate on-site renewals."
      />

      {/* Scanner & Manual Lookup Control Card */}
      <section className="rounded-[26px] bg-white/92 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.12)] flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <form onSubmit={handleManualSubmit} className="flex-1 flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1 flex items-center">
              <Search className="w-4 h-4 text-[#64748B] absolute left-4 pointer-events-none" />
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Enter Pass Code (KCP-MEM-000001), kcp1... token, or scanned QR URL"
                className="w-full h-12 pl-11 pr-4 rounded-2xl bg-slate-50/90 border border-slate-200 focus:border-[#165DF5] focus:bg-white focus:outline-none focus:ring-4 focus:ring-blue-500/10 text-[14px] font-medium text-[#0F172A] transition"
              />
            </div>

            <button
              type="submit"
              disabled={verifying}
              className="h-12 px-6 rounded-2xl bg-[#165DF5] hover:bg-[#0F50DC] text-white font-semibold text-[14px] inline-flex items-center justify-center gap-2 shadow-sm transition shrink-0 disabled:opacity-60"
            >
              {verifying ? (
                <>
                  <DotMatrix
                    kind="scan"
                    size={7}
                    color="currentColor"
                    label="Verifying gate pass..."
                  />
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <QrCode className="w-4 h-4" />
                  <span>Verify Pass</span>
                </>
              )}
            </button>
          </form>

          <button
            type="button"
            onClick={scannerOpen ? stopCameraScanner : handleStartCameraScanner}
            className={`h-12 px-5 rounded-2xl font-semibold text-[13.5px] inline-flex items-center justify-center gap-2 border transition shrink-0 ${
              scannerOpen
                ? 'bg-rose-50 hover:bg-rose-100 border-rose-200 text-rose-700'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-900 text-white'
            }`}
          >
            {scannerOpen ? (
              <>
                <CameraOff className="w-4 h-4" />
                <span>Stop Camera Scanner</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>Start Camera Scanner</span>
              </>
            )}
          </button>
        </div>

        {/* Live Camera Feed when Scanner Active */}
        {scannerOpen && (
          <div className="rounded-[22px] bg-slate-950 p-4 border border-slate-800 flex flex-col items-center gap-3">
            <div className="relative w-full max-w-[440px] aspect-[4/3] rounded-2xl overflow-hidden bg-black">
              <video
                ref={videoRef}
                muted
                playsInline
                className="w-full h-full object-cover"
              />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-48 h-48 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]" />
              </div>
            </div>
            {scannerStatus && (
              <p className="text-[12.5px] font-medium text-emerald-300">{scannerStatus}</p>
            )}
          </div>
        )}

        {scannerError && (
          <div
            role="status"
            className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-[13px] font-medium text-amber-900 flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>{scannerError}</span>
          </div>
        )}

        {verifyError && (
          <div
            role="alert"
            className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 text-[13.5px] font-semibold text-rose-800 flex items-start gap-2.5"
          >
            <AlertOctagon className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{verifyError}</span>
          </div>
        )}
      </section>

      {/* Real-time Renewal Toast */}
      {renewSuccessToast && (
        <div
          role="status"
          className="rounded-[20px] bg-emerald-50 border border-emerald-200 px-5 py-4 text-[13.5px] font-semibold text-emerald-900 flex items-center justify-between gap-3 shadow-sm"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{renewSuccessToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setRenewSuccessToast(null)}
            className="p-1 rounded-full hover:bg-emerald-100 text-emerald-700"
            aria-label="Dismiss renewal message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Gate Verification In-Progress Indicator (e.g. direct QR deep-link check) */}
      {verifying && !result && (
        <PageLoader
          compact
          kind="scan"
          caption="Verifying Member ID Card & live database status..."
        />
      )}

      {/* Verification Result Card */}
      {result && (
        <div className="flex flex-col gap-5">
          {renderGateBanner(result)}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Member Identity Verification Dossier */}
            <section className="lg:col-span-7 rounded-[26px] bg-white/95 backdrop-blur-2xl border border-slate-200/85 p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.12)] flex flex-col gap-5">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 pb-5 border-b border-slate-100">
                {result.member.photo_data_url ? (
                  <img
                    src={result.member.photo_data_url}
                    alt={result.member.full_name}
                    className="w-24 h-24 rounded-2xl object-cover border-2 border-[#165DF5]/25 shadow-md shrink-0"
                  />
                ) : (
                  <div className="w-24 h-24 rounded-2xl bg-gradient-to-br from-[#0F2557] to-[#165DF5] text-white font-display text-[30px] font-extrabold flex items-center justify-center shadow-md shrink-0">
                    {getInitials(result.member.full_name)}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-[23px] font-extrabold text-[#0F172A] leading-tight">
                      {result.member.full_name}
                    </h3>
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900 text-white font-mono text-[12px] font-bold">
                      <Lock className="w-3 h-3 text-amber-300" />
                      <span>#{result.member.admin_receipt_no ?? '------'}</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#64748B] mt-1">
                    <span className="font-mono font-semibold text-[#334155]">
                      @{result.member.username}
                    </span>
                    {result.member.email && (
                      <span className="inline-flex items-center gap-1.5">
                        <Mail className="w-3.5 h-3.5 text-[#165DF5]" />
                        {result.member.email}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 mt-2.5">
                    <span className="px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-[#0F50DC] text-[11.5px] font-bold">
                      {result.member.role === 'GOVT_PERSONNEL'
                        ? 'Govt / Police Personnel'
                        : 'General Public'}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-bold border ${
                        result.member.account_status === 'ACTIVE'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          : 'bg-rose-50 border-rose-200 text-rose-700'
                      }`}
                    >
                      Account: {result.member.account_status}
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-[13.5px]">
                <div className="rounded-2xl bg-slate-50/90 border border-slate-200/80 p-3.5">
                  <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B] flex items-center gap-1">
                    <User className="w-3 h-3" /> Age & DOB
                  </span>
                  <p className="font-bold text-[#0F172A] mt-1">
                    {result.member.age !== null ? `${result.member.age} yrs` : 'Age N/A'}
                  </p>
                  <p className="text-[12px] text-[#64748B] mt-0.5">
                    DOB: {formatDate(result.member.dob)}
                  </p>
                </div>

                <div className="rounded-2xl bg-slate-50/90 border border-slate-200/80 p-3.5">
                  <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                    Gender
                  </span>
                  <p className="font-bold text-[#0F172A] mt-1">
                    {formatGender(result.member.gender)}
                  </p>
                </div>

                <div className="rounded-2xl bg-slate-900 text-white p-3.5">
                  <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-amber-300 flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Locked Admin Receipt
                  </span>
                  <p className="font-mono text-[18px] font-extrabold mt-0.5">
                    #{result.member.admin_receipt_no ?? '------'}
                  </p>
                </div>
              </div>

              <div className="rounded-2xl bg-slate-50/90 border border-slate-200/80 p-4">
                <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B] flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#165DF5]" />
                  Residential Address
                </span>
                <p className="text-[13.5px] font-medium text-[#0F172A] mt-1 leading-relaxed">
                  {result.member.residential_address || 'Not provided in member profile'}
                </p>
              </div>
            </section>

            {/* Live Membership Validity & Gate Metadata */}
            <section className="lg:col-span-5 rounded-[26px] bg-white/95 backdrop-blur-2xl border border-slate-200/85 p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.12)] flex flex-col gap-4 text-[13.5px]">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#165DF5]">
                    Membership Pass
                  </span>
                  <h3 className="font-mono text-[20px] font-extrabold text-[#0F172A]">
                    {result.membership.pass_code}
                  </h3>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase border ${
                    result.membership.renewal_status === 'ACTIVE'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : result.membership.renewal_status === 'EXPIRING_SOON'
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {result.membership.renewal_status ?? result.membership.status}
                </span>
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B]">Facility / Plan</span>
                  <span className="font-bold text-[#0F172A] text-right">
                    {result.membership.plan_name}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B]">Session Slot</span>
                  <span className="font-semibold text-[#0F172A] text-right">
                    {result.membership.session_slot}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B]">Valid From</span>
                  <span className="font-semibold text-[#0F172A]">
                    {formatDate(result.membership.valid_from)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B]">Valid Until</span>
                  <span
                    className={`font-extrabold ${
                      result.membership.renewal_status === 'RENEWAL_NEEDED'
                        ? 'text-red-600'
                        : result.membership.renewal_status === 'EXPIRING_SOON'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    {formatDate(result.membership.valid_until)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#64748B]">ID Card Saved</span>
                  <span className="font-semibold text-[#0F172A]">
                    {result.membership.id_card_saved_at
                      ? `${formatIstDateTime(result.membership.id_card_saved_at)} IST`
                      : 'Pending Download'}
                  </span>
                </div>
              </div>

              {result.membership.renewal_fee_preview &&
                (result.membership.renewal_status === 'EXPIRING_SOON' ||
                  result.membership.renewal_status === 'RENEWAL_NEEDED') && (
                  <div className="mt-1 rounded-2xl bg-slate-50 border border-slate-200/85 p-4 flex flex-col gap-3">
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-bold text-[#0F172A]">On-Site Renewal Fee</span>
                      <span className="font-display text-[16px] font-extrabold text-[#165DF5] tabular-nums">
                        {formatInr(
                          result.membership.renewal_fee_preview.pricing_breakdown.final_total_paid
                        )}
                      </span>
                    </div>
                    <DitherButton
                      tone={
                        result.membership.renewal_status === 'RENEWAL_NEEDED'
                          ? 'danger'
                          : 'warning'
                      }
                      arrow={false}
                      onClick={() => {
                        setRenewError(null);
                        setRenewModalOpen(true);
                      }}
                      className="w-full justify-center text-[13.5px]"
                    >
                      Renew On-Site (Department UPI / Cash)
                    </DitherButton>
                  </div>
                )}

              <button
                type="button"
                onClick={() =>
                  void runVerification(lastQuery ?? { code: result.membership.pass_code })
                }
                disabled={verifying}
                className="h-10 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#334155] text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition"
              >
                {verifying ? (
                  <DotMatrix
                    kind="scan"
                    size={6}
                    color="currentColor"
                    label="Re-checking live database status..."
                  />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>Re-Check Live Database Status</span>
              </button>
            </section>
          </div>
        </div>
      )}

      {/* Inline Admin On-Site Renewal Modal (Department UPI / Cash) */}
      {renewModalOpen && result && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gate-onsite-renewal-title"
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
        >
          <div
            className="absolute inset-0 bg-slate-900/50 backdrop-blur-[5px]"
            onClick={() => !renewSubmitting && setRenewModalOpen(false)}
          />
          <form
            onSubmit={handleConfirmOnSiteRenewal}
            className="relative z-10 w-full max-w-[520px] max-h-[92vh] overflow-y-auto rounded-[28px] bg-white border border-slate-200/90 p-6 sm:p-7 shadow-[0_24px_60px_-14px_rgba(15,23,42,0.32)] flex flex-col gap-5 text-[#0F172A]"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
                  On-Site Gate / Desk Settlement
                </p>
                <h2
                  id="gate-onsite-renewal-title"
                  className="font-display text-[21px] font-extrabold text-[#0F172A] mt-0.5"
                >
                  Record On-Site Renewal
                </h2>
                <p className="text-[12.5px] text-[#64748B] mt-0.5">
                  {result.member.full_name} · Locked Receipt{' '}
                  <strong className="font-mono text-[#0F172A]">
                    #{result.member.admin_receipt_no ?? '------'}
                  </strong>{' '}
                  · {result.membership.pass_code}
                </p>
              </div>
              <button
                type="button"
                disabled={renewSubmitting}
                onClick={() => setRenewModalOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {result.membership.renewal_fee_preview && (
              <div className="rounded-2xl bg-slate-50 border border-slate-200/85 p-4 flex flex-col gap-3 text-[13px]">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div className="rounded-xl bg-white border border-slate-200 px-3 py-2">
                    <span className="block text-[11px] text-[#64748B]">Current Validity</span>
                    <span className="font-bold text-[#0F172A]">
                      {formatDate(result.membership.valid_until)}
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#165DF5]" />
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2">
                    <span className="block text-[11px] text-emerald-700">New Valid Until</span>
                    <span className="font-extrabold text-emerald-900">
                      {formatDate(result.membership.renewal_fee_preview.projected_valid_until)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 tabular-nums">
                  <span className="font-semibold text-[#475569]">
                    Total Fee (incl. {result.membership.renewal_fee_preview.pricing_breakdown.gst_rate}% GST)
                  </span>
                  <span className="font-display text-[17px] font-extrabold text-[#165DF5]">
                    {formatInr(
                      result.membership.renewal_fee_preview.pricing_breakdown.final_total_paid
                    )}
                  </span>
                </div>
              </div>
            )}

            {/* Payment Method Selector */}
            <div className="flex flex-col gap-2">
              <span className="text-[12.5px] font-bold text-[#1E293B]">
                On-Site Collection Method
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setRenewMethod('UPI_ONSITE')}
                  className={`p-3.5 rounded-2xl border text-left transition flex items-center gap-2.5 ${
                    renewMethod === 'UPI_ONSITE'
                      ? 'bg-blue-50 border-[#165DF5] text-[#0F50DC] shadow-sm'
                      : 'bg-white border-slate-200 text-[#334155] hover:bg-slate-50'
                  }`}
                >
                  <Smartphone className="w-5 h-5 shrink-0" />
                  <div>
                    <p className="text-[13px] font-bold leading-tight">Department UPI</p>
                    <p className="text-[11px] opacity-80">On-Site QR Scan</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setRenewMethod('CASH')}
                  className={`p-3.5 rounded-2xl border text-left transition flex items-center gap-2.5 ${
                    renewMethod === 'CASH'
                      ? 'bg-blue-50 border-[#165DF5] text-[#0F50DC] shadow-sm'
                      : 'bg-white border-slate-200 text-[#334155] hover:bg-slate-50'
                  }`}
                >
                  <Banknote className="w-5 h-5 shrink-0" />
                  <div>
                    <p className="text-[13px] font-bold leading-tight">Cash Counter</p>
                    <p className="text-[11px] opacity-80">Office Receipt</p>
                  </div>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="gate-renew-ref"
                  className="text-[12.5px] font-semibold text-[#334155]"
                >
                  {renewMethod === 'UPI_ONSITE'
                    ? 'UPI Transaction / UTR Reference (Optional)'
                    : 'Counter Cash Slip / Register Ref (Optional)'}
                </label>
                <input
                  id="gate-renew-ref"
                  type="text"
                  value={renewReferenceNo}
                  onChange={(e) => setRenewReferenceNo(e.target.value)}
                  placeholder={renewMethod === 'UPI_ONSITE' ? 'e.g. UTR202612090042' : 'e.g. CASH-GATE-12'}
                  className="h-11 px-3.5 rounded-xl bg-slate-50 border border-slate-200 focus:border-[#165DF5] focus:bg-white focus:outline-none text-[13.5px]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="gate-renew-notes"
                  className="text-[12.5px] font-semibold text-[#334155]"
                >
                  Gate Officer Remarks (Optional)
                </label>
                <input
                  id="gate-renew-notes"
                  type="text"
                  value={renewNotes}
                  onChange={(e) => setRenewNotes(e.target.value)}
                  placeholder="Collected at Parade Ground gate verification desk"
                  className="h-11 px-3.5 rounded-xl bg-slate-50 border border-slate-200 focus:border-[#165DF5] focus:bg-white focus:outline-none text-[13.5px]"
                />
              </div>
            </div>

            {renewError && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[12.5px] font-medium text-rose-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{renewError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={renewSubmitting}
                onClick={() => setRenewModalOpen(false)}
                className="h-11 px-5 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[#334155] text-[13.5px] font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={renewSubmitting}
                className="h-11 px-6 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[13.5px] font-bold inline-flex items-center gap-2 shadow-sm transition disabled:opacity-60"
              >
                {renewSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Recording Renewal...</span>
                  </>
                ) : (
                  <>
                    <CalendarDays className="w-4 h-4" />
                    <span>Confirm Renewal & Approve Entry</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
