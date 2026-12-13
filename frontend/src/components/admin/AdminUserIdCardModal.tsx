import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BadgeCheck,
  Check,
  Download,
  IdCard,
  Loader2,
  Printer,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  adminApi,
  ApiError,
  type ApiAdminUserIdCardResponse,
  type ApiMemberIdCard,
} from '@/api/client';
import { MemberIdCardView } from '@/components/id-card/MemberIdCardView';
import {
  buildAdminIdCardFilename,
  downloadMemberIdCardPdf,
  type RenderedMemberIdCardAssets,
} from '@/utils/idCardCanvas';

export interface AdminUserIdCardModalTarget {
  userId: string;
  fullName?: string | null;
  username?: string | null;
  email?: string | null;
  role?: string | null;
  penNumber?: string | null;
  passCode?: string | null;
}

export interface AdminUserIdCardModalProps {
  target: AdminUserIdCardModalTarget | null;
  onClose: () => void;
}

function formatRoleLabel(role?: string | null): string {
  switch (String(role ?? '').toUpperCase()) {
    case 'GOVT_PERSONNEL':
      return 'Govt / Police Personnel';
    case 'STAFF_ADMIN':
      return 'Staff Admin';
    default:
      return 'Public Member';
  }
}

export function AdminUserIdCardModal({ target, onClose }: AdminUserIdCardModalProps) {
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ApiAdminUserIdCardResponse | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [renderedAssets, setRenderedAssets] = useState<RenderedMemberIdCardAssets | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [downloadedRecently, setDownloadedRecently] = useState<boolean>(false);
  const [fetchNonce, setFetchNonce] = useState<number>(0);

  // Manage body class for crisp Page-1 print isolation while modal is mounted
  useEffect(() => {
    if (!target) {
      document.body.classList.remove('kcp-id-card-modal-open');
      return undefined;
    }
    document.body.classList.add('kcp-id-card-modal-open');
    return () => {
      document.body.classList.remove('kcp-id-card-modal-open');
    };
  }, [target]);

  // Close cleanly on Escape key
  useEffect(() => {
    if (!target) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [target, onClose]);

  // Fetch user's official ID card payload via shared backend builder
  useEffect(() => {
    if (!target?.userId) {
      setData(null);
      setError(null);
      setLoading(false);
      setSelectedCardId(null);
      setRenderedAssets(null);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setRenderedAssets(null);
    setDownloadedRecently(false);

    adminApi
      .getUserIdCard(target.userId)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setSelectedCardId(res.id_card?.membership_id ?? res.all_id_cards[0]?.membership_id ?? null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setSelectedCardId(null);
        setLoading(false);
        setError(
          err instanceof ApiError
            ? err.message
            : 'Failed to retrieve this user’s official Member ID Card.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [target?.userId, fetchNonce]);

  const selectedCard: ApiMemberIdCard | null = useMemo(() => {
    if (!data?.all_id_cards?.length) return data?.id_card ?? null;
    if (selectedCardId) {
      const match = data.all_id_cards.find((c) => c.membership_id === selectedCardId);
      if (match) return match;
    }
    return data.id_card ?? data.all_id_cards[0] ?? null;
  }, [data, selectedCardId]);

  const userSummary = data?.user;
  const displayName =
    userSummary?.full_name || target?.fullName || selectedCard?.full_name || 'Member';
  const displayUsername = userSummary?.username || target?.username || null;
  const displayRole = userSummary?.role || target?.role || 'PUBLIC';
  const displayPen = userSummary?.pen_number || target?.penNumber || null;
  const displayEmail = userSummary?.email || target?.email || null;
  const isGovtVerified = Boolean(userSummary?.is_govt_verified);

  const downloadFilename = useMemo(
    () =>
      selectedCard
        ? buildAdminIdCardFilename(displayName, selectedCard.pass_code)
        : buildAdminIdCardFilename(displayName, target?.passCode),
    [displayName, selectedCard, target?.passCode]
  );

  const handleDownload = useCallback(async () => {
    if (!renderedAssets?.frontDataUrl || !renderedAssets?.backDataUrl || !selectedCard || downloadingPdf) {
      return;
    }
    setDownloadingPdf(true);
    try {
      await downloadMemberIdCardPdf(renderedAssets, downloadFilename);
      setDownloadedRecently(true);
      window.setTimeout(() => setDownloadedRecently(false), 2400);
    } finally {
      setDownloadingPdf(false);
    }
  }, [downloadFilename, downloadingPdf, renderedAssets, selectedCard]);

  const handlePrint = useCallback(() => {
    if (!selectedCard || !renderedAssets) return;
    window.print();
  }, [renderedAssets, selectedCard]);

  if (!target || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="kcp-id-card-portal fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-id-card-modal-title"
    >
      {/* Dimmed backdrop — hidden during print */}
      <div
        className="kcp-id-card-backdrop fixed inset-0 bg-slate-900/55 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Modal card panel */}
      <div className="kcp-id-card-modal-panel relative z-10 w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl bg-white border border-slate-200/90 shadow-2xl overflow-hidden">
        {/* Header (hidden on print) */}
        <header className="kcp-id-card-chrome flex items-start justify-between gap-4 px-5 py-4 sm:px-6 border-b border-slate-200/80 bg-white">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <IdCard className="h-4.5 w-4.5" />
              </span>
              <h2
                id="admin-id-card-modal-title"
                className="font-display text-lg font-bold text-slate-900 truncate"
              >
                {displayName}
              </h2>
              {displayUsername && (
                <span className="font-mono text-xs text-slate-500">
                  @{displayUsername}
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-700">
                {formatRoleLabel(displayRole)}
              </span>

              {displayPen && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200/80 px-2.5 py-0.5 font-mono font-semibold text-blue-800">
                  PEN {displayPen}
                </span>
              )}

              {isGovtVerified && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200/80 px-2.5 py-0.5 font-semibold text-emerald-800">
                  <BadgeCheck className="h-3.5 w-3.5" />
                  Govt / Police Verified
                </span>
              )}

              {selectedCard && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold ${
                    selectedCard.status === 'ACTIVE'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Pass {selectedCard.status}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close ID Card modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Secondary summary & pass selector bar (hidden on print) */}
        {(displayEmail || userSummary?.govt_department || (data?.all_id_cards?.length ?? 0) > 1) && (
          <div className="kcp-id-card-chrome px-5 py-2.5 sm:px-6 bg-slate-50/90 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {displayEmail && (
                <span>
                  <strong className="font-medium text-slate-700">Email:</strong> {displayEmail}
                </span>
              )}
              {userSummary?.designation && (
                <span>
                  <strong className="font-medium text-slate-700">Designation:</strong>{' '}
                  {userSummary.designation}
                </span>
              )}
              {userSummary?.govt_department && (
                <span>
                  <strong className="font-medium text-slate-700">Unit:</strong>{' '}
                  {userSummary.govt_department}
                </span>
              )}
            </div>

            {data && data.all_id_cards.length > 1 && (
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-700">Pass:</span>
                {data.all_id_cards.map((cardOption) => {
                  const active = cardOption.membership_id === selectedCard?.membership_id;
                  return (
                    <button
                      key={cardOption.membership_id}
                      type="button"
                      onClick={() => setSelectedCardId(cardOption.membership_id)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold border transition-colors ${
                        active
                          ? 'bg-primary text-white border-primary'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-primary/40'
                      }`}
                    >
                      {cardOption.pass_code} ({cardOption.status})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Main scrollable card preview area */}
        <div className="kcp-id-card-modal-body flex-1 overflow-y-auto p-5 sm:p-6 bg-slate-50/50">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-primary mb-3" />
              <p className="font-medium text-slate-800 text-sm">
                Loading official Member ID Card &amp; signed Gate QR...
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Synchronizing member credentials and pass validity
              </p>
            </div>
          ) : error ? (
            <div className="max-w-lg mx-auto my-8 rounded-2xl border border-rose-200 bg-rose-50/90 p-6 text-center">
              <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                <AlertCircle className="h-5 w-5" />
              </span>
              <h3 className="font-display text-base font-bold text-rose-950">
                Could Not Load ID Card
              </h3>
              <p className="mt-1.5 text-sm text-rose-800">{error}</p>
              <button
                type="button"
                onClick={() => setFetchNonce((n) => n + 1)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry</span>
              </button>
            </div>
          ) : data && (!data.eligible || !selectedCard) ? (
            <div className="max-w-lg mx-auto my-8 rounded-2xl border border-amber-200/90 bg-amber-50/80 p-6 text-center">
              <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
                <IdCard className="h-5 w-5" />
              </span>
              <h3 className="font-display text-base font-bold text-slate-900">
                No Official Member ID Card Available Yet
              </h3>
              <p className="mt-2 text-sm text-slate-700 leading-relaxed">
                {data.message ||
                  'This user does not have an active or renewable membership pass yet.'}
              </p>
              {data.latest_membership_status && (
                <div className="mt-4 inline-flex flex-wrap items-center justify-center gap-2 rounded-xl bg-white/90 border border-amber-200/80 px-3.5 py-2 text-xs text-slate-700">
                  <span>
                    Latest Status:{' '}
                    <strong className="font-semibold text-slate-900">
                      {data.latest_membership_status}
                    </strong>
                  </span>
                  {data.latest_pass_code && (
                    <span className="font-mono text-slate-600">
                      · {data.latest_pass_code}
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : selectedCard ? (
            <MemberIdCardView
              card={selectedCard}
              fallbackFullName={displayName}
              fallbackPhotoUrl={userSummary?.photo_data_url}
              isGovtVerified={isGovtVerified}
              penNumber={displayPen}
              showBackFace
              showDownloadButton={false}
              onAssetsReady={setRenderedAssets}
            />
          ) : null}
        </div>

        {/* Modal Footer Actions (hidden on print) */}
        <footer className="kcp-id-card-chrome flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-6 border-t border-slate-200/80 bg-white">
          <p className="text-xs text-slate-500">
            {selectedCard
              ? `File: ${downloadFilename} (2-page PDF · Front & Back)`
              : 'Administrator ID Card Desk · Kannur City Police'}
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Close
            </button>

            <button
              type="button"
              onClick={handlePrint}
              disabled={!selectedCard || !renderedAssets}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-200/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print ID Card</span>
            </button>

            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={!selectedCard || !renderedAssets || downloadingPdf}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-primary/95 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {downloadingPdf ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Generating PDF...</span>
                </>
              ) : downloadedRecently ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Downloaded PDF</span>
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  <span>Download ID Card (PDF)</span>
                </>
              )}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  );
}
