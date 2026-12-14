import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Clock,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldCheck,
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
  type ApiPaymentRecord,
  type BackendGender,
  type BackendSessionWindow,
} from '@/api/client';
import { completeGatewayOrMockSettlement } from '@/lib/razorpay';
import { RazorpayVerifyingOverlay } from '@/components/payments/RefundStatusBadge';
import { ActiveMemberHub } from '@/components/membership/ActiveMemberHub';
import { MembershipDetailsStep } from '@/components/membership/MembershipDetailsStep';
import { MembershipPlanStep } from '@/components/membership/MembershipPlanStep';
import { MembershipRenewalAlertBanner } from '@/components/membership/MembershipRenewalAlertBanner';
import { MembershipReviewStep } from '@/components/membership/MembershipReviewStep';
import { MembershipStepperSidebar } from '@/components/membership/MembershipStepperSidebar';
import { PageLoader } from '@/components/ui/PageLoader';
import { PortalErrorState } from '@/components/ui/PortalErrorState';
import {
  fetchAndCacheUserMemberships,
  getCachedUserMemberships,
  setCachedUserMemberships,
} from '@/utils/idCardCache';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import type {
  MembershipDurationMonths,
  MembershipOnboardingErrors,
  MembershipOnboardingFormData,
  MembershipOnboardingStep,
  MembershipPricingSummary,
} from '@/types/membership';
import { computeClientGst, round2 } from '@/utils/gstCalc';
import { formatIstDate } from '@/utils/istDate';
import {
  ACTIVATED_PASS_STORAGE_KEY,
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '@/utils/userAccess';
import '@/styles/membership.css';

export { ACTIVATED_PASS_STORAGE_KEY };

function formatDateLabel(dateStr?: string | null): string {
  return formatIstDate(
    dateStr,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    'Active',
  );
}

function formatInrAmount(raw?: string | number | null): string {
  const num = Number(raw ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function composeFullPresentAddress(
  presentAddress: string,
  cityLocality: string,
  pinCode: string,
): string {
  return [presentAddress.trim(), cityLocality.trim(), pinCode.trim()]
    .filter(Boolean)
    .join(', ');
}

function formatPendingSessionDisplay(
  membership: Pick<ApiMembership, 'session_slot' | 'session_window' | 'facility_code'> & {
    facility?: { code?: string | null } | null;
  },
): string {
  if (membership.session_slot?.trim()) {
    return membership.session_slot.trim();
  }
  const facilityCode = membership.facility_code ?? membership.facility?.code;
  if (facilityCode === 'BADMINTON_COURT') {
    if (membership.session_window === 'MORNING') return 'Morning (05:00 AM – 11:00 AM)';
    if (membership.session_window === 'EVENING') return 'Evening (05:30 PM – 10:00 PM)';
    return 'Allotted Indoor Batch';
  }
  if (membership.session_window === 'MORNING') return 'Morning (05:30 AM – 09:00 AM)';
  if (membership.session_window === 'EVENING') return 'Evening (06:00 PM – 09:00 PM)';
  return 'Morning & Evening (05:30 AM – 09:00 AM & 06:00 PM – 09:00 PM)';
}

const INITIAL_FORM_DATA: MembershipOnboardingFormData = {
  gender: '',
  dateOfBirth: '',
  parentName: '',
  presentAddress: '',
  cityLocality: '',
  pinCode: '',
  sameAsPresent: true,
  permanentAddress: '',
  designation: '',
  officeAddress: '',
  trackPurpose: '',
  isRegisteredSportsperson: false,
  sportDiscipline: '',
  associationDetails: '',
  selectedMonths: 6,
  sessionWindow: 'MORNING',
  isPoliceWaiver: false,
  declarationAccepted: false,
};

/**
 * Multi-step Synthetic Track Membership Onboarding & Instant Activation page (`/membership`).
 * Step 1: Member Onboarding Details (Gender, DOB, Residential Address, Track Use)
 * Step 2: Plan Duration & Daily Track Session + Live GST Fee Summary
 * Step 3: Review & Instant Activation -> ACTIVE pass + printable GST receipt
 */
export default function MembershipPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading, updateProfile, refreshUser } = useAuth();
  const { t } = useLanguage();

  const [currentStep, setCurrentStep] = useState<MembershipOnboardingStep>(1);
  const [maxReachedStep, setMaxReachedStep] = useState<MembershipOnboardingStep>(1);
  const [formData, setFormData] = useState<MembershipOnboardingFormData>(INITIAL_FORM_DATA);
  const [errors, setErrors] = useState<MembershipOnboardingErrors>({});
  const [trackFacility, setTrackFacility] = useState<ApiFacility | null>(null);
  const [tariffLoading, setTariffLoading] = useState<boolean>(true);
  const [facilitiesError, setFacilitiesError] = useState<string | null>(null);
  const [liveMembership, setLiveMembership] = useState<ApiMembership | null>(null);
  const [membershipLoading, setMembershipLoading] = useState<boolean>(() => Boolean(user));
  const [membershipError, setMembershipError] = useState<string | null>(null);
  const [membershipPayments, setMembershipPayments] = useState<ApiPaymentRecord[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState<boolean>(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const pendingActivatedMembershipIdRef = useRef<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [waiverPendingMessage, setWaiverPendingMessage] = useState<string | null>(null);
  const [renewModalOpen, setRenewModalOpen] = useState<boolean>(false);
  const [renewSubmitting, setRenewSubmitting] = useState<boolean>(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const [checkingPendingStatus, setCheckingPendingStatus] = useState<boolean>(false);
  const prefilledUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    pendingActivatedMembershipIdRef.current = null;
  }, [user?.id]);

  const loadTrackFacility = useCallback(async () => {
    setTariffLoading(true);
    try {
      const res = await facilitiesApi.list();
      const synthetic = res.facilities.find((f) => f.code === 'SYNTHETIC_TRACK') ?? null;
      setTrackFacility(synthetic);
      setFacilitiesError(null);
    } catch (error) {
      setFacilitiesError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load Synthetic Track tariff details right now.',
      );
    } finally {
      setTariffLoading(false);
    }
  }, []);

  // Load Synthetic Track facility & live tariff metadata
  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;
    setTariffLoading(true);
    facilitiesApi
      .list()
      .then((res) => {
        if (!active) return;
        const synthetic = res.facilities.find((f) => f.code === 'SYNTHETIC_TRACK') ?? null;
        setTrackFacility(synthetic);
        setFacilitiesError(null);
      })
      .catch((error) => {
        if (!active) return;
        setFacilitiesError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load Synthetic Track tariff details right now.',
        );
      })
      .finally(() => {
        if (active) setTariffLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user?.id, user?.role]);

  const loadMyLiveMembership = useCallback(async (): Promise<ApiMembership | null> => {
    const res = await membershipsApi.getMy();
    const current =
      res.memberships.find((m) => isTrackPassEffectivelyActive(m)) ??
      res.memberships.find((m) => m.status === 'PENDING_APPROVAL') ??
      res.memberships.find(
        (m) => m.renewal_status === 'RENEWAL_NEEDED' || m.status === 'EXPIRED',
      ) ??
      res.memberships.find((m) => m.status === 'APPROVED_UNPAID') ??
      null;
    setLiveMembership(current);
    setMembershipError(null);
    return current;
  }, []);

  const loadMyMembershipPayments = useCallback(async (): Promise<ApiPaymentRecord[]> => {
    setPaymentsLoading(true);
    setPaymentsError(null);
    try {
      const res = await paymentsApi.getMy();
      const settledMembershipPayments = res.payments.filter(
        (p) => p.reference_type === 'MEMBERSHIP' && p.status === 'SETTLED',
      );
      setMembershipPayments(settledMembershipPayments);
      return settledMembershipPayments;
    } catch (error) {
      setPaymentsError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load your membership receipt history right now.',
      );
      return [];
    } finally {
      setPaymentsLoading(false);
    }
  }, []);

  const retryMembershipPageLoad = useCallback(() => {
    void loadTrackFacility();
    if (user) {
      setMembershipLoading(true);
      loadMyLiveMembership()
        .catch((error) => {
          setMembershipError(
            error instanceof ApiError
              ? error.message
              : 'Unable to load your track membership status right now.',
          );
        })
        .finally(() => setMembershipLoading(false));
      void loadMyMembershipPayments();
    }
  }, [loadTrackFacility, user, loadMyLiveMembership, loadMyMembershipPayments]);

  // Pre-fill saved onboarding profile details whenever authenticated user profile changes
  useEffect(() => {
    if (!user) {
      prefilledUserIdRef.current = null;
      return;
    }

    if (prefilledUserIdRef.current !== user.id) {
      prefilledUserIdRef.current = user.id;
      setWaiverPendingMessage(null);
      const present = user.present_address ?? '';
      const locality = user.city_locality ?? '';
      const pin = user.pin_code ?? '';
      const permanent = user.permanent_address ?? '';
      const combinedPresent = composeFullPresentAddress(present, locality, pin);
      const isSame =
        !permanent ||
        permanent.trim() === present.trim() ||
        permanent.trim() === combinedPresent.trim();

      setFormData((prev) => ({
        ...prev,
        gender: (user.gender as BackendGender | null) ?? prev.gender,
        dateOfBirth: user.date_of_birth ?? prev.dateOfBirth,
        parentName: user.parent_name ?? prev.parentName,
        presentAddress: present || prev.presentAddress,
        cityLocality: locality || prev.cityLocality,
        pinCode: pin || prev.pinCode,
        sameAsPresent: isSame,
        permanentAddress: isSame ? '' : permanent,
        designation: user.designation ?? prev.designation,
        officeAddress: user.office_address ?? prev.officeAddress,
        trackPurpose: user.track_purpose ?? prev.trackPurpose,
        isRegisteredSportsperson: Boolean(user.is_registered_sportsperson),
        sportDiscipline: user.sport_discipline ?? prev.sportDiscipline,
        associationDetails: user.association_details ?? prev.associationDetails,
      }));
    }
  }, [user]);

  const userId = user?.id ?? null;

  // Load membership status and receipts strictly once per signed-in user session
  useEffect(() => {
    if (authLoading) return undefined;
    if (!userId) {
      pendingActivatedMembershipIdRef.current = null;
      setLiveMembership(null);
      setMembershipLoading(false);
      setMembershipError(null);
      setMembershipPayments([]);
      setPaymentsError(null);
      setWaiverPendingMessage(null);
      return undefined;
    }

    let active = true;
    setMembershipLoading(true);
    loadMyLiveMembership()
      .then((current) => {
        if (!active || !current) return;
        setFormData((prev) => ({
          ...prev,
          sessionWindow: current.session_window,
          selectedMonths:
            current.duration_months === 1 ||
              current.duration_months === 2 ||
              current.duration_months === 3 ||
              current.duration_months === 6
              ? (current.duration_months as MembershipDurationMonths)
              : prev.selectedMonths,
          trackPurpose: prev.trackPurpose || current.track_purpose || '',
          isRegisteredSportsperson:
            prev.isRegisteredSportsperson || Boolean(current.is_registered_sportsperson),
          sportDiscipline: prev.sportDiscipline || current.sport_discipline || '',
          associationDetails: prev.associationDetails || current.association_details || '',
        }));
      })
      .catch((error) => {
        if (!active) return;
        setMembershipError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load your track membership status right now.',
        );
      })
      .finally(() => {
        if (active) setMembershipLoading(false);
      });

    void loadMyMembershipPayments();

    return () => {
      active = false;
    };
  }, [authLoading, userId, loadMyLiveMembership, loadMyMembershipPayments]);

  const operationalStatus = trackFacility?.operational_status ?? 'ACTIVE';
  const isTrackUnavailable = operationalStatus !== 'ACTIVE';
  const monthlyCap = trackFacility?.monthly_member_cap ?? 300;
  const isStaffAdmin = user?.role === 'STAFF_ADMIN';
  const isGovt = isVerifiedGovtUser(user);

  const sixMonthNet = useMemo(() => {
    const sixMo = trackFacility?.tariffs.find((tItem) => tItem.booking_type === 'SIX_MONTH_PASS');
    if (sixMo) return Number(sixMo.base_price);
    const mo =
      trackFacility?.tariffs.find((tItem) => tItem.booking_type === 'MONTHLY_PASS') ??
      trackFacility?.tariffs[0];
    return mo ? round2(Number(mo.base_price) * 6) : 2000;
  }, [trackFacility]);

  const pricing = useMemo<MembershipPricingSummary>(() => {
    const sixMonthTariff = trackFacility?.tariffs.find(
      (tItem) => tItem.booking_type === 'SIX_MONTH_PASS',
    );
    const monthlyTariff =
      trackFacility?.tariffs.find((tItem) => tItem.booking_type === 'MONTHLY_PASS') ??
      sixMonthTariff ??
      trackFacility?.tariffs[0];

    const isSixMonthPlan = formData.selectedMonths === 6 && Boolean(sixMonthTariff);
    const activeTariff = isSixMonthPlan ? sixMonthTariff : monthlyTariff;

    const monthlyNet = monthlyTariff
      ? monthlyTariff.booking_type === 'SIX_MONTH_PASS'
        ? round2(Number(monthlyTariff.base_price) / 6)
        : Number(monthlyTariff.base_price)
      : 0;
    const gstPercent = activeTariff ? Number(activeTariff.gst_percent) : 18;
    const gstMode = trackFacility?.gst_mode === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';

    const standardUnit =
      activeTariff?.standard_base_price !== undefined
        ? Number(activeTariff.standard_base_price)
        : activeTariff
          ? Number(activeTariff.base_price)
          : 0;
    const netUnit = activeTariff ? Number(activeTariff.base_price) : 0;

    const baseFee = isSixMonthPlan
      ? round2(standardUnit)
      : round2(standardUnit * formData.selectedMonths);

    if (formData.isPoliceWaiver) {
      return {
        monthlyNet: 0,
        baseFee,
        concessionDiscount: baseFee,
        concessionPercent: 100,
        taxableSubtotal: 0,
        gstPercent,
        gstMode,
        gstAmount: 0,
        totalPayable: 0,
        isPoliceWaiver: true,
        isSixMonthPlan,
      };
    }

    const netTotal = isSixMonthPlan ? round2(netUnit) : round2(netUnit * formData.selectedMonths);
    const concessionDiscount = round2(Math.max(0, baseFee - netTotal));
    const concessionPercent =
      baseFee > 0 && concessionDiscount > 0
        ? Math.round((concessionDiscount / baseFee) * 1000) / 10
        : 0;
    const { taxableSubtotal, gstAmount, totalPayable } = computeClientGst(
      netTotal,
      gstPercent,
      gstMode,
    );

    return {
      monthlyNet,
      baseFee,
      concessionDiscount,
      concessionPercent,
      taxableSubtotal,
      gstPercent,
      gstMode,
      gstAmount,
      totalPayable,
      isPoliceWaiver: false,
      isSixMonthPlan,
    };
  }, [trackFacility, formData.selectedMonths, formData.isPoliceWaiver]);

  const updateField = useCallback(
    <K extends keyof MembershipOnboardingFormData>(
      key: K,
      value: MembershipOnboardingFormData[K],
    ) => {
      setFormData((prev) => ({ ...prev, [key]: value }));
      setErrorMessage(null);
      if (key in errors) {
        setErrors((prev) => {
          const next = { ...prev };
          delete next[key as keyof MembershipOnboardingErrors];
          return next;
        });
      }
    },
    [errors],
  );

  const validateStep1 = useCallback((): boolean => {
    const nextErrors: MembershipOnboardingErrors = {};

    if (!formData.gender) {
      nextErrors.gender = t('Please select your gender.');
    }
    if (!formData.dateOfBirth.trim()) {
      nextErrors.dateOfBirth = t('Enter your date of birth.');
    }
    if (!formData.presentAddress.trim()) {
      nextErrors.presentAddress = t('Enter your house / street address.');
    }
    if (!formData.cityLocality.trim()) {
      nextErrors.cityLocality = t('Enter your locality / city.');
    }
    if (!/^\d{6}$/.test(formData.pinCode.trim())) {
      nextErrors.pinCode = t('Enter a valid 6-digit PIN code.');
    }
    if (!formData.sameAsPresent && !formData.permanentAddress.trim()) {
      nextErrors.permanentAddress = t('Enter your permanent address or enable the match toggle.');
    }
    if (isGovt) {
      if (!formData.designation.trim()) {
        nextErrors.designation = t('Enter your designation / rank.');
      }
      if (!formData.officeAddress.trim()) {
        nextErrors.officeAddress = t('Enter your office / station address.');
      }
    }
    if (!formData.trackPurpose.trim()) {
      nextErrors.trackPurpose = t('Enter the purpose of using the Synthetic Track.');
    }
    if (formData.isRegisteredSportsperson && !formData.sportDiscipline.trim()) {
      nextErrors.sportDiscipline = t('Enter your registered sport / discipline.');
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }, [formData, isGovt, t]);

  const buildOnboardingPayload = useCallback(() => {
    const combinedPresent = composeFullPresentAddress(
      formData.presentAddress,
      formData.cityLocality,
      formData.pinCode,
    );
    const resolvedPermanent = formData.sameAsPresent
      ? combinedPresent
      : formData.permanentAddress.trim();

    return {
      gender: (formData.gender || null) as BackendGender | null,
      date_of_birth: formData.dateOfBirth.trim() || null,
      parent_name: formData.parentName.trim() || null,
      present_address: formData.presentAddress.trim() || null,
      city_locality: formData.cityLocality.trim() || null,
      pin_code: formData.pinCode.trim() || null,
      permanent_address: resolvedPermanent || null,
      designation: isGovt ? formData.designation.trim() || null : null,
      office_address: isGovt ? formData.officeAddress.trim() || null : null,
      track_purpose: formData.trackPurpose.trim() || null,
      is_registered_sportsperson: formData.isRegisteredSportsperson,
      sport_discipline: formData.isRegisteredSportsperson
        ? formData.sportDiscipline.trim() || null
        : null,
      association_details: formData.isRegisteredSportsperson
        ? formData.associationDetails.trim() || null
        : null,
    };
  }, [formData, isGovt]);

  const handleContinueFromStep1 = useCallback(async () => {
    if (!validateStep1()) return;

    // Persist profile details smoothly when authenticated so they remain saved across sessions
    if (user) {
      updateProfile(buildOnboardingPayload()).catch(() => {
        // Non-blocking save; details will also be submitted at checkout
      });
    }

    setCurrentStep(2);
    setMaxReachedStep((prev) => (prev < 2 ? 2 : prev));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [validateStep1, user, updateProfile, buildOnboardingPayload]);

  const handleContinueFromStep2 = useCallback(() => {
    setCurrentStep(3);
    setMaxReachedStep(3);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleSelectStep = useCallback(
    (step: MembershipOnboardingStep) => {
      if (step > maxReachedStep) return;
      if (currentStep === 1 && step > 1 && !validateStep1()) return;
      setCurrentStep(step);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [currentStep, maxReachedStep, validateStep1],
  );

  const handleActivateMembership = useCallback(async () => {
    if (submitting || isTrackUnavailable) return;

    if (!user) {
      navigate('/login', { state: { from: '/membership' } });
      return;
    }

    if (!validateStep1()) {
      setCurrentStep(1);
      return;
    }

    if (!formData.declarationAccepted) {
      setErrors((prev) => ({
        ...prev,
        declarationAccepted: t('Please confirm the member declaration before activating.'),
      }));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const onboardingPayload = buildOnboardingPayload();
      let membershipId =
        liveMembership?.status === 'APPROVED_UNPAID'
          ? liveMembership.id
          : pendingActivatedMembershipIdRef.current;

      if (membershipId) {
        await updateProfile(onboardingPayload);
        const updated = await membershipsApi.updatePeriod(membershipId, {
          duration_months: formData.selectedMonths,
          session_window: formData.sessionWindow,
        });
        membershipId = updated.membership.id;
      } else {
        const applied = await membershipsApi.apply({
          facility_code: 'SYNTHETIC_TRACK',
          duration_months: formData.selectedMonths,
          session_window: formData.sessionWindow,
          instant_checkout: true,
          declaration_accepted: true,
          is_police_waiver: formData.isPoliceWaiver,
          ...onboardingPayload,
        });
        if (
          applied.membership.status === 'PENDING_APPROVAL' ||
          applied.requires_admin_verification
        ) {
          pendingActivatedMembershipIdRef.current = null;
          setLiveMembership(applied.membership);
          setWaiverPendingMessage(
            applied.message ??
              t(
                'Your Police Fee Waiver application is pending Sports Complex Admin verification. Access unlocks once approved.',
              ),
          );
          return;
        }
        membershipId = applied.membership.id;
        pendingActivatedMembershipIdRef.current = membershipId;
      }

      const rawSettled = await paymentsApi.settle({
        reference_type: 'MEMBERSHIP',
        reference_id: membershipId,
      });

      const settled = await completeGatewayOrMockSettlement(rawSettled, {
        description: `${trackFacility?.name ?? 'Synthetic 400m Athletic Track'} (${formData.selectedMonths
          } ${formData.selectedMonths === 1 ? 'Month' : 'Months'})`,
        onVerifyingChange: setVerifyingPayment,
        verifyPayment: paymentsApi.verifyRazorpay,
      });

      pendingActivatedMembershipIdRef.current = null;
      if (settled.membership) {
        const prevCached = getCachedUserMemberships(user.id) ?? [];
        setCachedUserMemberships(user.id, [
          settled.membership,
          ...prevCached.filter((m) => m.id !== settled.membership!.id),
        ]);
        setLiveMembership(settled.membership);
      }

      await Promise.all([
        refreshUser().catch(() => null),
        fetchAndCacheUserMemberships(user.id, { force: true }).catch(() => null),
      ]);

      try {
        window.sessionStorage.setItem(
          ACTIVATED_PASS_STORAGE_KEY,
          JSON.stringify({
            ownerUserId: user.id,
            ...settled,
          }),
        );
      } catch {
        // Ignore storage error
      }

      const activatedMonths = settled.membership?.duration_months ?? formData.selectedMonths;
      navigate('/id-card', {
        state: {
          ...settled,
          confirmationMessage: t(
            `Membership activated! Your ${activatedMonths}-month pass is now active.`,
          ),
        },
      });
    } catch (error) {
      const msg =
        error instanceof ApiError
          ? error.message
          : error instanceof Error && error.message
            ? error.message
            : 'Unable to activate track membership right now. Please try again.';
      setErrorMessage(msg);
      loadMyLiveMembership().catch(() => null);
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    isTrackUnavailable,
    user,
    validateStep1,
    formData,
    t,
    buildOnboardingPayload,
    liveMembership,
    updateProfile,
    refreshUser,
    navigate,
  ]);

  const openRenewalModal = useCallback(() => {
    setRenewError(null);
    setRenewModalOpen(true);
  }, []);

  const closeRenewalModal = useCallback(() => {
    if (renewSubmitting) return;
    setRenewModalOpen(false);
    setRenewError(null);
  }, [renewSubmitting]);

  const handleConfirmOnlineRenewal = useCallback(
    async (durationMonths?: 1 | 6): Promise<boolean> => {
      if (!liveMembership?.id || renewSubmitting) return false;
      setRenewSubmitting(true);
      setRenewError(null);

      try {
        const rawRenewed = await membershipsApi.renewOnline(
          liveMembership.id,
          durationMonths ? { duration_months: durationMonths } : undefined,
        );
        const renewed = await completeGatewayOrMockSettlement(rawRenewed, {
          description: `${liveMembership.facility?.name ?? 'Synthetic Track Membership'
            } — Online Renewal (${liveMembership.pass_code})`,
          onVerifyingChange: setVerifyingPayment,
          verifyPayment: paymentsApi.verifyRazorpay,
        });
        try {
          window.sessionStorage.setItem(
            ACTIVATED_PASS_STORAGE_KEY,
            JSON.stringify({
              ownerUserId: user?.id,
              payment: renewed.payment,
              receipt: renewed.receipt,
              membership: renewed.membership,
            }),
          );
        } catch {
          // Ignore storage error
        }

        if (renewed.membership) {
          setLiveMembership(renewed.membership);
          if (user?.id) {
            const prevCached = getCachedUserMemberships(user.id) ?? [];
            setCachedUserMemberships(user.id, [
              renewed.membership,
              ...prevCached.filter((m) => m.id !== renewed.membership!.id),
            ]);
          }
        }
        setRenewModalOpen(false);
        const newValidUntilDisplay =
          renewed.renewal?.new_valid_until ??
          renewed.membership?.end_date_formatted ??
          renewed.membership?.valid_until ??
          '';
        const renewedPassCode = renewed.renewal?.pass_code ?? liveMembership.pass_code;
        const renewedReceiptNo =
          renewed.renewal?.payment_receipt_no ?? renewed.payment?.receipt_no ?? '';
        const renewSuccessMessage = t(
          `Membership renewed! ${renewedPassCode} is valid through ${formatDateLabel(newValidUntilDisplay)}${
            renewedReceiptNo ? ` · Receipt ${renewedReceiptNo}` : ''
          }.`,
        );

        await Promise.all([
          loadMyLiveMembership().catch(() => null),
          loadMyMembershipPayments().catch(() => []),
          refreshUser().catch(() => null),
          user?.id
            ? fetchAndCacheUserMemberships(user.id, { force: true }).catch(() => null)
            : Promise.resolve(null),
        ]);
        navigate('/id-card', {
          state: {
            ...renewed,
            renewSuccessMessage,
          },
        });
        return true;
      } catch (error) {
        setRenewError(
          error instanceof ApiError
            ? error.message
            : error instanceof Error && error.message
              ? error.message
              : 'Unable to complete online renewal right now. Please try again.',
        );
        return false;
      } finally {
        setRenewSubmitting(false);
      }
    },
    [
      liveMembership,
      renewSubmitting,
      loadMyLiveMembership,
      loadMyMembershipPayments,
      refreshUser,
      user?.id,
      navigate,
      t,
    ],
  );

  const isActiveMemberView = isTrackPassEffectivelyActive(liveMembership);
  const isPendingApprovalView = liveMembership?.status === 'PENDING_APPROVAL';

  const handleCheckPendingApprovalStatus = useCallback(async () => {
    if (checkingPendingStatus) return;
    setCheckingPendingStatus(true);
    try {
      await Promise.all([
        loadMyLiveMembership().catch(() => null),
        refreshUser().catch(() => null),
      ]);
    } finally {
      setCheckingPendingStatus(false);
    }
  }, [checkingPendingStatus, loadMyLiveMembership, refreshUser]);

  useEffect(() => {
    if (isActiveMemberView || !renewModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !renewSubmitting) {
        closeRenewalModal();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isActiveMemberView, renewModalOpen, renewSubmitting, closeRenewalModal]);

  if (
    authLoading ||
    (tariffLoading && !trackFacility) ||
    (Boolean(user) && membershipLoading && !liveMembership)
  ) {
    return (
      <PageLoader
        kind="wave"
        caption={t('Loading track membership details...')}
      />
    );
  }

  return (
    <div className="w-full max-w-[1160px] mx-auto px-4 md:px-6 pt-4 md:pt-7 pb-16 flex flex-col gap-6 text-[#0F172A]">
      {/* Top Utility Bar: Back to home on left, Track Capacity badge on right */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#64748B] hover:text-[#0F172A] transition-colors group"
        >
          <ArrowLeft className="w-4 h-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
          <span>{t('Back to home')}</span>
        </Link>

        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/85 border border-slate-200/85 text-[12px] font-semibold text-[#334155]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#165DF5]" />
          {t(`Synthetic 400m Track · ${monthlyCap} Member Capacity`)}
        </span>
      </div>

      {/* Non-destructive API Load Error Banner */}
      {(facilitiesError || membershipError) && (
        <PortalErrorState
          variant="banner"
          tone="error"
          description={facilitiesError ?? membershipError ?? undefined}
          onRetry={retryMembershipPageLoad}
          retryLabel={t('Try Again')}
          className="!rounded-[20px] !px-5 !py-3.5"
        />
      )}

      {/* Operational Notice if Maintenance or Closed */}
      {isTrackUnavailable && (
        <div
          role="status"
          className={`rounded-[20px] px-5 py-4 border flex items-start gap-3 ${operationalStatus === 'MAINTENANCE'
            ? 'bg-amber-50 border-amber-200 text-amber-900'
            : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
        >
          {operationalStatus === 'MAINTENANCE' ? (
            <Wrench className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          )}
          <div className="text-[13.5px]">
            <p className="font-bold">
              {operationalStatus === 'MAINTENANCE'
                ? t('Synthetic Track is currently under maintenance')
                : t('Synthetic Track is currently closed')}
            </p>
            <p className="opacity-90 mt-0.5">
              {t('New monthly track enrollments are temporarily paused by Sports Complex Administration.')}
            </p>
          </div>
        </div>
      )}

      {/* Subscription Renewal Urgency Alert Banner (RENEWAL_NEEDED / EXPIRING_SOON — no trailing arrow on /membership) */}
      {liveMembership &&
        (liveMembership.renewal_status === 'RENEWAL_NEEDED' ||
          liveMembership.renewal_status === 'EXPIRING_SOON') && (
          <MembershipRenewalAlertBanner
            membership={liveMembership}
            arrow={false}
            onActionClick={openRenewalModal}
          />
        )}

      {/* Staff Admin Notice vs Active Member Hub vs 3-Step Onboarding */}
      {isStaffAdmin ? (
        <section className="rounded-[26px] bg-white/95 backdrop-blur-2xl border border-indigo-200/85 p-6 sm:p-8 shadow-[0_18px_44px_-18px_rgba(15,23,42,0.1)] max-w-2xl mx-auto w-full flex flex-col items-start gap-4">
          <div className="flex items-start gap-3.5">
            <span className="w-11 h-11 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <div>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-bold uppercase tracking-[0.05em]">
                {t('Staff Admin Account')}
              </span>
              <h1 className="font-display text-[22px] font-extrabold text-[#0F172A] mt-1.5">
                {t('Track Memberships Are for Citizen & Officer Member Accounts')}
              </h1>
              <p className="text-[13.5px] text-[#475569] mt-1.5 leading-relaxed">
                {t(
                  'You are signed in as a Staff Admin. Track passes cannot be enrolled directly under an administrator account — review member applications, approve Police fee waivers, or issue counter passes from the Admin Console.',
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to="/admin/memberships"
              className="btn-primary !h-10 px-5 text-[13.5px] inline-flex items-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{t('Open Admin Console')}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              to="/"
              className="btn-glass !h-10 px-4 text-[13.5px] inline-flex items-center gap-1.5"
            >
              <span>{t('Back to Home')}</span>
            </Link>
          </div>
        </section>
      ) : isActiveMemberView && liveMembership ? (
        <ActiveMemberHub
          user={user}
          membership={liveMembership}
          trackFacility={trackFacility}
          tariffLoading={tariffLoading}
          isTrackUnavailable={isTrackUnavailable}
          membershipPayments={membershipPayments}
          paymentsLoading={paymentsLoading}
          paymentsError={paymentsError}
          onRetryPayments={() => {
            void loadMyMembershipPayments();
          }}
          renewModalOpen={renewModalOpen}
          renewSubmitting={renewSubmitting}
          renewError={renewError}
          onOpenRenewModal={openRenewalModal}
          onCloseRenewModal={closeRenewalModal}
          onRenewOnline={handleConfirmOnlineRenewal}
        />
      ) : isPendingApprovalView && liveMembership ? (
        <section
          aria-labelledby="membership-pending-approval-title"
          className="rounded-[26px] bg-white/95 backdrop-blur-2xl border border-amber-200/90 shadow-[0_18px_46px_-20px_rgba(217,119,6,0.18)] overflow-hidden max-w-3xl mx-auto w-full membership-step-enter"
        >
          <div className="h-1.5 w-full bg-gradient-to-r from-amber-500 via-orange-400 to-[#165DF5]" />

          <div className="p-6 sm:p-8 flex flex-col gap-6">
            <div className="flex items-start gap-4">
              <span className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
                <Clock className="w-6 h-6" strokeWidth={2.2} />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold uppercase tracking-[0.06em]">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse motion-reduce:animate-none" />
                    {t('Pending Admin Verification')}
                  </span>
                  {liveMembership.is_police_waiver && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
                      <ShieldCheck className="w-3 h-3" />
                      {t('Police Fee Waiver (₹0.00)')}
                    </span>
                  )}
                </div>

                <h1
                  id="membership-pending-approval-title"
                  className="font-display text-[22px] sm:text-[26px] font-extrabold text-[#0F172A] tracking-[-0.02em] mt-2 leading-tight"
                >
                  {t('Application Pending Admin Verification')}
                </h1>
                <p className="text-[13.5px] sm:text-[14px] text-[#475569] mt-1.5 leading-relaxed">
                  {waiverPendingMessage ||
                    t(
                      'Your Police Fee Waiver application has been submitted and is currently awaiting verification by Kannur City Police Sports Complex Administration. Your Digital Member ID Card and Gate QR activate automatically once approved.',
                    )}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 rounded-[20px] bg-slate-50/90 border border-slate-200/80 p-4 sm:p-5 text-[13.5px]">
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Pass / Application Code')}
                </span>
                <span className="font-mono text-[15px] font-extrabold text-[#0F172A] mt-0.5 block">
                  {liveMembership.pass_code}
                </span>
              </div>
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Facility')}
                </span>
                <span className="font-semibold text-[#0F172A] mt-0.5 block">
                  {liveMembership.facility?.name ??
                    liveMembership.facility_name ??
                    'Kannur City Police 8-Lane Synthetic Athletic Track'}
                </span>
              </div>
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Selected Plan & Fee')}
                </span>
                <span className="font-semibold text-[#0F172A] mt-0.5 block">
                  {liveMembership.plan_name ??
                    `${liveMembership.duration_months}-Month Pass`}{' '}
                  ·{' '}
                  <span className="text-emerald-700 font-bold">
                    {liveMembership.is_police_waiver ? '₹0.00 (Waiver)' : formatInrAmount(liveMembership.calculated_tariff?.total_amount ?? 0)}
                  </span>
                </span>
              </div>
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Daily Session Window')}
                </span>
                <span className="font-semibold text-[#0F172A] mt-0.5 block tabular-nums">
                  {formatPendingSessionDisplay(liveMembership)}
                </span>
              </div>
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Submitted On')}
                </span>
                <span className="font-semibold text-[#0F172A] mt-0.5 block tabular-nums">
                  {formatDateLabel(liveMembership.created_at)}
                </span>
              </div>
              <div>
                <span className="block text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                  {t('Verification Status')}
                </span>
                <span className="font-semibold text-amber-800 mt-0.5 block">
                  {t('Awaiting Sports Complex Admin Review')}
                </span>
              </div>
            </div>

            <div className="rounded-[18px] bg-blue-50/75 border border-blue-200/80 px-4 py-3.5 text-[13px] text-[#1E3A8A] leading-relaxed">
              <p className="font-bold text-[#0F172A] mb-1">{t('Next Steps')}</p>
              <ul className="list-disc pl-5 space-y-1">
                <li>
                  {t('No document upload is required — Sports Complex Administration reviews your Police Fee Waiver eligibility directly.')}
                </li>
                <li>
                  {t('Once approved, your pass transitions to ACTIVE and your scannable Gate QR becomes available on My ID Card.')}
                </li>
                <li>
                  {t('Need assistance? Contact the Sports Complex Desk at')}{' '}
                  <a
                    href="tel:04972763333"
                    className="font-semibold underline hover:text-[#165DF5] tabular-nums"
                  >
                    0497-2763333
                  </a>{' '}
                  {t('(Mon–Sat, 09:30 AM – 05:00 PM IST).')}
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={checkingPendingStatus}
                onClick={handleCheckPendingApprovalStatus}
                className="btn-primary !h-11 px-5 text-[13.5px] inline-flex items-center gap-2 disabled:opacity-60"
              >
                {checkingPendingStatus ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{t('Checking Status...')}</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4" />
                    <span>{t('Check Approval Status')}</span>
                  </>
                )}
              </button>
              <Link
                to="/account"
                className="btn-glass !h-11 px-5 text-[13.5px] inline-flex items-center gap-1.5"
              >
                <span>{t('Account & Profile')}</span>
              </Link>
              <Link
                to="/"
                className="btn-glass !h-11 px-5 text-[13.5px] inline-flex items-center gap-1.5"
              >
                <span>{t('Back to Home')}</span>
              </Link>
            </div>
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
          {/* Left 4 Columns: Multi-Step Onboarding Stepper */}
          <MembershipStepperSidebar
            currentStep={currentStep}
            maxReachedStep={maxReachedStep}
            monthlyCap={monthlyCap}
            isGovt={isGovt}
            isPoliceWaiver={formData.isPoliceWaiver}
            concessionPercent={pricing.concessionPercent}
            sixMonthNet={formData.isPoliceWaiver ? 0 : sixMonthNet}
            monthlyNet={pricing.monthlyNet}
            gstPercent={pricing.gstPercent}
            gstMode={pricing.gstMode}
            tariffLoaded={!tariffLoading && Boolean(trackFacility)}
            onSelectStep={handleSelectStep}
          />

          {/* Right 8 Columns: Active Step View */}
          {currentStep === 1 && (
            <MembershipDetailsStep
              user={user}
              formData={formData}
              errors={errors}
              isTrackUnavailable={isTrackUnavailable}
              onUpdateField={updateField}
              onContinue={handleContinueFromStep1}
            />
          )}

          {currentStep === 2 && (
            <MembershipPlanStep
              formData={formData}
              pricing={pricing}
              sixMonthNet={sixMonthNet}
              isGovt={isGovt}
              isTrackUnavailable={isTrackUnavailable}
              tariffLoading={tariffLoading}
              onSelectMonths={(months: MembershipDurationMonths) =>
                updateField('selectedMonths', months)
              }
              onSelectSession={(session: BackendSessionWindow) =>
                updateField('sessionWindow', session)
              }
              onTogglePoliceWaiver={(waived: boolean) => updateField('isPoliceWaiver', waived)}
              onBack={() => {
                setCurrentStep(1);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onContinue={handleContinueFromStep2}
            />
          )}

          {currentStep === 3 && (
            <MembershipReviewStep
              user={user}
              trackName={trackFacility?.name || 'Synthetic 400m Athletic Track'}
              formData={formData}
              pricing={pricing}
              isGovt={isGovt}
              isTrackUnavailable={isTrackUnavailable}
              submitting={submitting || verifyingPayment}
              errorMessage={errorMessage}
              declarationError={errors.declarationAccepted}
              onToggleDeclaration={(accepted) => updateField('declarationAccepted', accepted)}
              onJumpToStep={(step) => {
                setCurrentStep(step);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onBack={() => {
                setCurrentStep(2);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onActivate={handleActivateMembership}
            />
          )}
        </div>
      )}

      {/* Direct Self-Service Online Renewal Modal for expired (RENEWAL_NEEDED) members */}
      {!isActiveMemberView &&
        renewModalOpen &&
        liveMembership &&
        typeof document !== 'undefined' &&
        (() => {
          const preview = liveMembership.renewal_fee_preview;
          const isExpired = liveMembership.renewal_status === 'RENEWAL_NEEDED';
          const isPoliceWaiver = Boolean(
            preview?.is_police_waiver ?? liveMembership.is_police_waiver,
          );
          const planLabel =
            preview?.plan_label ??
            (liveMembership.facility?.code === 'BADMINTON_COURT'
              ? 'Monthly Indoor Badminton Batch'
              : liveMembership.facility?.name || '6-Month Synthetic Track Pass');
          const currentValidUntil =
            preview?.current_valid_until ?? liveMembership.valid_until ?? liveMembership.end_date;
          const projectedValidUntil = preview?.projected_valid_until ?? null;
          const durationMonths =
            preview?.duration_months ??
            (liveMembership.facility?.code === 'BADMINTON_COURT' ? 1 : 6);
          const breakdown = preview?.pricing_breakdown ?? liveMembership.pricing_breakdown;
          const totalPayable = Number(breakdown?.final_total_paid ?? 0);
          const isFreeWaiver = isPoliceWaiver || totalPayable <= 0;
          const isBadminton =
            (preview?.facility_code ?? liveMembership.facility?.code) === 'BADMINTON_COURT';
          const isInclusiveGst =
            (preview?.gst_mode ?? liveMembership.gst_mode) === 'INCLUSIVE';

          return createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="member-online-renewal-title"
              onClick={(event) => {
                if (event.target === event.currentTarget && !renewSubmitting) {
                  closeRenewalModal();
                }
              }}
              className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
            >
              <div className="relative w-full max-w-[500px] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-2xl bg-white p-4 sm:p-6 shadow-2xl flex flex-col gap-5 text-[#0F172A]">
                {/* Modal Header */}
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
                        id="member-online-renewal-title"
                        className="font-display text-[19px] sm:text-[20px] font-extrabold text-[#0F172A] leading-tight"
                      >
                        {t('Renew Membership Online')}
                      </h2>
                      <p className="text-[12.5px] text-[#64748B] mt-0.5 break-words">
                        {planLabel} · <span className="font-mono font-semibold text-[#334155] break-all">{liveMembership.pass_code}</span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={renewSubmitting}
                    onClick={closeRenewalModal}
                    aria-label="Close renewal modal"
                    className="w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full bg-slate-100 hover:bg-slate-200/80 text-slate-600 flex items-center justify-center transition shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Validity Transition Card */}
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
                        {formatDateLabel(currentValidUntil)}
                      </span>
                    </div>

                    <ArrowRight className="w-4 h-4 text-[#165DF5] shrink-0 mx-auto rotate-90 sm:rotate-0" />

                    <div className="rounded-xl bg-emerald-50/85 border border-emerald-200 px-3 py-2.5">
                      <span className="block text-[11px] font-semibold text-emerald-800">
                        {t(`New Valid Until (+${durationMonths} ${durationMonths === 1 ? 'mo' : 'mos'})`)}
                      </span>
                      <span className="font-display text-[14.5px] font-extrabold text-emerald-900 mt-0.5 block">
                        {projectedValidUntil ? formatDateLabel(projectedValidUntil) : 'Extended immediately'}
                      </span>
                    </div>
                  </div>

                  {!isExpired && (
                    <p className="text-[12px] text-emerald-800 bg-emerald-50/75 border border-emerald-200/80 rounded-xl px-3 py-2 flex items-center gap-2 font-medium">
                      <CalendarDays className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>
                        {t('Renewing early extends seamlessly from your current expiry date — all remaining days are preserved.')}
                      </span>
                    </p>
                  )}
                </div>

                {/* Official District Order Fee + 18% GST Breakdown */}
                <div className="rounded-[20px] bg-white border border-slate-200/90 p-4 flex flex-col gap-2 text-[13px] tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                      {t('Official District Order Renewal Fee')}
                    </span>
                    <span className="text-[11px] font-semibold text-[#165DF5] shrink-0 whitespace-nowrap">
                      {liveMembership.session_window} {t('Session')}
                    </span>
                  </div>

                  {breakdown && (
                    <>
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
                              ? t('Serving / Retired Police Fee Waiver')
                              : t(`Govt Concession (${breakdown.concession_percent}%)`)}
                          </span>
                          <span className="font-semibold shrink-0 whitespace-nowrap">
                            −{formatInrAmount(breakdown.concession_discount)}
                          </span>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3 text-[#475569]">
                        <span>{t('Taxable Amount')}</span>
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
                          {isInclusiveGst
                            ? t('Included')
                            : `+${formatInrAmount(breakdown.gst_amount)}`}
                        </span>
                      </div>

                      {isBadminton && (
                        <div className="flex items-center justify-between gap-3 text-emerald-700">
                          <span>{t('Admission Fee (Waived on renewal)')}</span>
                          <span className="font-semibold shrink-0 whitespace-nowrap">₹0.00</span>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3 pt-2.5 mt-1 border-t border-slate-200/90 text-[15px] font-extrabold text-[#0F172A]">
                        <span>{t('Total Payable')}</span>
                        <span className="text-[#165DF5] shrink-0 whitespace-nowrap">
                          {isFreeWaiver
                            ? t('₹0.00 (Police Fee Waiver)')
                            : formatInrAmount(breakdown.final_total_paid)}
                        </span>
                      </div>
                    </>
                  )}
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

                {/* Action Buttons */}
                <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment}
                    onClick={closeRenewalModal}
                    className="btn-glass min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold"
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment || (!isBadminton && isTrackUnavailable)}
                    onClick={() => handleConfirmOnlineRenewal()}
                    className="btn-primary min-h-[48px] !h-auto py-2.5 px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 text-center disabled:opacity-60"
                  >
                    {renewSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span>{t('Renewing...')}</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4 shrink-0" />
                        <span>
                          {isFreeWaiver
                            ? t('Confirm Free Renewal')
                            : t(`Confirm & Pay Online (${formatInrAmount(totalPayable)})`)}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {/* Concise muted footnote inside modal */}
                <p className="text-[12px] text-[#64748B] text-center leading-relaxed pt-1 border-t border-slate-100">
                  {t('Prefer to pay in person? You can also renew via Department UPI QR or Cash at the Sports Complex office desk.')}
                </p>
              </div>
            </div>,
            document.body,
          );
        })()}
      <RazorpayVerifyingOverlay open={verifyingPayment} />
    </div>
  );
}
