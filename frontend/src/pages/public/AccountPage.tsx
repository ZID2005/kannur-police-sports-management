import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Building2,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  CreditCard,
  Edit3,
  IdCard,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MapPin,
  ReceiptText,
  Save,
  ShieldCheck,
  Sparkles,
  UserCircle2,
  X,
} from 'lucide-react';
import {
  ApiError,
  bookingsApi,
  membershipsApi,
  type ApiMembership,
  type ApiSlotBooking,
  type BackendGender,
} from '@/api/client';
import { TrackMembershipProgressCard } from '@/components/membership/TrackMembershipProgressCard';
import { AnimatedCircularProgressBar } from '@/components/ui/AnimatedCircularProgressBar';
import { PageLoader } from '@/components/ui/PageLoader';
import { MembershipRenewalAlertBanner } from '@/components/membership/MembershipRenewalAlertBanner';
import { PasswordChangeModal } from '@/components/auth/PasswordChangeModal';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { membershipGenderOptions } from '@/data/mockData';
import { computeMemberActivityInsights } from '@/utils/memberActivity';
import { formatIstDate, getTodayIstIso } from '@/utils/istDate';
import { prefetchUserMemberships } from '@/utils/idCardCache';
import {
  getUserRoleDisplayLabel,
  isTrackPassEffectivelyActive,
  isVerifiedGovtUser,
} from '@/utils/userAccess';
import '@/styles/membership.css';

function getInitials(name?: string | null): string {
  if (!name) return 'U';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDate(iso?: string | null): string {
  return formatIstDate(
    iso,
    {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    },
    'Not provided',
  );
}

function formatGenderLabel(gender: BackendGender | null | undefined): string {
  if (!gender) return 'Not provided';
  const found = membershipGenderOptions.find((g) => g.value === gender);
  if (!found) return gender;
  return found.label;
}

interface ProfileEditFormState {
  full_name: string;
  email: string;
  gender: BackendGender | '';
  date_of_birth: string;
  parent_name: string;
  present_address: string;
  city_locality: string;
  pin_code: string;
  sameAsPresent: boolean;
  permanent_address: string;
  designation: string;
  office_address: string;
  track_purpose: string;
  is_registered_sportsperson: boolean;
  sport_discipline: string;
  association_details: string;
}

/**
 * Member Profile & Account screen (`/account`).
 * Displays and allows editing of saved Gender, Residential Address, and onboarding details,
 * alongside active pass status and booking activity — with zero government ID / mobile / SMS OTP data.
 */
export default function AccountPage() {
  const { user, loading: authLoading, logout, updateProfile } = useAuth();
  const { t } = useLanguage();
  const navigate = useNavigate();

  const [bookings, setBookings] = useState<ApiSlotBooking[]>([]);
  const [memberships, setMemberships] = useState<ApiMembership[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<ProfileEditFormState>({
    full_name: '',
    email: '',
    gender: '',
    date_of_birth: '',
    parent_name: '',
    present_address: '',
    city_locality: '',
    pin_code: '',
    sameAsPresent: true,
    permanent_address: '',
    designation: '',
    office_address: '',
    track_purpose: '',
    is_registered_sportsperson: false,
    sport_discipline: '',
    association_details: '',
  });

  useEffect(() => {
    if (!user) return;
    const present = user.present_address ?? '';
    const locality = user.city_locality ?? '';
    const pin = user.pin_code ?? '';
    const combinedPresent = [present, locality, pin].filter(Boolean).join(', ');
    const permanent = user.permanent_address ?? '';
    const isSame =
      !permanent ||
      permanent.trim() === present.trim() ||
      permanent.trim() === combinedPresent.trim();

    setEditForm({
      full_name: user.full_name ?? '',
      email: user.email ?? '',
      gender: (user.gender as BackendGender | null) ?? '',
      date_of_birth: user.date_of_birth ?? '',
      parent_name: user.parent_name ?? '',
      present_address: present,
      city_locality: locality,
      pin_code: pin,
      sameAsPresent: isSame,
      permanent_address: isSame ? '' : permanent,
      designation: user.designation ?? '',
      office_address: user.office_address ?? '',
      track_purpose: user.track_purpose ?? '',
      is_registered_sportsperson: Boolean(user.is_registered_sportsperson),
      sport_discipline: user.sport_discipline ?? '',
      association_details: user.association_details ?? '',
    });
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    Promise.all([
      bookingsApi.getMy().catch(() => ({ bookings: [] as ApiSlotBooking[] })),
      membershipsApi.getMy().catch(() => ({ memberships: [] as ApiMembership[] })),
    ]).then(([bRes, mRes]) => {
      if (!active) return;
      setBookings(bRes.bookings);
      setMemberships(mRes.memberships);
    });
    return () => {
      active = false;
    };
  }, [user]);

  const insights = useMemo(
    () =>
      computeMemberActivityInsights({
        bookings,
        memberships,
        userRole: isVerifiedGovtUser(user)
          ? 'GOVT_PERSONNEL'
          : user?.role === 'GOVT_PERSONNEL'
            ? 'PUBLIC'
            : user?.role,
      }),
    [bookings, memberships, user],
  );

  const activePass = useMemo(
    () => memberships.find((m) => isTrackPassEffectivelyActive(m)) ?? null,
    [memberships],
  );

  const renewalAlertMembership = useMemo(
    () =>
      memberships.find((m) => m.renewal_status === 'RENEWAL_NEEDED') ??
      memberships.find((m) => m.renewal_status === 'EXPIRING_SOON') ??
      null,
    [memberships],
  );

  const handleSignOut = async () => {
    await logout();
    navigate('/login');
  };

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user || saving) return;

    const trimmedEmail = editForm.email.trim().toLowerCase();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setSaveError(
        t('Please enter a valid email address (e.g. name@example.com).'),
      );
      return;
    }

    if (editForm.pin_code.trim() && !/^\d{6}$/.test(editForm.pin_code.trim())) {
      setSaveError(
        t('PIN code must be a valid 6-digit Indian PIN code.'),
      );
      return;
    }

    setSaving(true);
    setSaveError(null);
    setSaveSuccess(null);

    const combinedPresent = [
      editForm.present_address.trim(),
      editForm.city_locality.trim(),
      editForm.pin_code.trim(),
    ]
      .filter(Boolean)
      .join(', ');

    try {
      await updateProfile({
        full_name: editForm.full_name.trim() || user.full_name,
        email: trimmedEmail || null,
        gender: (editForm.gender || null) as BackendGender | null,
        date_of_birth: editForm.date_of_birth.trim() || null,
        parent_name: editForm.parent_name.trim() || null,
        present_address: editForm.present_address.trim() || null,
        city_locality: editForm.city_locality.trim() || null,
        pin_code: editForm.pin_code.trim() || null,
        permanent_address: editForm.sameAsPresent
          ? combinedPresent || null
          : editForm.permanent_address.trim() || null,
        designation: isVerifiedGovtUser(user) ? editForm.designation.trim() || null : null,
        office_address:
          isVerifiedGovtUser(user) ? editForm.office_address.trim() || null : null,
        track_purpose: editForm.track_purpose.trim() || null,
        is_registered_sportsperson: editForm.is_registered_sportsperson,
        sport_discipline: editForm.is_registered_sportsperson
          ? editForm.sport_discipline.trim() || null
          : null,
        association_details: editForm.is_registered_sportsperson
          ? editForm.association_details.trim() || null
          : null,
      });

      setIsEditing(false);
      setSaveSuccess(
        t('Your personal & address onboarding details have been saved.'),
      );
      window.setTimeout(() => setSaveSuccess(null), 4000);
    } catch (error) {
      setSaveError(
        error instanceof ApiError
          ? error.message
          : 'Unable to save profile details right now. Please try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!authLoading && !user) {
    return (
      <div className="w-full max-w-[1200px] mx-auto px-4 md:px-6 py-14 flex items-center justify-center">
        <div className="max-w-md w-full rounded-[28px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-8 text-center shadow-[0_18px_44px_-18px_rgba(15,23,42,0.12)] flex flex-col items-center gap-4">
          <span className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <UserCircle2 className="w-6 h-6" />
          </span>
          <div>
            <h1 className="font-display text-[22px] font-bold text-[#0F172A]">
              {t('Member Account')}
            </h1>
            <p className="text-[13.5px] text-[#64748B] mt-1.5">
              {t('Sign in or create an account to view and manage your profile, saved address details, and booking activity.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 mt-1 w-full">
            <Link to="/login" className="btn-primary w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-6 text-[14px] inline-flex items-center justify-center">
              {t('Sign in')}
            </Link>
            <Link to="/register" className="btn-glass w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-5 text-[14px] inline-flex items-center justify-center">
              {t('Create account')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (authLoading) {
    return (
      <PageLoader
        kind="think"
        caption={t('Loading your account...')}
      />
    );
  }

  if (!user) return null;

  const isGovt = isVerifiedGovtUser(user);
  const isStaffAdmin = user.role === 'STAFF_ADMIN';
  const roleDisplayLabel = t(getUserRoleDisplayLabel(user));
  const formattedPresentAddress = [user.present_address, user.city_locality, user.pin_code]
    .filter(Boolean)
    .join(', ');

  const profileChecklist = [
    {
      id: 'full_name',
      label: 'Full Name',
      complete: Boolean(user.full_name?.trim()),
      target: 'edit' as const,
    },
    {
      id: 'email',
      label: 'Email Address',
      complete: Boolean(user.email?.trim()),
      target: 'edit' as const,
    },
    {
      id: 'gender',
      label: 'Gender',
      complete: Boolean(user.gender),
      target: 'edit' as const,
    },
    {
      id: 'date_of_birth',
      label: 'Date of Birth',
      complete: Boolean(user.date_of_birth?.trim()),
      target: 'edit' as const,
    },
    {
      id: 'address',
      label: 'Residential Address',
      complete: Boolean(
        user.present_address?.trim() &&
          user.city_locality?.trim() &&
          user.pin_code?.trim(),
      ),
      target: 'edit' as const,
    },
    {
      id: 'photo',
      label: 'ID Card Photo',
      complete: Boolean(user.photo_data_url?.trim() || user.profile_photo_url?.trim()),
      target: 'id-card' as const,
    },
  ];
  const completedFieldsCount = profileChecklist.filter((item) => item.complete).length;
  const profileCompletionPercent = Math.round(
    (completedFieldsCount / profileChecklist.length) * 100,
  );
  const missingProfileFields = profileChecklist.filter((item) => !item.complete);
  const isProfileComplete = profileCompletionPercent === 100;

  const handleOpenOnboardingEditor = () => {
    setSaveError(null);
    setIsEditing(true);
    window.requestAnimationFrame(() => {
      document
        .getElementById('onboarding-profile-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="w-full max-w-[1040px] mx-auto px-4 md:px-6 pt-5 md:pt-8 pb-16 flex flex-col gap-6 text-[#0F172A]">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
            {t('Member Portal Profile')}
          </p>
          <h1 className="font-display text-[30px] sm:text-[36px] font-extrabold text-[#0F172A] tracking-[-0.03em] leading-tight mt-0.5">
            {t('Account & Profile')}
          </h1>
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="h-10 px-4 rounded-full bg-white/85 hover:bg-rose-50 border border-slate-200 hover:border-rose-200 text-rose-600 text-[13.5px] font-semibold inline-flex items-center gap-2 self-start sm:self-auto transition"
        >
          <LogOut className="w-4 h-4" />
          <span>{t('Sign out')}</span>
        </button>
      </header>

      {/* Save Success Banner */}
      {saveSuccess && (
        <div
          role="status"
          className="rounded-[18px] bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-3 text-[13.5px] font-semibold text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{saveSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveSuccess(null)}
            className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-lg inline-flex items-center justify-center text-emerald-700 hover:text-emerald-900 hover:bg-emerald-100 transition shrink-0"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Profile Completion & Gate-Verification Readiness Strip */}
      <section
        aria-label="Profile Completion"
        className="rounded-[26px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 px-6 py-5 sm:px-7 sm:py-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] flex flex-col sm:flex-row sm:items-center gap-5"
      >
        <AnimatedCircularProgressBar
          value={profileCompletionPercent}
          min={0}
          max={100}
          gaugePrimaryColor={isProfileComplete ? '#10b981' : '#2563eb'}
          gaugeSecondaryColor="#e2e8f0"
          label="Profile completion"
          className="size-20 sm:size-24 text-[18px] sm:text-[20px] shrink-0"
        />

        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#64748B]">
              Profile Completion
            </span>
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                isProfileComplete
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                  : 'bg-blue-50 text-[#1D4ED8] border border-blue-200/80'
              }`}
            >
              {completedFieldsCount} / {profileChecklist.length} saved
            </span>
          </div>

          <h2 className="font-display text-[17.5px] sm:text-[19px] font-bold text-[#0F172A] tracking-[-0.02em] leading-snug">
            {isProfileComplete
              ? 'Profile Complete — Ready for Track Pass & Gate Verification'
              : 'Complete Your Onboarding Profile'}
          </h2>

          {isProfileComplete ? (
            <p className="text-[13px] text-[#475569] leading-relaxed">
              Your onboarding details and gate-verification photo are saved and ready for instant
              Synthetic Track pass issuance and entry checks.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="text-[12.5px] font-medium text-[#64748B]">Missing:</span>
              {missingProfileFields.map((field) =>
                field.target === 'id-card' ? (
                  <Link
                    key={field.id}
                    to={memberships.length > 0 ? '/id-card' : '/membership'}
                    onPointerEnter={() => prefetchUserMemberships(user?.id)}
                    onFocus={() => prefetchUserMemberships(user?.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 hover:bg-blue-50 border border-slate-200/90 hover:border-blue-200 text-[12px] font-semibold text-[#334155] hover:text-[#1D4ED8] transition-colors"
                  >
                    <span>{field.label}</span>
                  </Link>
                ) : (
                  <button
                    key={field.id}
                    type="button"
                    onClick={handleOpenOnboardingEditor}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 hover:bg-blue-50 border border-slate-200/90 hover:border-blue-200 text-[12px] font-semibold text-[#334155] hover:text-[#1D4ED8] transition-colors"
                  >
                    <span>{field.label}</span>
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      </section>

      {/* Main Identity & Tariff Tier Card */}
      <section className="rounded-[26px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-7 shadow-[0_18px_44px_-18px_rgba(15,23,42,0.12)] flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="flex items-start sm:items-center gap-4 min-w-0 flex-1">
          {user.photo_data_url ? (
            <img
              src={user.photo_data_url}
              alt={user.full_name}
              className="w-16 h-16 rounded-2xl object-cover shrink-0 border-2 border-[#165DF5]/25 shadow-[0_10px_24px_-8px_rgba(22,93,245,0.35)]"
            />
          ) : (
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#165DF5] to-[#0F49C7] text-white font-display text-[22px] font-extrabold flex items-center justify-center shrink-0 shadow-[0_10px_24px_-8px_rgba(22,93,245,0.5)]">
              {getInitials(user.full_name)}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[21px] sm:text-[24px] font-extrabold text-[#0F172A] leading-tight break-words">
                {user.full_name}
              </h2>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11.5px] font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t('Active Account')}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13.5px] text-[#64748B] mt-1">
              <span className="font-mono text-[#334155] break-all">@{user.username}</span>
              {user.email ? (
                <span className="inline-flex items-center gap-1.5 text-[#334155] font-medium min-w-0 break-all">
                  <Mail className="w-3.5 h-3.5 text-[#165DF5] shrink-0" />
                  <span className="break-all">{user.email}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSaveError(null);
                    setIsEditing(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 text-amber-800 text-[12px] font-semibold transition"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>{t('Add email address')}</span>
                </button>
              )}
              {user.created_at && (
                <span>
                  {t('Joined')} {formatDate(user.created_at)}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-3">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[12px] font-bold ${
                  isStaffAdmin
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    : isGovt
                      ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                      : 'bg-slate-100 border-slate-200 text-[#334155]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {roleDisplayLabel}
              </span>
              {user.gender && (
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-indigo-50 border border-indigo-200/80 text-indigo-700 text-[12px] font-bold">
                  {formatGenderLabel(user.gender)}
                </span>
              )}
              <span className="text-[12.5px] text-[#475569]">
                {isStaffAdmin
                  ? t('Staff Administrator account with Admin Console access.')
                  : isGovt
                    ? t('Eligible for subsidized Govt / Police facility concession rates.')
                    : t('Standard General Public facility tariffs apply.')}
              </span>
            </div>
          </div>
        </div>

        {memberships.length > 0 && (
          <Link
            to="/id-card"
            onPointerEnter={() => prefetchUserMemberships(user?.id)}
            onFocus={() => prefetchUserMemberships(user?.id)}
            className="btn-primary !h-11 px-5 text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 shrink-0 self-start md:self-center whitespace-nowrap"
          >
            <IdCard className="w-4 h-4" />
            <span>{t('View 3D Member ID Card')}</span>
          </Link>
        )}
      </section>

      {/* Subscription Renewal Urgency Banner (RENEWAL_NEEDED / EXPIRING_SOON — Admin Receipt No. strictly hidden) */}
      {renewalAlertMembership && (
        <MembershipRenewalAlertBanner
          membership={renewalAlertMembership}
          actionTo="/membership"
          arrow={true}
        />
      )}

      {/* Personal Demographics & Residential Address Onboarding Details */}
      <section
        id="onboarding-profile-section"
        className="rounded-[26px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-6 sm:p-7 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] flex flex-col gap-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
              <MapPin className="w-5 h-5" />
            </span>
            <div>
              <h2 className="font-display text-[19px] font-bold text-[#0F172A]">
                {t('Personal & Address Onboarding Details')}
              </h2>
              <p className="text-[12.5px] text-[#64748B]">
                {t('Saved details automatically pre-fill your Synthetic Track membership onboarding.')}
              </p>
            </div>
          </div>

          {!isEditing && (
            <button
              type="button"
              onClick={() => {
                setSaveError(null);
                setIsEditing(true);
              }}
              className="btn-glass !h-10 px-4 text-[13.5px] inline-flex items-center gap-1.5 font-semibold text-[#165DF5]"
            >
              <Edit3 className="w-4 h-4" />
              <span>{t('Edit Details')}</span>
            </button>
          )}
        </div>

        {isEditing ? (
          <form onSubmit={handleSaveProfile} className="flex flex-col gap-5">
            {saveError && (
              <div
                role="alert"
                className="rounded-[14px] bg-rose-50 border border-rose-200 px-4 py-3 flex items-start gap-2.5 text-[13px] font-medium text-rose-800"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{saveError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Full Name */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="profile-fullname" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Full Name')}
                </label>
                <input
                  id="profile-fullname"
                  type="text"
                  required
                  value={editForm.full_name}
                  onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))}
                  className="membership-input px-3.5"
                />
              </div>

              {/* Email */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="profile-email" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Email Address')}
                </label>
                <input
                  id="profile-email"
                  type="email"
                  autoComplete="email"
                  value={editForm.email}
                  onChange={(e) => {
                    setEditForm((p) => ({ ...p, email: e.target.value }));
                    if (saveError) setSaveError(null);
                  }}
                  placeholder="name@example.com"
                  className="membership-input px-3.5"
                />
                <span className="text-[11.5px] text-[#64748B]">
                  {t('You can sign in using either this email address or your @username.')}
                </span>
              </div>

              {/* Gender */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Gender')}
                </label>
                <div
                  role="radiogroup"
                  aria-label="Gender"
                  className="p-1 rounded-[14px] bg-slate-100/90 border border-slate-200/90 flex items-center gap-1"
                >
                  {membershipGenderOptions.map((opt) => {
                    const isSelected = editForm.gender === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setEditForm((p) => ({ ...p, gender: opt.value }))}
                        className={`flex-1 min-h-[44px] h-auto py-2 px-1.5 rounded-[10px] text-[11.5px] sm:text-[12.5px] font-semibold leading-tight transition-all ${
                          isSelected
                            ? 'bg-[#165DF5] text-white shadow-sm'
                            : 'text-[#475569] hover:text-[#0F172A] hover:bg-white/70'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Date of Birth */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="profile-dob" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Date of Birth')}
                </label>
                <div className="relative flex items-center">
                  <Calendar className="w-4 h-4 text-[#94A3B8] absolute left-3.5 pointer-events-none" />
                  <input
                    id="profile-dob"
                    type="date"
                    max={getTodayIstIso()}
                    value={editForm.date_of_birth}
                    onChange={(e) => setEditForm((p) => ({ ...p, date_of_birth: e.target.value }))}
                    className="membership-input min-w-0 max-w-full appearance-none [-webkit-appearance:none] pl-10 pr-3.5"
                  />
                </div>
              </div>

              {/* Father's or Mother's Name */}
              <div className="md:col-span-2 flex flex-col gap-1.5">
                <label htmlFor="profile-parent" className="text-[13px] font-semibold text-[#1E293B]">
                  {t("Father's or Mother's Name")}
                </label>
                <input
                  id="profile-parent"
                  type="text"
                  value={editForm.parent_name}
                  onChange={(e) => setEditForm((p) => ({ ...p, parent_name: e.target.value }))}
                  placeholder={t('Optional')}
                  className="membership-input px-3.5"
                />
              </div>

              {/* Present Address */}
              <div className="md:col-span-2 flex flex-col gap-1.5">
                <label htmlFor="profile-present-address" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Present Residential Address')}
                </label>
                <textarea
                  id="profile-present-address"
                  rows={2}
                  value={editForm.present_address}
                  onChange={(e) => setEditForm((p) => ({ ...p, present_address: e.target.value }))}
                  placeholder={t('House / Flat No., Building, Street')}
                  className="membership-textarea p-3 resize-none"
                />
              </div>

              {/* Locality / City */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="profile-locality" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Locality / City')}
                </label>
                <input
                  id="profile-locality"
                  type="text"
                  value={editForm.city_locality}
                  onChange={(e) => setEditForm((p) => ({ ...p, city_locality: e.target.value }))}
                  placeholder="e.g. Pallikunnu, Kannur"
                  className="membership-input px-3.5"
                />
              </div>

              {/* PIN Code */}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="profile-pin" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('PIN Code')}
                </label>
                <input
                  id="profile-pin"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={editForm.pin_code}
                  onChange={(e) =>
                    setEditForm((p) => ({
                      ...p,
                      pin_code: e.target.value.replace(/\D/g, '').slice(0, 6),
                    }))
                  }
                  placeholder="670004"
                  className="membership-input px-3.5 font-mono"
                />
              </div>

              {/* Same as Present Toggle */}
              <label className="md:col-span-2 min-h-[44px] flex items-center justify-between gap-3 rounded-[14px] bg-slate-50 border border-slate-200/75 px-4 py-3 cursor-pointer select-none">
                <span className="text-[13px] font-medium text-[#334155]">
                  {t('Permanent address is the same as present address')}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editForm.sameAsPresent}
                  onClick={() =>
                    setEditForm((p) => ({ ...p, sameAsPresent: !p.sameAsPresent }))
                  }
                  className={`w-11 h-6 rounded-full p-0.5 flex items-center shrink-0 transition-colors ${
                    editForm.sameAsPresent
                      ? 'bg-[#165DF5] justify-end'
                      : 'bg-slate-300 justify-start'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-white shadow-sm" />
                </button>
              </label>

              {!editForm.sameAsPresent && (
                <div className="md:col-span-2 flex flex-col gap-1.5">
                  <label
                    htmlFor="profile-permanent-address"
                    className="text-[13px] font-semibold text-[#1E293B]"
                  >
                    {t('Permanent Address')}
                  </label>
                  <textarea
                    id="profile-permanent-address"
                    rows={2}
                    value={editForm.permanent_address}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, permanent_address: e.target.value }))
                    }
                    placeholder={t('Enter full permanent address')}
                    className="membership-textarea p-3 resize-none"
                  />
                </div>
              )}

              {/* Department Fields for Govt / Police */}
              {isGovt && (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="profile-designation"
                      className="text-[13px] font-semibold text-[#1E293B]"
                    >
                      {t('Designation / Rank')}
                    </label>
                    <input
                      id="profile-designation"
                      type="text"
                      value={editForm.designation}
                      onChange={(e) =>
                        setEditForm((p) => ({ ...p, designation: e.target.value }))
                      }
                      placeholder="e.g. Sub-Inspector of Police"
                      className="membership-input px-3.5"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="profile-office-address"
                      className="text-[13px] font-semibold text-[#1E293B]"
                    >
                      {t('Office / Station Address')}
                    </label>
                    <input
                      id="profile-office-address"
                      type="text"
                      value={editForm.office_address}
                      onChange={(e) =>
                        setEditForm((p) => ({ ...p, office_address: e.target.value }))
                      }
                      placeholder="e.g. District Police Office, South Bazaar, Kannur"
                      className="membership-input px-3.5"
                    />
                  </div>
                </>
              )}

              {/* Track Purpose */}
              <div className="md:col-span-2 flex flex-col gap-1.5">
                <label htmlFor="profile-purpose" className="text-[13px] font-semibold text-[#1E293B]">
                  {t('Synthetic Track Training Purpose')}
                </label>
                <input
                  id="profile-purpose"
                  type="text"
                  value={editForm.track_purpose}
                  onChange={(e) => setEditForm((p) => ({ ...p, track_purpose: e.target.value }))}
                  placeholder={t('e.g. Daily fitness conditioning, marathon preparation')}
                  className="membership-input px-3.5"
                />
              </div>

              {/* Registered Sportsperson Switch */}
              <label className="md:col-span-2 min-h-[44px] flex items-center justify-between gap-3 rounded-[14px] bg-slate-50 border border-slate-200/75 px-4 py-3 cursor-pointer select-none">
                <span className="text-[13px] font-medium text-[#334155]">
                  {t('Registered Sportsperson')}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editForm.is_registered_sportsperson}
                  onClick={() =>
                    setEditForm((p) => ({
                      ...p,
                      is_registered_sportsperson: !p.is_registered_sportsperson,
                    }))
                  }
                  className={`w-11 h-6 rounded-full p-0.5 flex items-center shrink-0 transition-colors ${
                    editForm.is_registered_sportsperson
                      ? 'bg-[#165DF5] justify-end'
                      : 'bg-slate-300 justify-start'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-white shadow-sm" />
                </button>
              </label>

              {editForm.is_registered_sportsperson && (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="profile-sport"
                      className="text-[13px] font-semibold text-[#1E293B]"
                    >
                      {t('Sport / Discipline')}
                    </label>
                    <input
                      id="profile-sport"
                      type="text"
                      value={editForm.sport_discipline}
                      onChange={(e) =>
                        setEditForm((p) => ({ ...p, sport_discipline: e.target.value }))
                      }
                      placeholder="e.g. Athletics"
                      className="membership-input px-3.5"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="profile-association"
                      className="text-[13px] font-semibold text-[#1E293B]"
                    >
                      {t('Association / Event Details')}
                    </label>
                    <input
                      id="profile-association"
                      type="text"
                      value={editForm.association_details}
                      onChange={(e) =>
                        setEditForm((p) => ({ ...p, association_details: e.target.value }))
                      }
                      placeholder="e.g. Kannur District Athletics Association"
                      className="membership-input px-3.5"
                    />
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setIsEditing(false);
                  setSaveError(null);
                }}
                className="btn-glass w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px]"
              >
                {t('Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="btn-primary w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-6 text-[13.5px] inline-flex items-center justify-center gap-2"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{t('Saving...')}</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>{t('Save Changes')}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[13.5px]">
            <div className="rounded-[16px] bg-slate-50/85 border border-slate-200/75 p-4 flex flex-col gap-3">
              <span className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Account Identity & Demographics')}
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <span className="block text-[11.5px] text-[#64748B]">
                    {t('Username')}
                  </span>
                  <span className="font-mono font-semibold text-[#0F172A] mt-0.5 block break-all">
                    @{user.username}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="block text-[11.5px] text-[#64748B]">
                    {t('Registered Email')}
                  </span>
                  {user.email ? (
                    <span className="font-semibold text-[#0F172A] mt-0.5 block break-all">
                      {user.email}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSaveError(null);
                        setIsEditing(true);
                      }}
                      className="text-[12.5px] font-semibold text-[#165DF5] hover:underline mt-0.5 inline-block"
                    >
                      {t('Add email')}
                    </button>
                  )}
                </div>
                <div>
                  <span className="block text-[11.5px] text-[#64748B]">{t('Gender')}</span>
                  <span className="font-semibold text-[#0F172A] mt-0.5 block">
                    {formatGenderLabel(user.gender)}
                  </span>
                </div>
                <div>
                  <span className="block text-[11.5px] text-[#64748B]">
                    {t('Date of Birth')}
                  </span>
                  <span className="font-semibold text-[#0F172A] mt-0.5 block">
                    {user.date_of_birth ? formatDate(user.date_of_birth) : t('Not provided')}
                  </span>
                </div>
                <div className="sm:col-span-2">
                  <span className="block text-[11.5px] text-[#64748B]">
                    {t("Father's or Mother's Name")}
                  </span>
                  <span className="font-medium text-[#0F172A] mt-0.5 block">
                    {user.parent_name || t('Not provided')}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-[16px] bg-slate-50/85 border border-slate-200/75 p-4 flex flex-col gap-3">
              <span className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                {t('Residential Address')}
              </span>
              <div>
                <span className="block text-[11.5px] text-[#64748B]">
                  {t('Present Address')}
                </span>
                <span className="font-medium text-[#0F172A] mt-0.5 block leading-relaxed">
                  {formattedPresentAddress || t('Not provided yet')}
                </span>
              </div>
              <div>
                <span className="block text-[11.5px] text-[#64748B]">
                  {t('Permanent Address')}
                </span>
                <span className="font-medium text-[#0F172A] mt-0.5 block leading-relaxed">
                  {user.permanent_address ||
                    formattedPresentAddress ||
                    t('Not provided yet')}
                </span>
              </div>
            </div>

            {isGovt && (
              <div className="rounded-[16px] bg-blue-50/60 border border-blue-200/75 p-4 flex flex-col gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.07em] text-[#0F50DC]">
                  <Building2 className="w-3.5 h-3.5" />
                  {t('Department / Office Details')}
                </span>
                <p className="font-semibold text-[#0F172A]">
                  {user.designation || t('Designation not provided')}
                </p>
                <p className="text-[#475569] leading-relaxed">
                  {user.office_address || t('Office address not provided')}
                </p>
              </div>
            )}

            <div
              className={`rounded-[16px] bg-slate-50/85 border border-slate-200/75 p-4 flex flex-col gap-2 ${
                isGovt ? '' : 'md:col-span-2'
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                <Sparkles className="w-3.5 h-3.5 text-[#165DF5]" />
                {t('Track Profile')}
              </span>
              <p className="font-medium text-[#0F172A]">
                {user.track_purpose || t('No track training purpose saved yet.')}
              </p>
              <p className="text-[12.5px] text-[#475569]">
                <strong>{t('Registered Sportsperson:')}</strong>{' '}
                {user.is_registered_sportsperson
                  ? `${t('Yes')}${user.sport_discipline ? ` — ${user.sport_discipline}` : ''}${
                      user.association_details ? ` (${user.association_details})` : ''
                    }`
                  : t('No')}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Active Synthetic Athletic Track Membership Progress Bar */}
      {activePass && <TrackMembershipProgressCard membership={activePass} showReceiptLink />}

      {/* Activity Snapshot & Concise Insights Summary Link */}
      <section className="rounded-[24px] bg-white/88 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
              <Activity className="w-[18px] h-[18px]" />
            </span>
            <div>
              <h2 className="font-display text-[17.5px] font-bold text-[#0F172A] leading-tight">
                {t('Booking Activity Summary')}
              </h2>
              <p className="text-[12px] text-[#64748B] mt-0.5">
                {t('Live totals from your slot reservations and passes')}
              </p>
            </div>
          </div>

          <Link
            to="/my-bookings#activity-insights"
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-full bg-[#165DF5]/10 hover:bg-[#165DF5]/15 text-[#0F50DC] text-[12.5px] font-semibold text-center transition sm:whitespace-nowrap"
          >
            <span>{t('View 6-Month Insights & Charts')}</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-[18px] bg-slate-50/90 border border-slate-200/80 p-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
              {t('Total Hours Booked')}
            </p>
            <p className="font-display text-[26px] font-extrabold text-[#0F172A] tabular-nums mt-1">
              {Number.isInteger(insights.totalHoursBooked)
                ? `${insights.totalHoursBooked}h`
                : `${insights.totalHoursBooked.toFixed(1)}h`}
            </p>
          </div>

          <div className="rounded-[18px] bg-[#165DF5]/[0.04] border border-[#165DF5]/15 p-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#475569]">
              {t('Upcoming Active')}
            </p>
            <p className="font-display text-[26px] font-extrabold text-[#165DF5] tabular-nums mt-1">
              {insights.upcomingActiveBookings}
            </p>
          </div>

          <div className="rounded-[18px] bg-emerald-50/70 border border-emerald-200/80 p-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-emerald-800/80">
              {insights.isGovtAccount
                ? t('Govt / Police Saved')
                : t('Completed Sessions')}
            </p>
            <p className="font-display text-[26px] font-extrabold text-emerald-700 tabular-nums mt-1">
              {insights.isGovtAccount
                ? `₹${insights.concessionSavedInr.toLocaleString('en-IN', {
                    maximumFractionDigits: 0,
                  })}`
                : insights.completedSessions}
            </p>
          </div>
        </div>

        {insights.venueMix.length > 0 && (
          <Link
            to="/my-bookings#activity-insights"
            className="group rounded-[16px] bg-slate-50/85 hover:bg-slate-100/80 border border-slate-200/75 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition"
          >
            <div className="flex flex-col gap-1.5 flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[#475569]">
                <span>{t('Venue Mix Preview')}</span>
                <span className="truncate text-[#64748B]">
                  {insights.venueMix
                    .slice(0, 3)
                    .map((v) => `${v.shortLabel} ${Math.round(v.percentage)}%`)
                    .join(' · ')}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200/80 overflow-hidden flex gap-[2px]">
                {insights.venueMix.map((venue) => (
                  <div
                    key={venue.facilityCode}
                    style={{
                      width: `${Math.max(4, venue.percentage)}%`,
                      backgroundColor: venue.color,
                    }}
                    className="h-full first:rounded-l-full last:rounded-r-full"
                  />
                ))}
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#165DF5] shrink-0">
              <span>{t('Full Breakdown')}</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </Link>
        )}
      </section>

      {/* Quick Actions */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Link
          to="/bookings"
          className="group rounded-[22px] bg-white/85 hover:bg-white border border-slate-200/85 p-5 shadow-sm transition hover:-translate-y-0.5 flex flex-col justify-between gap-4"
        >
          <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <CalendarPlus className="w-5 h-5" />
          </span>
          <div>
            <h3 className="font-display text-[17px] font-bold text-[#0F172A] flex items-center justify-between">
              <span>{t('Book a Facility Slot')}</span>
              <ArrowRight className="w-4 h-4 text-[#165DF5] group-hover:translate-x-0.5 transition-transform" />
            </h3>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              {t('Browse live courts & instant confirmation')}
            </p>
          </div>
        </Link>

        <Link
          to="/my-bookings"
          className="group rounded-[22px] bg-white/85 hover:bg-white border border-slate-200/85 p-5 shadow-sm transition hover:-translate-y-0.5 flex flex-col justify-between gap-4"
        >
          <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <ReceiptText className="w-5 h-5" />
          </span>
          <div>
            <h3 className="font-display text-[17px] font-bold text-[#0F172A] flex items-center justify-between">
              <span>{t('My Bookings & Receipts')}</span>
              <ArrowRight className="w-4 h-4 text-[#165DF5] group-hover:translate-x-0.5 transition-transform" />
            </h3>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              {t('Print GST fee receipts or manage slots')}
            </p>
          </div>
        </Link>

        <Link
          to={activePass ? '/membership/pass' : '/membership'}
          className="group rounded-[22px] bg-white/85 hover:bg-white border border-slate-200/85 p-5 shadow-sm transition hover:-translate-y-0.5 flex flex-col justify-between gap-4"
        >
          <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center">
            <CreditCard className="w-5 h-5" />
          </span>
          <div>
            <h3 className="font-display text-[17px] font-bold text-[#0F172A] flex items-center justify-between">
              <span>
                {activePass
                  ? t('View Track Receipt')
                  : t('Synthetic Track Pass')}
              </span>
              <ArrowRight className="w-4 h-4 text-[#165DF5] group-hover:translate-x-0.5 transition-transform" />
            </h3>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              {t('Monthly 400m athletic track access')}
            </p>
          </div>
        </Link>
      </section>

      {/* Account Security & Password Controls */}
      <section className="rounded-[24px] bg-white/90 backdrop-blur-2xl border border-slate-200/85 p-5 sm:p-6 shadow-[0_14px_36px_-18px_rgba(15,23,42,0.1)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <span className="w-10 h-10 rounded-xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </span>
          <div>
            <h2 className="font-display text-[17.5px] font-bold text-[#0F172A] leading-tight">
              {t('Password & Session Security')}
            </h2>
            <p className="text-[12.5px] text-[#64748B] mt-0.5">
              {t('Update your account password anytime. Changing your password immediately signs out other active devices.')}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setChangePasswordOpen(true)}
          className="btn-glass !h-10 px-4 text-[13.5px] inline-flex items-center gap-1.5 font-semibold text-[#165DF5] self-start sm:self-auto shrink-0"
        >
          <KeyRound className="w-4 h-4" />
          <span>{t('Change Password')}</span>
        </button>
      </section>

      {/* Privacy Notice */}
      <section className="rounded-[20px] bg-slate-50/90 border border-slate-200/85 px-5 py-4 flex items-start gap-3 text-[13px] text-[#475569]">
        <Lock className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          {t('Privacy & Minimal Data Policy: Your Kannur City Police Sports Portal account uses email/username and password sign-in only and stores only your display name, email address, account category, onboarding demographics/address, and official GST fee receipts — zero mobile OTP or government ID numbers are ever collected.')}
        </p>
      </section>

      <PasswordChangeModal
        open={changePasswordOpen}
        mandatory={false}
        onClose={() => setChangePasswordOpen(false)}
      />
    </div>
  );
}
