import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  Loader2,
  ReceiptText,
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
  type ApiMemberOnlineRenewalResponse,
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
import '@/styles/membership.css';

export const ACTIVATED_PASS_STORAGE_KEY = 'kcp_activated_pass';

function formatDateLabel(dateStr?: string | null): string {
  if (!dateStr) return 'Active';
  const dt = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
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
  const [liveMembership, setLiveMembership] = useState<ApiMembership | null>(null);
  const [membershipLoading, setMembershipLoading] = useState<boolean>(() => Boolean(user));
  const [membershipPayments, setMembershipPayments] = useState<ApiPaymentRecord[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const pendingActivatedMembershipIdRef = useRef<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [renewModalOpen, setRenewModalOpen] = useState<boolean>(false);
  const [renewSubmitting, setRenewSubmitting] = useState<boolean>(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const [renewSuccessBanner, setRenewSuccessBanner] = useState<{
    passCode: string;
    receiptNo: string;
    newValidUntil: string;
    totalPaid: string;
  } | null>(null);
  const [latestRenewalSettlement, setLatestRenewalSettlement] =
    useState<ApiMemberOnlineRenewalResponse | null>(null);
  const prefilledUserIdRef = useRef<string | null>(null);

  // Load Synthetic Track facility & live tariff metadata
  useEffect(() => {
    let active = true;
    setTariffLoading(true);
    facilitiesApi
      .list()
      .then((res) => {
        if (!active) return;
        const synthetic = res.facilities.find((f) => f.code === 'SYNTHETIC_TRACK') ?? null;
        setTrackFacility(synthetic);
      })
      .catch(() => { })
      .finally(() => {
        if (active) setTariffLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.id, user?.role]);

  const loadMyLiveMembership = useCallback(async (): Promise<ApiMembership | null> => {
    const res = await membershipsApi.getMy();
    const current =
      res.memberships.find(
        (m) => m.status === 'ACTIVE' && m.renewal_status !== 'RENEWAL_NEEDED',
      ) ??
      res.memberships.find(
        (m) => m.renewal_status === 'RENEWAL_NEEDED' || m.status === 'EXPIRED',
      ) ??
      res.memberships.find((m) => m.status === 'APPROVED_UNPAID') ??
      null;
    setLiveMembership(current);
    return current;
  }, []);

  const loadMyMembershipPayments = useCallback(async (): Promise<ApiPaymentRecord[]> => {
    setPaymentsLoading(true);
    try {
      const res = await paymentsApi.getMy();
      const settledMembershipPayments = res.payments.filter(
        (p) => p.reference_type === 'MEMBERSHIP' && p.status === 'SETTLED',
      );
      setMembershipPayments(settledMembershipPayments);
      return settledMembershipPayments;
    } catch {
      return [];
    } finally {
      setPaymentsLoading(false);
    }
  }, []);

  // Pre-fill saved onboarding profile details whenever authenticated user loads
  useEffect(() => {
    if (!user) {
      prefilledUserIdRef.current = null;
      setLiveMembership(null);
      setMembershipLoading(false);
      setMembershipPayments([]);
      return;
    }

    if (prefilledUserIdRef.current !== user.id) {
      prefilledUserIdRef.current = user.id;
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
      .catch(() => { })
      .finally(() => {
        if (active) setMembershipLoading(false);
      });

    loadMyMembershipPayments().catch(() => { });

    return () => {
      active = false;
    };
  }, [user, loadMyLiveMembership, loadMyMembershipPayments]);

  const operationalStatus = trackFacility?.operational_status ?? 'ACTIVE';
  const isTrackUnavailable = operationalStatus !== 'ACTIVE';
  const monthlyCap = trackFacility?.monthly_member_cap ?? 300;
  const isGovt = user?.role === 'GOVT_PERSONNEL';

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
        window.sessionStorage.setItem(ACTIVATED_PASS_STORAGE_KEY, JSON.stringify(settled));
      } catch {
        // Ignore storage error
      }

      navigate('/id-card', {
        state: {
          ...settled,
          confirmationMessage: t('Membership activated! Your 6-month pass is now active.'),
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
        if (renewed.renewal && renewed.membership && renewed.payment && renewed.receipt) {
          setLatestRenewalSettlement({
            membership: renewed.membership,
            payment: renewed.payment,
            receipt: renewed.receipt,
            renewal: renewed.renewal,
          });
        }

        try {
          window.sessionStorage.setItem(
            ACTIVATED_PASS_STORAGE_KEY,
            JSON.stringify({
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
        const totalPaidDisplay =
          renewed.renewal?.pricing_breakdown?.final_total_paid ??
          renewed.payment?.total_amount ??
          '0.00';
        setRenewSuccessBanner({
          passCode: renewed.renewal?.pass_code ?? liveMembership.pass_code,
          receiptNo:
            renewed.renewal?.payment_receipt_no ?? renewed.payment?.receipt_no ?? '',
          newValidUntil: newValidUntilDisplay,
          totalPaid: totalPaidDisplay,
        });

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
            confirmationMessage: t(
              'Membership renewed! Your pass validity has been extended and is now active.',
            ),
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

  const isActiveMemberView =
    liveMembership?.status === 'ACTIVE' && liveMembership.renewal_status !== 'RENEWAL_NEEDED';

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

      {/* Online Renewal Confirmation Banner */}
      {renewSuccessBanner && (
        <div
          role="status"
          className="rounded-[20px] bg-emerald-50 border border-emerald-200 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-emerald-950 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="text-[13.5px]">
              <p className="font-bold">
                {t('Membership renewed online!')}
              </p>
              <p className="text-emerald-900/90 mt-0.5">
                {renewSuccessBanner.passCode} ·{' '}
                {t('Valid through')}{' '}
                <strong>{formatDateLabel(renewSuccessBanner.newValidUntil)}</strong> · Receipt{' '}
                <span className="font-mono font-semibold">{renewSuccessBanner.receiptNo}</span> (
                {formatInrAmount(renewSuccessBanner.totalPaid)})
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            <Link
              to={`/membership/pass?receipt=${encodeURIComponent(renewSuccessBanner.receiptNo)}`}
              state={latestRenewalSettlement ?? undefined}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold transition"
            >
              <ReceiptText className="w-3.5 h-3.5" />
              <span>{t('View Receipt')}</span>
            </Link>
            <button
              type="button"
              onClick={() => setRenewSuccessBanner(null)}
              aria-label="Dismiss renewal confirmation"
              className="p-1.5 rounded-full text-emerald-800 hover:bg-emerald-100 transition"
            >
              <X className="w-4 h-4" />
            </button>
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

      {/* Active Member Hub when user holds an active, non-expired pass */}
      {isActiveMemberView && liveMembership ? (
        <ActiveMemberHub
          user={user}
          membership={liveMembership}
          trackFacility={trackFacility}
          tariffLoading={tariffLoading}
          isTrackUnavailable={isTrackUnavailable}
          membershipPayments={membershipPayments}
          paymentsLoading={paymentsLoading}
          renewModalOpen={renewModalOpen}
          renewSubmitting={renewSubmitting}
          renewError={renewError}
          onOpenRenewModal={openRenewalModal}
          onCloseRenewModal={closeRenewalModal}
          onRenewOnline={handleConfirmOnlineRenewal}
        />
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
          const gstModeLabel = preview?.gst_mode === 'INCLUSIVE' ? 'Inclusive' : 'Exclusive';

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
              <div className="relative w-full max-w-[500px] max-h-[92vh] overflow-y-auto rounded-2xl bg-white p-6 sm:p-7 shadow-2xl flex flex-col gap-5 text-[#0F172A]">
                {/* Modal Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${isExpired
                        ? 'bg-red-50 border-red-200 text-[#dc2626]'
                        : 'bg-amber-50 border-amber-200 text-[#d97706]'
                        }`}
                    >
                      <RefreshCw className="w-5 h-5" />
                    </span>
                    <div>
                      <h2
                        id="member-online-renewal-title"
                        className="font-display text-[20px] font-extrabold text-[#0F172A] leading-tight"
                      >
                        {t('Renew Membership Online')}
                      </h2>
                      <p className="text-[12.5px] text-[#64748B] mt-0.5">
                        {planLabel} · <span className="font-mono font-semibold text-[#334155]">{liveMembership.pass_code}</span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={renewSubmitting}
                    onClick={closeRenewalModal}
                    aria-label="Close renewal modal"
                    className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200/80 text-slate-600 flex items-center justify-center transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Validity Transition Card */}
                <div className="rounded-[20px] bg-slate-50/90 border border-slate-200/85 p-4 flex flex-col gap-3">
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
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

                    <ArrowRight className="w-4 h-4 text-[#165DF5] shrink-0" />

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
                  <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                    <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B]">
                      {t('Official District Order Renewal Fee')}
                    </span>
                    <span className="text-[11px] font-semibold text-[#165DF5]">
                      {liveMembership.session_window} {t('Session')}
                    </span>
                  </div>

                  {breakdown && (
                    <>
                      <div className="flex items-center justify-between text-[#475569]">
                        <span>{t('Standard Plan Fee')}</span>
                        <span className="font-semibold text-[#0F172A]">
                          {formatInrAmount(breakdown.base_fee)}
                        </span>
                      </div>

                      {Number(breakdown.concession_discount) > 0 && (
                        <div className="flex items-center justify-between text-emerald-700">
                          <span>
                            {isPoliceWaiver
                              ? t('Serving / Retired Police Fee Waiver')
                              : t(`Govt Concession (${breakdown.concession_percent}%)`)}
                          </span>
                          <span className="font-semibold">
                            −{formatInrAmount(breakdown.concession_discount)}
                          </span>
                        </div>
                      )}

                      <div className="flex items-center justify-between text-[#475569]">
                        <span>{t('Taxable Amount')}</span>
                        <span className="font-semibold text-[#0F172A]">
                          {formatInrAmount(breakdown.taxable_subtotal)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[#475569]">
                        <span>
                          GST ({breakdown.gst_rate}% {gstModeLabel})
                        </span>
                        <span className="font-semibold text-[#0F172A]">
                          +{formatInrAmount(breakdown.gst_amount)}
                        </span>
                      </div>

                      {isBadminton && (
                        <div className="flex items-center justify-between text-emerald-700">
                          <span>{t('Admission Fee (Waived on renewal)')}</span>
                          <span className="font-semibold">₹0.00</span>
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-2.5 mt-1 border-t border-slate-200/90 text-[15px] font-extrabold text-[#0F172A]">
                        <span>{t('Total Payable')}</span>
                        <span className="text-[#165DF5]">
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
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment}
                    onClick={closeRenewalModal}
                    className="btn-glass !h-11 px-5 text-[13.5px] font-semibold"
                  >
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={renewSubmitting || verifyingPayment || (!isBadminton && isTrackUnavailable)}
                    onClick={() => handleConfirmOnlineRenewal()}
                    className="btn-primary !h-11 px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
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
