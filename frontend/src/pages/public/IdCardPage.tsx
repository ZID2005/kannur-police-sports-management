import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  IdCard,
  Loader2,
  MapPin,
  Phone,
  Printer,
  QrCode,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  ApiError,
  facilitiesApi,
  membershipsApi,
  paymentsApi,
  type ApiFacility,
  type ApiMembership,
} from '@/api/client';
import { completeGatewayOrMockSettlement } from '@/lib/razorpay';
import { RazorpayVerifyingOverlay } from '@/components/payments/RefundStatusBadge';
import Lanyard from '@/components/membership/Lanyard';
import { DitherButton } from '@/components/ui/DitherButton';
import { PageLoader } from '@/components/ui/PageLoader';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import {
  buildMemberIdCardAssetCacheKey,
  fetchAndCacheUserMemberships,
  getCachedMemberIdCardAssets,
  getCachedUserMemberships,
  setCachedMemberIdCardAssets,
  setCachedUserMemberships,
} from '@/utils/idCardCache';
import {
  buildAdminIdCardFilename,
  compressMemberPhotoFile,
  downloadMemberIdCardPdf,
  renderMemberIdCardAssets,
  type RenderedMemberIdCardAssets,
} from '@/utils/idCardCanvas';
import {
  MemberIdCardView,
  formatAssignedSessionDisplay,
  formatCardDateLabel,
  resolveBrowserQrVerificationUrl,
  resolvePlanTitle,
} from '@/components/id-card/MemberIdCardView';
import { getTodayIstIso } from '@/utils/istDate';
import { ACTIVATED_PASS_STORAGE_KEY, isVerifiedGovtUser } from '@/utils/userAccess';
import '@/styles/membership.css';

function formatInrAmount(raw?: string | number | null): string {
  const num = Number(raw ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDaysLeftShort(daysRemaining?: number | null): string {
  const days =
    typeof daysRemaining === 'number' && Number.isFinite(daysRemaining) ? daysRemaining : 0;
  if (days <= 0) return 'Expires Today';
  if (days === 1) return '1 Day Left';
  return `${days} Days Left`;
}

function computePassTimelineMetrics(membership: ApiMembership) {
  const validFrom = membership.valid_from ?? membership.start_date ?? null;
  const validUntil = membership.valid_until ?? membership.end_date ?? null;
  const isExpired = membership.renewal_status === 'RENEWAL_NEEDED';

  let totalDays = Math.max(30, (membership.duration_months || 6) * 30);
  if (validFrom && validUntil) {
    const startMs = Date.parse(`${validFrom.slice(0, 10)}T00:00:00Z`);
    const endMs = Date.parse(`${validUntil.slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      totalDays = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
    }
  }

  let daysRemaining =
    typeof membership.days_remaining === 'number' && Number.isFinite(membership.days_remaining)
      ? Math.max(0, membership.days_remaining)
      : 0;

  if (membership.days_remaining == null && validUntil && !isExpired) {
    const todayIstStr = getTodayIstIso();
    const todayMs = Date.parse(`${todayIstStr}T00:00:00Z`);
    const endMs = Date.parse(`${validUntil.slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(endMs) && Number.isFinite(todayMs)) {
      daysRemaining = Math.max(0, Math.round((endMs - todayMs) / 86_400_000));
    }
  }

  let daysOverdue =
    typeof membership.days_overdue === 'number' && Number.isFinite(membership.days_overdue)
      ? Math.max(0, membership.days_overdue)
      : 0;

  if (isExpired && daysOverdue === 0 && validUntil) {
    const todayMs = Date.parse(`${getTodayIstIso()}T00:00:00Z`);
    const endMs = Date.parse(`${validUntil.slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(endMs) && Number.isFinite(todayMs)) {
      daysOverdue = Math.max(1, Math.round((todayMs - endMs) / 86_400_000));
    }
  }

  const percentRemaining = isExpired
    ? 0
    : Math.max(4, Math.min(100, Math.round((daysRemaining / totalDays) * 100)));

  return {
    validFrom,
    validUntil,
    totalDays,
    daysRemaining,
    daysOverdue,
    percentRemaining,
  };
}

function pickEligibleMemberships(list: ApiMembership[]): ApiMembership[] {
  return list.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRED');
}

function selectDefaultMembershipId(
  list: ApiMembership[],
  pendingId: string | null | undefined,
  currentId: string | null
): string | null {
  if (pendingId) {
    const pendingMatch = list.find((m) => m.id === pendingId);
    if (pendingMatch) return pendingMatch.id;
  }
  if (currentId && list.some((m) => m.id === currentId)) return currentId;
  const unsaved = list.find(
    (m) => (m.status === 'ACTIVE' || m.status === 'EXPIRED') && !m.id_card_saved_at
  );
  if (unsaved) return unsaved.id;
  const primary =
    list.find((m) => m.renewal_status === 'RENEWAL_NEEDED') ??
    list.find((m) => m.renewal_status === 'EXPIRING_SOON') ??
    list.find((m) => m.status === 'ACTIVE') ??
    list[0];
  return primary?.id ?? null;
}

/**
 * Tracks Tailwind's `lg` breakpoint (`min-width: 1024px`) so `<Lanyard />` adapts
 * cleanly between the full-bleed full-height desktop stage and the stacked mobile/tablet stage.
 */
function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

/**
 * Interactive 3D Full-Bleed Free-Hanging Lanyard Member ID Card page (`/id-card`).
 * - Desktop (`lg+`): Full-bleed edge-to-edge WebGL canvas (`lg:absolute lg:inset-0 lg:z-20`) so
 *   dragging or swinging the card wide left, wide right, or downward never hits a clipping boundary.
 *   Flanked by translucent read-only info panels (`lg:z-10`) and bottom action controls (`lg:z-30`).
 * - Mobile/Tablet (`< lg`): Edge-to-edge full-width lanyard stacked cleanly above controls and panels.
 * - Preserves mandatory Save ID Card gate, inline online renewal modal, live renewal sync,
 *   optional portrait photo upload/delete, and zero `admin_receipt_no` leakage.
 */
export default function IdCardPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const isDesktopLg = useIsDesktopLg();
  const navState = (location.state as {
    membership?: ApiMembership;
    confirmationMessage?: string;
    renewSuccessMessage?: string;
  } | null) ?? null;
  const {
    user,
    loading: authLoading,
    pendingIdCardSave,
    setPendingIdCardSaveState,
    updateProfile,
    refreshUser,
  } = useAuth();
  const { t } = useLanguage();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const downloadFeedbackTimerRef = useRef<number | null>(null);

  // Synchronously seed from SWR cache + navigation state on mount to eliminate spinner/loading flicker on revisit
  const stateMembership =
    navState?.membership &&
    (navState.membership.status === 'ACTIVE' || navState.membership.status === 'EXPIRED')
      ? navState.membership
      : null;

  const initialCachedList = useMemo(
    () => (user ? getCachedUserMemberships(user.id) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const initialEligible = useMemo(() => {
    const merged = [...(stateMembership ? [stateMembership] : []), ...(initialCachedList ?? [])];
    const deduped = merged.filter(
      (item, idx, arr) => arr.findIndex((other) => other.id === item.id) === idx
    );
    return pickEligibleMemberships(deduped);
  }, [initialCachedList, stateMembership]);

  const [memberships, setMemberships] = useState<ApiMembership[]>(initialEligible);
  const [selectedMembershipId, setSelectedMembershipId] = useState<string | null>(() =>
    selectDefaultMembershipId(
      initialEligible,
      stateMembership?.id ?? pendingIdCardSave?.membership_id,
      null
    )
  );
  const [loading, setLoading] = useState<boolean>(
    () => Boolean(user) && initialCachedList === null && !stateMembership
  );
  const [activationNotice, setActivationNotice] = useState<string | null>(
    () => navState?.renewSuccessMessage ?? navState?.confirmationMessage ?? null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [facilitiesByCode, setFacilitiesByCode] = useState<Record<string, ApiFacility>>({});

  const [renderedAssetsState, setRenderedAssetsState] = useState<{
    userId: string;
    key: string;
    assets: RenderedMemberIdCardAssets;
  } | null>(null);
  const [lanyardReady, setLanyardReady] = useState<boolean>(false);
  const [flipCount, setFlipCount] = useState<number>(0);
  const [isLanyardFallback, setIsLanyardFallback] = useState<boolean>(false);
  const [isCoarsePointer, setIsCoarsePointer] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(pointer: coarse)');
    const onChange = (event: MediaQueryListEvent) => setIsCoarsePointer(event.matches);
    setIsCoarsePointer(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const [savingIdCard, setSavingIdCard] = useState<boolean>(false);
  const [downloadedRecently, setDownloadedRecently] = useState<boolean>(false);
  const [justUnlockedGate, setJustUnlockedGate] = useState<boolean>(false);

  const [photoUploading, setPhotoUploading] = useState<boolean>(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  // Inline Online Renewal modal state
  const [renewModalOpen, setRenewModalOpen] = useState<boolean>(false);
  const [renewSubmitting, setRenewSubmitting] = useState<boolean>(false);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const [renewSuccess, setRenewSuccess] = useState<{
    passCode: string;
    receiptNo: string;
    newValidUntil: string;
    totalPaid: string;
  } | null>(null);

  useEffect(() => {
    const incomingNotice = navState?.renewSuccessMessage ?? navState?.confirmationMessage;
    if (incomingNotice) {
      setActivationNotice(incomingNotice);
    }
  }, [navState?.renewSuccessMessage, navState?.confirmationMessage]);

  useEffect(() => {
    return () => {
      if (downloadFeedbackTimerRef.current !== null) {
        window.clearTimeout(downloadFeedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setFacilitiesByCode({});
      return undefined;
    }
    let cancelled = false;
    facilitiesApi
      .list()
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, ApiFacility> = {};
        for (const fac of res.facilities) {
          map[fac.code] = fac;
        }
        setFacilitiesByCode(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id, renewModalOpen]);

  useEffect(() => {
    if (!renewModalOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !renewSubmitting && !verifyingPayment) {
        setRenewModalOpen(false);
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [renewModalOpen, renewSubmitting, verifyingPayment]);

  // SWR load & silent background revalidation whenever signed-in user changes
  useEffect(() => {
    if (!user) {
      setMemberships([]);
      setSelectedMembershipId(null);
      setRenderedAssetsState(null);
      setLanyardReady(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const cached = getCachedUserMemberships(user.id);
    if (cached) {
      const eligibleCached = pickEligibleMemberships(cached);
      setMemberships(eligibleCached);
      setSelectedMembershipId((prev) =>
        selectDefaultMembershipId(eligibleCached, pendingIdCardSave?.membership_id, prev)
      );
      setLoading(false);
    } else {
      setLoading(true);
    }
    setErrorMessage(null);

    fetchAndCacheUserMemberships(user.id, { force: true })
      .then((freshList) => {
        if (cancelled) return;
        const eligible = pickEligibleMemberships(freshList);
        setMemberships(eligible);
        setSelectedMembershipId((prev) =>
          selectDefaultMembershipId(eligible, pendingIdCardSave?.membership_id, prev)
        );
      })
      .catch((error) => {
        if (cancelled) return;
        if (!cached || cached.length === 0) {
          setErrorMessage(
            error instanceof ApiError
              ? error.message
              : 'Unable to load your Member ID Card right now.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id, pendingIdCardSave?.membership_id]);

  const activeMembership = useMemo(
    () => memberships.find((m) => m.id === selectedMembershipId) ?? memberships[0] ?? null,
    [memberships, selectedMembershipId]
  );

  // Prefer authoritative live `user.photo_data_url` (including explicit `null` after deletion)
  // so an in-flight `/api/memberships/my` snapshot can never restore a just-deleted photo.
  const resolvedPhotoDataUrl =
    user && user.photo_data_url !== undefined
      ? user.photo_data_url
      : (activeMembership?.photo_data_url ?? null);

  const isMandatoryGateActive = Boolean(
    pendingIdCardSave ||
    (activeMembership &&
      (activeMembership.status === 'ACTIVE' || activeMembership.status === 'EXPIRED') &&
      !activeMembership.id_card_saved_at)
  );

  const resolvedQrVerificationUrl = useMemo(() => {
    if (!activeMembership) return null;
    return resolveBrowserQrVerificationUrl(
      activeMembership.qr_token,
      activeMembership.qr_verification_url,
      activeMembership.pass_code
    );
  }, [
    activeMembership?.qr_token,
    activeMembership?.qr_verification_url,
    activeMembership?.pass_code,
  ]);

  const activeAssetCacheKey = useMemo(() => {
    if (!user || !activeMembership) return null;
    return buildMemberIdCardAssetCacheKey({
      userId: user.id,
      membershipId: activeMembership.id,
      fullName: activeMembership.full_name || user.full_name,
      passCode: activeMembership.pass_code,
      planName: resolvePlanTitle(activeMembership),
      durationMonths: activeMembership.duration_months,
      sessionSlot: activeMembership.session_slot || activeMembership.session_window,
      renewalStatus: activeMembership.renewal_status,
      daysRemaining: activeMembership.days_remaining,
      validUntil: activeMembership.valid_until ?? activeMembership.end_date,
      photoDataUrl: resolvedPhotoDataUrl,
      qrVerificationUrl: resolvedQrVerificationUrl,
    });
  }, [
    user?.id,
    user?.full_name,
    activeMembership?.id,
    activeMembership?.full_name,
    activeMembership?.pass_code,
    activeMembership?.plan_name,
    activeMembership?.duration_months,
    activeMembership?.facility?.code,
    activeMembership?.renewal_fee_preview?.plan_label,
    activeMembership?.session_slot,
    activeMembership?.session_window,
    activeMembership?.renewal_status,
    activeMembership?.days_remaining,
    activeMembership?.valid_until,
    activeMembership?.end_date,
    resolvedPhotoDataUrl,
    resolvedQrVerificationUrl,
  ]);

  const cachedAssetsForKey = activeAssetCacheKey
    ? getCachedMemberIdCardAssets(activeAssetCacheKey)
    : null;

  // Prefer synchronous cache hit for instant mount; keep last texture for same user while re-rendering
  const cardAssets: RenderedMemberIdCardAssets | null =
    cachedAssetsForKey ??
    (user && renderedAssetsState && renderedAssetsState.userId === user.id
      ? renderedAssetsState.assets
      : null);

  // Render & cache 1024×1440 crisp textures whenever live card key misses the cache
  useEffect(() => {
    if (!activeMembership || !user || !activeAssetCacheKey || !resolvedQrVerificationUrl) {
      return;
    }

    const existing = getCachedMemberIdCardAssets(activeAssetCacheKey);
    if (existing) {
      setRenderedAssetsState((prev) =>
        prev?.key === activeAssetCacheKey && prev.userId === user.id
          ? prev
          : { userId: user.id, key: activeAssetCacheKey, assets: existing }
      );
      return;
    }

    let cancelled = false;

    renderMemberIdCardAssets({
      fullName: activeMembership.full_name || user.full_name,
      passCode: activeMembership.pass_code,
      planName: resolvePlanTitle(activeMembership),
      durationMonths: activeMembership.duration_months,
      facilityName: activeMembership.facility_name || activeMembership.facility?.name,
      sessionWindow: activeMembership.session_window,
      sessionSlot: activeMembership.session_slot,
      validFrom: activeMembership.valid_from ?? activeMembership.start_date,
      validUntil: activeMembership.valid_until ?? activeMembership.end_date,
      renewalStatus: activeMembership.renewal_status,
      daysRemaining: activeMembership.days_remaining,
      daysOverdue: activeMembership.days_overdue,
      photoDataUrl: resolvedPhotoDataUrl,
      qrVerificationUrl: resolvedQrVerificationUrl,
    })
      .then((assets) => {
        setCachedMemberIdCardAssets(activeAssetCacheKey, assets);
        if (!cancelled) {
          setRenderedAssetsState({
            userId: user.id,
            key: activeAssetCacheKey,
            assets,
          });
        }
      })
      .catch(() => { });

    return () => {
      cancelled = true;
    };
  }, [activeMembership, activeAssetCacheKey, resolvedPhotoDataUrl, resolvedQrVerificationUrl, user]);

  const handleLanyardReady = useCallback(() => {
    setLanyardReady(true);
  }, []);

  const flashDownloadedFeedback = useCallback(() => {
    setDownloadedRecently(true);
    if (downloadFeedbackTimerRef.current !== null) {
      window.clearTimeout(downloadFeedbackTimerRef.current);
    }
    downloadFeedbackTimerRef.current = window.setTimeout(() => {
      setDownloadedRecently(false);
      downloadFeedbackTimerRef.current = null;
    }, 2600);
  }, []);

  const handleSaveAndDownloadIdCard = useCallback(async () => {
    if (
      !activeMembership ||
      !cardAssets?.frontDataUrl ||
      !cardAssets?.backDataUrl ||
      savingIdCard ||
      !user
    ) {
      return;
    }

    setSavingIdCard(true);
    setErrorMessage(null);

    try {
      const pdfFilename = buildAdminIdCardFilename(
        activeMembership.full_name || user.full_name,
        activeMembership.pass_code
      );
      await downloadMemberIdCardPdf(cardAssets, pdfFilename);
      flashDownloadedFeedback();

      const wasMandatoryGate = isMandatoryGateActive;
      if (!activeMembership.id_card_saved_at || pendingIdCardSave) {
        const savedRes = await membershipsApi.markIdCardSaved(activeMembership.id);
        setMemberships((prev) => {
          const updated = prev.map((m) =>
            m.id === activeMembership.id
              ? { ...m, id_card_saved_at: savedRes.id_card_saved_at }
              : m
          );
          setCachedUserMemberships(user.id, updated);
          return updated;
        });
        setPendingIdCardSaveState(savedRes.pending_id_card_save);
        await refreshUser().catch(() => null);
        if (wasMandatoryGate) {
          setJustUnlockedGate(true);
        }
      }
    } catch (error) {
      setErrorMessage(
        error instanceof ApiError
          ? error.message
          : 'Could not download or confirm ID card PDF. Please try again.'
      );
    } finally {
      setSavingIdCard(false);
    }
  }, [
    activeMembership,
    cardAssets,
    savingIdCard,
    user,
    flashDownloadedFeedback,
    isMandatoryGateActive,
    pendingIdCardSave,
    setPendingIdCardSaveState,
    refreshUser,
  ]);

  const handlePhotoSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || photoUploading || !user) return;

    setPhotoUploading(true);
    setPhotoError(null);

    try {
      const compressedDataUrl = await compressMemberPhotoFile(file);
      await updateProfile({ photo_data_url: compressedDataUrl });
      setMemberships((prev) => {
        const updated = prev.map((m) => ({
          ...m,
          photo_data_url: compressedDataUrl,
        }));
        setCachedUserMemberships(user.id, updated);
        return updated;
      });
    } catch (error) {
      setPhotoError(
        error instanceof Error
          ? error.message
          : 'Unable to upload member photo. Please choose a JPEG, PNG, or WebP image.'
      );
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleRemovePhoto = async () => {
    if (photoUploading || !user) return;
    setPhotoUploading(true);
    setPhotoError(null);
    try {
      await updateProfile({ photo_data_url: null });
      setMemberships((prev) => {
        const updated = prev.map((m) => ({
          ...m,
          photo_data_url: null,
        }));
        setCachedUserMemberships(user.id, updated);
        return updated;
      });
    } catch (error) {
      setPhotoError(
        error instanceof ApiError ? error.message : 'Unable to remove photo right now.'
      );
    } finally {
      setPhotoUploading(false);
    }
  };

  const activeFacilityCode =
    activeMembership?.renewal_fee_preview?.facility_code ??
    activeMembership?.facility_code ??
    activeMembership?.facility?.code ??
    'SYNTHETIC_TRACK';
  const activeFacilityOperationalStatus =
    facilitiesByCode[activeFacilityCode]?.operational_status ?? 'ACTIVE';
  const isActiveFacilityUnavailable =
    activeFacilityOperationalStatus === 'MAINTENANCE' ||
    activeFacilityOperationalStatus === 'CLOSED';

  const handleConfirmOnlineRenewal = async () => {
    if (!activeMembership?.id || renewSubmitting || !user || isActiveFacilityUnavailable) return;
    setRenewSubmitting(true);
    setRenewError(null);

    try {
      const rawRenewed = await membershipsApi.renewOnline(activeMembership.id);
      const renewed = await completeGatewayOrMockSettlement(rawRenewed, {
        description: `${activeMembership.facility?.name ?? 'Synthetic Track Pass'} — Online Renewal (${activeMembership.pass_code})`,
        onVerifyingChange: setVerifyingPayment,
        verifyPayment: paymentsApi.verifyRazorpay,
      });

      try {
        window.sessionStorage.setItem(
          ACTIVATED_PASS_STORAGE_KEY,
          JSON.stringify({
            ownerUserId: user.id,
            payment: renewed.payment,
            receipt: renewed.receipt,
            membership: renewed.membership,
          })
        );
      } catch {
        // Ignore sessionStorage error
      }

      if (renewed.membership) {
        const renewedMembership = renewed.membership;
        setMemberships((prev) => {
          const updated = prev.map((m) =>
            m.id === activeMembership.id ? { ...m, ...renewedMembership } : m
          );
          setCachedUserMemberships(user.id, updated);
          return updated;
        });
      }
      setRenewModalOpen(false);
      setRenewSuccess({
        passCode: renewed.renewal?.pass_code ?? activeMembership.pass_code,
        receiptNo: renewed.renewal?.payment_receipt_no ?? renewed.payment?.receipt_no ?? '',
        newValidUntil:
          renewed.renewal?.new_valid_until ??
          renewed.membership?.end_date_formatted ??
          renewed.membership?.valid_until ??
          '',
        totalPaid:
          renewed.renewal?.pricing_breakdown?.final_total_paid ??
          renewed.payment?.total_amount ??
          '0.00',
      });

      const [freshList] = await Promise.all([
        fetchAndCacheUserMemberships(user.id, { force: true }).catch(() => null),
        refreshUser().catch(() => null),
      ]);
      if (freshList) {
        setMemberships(pickEligibleMemberships(freshList));
      }
    } catch (error) {
      setRenewError(
        error instanceof ApiError
          ? error.message
          : error instanceof Error && error.message
            ? error.message
            : 'Unable to complete online renewal right now. Please try again.'
      );
    } finally {
      setRenewSubmitting(false);
    }
  };

  if (!authLoading && !user) {
    return (
      <div className="w-full max-w-[960px] mx-auto px-4 md:px-6 py-14 flex items-center justify-center bg-transparent">
        <div className="max-w-md w-full rounded-[28px] bg-white/85 backdrop-blur-2xl border border-slate-200/85 p-8 text-center shadow-[0_18px_44px_-18px_rgba(15,23,42,0.12)] flex flex-col items-center gap-4">
          <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <IdCard className="w-6 h-6" />
          </span>
          <div>
            <h1 className="font-display text-[22px] font-bold text-[#0F172A]">
              {t('Official 3D Member ID Card')}
            </h1>
            <p className="text-[13.5px] text-[#64748B] mt-1.5">
              {t('Sign in to your Kannur City Police Sports Portal account to view, customize, and download your official Member ID Card.')}
            </p>
          </div>
          <Link
            to="/login"
            state={{ from: '/id-card' }}
            className="btn-primary !h-11 px-6 text-[14px] inline-flex items-center gap-2"
          >
            <span>{t('Sign in to View ID Card')}</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    );
  }

  // Calm transparent centered loader during cold first fetch (SWR revisits render immediately)
  if ((loading || authLoading) && !activeMembership) {
    return (
      <PageLoader
        kind="think"
        className="min-h-[calc(100vh-4.5rem)] lg:min-h-[70vh] bg-transparent"
        caption={t('Loading your official Member ID Card...')}
      />
    );
  }

  if (!activeMembership) {
    return (
      <div className="w-full max-w-[960px] mx-auto px-4 md:px-6 py-14 flex items-center justify-center bg-transparent">
        <div className="max-w-lg w-full rounded-[28px] bg-white/85 backdrop-blur-2xl border border-slate-200/85 p-8 text-center shadow-[0_18px_44px_-18px_rgba(15,23,42,0.12)] flex flex-col items-center gap-4">
          <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <IdCard className="w-6 h-6" />
          </span>
          <div>
            <h1 className="font-display text-[22px] font-bold text-[#0F172A]">
              {t('No Active Membership Pass Yet')}
            </h1>
            <p className="text-[13.5px] text-[#64748B] mt-1.5 leading-relaxed">
              {t('Your official 3D Kannur City Police Sports Member ID Card with signed gate verification QR is issued immediately upon enrolling in a Synthetic Track or Indoor Badminton membership.')}
            </p>
          </div>
          <Link
            to="/membership"
            className="btn-primary !h-11 px-6 text-[14px] inline-flex items-center gap-2"
          >
            <CreditCard className="w-4 h-4" />
            <span>{t('Enroll in Track Membership')}</span>
          </Link>
        </div>
      </div>
    );
  }

  const renewalStatus = activeMembership.renewal_status;
  const isExpired = renewalStatus === 'RENEWAL_NEEDED';
  const isExpiringSoon = renewalStatus === 'EXPIRING_SOON';
  const planTitle = resolvePlanTitle(activeMembership);
  const timeline = computePassTimelineMetrics(activeMembership);
  const venueLabel =
    activeMembership.facility_name ||
    activeMembership.facility?.name ||
    (activeMembership.facility?.code === 'BADMINTON_COURT'
      ? 'Indoor Badminton Court'
      : 'Synthetic 400m Athletic Track');
  const assignedSessionLabel = formatAssignedSessionDisplay(activeMembership);
  const validUntilFormatted = formatCardDateLabel(timeline.validUntil);
  const validFromFormatted = timeline.validFrom ? formatCardDateLabel(timeline.validFrom) : null;

  const countdownHeadline = isExpired
    ? timeline.daysOverdue === 1
      ? t('Expired 1 Day Ago')
      : timeline.daysOverdue > 1
        ? t(`Expired ${timeline.daysOverdue} Days Ago`)
        : t('Subscription Expired')
    : !timeline.validUntil
      ? t('Active Pass')
      : timeline.daysRemaining <= 0
        ? t('Expires Today')
        : timeline.daysRemaining === 1
          ? t('1 Day Left')
          : t(`${timeline.daysRemaining} Days Left`);

  return (
    <div className="relative w-full min-h-[calc(100vh-4.5rem)] lg:min-h-[860px] md:-mt-3 overflow-x-clip bg-transparent text-[#0F172A] print:min-h-0 print:mt-0 print:overflow-visible print:bg-white">
      {/* FULL-BLEED EDGE-TO-EDGE 3D LANYARD STAGE
          - Desktop (lg+): absolute inset-0 z-20 across 100% of viewport width & page height (ZERO clipping)
          - Mobile/Tablet (< lg): full viewport width normal flow flush under navbar */}
      <section
        aria-label={t('Official 3D Member ID Card')}
        className="print:hidden relative w-full h-[min(430px,58dvh)] sm:h-[min(560px,74dvh)] lg:absolute lg:inset-0 lg:h-full lg:z-20 bg-transparent"
      >
        {cardAssets && (
          <Lanyard
            frontImage={cardAssets.frontDataUrl}
            backImage={cardAssets.backDataUrl}
            strapImage={cardAssets.strapDataUrl}
            orientation="portrait"
            finish="glossy"
            cornerRadius={0.3}
            size={isDesktopLg ? 0.61 : 0.63}
            anchor="center"
            strapLength={isDesktopLg ? 0.21 : 0.22}
            strapColor="#111111"
            strapWidth={0.65}
            metal="silver"
            gravity={1}
            damping={0.5}
            elasticity={0.5}
            breeze={isDesktopLg ? 0.5 : 0}
            interactive
            intro
            imageFit="cover"
            cardColor="#ffffff"
            flipTrigger={flipCount}
            onWebglFallbackChange={setIsLanyardFallback}
            onReady={handleLanyardReady}
          />
        )}
      </section>

      {/* BOTTOM ACTION BAR & CAPTION
          - Desktop (lg+): bottom-centered overlay at z-30 (pointer-events-none wrapper, pointer-events-auto on buttons)
          - Mobile/Tablet (< lg): stacked cleanly directly beneath the full-width lanyard */}
      <div
        className={`print:hidden relative z-30 w-full mt-3 lg:mt-0 lg:absolute lg:inset-x-0 lg:bottom-0 lg:pointer-events-none px-4 pb-6 lg:pb-10 flex flex-col items-center gap-3 transition-opacity duration-200 ${lanyardReady || cardAssets ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
      >
        {/* Multi-Pass Switcher (only shown if member holds > 1 pass) */}
        {memberships.length > 1 && (
          <div className="flex flex-wrap items-center justify-center gap-1.5 pointer-events-none">
            {memberships.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSelectedMembershipId(m.id)}
                className={`pointer-events-auto min-h-[36px] px-3 py-1 rounded-full text-[12px] font-semibold border transition ${m.id === activeMembership.id
                    ? 'bg-[#0F2557] text-white border-[#0F2557] shadow-sm'
                    : 'bg-white/75 text-[#334155] border-slate-200/90 hover:bg-white'
                  }`}
              >
                {m.pass_code}
              </button>
            ))}
          </div>
        )}

        {/* Mandatory Post-Membership "Save ID Card" Prompt (cleanly below card, never pushes strap) */}
        {isMandatoryGateActive && (
          <div
            role="region"
            aria-label="Mandatory Save Member ID Card Step"
            className="pointer-events-auto inline-flex items-center gap-2 px-4 py-2 rounded-2xl sm:rounded-full bg-blue-50/95 border border-blue-200/90 text-[#0F2557] text-[13px] font-semibold shadow-sm text-center"
          >
            <Sparkles className="w-4 h-4 text-[#165DF5] shrink-0" />
            <span>
              {t('Your Membership is Ready — Save Your Official ID Card to Continue')}
            </span>
          </div>
        )}

        {/* Hidden Photo File Picker */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handlePhotoSelect}
          className="hidden"
          aria-label="Upload member photo"
        />

        {/* Compact Control Bar (stacked ergonomic layout on mobile, single horizontal bar on sm+/desktop) */}
        <div
          className="w-full max-w-[420px] sm:max-w-none flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-center gap-2.5 lg:pointer-events-none"
          data-renewal-status={renewalStatus ?? activeMembership.status}
        >
          {/* Amber / Red DitherButton ONLY when EXPIRING_SOON or RENEWAL_NEEDED */}
          {(isExpired || isExpiringSoon) && (
            <DitherButton
              tone={isExpired ? 'danger' : 'warning'}
              size="sm"
              arrow={false}
              onClick={() => {
                setRenewError(null);
                setRenewModalOpen(true);
              }}
              className="pointer-events-auto w-full sm:w-auto justify-center text-[13px] whitespace-nowrap"
            >
              {isExpired
                ? t('Renew Membership Online')
                : t(`Renew Online · ${formatDaysLeftShort(activeMembership.days_remaining)}`)}
            </DitherButton>
          )}

          {/* Download 2-page PDF (Front & Back) — unlocks mandatory gate */}
          <button
            type="button"
            disabled={savingIdCard || !cardAssets?.frontDataUrl || !cardAssets?.backDataUrl}
            onClick={handleSaveAndDownloadIdCard}
            className="pointer-events-auto w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-5 rounded-full bg-[#0F2557] hover:bg-[#165DF5] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 text-center shadow-[0_8px_20px_-8px_rgba(15,37,87,0.45)] transition active:scale-[0.98] disabled:opacity-60"
          >
            {savingIdCard ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>{t('Generating PDF...')}</span>
              </>
            ) : downloadedRecently ? (
              <>
                <Check className="w-4 h-4 text-emerald-300 shrink-0" />
                <span>
                  {isMandatoryGateActive
                    ? t('ID Card Saved (PDF)')
                    : t('Downloaded PDF')}
                </span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 shrink-0" />
                <span>
                  {isMandatoryGateActive
                    ? t('Save ID Card (PDF) & Continue')
                    : t('Download ID Card (PDF — Front & Back)')}
                </span>
              </>
            )}
          </button>

          {/* Secondary Row on Mobile: Print ID Card + Flip Card */}
          <div className="grid grid-cols-2 sm:contents gap-2 lg:pointer-events-none">
            <button
              type="button"
              disabled={!cardAssets?.frontDataUrl || !cardAssets?.backDataUrl}
              onClick={() => window.print()}
              className="pointer-events-auto min-h-[44px] h-auto py-2 px-4 rounded-full bg-white/95 hover:bg-white border border-slate-200/90 text-[#1E293B] text-[13px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_-8px_rgba(15,23,42,0.16)] transition active:scale-[0.98] disabled:opacity-60"
            >
              <Printer className="w-4 h-4 text-[#165DF5] shrink-0" />
              <span>{t('Print ID Card')}</span>
            </button>

            <button
              type="button"
              disabled={!cardAssets?.frontDataUrl || !cardAssets?.backDataUrl}
              onClick={() => setFlipCount((prev) => prev + 1)}
              className="pointer-events-auto min-h-[44px] h-auto py-2 px-4 rounded-full bg-white/95 hover:bg-white border border-slate-200/90 text-[#1E293B] text-[13px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_-8px_rgba(15,23,42,0.16)] transition active:scale-[0.98] disabled:opacity-60"
            >
              <RotateCw className="w-4 h-4 text-[#165DF5] shrink-0" />
              <span>{t('Flip Card')}</span>
            </button>
          </div>

          {/* Upload / Update Photo (+ remove icon when photo exists) */}
          <div className="inline-flex items-center gap-2 sm:gap-1.5 lg:pointer-events-none">
            <button
              type="button"
              disabled={photoUploading}
              onClick={() => fileInputRef.current?.click()}
              className="pointer-events-auto flex-1 sm:flex-none min-h-[44px] h-auto py-2 px-4 rounded-full bg-white/95 hover:bg-white border border-slate-200/90 text-[#1E293B] text-[13px] font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_-8px_rgba(15,23,42,0.16)] transition active:scale-[0.98] disabled:opacity-60"
            >
              {photoUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#165DF5] shrink-0" />
                  <span>{t('Updating...')}</span>
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4 text-[#165DF5] shrink-0" />
                  <span>
                    {resolvedPhotoDataUrl
                      ? t('Update Photo')
                      : t('Upload Photo')}
                  </span>
                </>
              )}
            </button>

            {resolvedPhotoDataUrl && (
              <button
                type="button"
                disabled={photoUploading}
                onClick={handleRemovePhoto}
                aria-label={t('Remove member photo')}
                title={t('Remove photo')}
                className="pointer-events-auto h-11 w-11 sm:h-10 sm:w-10 rounded-full bg-white/95 hover:bg-rose-50 border border-slate-200/90 hover:border-rose-200 text-slate-500 hover:text-rose-600 inline-flex items-center justify-center shrink-0 shadow-[0_6px_18px_-8px_rgba(15,23,42,0.14)] transition active:scale-[0.96] disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Post-Payment / Activation Confirmation Banner */}
        {activationNotice && (
          <div
            role="status"
            className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-2 px-4 py-2 rounded-2xl sm:rounded-full bg-emerald-50/95 border border-emerald-200 text-emerald-950 text-[12.5px] font-semibold shadow-sm text-center"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{activationNotice}</span>
            <button
              type="button"
              onClick={() => setActivationNotice(null)}
              aria-label="Dismiss activation confirmation"
              className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-full text-emerald-700 hover:bg-emerald-100 inline-flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Post-Gate Unlock Shortcut */}
        {justUnlockedGate && !isMandatoryGateActive && (
          <div
            role="status"
            className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-2.5 px-4 py-2 rounded-2xl sm:rounded-full bg-emerald-50/95 border border-emerald-200 text-emerald-900 text-[12.5px] font-semibold shadow-sm text-center"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{t('ID Card saved — portal unlocked.')}</span>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="min-h-[36px] px-3.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold inline-flex items-center gap-1 transition"
            >
              <span>{t('Continue')}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Inline Online Renewal Success Confirmation */}
        {renewSuccess && (
          <div
            role="status"
            className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-2 px-4 py-2 rounded-2xl sm:rounded-full bg-emerald-50/95 border border-emerald-200 text-emerald-950 text-[12.5px] font-semibold shadow-sm text-center"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              {t('Renewed! Valid until')}{' '}
              <strong>{formatCardDateLabel(renewSuccess.newValidUntil)}</strong> ·{' '}
              <span className="font-mono break-all">{renewSuccess.receiptNo}</span>
            </span>
            <button
              type="button"
              onClick={() => setRenewSuccess(null)}
              aria-label="Dismiss renewal confirmation"
              className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-full text-emerald-700 hover:bg-emerald-100 inline-flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Compact Inline Error Notice */}
        {(errorMessage || photoError) && (
          <p
            role="alert"
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl sm:rounded-full bg-rose-50/95 border border-rose-200 text-rose-700 text-[12.5px] font-medium text-center"
          >
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span>{errorMessage || photoError}</span>
          </p>
        )}

        {/* Subtle Muted Caption (non-blocking so dragging nearby reaches canvas) */}
        <p className="pointer-events-none text-[12.5px] font-medium text-slate-500/90 tracking-[0.01em] text-center select-none">
          {isLanyardFallback
            ? t('Tap card or Flip Card button to view reverse side')
            : isCoarsePointer
              ? t('Drag sideways to tilt · Tap card or Flip Card to view reverse')
              : t('Drag to tilt · Click card to flip')}
        </p>
      </div>

      {/* LEFT & RIGHT TRANSLUCENT INFO PANELS
          - Desktop (lg+): z-10 overlay on far left and far right of max-w-7xl; lanyard at z-20 swings smoothly over them
          - Mobile/Tablet (< lg): stacked cleanly below the action bar */}
      <div className="print:hidden relative z-10 w-full max-w-7xl mx-auto px-4 sm:px-6 pt-2 pb-12 sm:pb-14 lg:pt-28 lg:pb-44 lg:pointer-events-none flex flex-col md:grid md:grid-cols-2 lg:flex lg:flex-row lg:items-start lg:justify-between gap-4 lg:gap-6">
        {/* LEFT PANEL — Live Status & Renewal Countdown (airy, read-only) */}
        <aside
          aria-label={t('Live Membership Status & Renewal Countdown')}
          className="w-full lg:w-[260px] xl:w-[300px] lg:pointer-events-auto"
        >
          <div className="rounded-2xl bg-white/85 border border-slate-200/80 shadow-sm p-5 flex flex-col gap-4">
            {/* Status Pill + Pass Code + Plan Name */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-[0.05em] border ${isExpired
                      ? 'bg-red-50/90 text-[#b91c1c] border-red-200/90'
                      : isExpiringSoon
                        ? 'bg-amber-50/90 text-[#b45309] border-amber-200/90'
                        : 'bg-emerald-50/90 text-[#047857] border-emerald-200/90'
                    }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${isExpired ? 'bg-[#b91c1c]' : isExpiringSoon ? 'bg-[#b45309]' : 'bg-[#047857]'
                      }`}
                  />
                  {isExpired
                    ? t('Renewal Needed')
                    : isExpiringSoon
                      ? t('Expiring Soon')
                      : t('Active')}
                </span>
                <span className="font-mono text-[11.5px] font-bold text-[#1d4ed8]">
                  {activeMembership.pass_code}
                </span>
              </div>

              <h2 className="font-display text-[15.5px] font-bold text-[#0F172A] leading-snug">
                {planTitle}
              </h2>
            </div>

            {/* Big Days Remaining Readout + Subtle Validity Progress Bar */}
            <div className="pt-3 border-t border-slate-200/65 flex flex-col gap-2.5">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {isExpired
                    ? t('Pass Status')
                    : t('Remaining Validity')}
                </span>
                <p
                  className={`font-display text-[26px] font-extrabold tracking-[-0.02em] leading-tight mt-0.5 tabular-nums ${isExpired
                      ? 'text-[#b91c1c]'
                      : isExpiringSoon
                        ? 'text-[#b45309]'
                        : 'text-[#0F172A]'
                    }`}
                >
                  {countdownHeadline}
                </p>
              </div>

              {/* Subtle Validity Progress Track */}
              <div
                role="progressbar"
                aria-valuenow={timeline.percentRemaining}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t('Membership validity remaining')}
                className={`w-full h-2 rounded-full overflow-hidden ${isExpired ? 'bg-red-100/90' : 'bg-slate-200/75'
                  }`}
              >
                <div
                  className={`h-full rounded-full transition-all duration-500 ${isExpired
                      ? 'bg-[#b91c1c]'
                      : isExpiringSoon
                        ? 'bg-[#d97706]'
                        : 'bg-[#059669]'
                    }`}
                  style={{ width: `${timeline.percentRemaining}%` }}
                />
              </div>

              {/* Valid From -> Valid Until Dates */}
              <div className="flex items-center justify-between gap-2 text-[12px] text-[#475569] tabular-nums pt-0.5">
                <div className="flex flex-col">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#64748B]">
                    {t('Valid From')}
                  </span>
                  <span className="font-semibold text-[#0F172A]">
                    {validFromFormatted ?? '—'}
                  </span>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <div className="flex flex-col text-right">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#64748B]">
                    {isExpired ? t('Expired On') : t('Valid Until')}
                  </span>
                  <span
                    className={`font-semibold ${isExpired
                        ? 'text-[#b91c1c]'
                        : isExpiringSoon
                          ? 'text-[#b45309]'
                          : 'text-[#0F172A]'
                      }`}
                  >
                    {validUntilFormatted}
                  </span>
                </div>
              </div>
            </div>

            {/* Concise Read-Only Renewal Timeline Note */}
            <div className="pt-3 border-t border-slate-200/65 flex items-start gap-2.5 text-[12.5px] leading-relaxed text-[#475569]">
              <CalendarDays className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
              <p>
                {isExpired
                  ? t(`Pass expired on ${validUntilFormatted}. Renew online below or at the Sports Complex Desk to restore gate access immediately.`)
                  : t(`Next renewal due by ${validUntilFormatted}. Renewing early extends seamlessly without losing remaining days.`)}
              </p>
            </div>
          </div>
        </aside>

        {/* RIGHT PANEL — Session & Gate Entry Guide (matching translucent surface) */}
        <aside
          aria-label={t('Assigned Session & Gate Verification Guide')}
          className="w-full lg:w-[260px] xl:w-[300px] lg:pointer-events-auto"
        >
          <div className="rounded-2xl bg-white/85 border border-slate-200/80 shadow-sm p-5 flex flex-col gap-4">
            {/* Assigned Session & Venue */}
            <div className="flex flex-col gap-2.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                {t('Assigned Session & Venue')}
              </span>

              <div className="flex items-start gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0 mt-0.5">
                  <MapPin className="w-4 h-4" />
                </span>
                <div>
                  <p className="font-display text-[14.5px] font-bold text-[#0F172A] leading-snug">
                    {venueLabel}
                  </p>
                  <p className="text-[12.5px] font-medium text-[#475569] mt-0.5 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                    <span>{assignedSessionLabel}</span>
                  </p>
                </div>
              </div>
            </div>

            {/* Gate Verification Info List (3 concise points) */}
            <div className="pt-3.5 border-t border-slate-200/65 flex flex-col gap-3">
              <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                {t('Gate Verification')}
              </span>

              <ul className="flex flex-col gap-3 text-[12.5px] leading-relaxed text-[#334155]">
                <li className="flex items-start gap-2.5">
                  <QrCode className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
                  <span>
                    {t('Present your saved PDF pass or live ID card screen at the Sports Complex Gate.')}
                  </span>
                </li>

                <li className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                  <span>
                    {t('Signed QR live-syncs automatically after online or counter UPI / Cash renewal.')}
                  </span>
                </li>

                <li className="flex items-start gap-2.5">
                  <Phone className="w-4 h-4 text-[#0F2557] shrink-0 mt-0.5" />
                  <span>
                    {t('Sports Complex Desk:')}{' '}
                    <a
                      href="tel:04972763333"
                      className="font-semibold text-[#0F172A] hover:text-[#165DF5] underline tabular-nums"
                    >
                      0497-2763333
                    </a>
                    <span className="block text-[11.5px] text-[#64748B] mt-0.5">
                      {t('Mon – Sat · 09:30 AM – 05:00 PM IST')}
                    </span>
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </aside>
      </div>

      {/* Screen-hidden, Print-only Dual-Face Official ID Card Sheet (Page 1 isolation) */}
      {cardAssets && (
        <div className="hidden print:block kcp-id-card-print-only w-full">
          <MemberIdCardView
            card={activeMembership}
            fallbackFullName={user?.full_name}
            fallbackPhotoUrl={resolvedPhotoDataUrl}
            isGovtVerified={isVerifiedGovtUser(user)}
            penNumber={user?.penNumber}
            showBackFace
            showDownloadButton={false}
            preRenderedAssets={cardAssets}
          />
        </div>
      )}

      {/* Portaled Inline "Renew Membership Online" Modal */}
      {renewModalOpen &&
        typeof document !== 'undefined' &&
        (() => {
          const preview = activeMembership.renewal_fee_preview;
          const isPoliceWaiver = Boolean(
            preview?.is_police_waiver ?? activeMembership.is_police_waiver
          );
          const modalPlanLabel = preview?.plan_label ?? planTitle;
          const currentValidUntil =
            preview?.current_valid_until ??
            activeMembership.valid_until ??
            activeMembership.end_date;
          const projectedValidUntil = preview?.projected_valid_until ?? null;
          const durationMonths =
            preview?.duration_months ??
            (activeMembership.facility?.code === 'BADMINTON_COURT' ? 1 : 6);
          const breakdown = preview?.pricing_breakdown ?? activeMembership.pricing_breakdown;
          const totalPayable = Number(breakdown?.final_total_paid ?? 0);
          const isFreeWaiver = isPoliceWaiver || totalPayable <= 0;
          const isBadminton =
            (preview?.facility_code ?? activeMembership.facility?.code) === 'BADMINTON_COURT';
          const isInclusiveGst =
            (preview?.gst_mode ?? activeMembership.gst_mode) === 'INCLUSIVE';

          return createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="id-card-renewal-title"
              className="print:hidden fixed inset-0 z-[100] flex items-center justify-center p-4"
            >
              <div
                className="absolute inset-0 bg-slate-900/50 backdrop-blur-[5px]"
                onClick={() => !renewSubmitting && !verifyingPayment && setRenewModalOpen(false)}
              />
              <div className="relative z-10 w-full max-w-[500px] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-[28px] bg-white border border-slate-200/90 p-4 sm:p-7 shadow-[0_24px_60px_-14px_rgba(15,23,42,0.32)] flex flex-col gap-5 text-[#0F172A]">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${isExpired
                          ? 'bg-red-50 border-red-200 text-[#dc2626]'
                          : 'bg-amber-50 border-amber-200 text-[#d97706]'
                        }`}
                    >
                      <RefreshCw className="w-5 h-5" />
                    </span>
                    <div className="min-w-0">
                      <h2
                        id="id-card-renewal-title"
                        className="font-display text-[19px] sm:text-[20px] font-extrabold text-[#0F172A] leading-tight"
                      >
                        {t('Renew Membership Online')}
                      </h2>
                      <p className="text-[12.5px] text-[#64748B] mt-0.5 break-words">
                        {modalPlanLabel} ·{' '}
                        <span className="font-mono font-semibold text-[#334155] break-all">
                          {activeMembership.pass_code}
                        </span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment}
                    onClick={() => setRenewModalOpen(false)}
                    aria-label="Close renewal modal"
                    className="w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full bg-slate-100 hover:bg-slate-200/80 text-slate-600 flex items-center justify-center transition shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {isActiveFacilityUnavailable && (
                  <div
                    role="status"
                    className={`rounded-xl px-4 py-3 border flex items-start gap-2.5 text-[12.5px] font-medium ${
                      activeFacilityOperationalStatus === 'MAINTENANCE'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-rose-50 border-rose-200 text-rose-900'
                    }`}
                  >
                    {activeFacilityOperationalStatus === 'MAINTENANCE' ? (
                      <Wrench className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <span>
                      {activeFacilityOperationalStatus === 'MAINTENANCE'
                        ? t('This facility is currently under maintenance. Online membership renewals are temporarily paused by Sports Complex Administration.')
                        : t('This facility is currently closed. Online membership renewals are temporarily paused by Sports Complex Administration.')}
                    </span>
                  </div>
                )}

                <div className="rounded-[20px] bg-slate-50/90 border border-slate-200/85 p-4 flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2">
                    <div className="rounded-xl bg-white border border-slate-200/80 px-3 py-2.5">
                      <span className="block text-[11px] font-semibold text-[#64748B]">
                        {isExpired
                          ? t('Expired On')
                          : t('Current Valid Until')}
                      </span>
                      <span
                        className={`font-display text-[14.5px] font-bold mt-0.5 block ${isExpired ? 'text-[#dc2626]' : 'text-[#0F172A]'
                          }`}
                      >
                        {formatCardDateLabel(currentValidUntil)}
                      </span>
                    </div>

                    <ArrowRight className="w-4 h-4 text-[#165DF5] shrink-0 mx-auto rotate-90 sm:rotate-0" />

                    <div className="rounded-xl bg-emerald-50/85 border border-emerald-200 px-3 py-2.5">
                      <span className="block text-[11px] font-semibold text-emerald-800">
                        {t(`New Valid Until (+${durationMonths} ${durationMonths === 1 ? 'mo' : 'mos'})`)}
                      </span>
                      <span className="font-display text-[14.5px] font-extrabold text-emerald-900 mt-0.5 block">
                        {projectedValidUntil
                          ? formatCardDateLabel(projectedValidUntil)
                          : 'Extended immediately'}
                      </span>
                    </div>
                  </div>

                  {!isExpired && (
                    <p className="text-[12px] text-emerald-800 bg-emerald-50/75 border border-emerald-200/80 rounded-xl px-3 py-2 flex items-center gap-2 font-medium">
                      <CalendarDays className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>
                        {t('Early renewal extends from your current expiry date and flips your 3D ID Card back to ACTIVE immediately.')}
                      </span>
                    </p>
                  )}
                </div>

                {breakdown && (
                  <div className="rounded-[20px] bg-white border border-slate-200/90 p-4 flex flex-col gap-2 text-[13px] tabular-nums">
                    <div className="flex items-center justify-between gap-3 text-[#475569]">
                      <span>{t('Standard Plan Fee')}</span>
                      <span className="font-semibold text-[#0F172A] shrink-0 whitespace-nowrap">
                        {formatInrAmount(breakdown.base_fee)}
                      </span>
                    </div>
                    {Number(breakdown.concession_discount) > 0 && (
                      <div className="flex items-center justify-between gap-3 text-emerald-700">
                        <span>
                          {isPoliceWaiver
                            ? t('Police Fee Waiver')
                            : t(`Govt Concession (${breakdown.concession_percent}%)`)}
                        </span>
                        <span className="font-semibold shrink-0 whitespace-nowrap">
                          −{formatInrAmount(breakdown.concession_discount)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3 text-[#475569]">
                      <span>{t('Taxable Subtotal')}</span>
                      <span className="font-semibold text-[#0F172A] shrink-0 whitespace-nowrap">
                        {formatInrAmount(breakdown.taxable_subtotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-[#475569]">
                      <span>
                        {isInclusiveGst
                          ? `Includes ${breakdown.gst_rate}% GST (${formatInrAmount(breakdown.gst_amount)})`
                          : `GST (${breakdown.gst_rate}% Exclusive)`}
                      </span>
                      <span className="font-semibold text-[#0F172A] shrink-0 whitespace-nowrap">
                        {isInclusiveGst ? t('Included') : `+${formatInrAmount(breakdown.gst_amount)}`}
                      </span>
                    </div>
                    {isBadminton && (
                      <div className="flex items-center justify-between gap-3 text-emerald-700">
                        <span>{t('Admission Fee (Waived)')}</span>
                        <span className="font-semibold shrink-0 whitespace-nowrap">₹0.00</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3 pt-2.5 mt-1 border-t border-slate-200/90 text-[15px] font-extrabold text-[#0F172A]">
                      <span>{t('Total Payable')}</span>
                      <span className="text-[#165DF5] shrink-0 whitespace-nowrap text-right">
                        {isFreeWaiver
                          ? t('₹0.00 (Police Waiver)')
                          : formatInrAmount(breakdown.final_total_paid)}
                      </span>
                    </div>
                  </div>
                )}

                {renewError && (
                  <div
                    role="alert"
                    className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[12.5px] font-medium text-rose-800 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{renewError}</span>
                  </div>
                )}

                <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment}
                    onClick={() => setRenewModalOpen(false)}
                    className="btn-glass min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold"
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment || isActiveFacilityUnavailable}
                    onClick={handleConfirmOnlineRenewal}
                    className="btn-primary min-h-[48px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 text-center disabled:opacity-60"
                  >
                    {renewSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{t('Renewing...')}</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4" />
                        <span>
                          {isFreeWaiver
                            ? t('Confirm Free Renewal')
                            : t(`Confirm & Pay Online (${formatInrAmount(totalPayable)})`)}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>,
            document.body
          );
        })()}
      <RazorpayVerifyingOverlay open={verifyingPayment} />
    </div>
  );
}
