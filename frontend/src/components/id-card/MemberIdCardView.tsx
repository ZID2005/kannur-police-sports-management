import { useEffect, useMemo, useState } from 'react';
import { Check, Download, Loader2, ShieldCheck, UserCheck } from 'lucide-react';
import type { ApiMemberIdCard, ApiMembership } from '@/api/client';
import {
  downloadMemberIdCardPng,
  renderMemberIdCardAssets,
  type RenderedMemberIdCardAssets,
} from '@/utils/idCardCanvas';
import { formatIstDate } from '@/utils/istDate';

export function formatCardDateLabel(dateStr?: string | null): string {
  if (!dateStr) return '—';
  return formatIstDate(
    dateStr.slice(0, 10),
    { day: '2-digit', month: 'short', year: 'numeric' },
    dateStr
  );
}

export function formatAssignedSessionDisplay(
  card: Pick<ApiMembership, 'session_slot' | 'session_window'> & {
    facility?: { code?: string | null } | null;
    facility_code?: string | null;
  }
): string {
  if (card.session_slot && /\d/.test(card.session_slot)) {
    return card.session_slot;
  }
  const win = String(card.session_window || '').toUpperCase();
  const facCode = card.facility_code ?? card.facility?.code;
  if (win === 'MORNING') {
    return facCode === 'BADMINTON_COURT'
      ? 'Morning · 05:00 AM – 11:00 AM'
      : 'Morning · 05:30 AM – 09:00 AM';
  }
  if (win === 'EVENING') {
    return facCode === 'BADMINTON_COURT'
      ? 'Evening · 05:30 PM – 10:00 PM'
      : 'Evening · 06:00 PM – 09:00 PM';
  }
  if (win === 'BOTH') return 'Morning & Evening Sessions';
  return card.session_slot || card.session_window || 'Assigned Session';
}

export function resolvePlanTitle(
  card: Pick<
    ApiMembership,
    'plan_name' | 'renewal_fee_preview' | 'facility' | 'duration_months'
  >
): string {
  return (
    card.plan_name ||
    card.renewal_fee_preview?.plan_label ||
    (card.facility?.code === 'BADMINTON_COURT'
      ? 'Monthly Indoor Badminton Batch'
      : `${card.duration_months}-Month Synthetic Track Pass`)
  );
}

/**
 * Builds the QR verification URL for browser rendering: preserves production APP_BASE_URL,
 * and swaps `localhost` -> current LAN `window.location.origin` when testing over a LAN IP
 * so scanning with a real phone camera routes straight to the officer portal.
 */
export function resolveBrowserQrVerificationUrl(
  qrToken: string | null | undefined,
  backendUrl: string | null | undefined,
  passCode: string
): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const isBrowserNonLocalhost =
    Boolean(origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

  if (qrToken) {
    if (backendUrl) {
      const isBackendLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(backendUrl);
      if (isBackendLocalhost && isBrowserNonLocalhost) {
        return `${origin}/admin/verify-pass?token=${encodeURIComponent(qrToken)}`;
      }
      return backendUrl;
    }
    return `${origin}/admin/verify-pass?token=${encodeURIComponent(qrToken)}`;
  }

  return (
    backendUrl ||
    `${origin}/admin/verify-pass?code=${encodeURIComponent(passCode)}`
  );
}

export interface MemberIdCardViewProps {
  card: ApiMemberIdCard | ApiMembership;
  fallbackFullName?: string | null;
  fallbackPhotoUrl?: string | null;
  isGovtVerified?: boolean;
  penNumber?: string | null;
  showBackFace?: boolean;
  showDownloadButton?: boolean;
  downloadFilename?: string;
  preRenderedAssets?: RenderedMemberIdCardAssets | null;
  onAssetsReady?: (assets: RenderedMemberIdCardAssets | null) => void;
  className?: string;
}

/**
 * Shared reusable official Member ID Card visual view rendered from the canonical
 * 1024x1440 canvas pipeline (`renderMemberIdCardAssets`) used on `/id-card` and `/admin/*`.
 * Wraps the printable card sheet in `.id-card-print-sheet` for clean Page 1 printing.
 */
export function MemberIdCardView({
  card,
  fallbackFullName,
  fallbackPhotoUrl,
  isGovtVerified = false,
  penNumber,
  showBackFace = true,
  showDownloadButton = false,
  downloadFilename,
  preRenderedAssets = null,
  onAssetsReady,
  className = '',
}: MemberIdCardViewProps) {
  const resolvedName = (card.full_name || fallbackFullName || '').trim();
  const resolvedPhoto = card.photo_data_url ?? fallbackPhotoUrl ?? null;
  const resolvedQrUrl = useMemo(
    () =>
      resolveBrowserQrVerificationUrl(
        card.qr_token,
        card.qr_verification_url,
        card.pass_code
      ),
    [card.pass_code, card.qr_token, card.qr_verification_url]
  );

  const [assets, setAssets] = useState<RenderedMemberIdCardAssets | null>(preRenderedAssets);
  const [rendering, setRendering] = useState<boolean>(!preRenderedAssets);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [downloadedRecently, setDownloadedRecently] = useState<boolean>(false);

  useEffect(() => {
    if (preRenderedAssets) {
      setAssets(preRenderedAssets);
      setRendering(false);
      setRenderError(null);
      onAssetsReady?.(preRenderedAssets);
      return undefined;
    }

    let cancelled = false;
    setRendering(true);
    setRenderError(null);

    renderMemberIdCardAssets({
      fullName: resolvedName || 'Registered Member',
      passCode: card.pass_code,
      planName: resolvePlanTitle(card),
      durationMonths: card.duration_months,
      facilityName:
        card.facility_name ||
        card.facility?.name ||
        'Kannur City Police Sports Complex',
      sessionWindow: card.session_window,
      sessionSlot: formatAssignedSessionDisplay(card),
      validFrom: card.valid_from ?? card.start_date,
      validUntil: card.valid_until ?? card.end_date,
      renewalStatus: card.renewal_status,
      daysRemaining: card.days_remaining,
      daysOverdue: card.days_overdue,
      photoDataUrl: resolvedPhoto,
      qrVerificationUrl: resolvedQrUrl,
    })
      .then((rendered) => {
        if (cancelled) return;
        setAssets(rendered);
        setRendering(false);
        onAssetsReady?.(rendered);
      })
      .catch((err) => {
        if (cancelled) return;
        setAssets(null);
        setRendering(false);
        setRenderError(
          err instanceof Error ? err.message : 'Could not render ID card preview.'
        );
        onAssetsReady?.(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    card,
    onAssetsReady,
    preRenderedAssets,
    resolvedName,
    resolvedPhoto,
    resolvedQrUrl,
  ]);

  const resolvedAssets = preRenderedAssets ?? assets;

  const handleDownload = () => {
    if (!resolvedAssets?.frontDataUrl) return;
    downloadMemberIdCardPng(resolvedAssets.frontDataUrl, card.pass_code, downloadFilename);
    setDownloadedRecently(true);
    window.setTimeout(() => setDownloadedRecently(false), 2400);
  };

  if (rendering && !resolvedAssets) {
    return (
      <div
        className={`flex flex-col items-center justify-center rounded-2xl border border-slate-200/80 bg-slate-50/80 p-10 ${className}`}
      >
        <Loader2 className="h-7 w-7 animate-spin text-primary mb-3" />
        <p className="font-caption text-sm text-slate-600">
          Rendering official ID card preview &amp; signed Gate QR...
        </p>
      </div>
    );
  }

  if (renderError || !resolvedAssets) {
    return (
      <div
        className={`rounded-2xl border border-rose-200 bg-rose-50 px-5 py-6 text-center text-sm text-rose-800 ${className}`}
      >
        {renderError || 'Unable to generate ID card artwork.'}
      </div>
    );
  }

  return (
    <div className={className}>
      {/* Printable Official ID Card Sheet */}
      <div className="id-card-print-sheet">
        <div
          className={`grid gap-5 ${
            showBackFace
              ? 'id-card-print-grid grid-cols-1 sm:grid-cols-2 max-w-[660px] mx-auto'
              : 'grid-cols-1 max-w-[320px] mx-auto'
          }`}
        >
          <figure className="flex flex-col items-center">
            <div className="w-full max-w-[310px] rounded-2xl overflow-hidden border border-slate-200/90 bg-white shadow-[0_14px_34px_-16px_rgba(15,23,42,0.22)]">
              <img
                src={resolvedAssets.frontDataUrl}
                alt={`Official Member ID Card Front — ${resolvedName || card.pass_code}`}
                className="block w-full h-auto select-none"
              />
            </div>
            <figcaption className="mt-2 font-caption text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500 print:text-slate-700">
              Front Side · Member Credentials
            </figcaption>
          </figure>

          {showBackFace && (
            <figure className="flex flex-col items-center">
              <div className="w-full max-w-[310px] rounded-2xl overflow-hidden border border-slate-200/90 bg-white shadow-[0_14px_34px_-16px_rgba(15,23,42,0.22)]">
                <img
                  src={resolvedAssets.backDataUrl}
                  alt={`Official Member ID Card Back — Rules & Helpline (${card.pass_code})`}
                  className="block w-full h-auto select-none"
                />
              </div>
              <figcaption className="mt-2 font-caption text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500 print:text-slate-700">
                Reverse Side · Rules &amp; Helpline
              </figcaption>
            </figure>
          )}
        </div>

        {/* Clean Verification & Validity Strip below the printable card */}
        <div className="mt-4 max-w-[660px] mx-auto rounded-xl border border-slate-200/90 bg-slate-50/90 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
          <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
            <span>Pass {card.pass_code}</span>
            {(card.is_police_waiver || isGovtVerified) && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                <UserCheck className="h-3 w-3" />
                {card.is_police_waiver
                  ? 'Police Waiver Verified'
                  : penNumber
                  ? `Govt / PEN Verified (${penNumber})`
                  : 'Govt Verified'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-slate-600">
            <span>
              Valid: {formatCardDateLabel(card.valid_from ?? card.start_date)} –{' '}
              {formatCardDateLabel(card.valid_until ?? card.end_date)}
            </span>
            <span className="font-medium text-slate-800">
              {formatAssignedSessionDisplay(card)}
            </span>
          </div>
        </div>
      </div>

      {showDownloadButton && (
        <div className="mt-4 flex justify-center print:hidden">
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-primary/95 transition-colors"
          >
            {downloadedRecently ? (
              <>
                <Check className="h-4 w-4" />
                <span>Downloaded PNG</span>
              </>
            ) : (
              <>
                <Download className="h-4 w-4" />
                <span>Download ID Card</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
