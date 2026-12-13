import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { IdCard } from 'lucide-react';
import {
  ApiError,
  adminApi,
  type ApiAdminMemberDirectoryItem,
  type BackendAccountStatus,
  type BackendGender,
  type BackendOnSitePaymentMethod,
  type BackendRenewalStatus,
} from '@/api/client';
import '@/styles/adminMemberships.css';
import { DitherButton } from '@/components/ui/DitherButton';
import { MaterialIcon } from '@/components/ui/MaterialIcon';
import { PageLoader } from '@/components/ui/PageLoader';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { AdminToast, type AdminToastTone } from '@/components/admin/AdminToast';
import {
  AdminUserIdCardModal,
  type AdminUserIdCardModalTarget,
} from '@/components/admin/AdminUserIdCardModal';
import { StatCard } from '@/components/admin/StatCard';
import { PaginationControls } from '@/components/ui/Pagination';
import { formatAdminMemberPassDisplay } from '@/utils/adminMappers';
import { formatIstDate } from '@/utils/istDate';
import { useAuth } from '@/context/AuthContext';
import { currentStaff } from '@/data/mockData';

type RoleFilterId = 'ALL' | 'PUBLIC' | 'GOVT_PERSONNEL';
type AccountStatusFilterId = 'ALL' | BackendAccountStatus;
type GenderFilterId = 'ALL' | BackendGender;
type RenewalFilterId = 'ALL' | BackendRenewalStatus;

const PAGE_SIZE = 10;

const ROLE_FILTERS: Array<{ id: RoleFilterId; label: string }> = [
  { id: 'ALL', label: 'All Members' },
  { id: 'PUBLIC', label: 'General Public' },
  { id: 'GOVT_PERSONNEL', label: 'Govt / Police' },
];

const STATUS_FILTERS: Array<{ id: AccountStatusFilterId; label: string }> = [
  { id: 'ALL', label: 'All Statuses' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'SUSPENDED', label: 'Suspended' },
  { id: 'BANNED', label: 'Banned' },
];

const GENDER_FILTERS: Array<{ id: GenderFilterId; label: string }> = [
  { id: 'ALL', label: 'All Genders' },
  { id: 'MALE', label: 'Male' },
  { id: 'FEMALE', label: 'Female' },
  { id: 'TRANSGENDER', label: 'Transgender' },
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatJoinedDate(isoString: string): string {
  return formatIstDate(
    isoString,
    { day: '2-digit', month: 'short', year: 'numeric' },
    'Recently joined'
  );
}

function formatDob(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  return formatIstDate(
    dateStr.slice(0, 10),
    { day: '2-digit', month: 'short', year: 'numeric' },
    dateStr
  );
}

function formatGovtVerificationBadge(status?: string | null): {
  label: string;
  className: string;
} | null {
  switch (String(status ?? '').toUpperCase()) {
    case 'APPROVED':
      return {
        label: 'PEN Verified',
        className: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80',
      };
    case 'PENDING':
      return {
        label: 'PEN Pending',
        className: 'bg-amber-50 text-amber-800 border border-amber-200/80',
      };
    case 'DECLINED':
      return {
        label: 'PEN Declined',
        className: 'bg-error-container/50 text-on-error-container border border-error/25',
      };
    default:
      return null;
  }
}

function formatInrAmount(raw?: string | number | null): string {
  const num = Number(raw ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDaysLeftLabel(daysRemaining?: number | null): string {
  const days = typeof daysRemaining === 'number' && Number.isFinite(daysRemaining) ? daysRemaining : 0;
  if (days <= 0) return 'Expires today';
  if (days === 1) return '1 day left';
  return `${days} days left`;
}

function formatGenderBadge(gender?: BackendGender | null): { label: string; className: string } {
  switch (gender) {
    case 'MALE':
      return {
        label: 'Male',
        className: 'bg-sky-50 text-sky-800 border border-sky-200/80',
      };
    case 'FEMALE':
      return {
        label: 'Female',
        className: 'bg-violet-50 text-violet-800 border border-violet-200/80',
      };
    case 'TRANSGENDER':
      return {
        label: 'Transgender',
        className: 'bg-teal-50 text-teal-800 border border-teal-200/80',
      };
    default:
      return {
        label: 'Not Set',
        className: 'bg-surface-container text-secondary border border-surface-container-high',
      };
  }
}

export default function AdminMembershipsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [members, setMembers] = useState<ApiAdminMemberDirectoryItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [summary, setSummary] = useState({
    total_members: 0,
    active_count: 0,
    public_count: 0,
    govt_count: 0,
    active_track_passes: 0,
    renewal_needed_count: 0,
    expiring_soon_count: 0,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilterId>('ALL');
  const [statusFilter, setStatusFilter] = useState<AccountStatusFilterId>('ALL');
  const [genderFilter, setGenderFilter] = useState<GenderFilterId>('ALL');
  const [renewalFilter, setRenewalFilter] = useState<RenewalFilterId>('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedMember, setSelectedMember] = useState<ApiAdminMemberDirectoryItem | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: AdminToastTone } | null>(null);
  const [statusModalTarget, setStatusModalTarget] = useState<ApiAdminMemberDirectoryItem | null>(null);
  const [nextAccountStatus, setNextAccountStatus] = useState<BackendAccountStatus>('SUSPENDED');
  const [statusReason, setStatusReason] = useState('');
  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<ApiAdminMemberDirectoryItem | null>(null);
  const [resetReason, setResetReason] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [idCardTarget, setIdCardTarget] = useState<AdminUserIdCardModalTarget | null>(null);

  const openIdCardModal = useCallback((member: ApiAdminMemberDirectoryItem) => {
    setIdCardTarget({
      userId: member.id,
      fullName: member.full_name,
      username: member.username,
      email: member.email,
      role: member.role,
      penNumber: member.penNumber ?? null,
      passCode: member.active_pass_code ?? member.membership_pass_code ?? null,
    });
  }, []);
  const [issuedTempPassword, setIssuedTempPassword] = useState<string | null>(null);
  const [copiedTempPassword, setCopiedTempPassword] = useState(false);

  // On-Site Subscription Renewal modal state
  const [renewTarget, setRenewTarget] = useState<ApiAdminMemberDirectoryItem | null>(null);
  const [renewPaymentMethod, setRenewPaymentMethod] =
    useState<BackendOnSitePaymentMethod>('UPI_ONSITE');
  const [renewReferenceNo, setRenewReferenceNo] = useState('');
  const [renewNotes, setRenewNotes] = useState('');
  const [renewSubmitting, setRenewSubmitting] = useState(false);
  const [renewError, setRenewError] = useState<string | null>(null);

  const handleUnauthorizedAdminRedirect = useCallback(
    (message?: string) => {
      setMembers([]);
      setSelectedMember(null);
      setResetTarget(null);
      setIssuedTempPassword(null);
      setRenewTarget(null);
      navigate('/login', {
        replace: true,
        state: {
          from: '/admin/members',
          sessionExpiredMessage:
            message ||
            'Your officer session expired or was signed out. Please sign in again to manage members.',
        },
      });
    },
    [navigate]
  );

  const loadMembers = useCallback(async () => {
    try {
      const res = await adminApi.listMembers();
      setSummary(res.summary);
      setMembers(res.members);
      setSelectedMember((prev) =>
        prev ? res.members.find((m) => m.id === prev.id) ?? null : null
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorizedAdminRedirect(
          'Your officer session expired or was signed out. Please sign in again to view the member directory.'
        );
        return;
      }
      setToast({
        message:
          error instanceof ApiError
            ? error.message
            : 'Unable to load registered member directory.',
        tone: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [handleUnauthorizedAdminRedirect]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (roleFilter !== 'ALL' && m.role !== roleFilter) return false;
      if (statusFilter !== 'ALL' && m.account_status !== statusFilter) return false;
      if (genderFilter !== 'ALL' && m.gender !== genderFilter) return false;
      if (renewalFilter !== 'ALL' && m.renewal_status !== renewalFilter) return false;
      if (!q) return true;
      return (
        String(m.admin_receipt_no ?? '').toLowerCase().includes(q) ||
        m.full_name.toLowerCase().includes(q) ||
        m.username.toLowerCase().includes(q) ||
        (m.email ?? '').toLowerCase().includes(q) ||
        (m.pen_number ?? m.penNumber ?? '').toLowerCase().includes(q) ||
        (m.govt_department ?? m.govtDepartment ?? '').toLowerCase().includes(q) ||
        (m.active_pass_code ?? '').toLowerCase().includes(q) ||
        (m.membership_pass_code ?? '').toLowerCase().includes(q) ||
        (m.city_locality ?? '').toLowerCase().includes(q) ||
        (m.present_address ?? '').toLowerCase().includes(q) ||
        (m.pin_code ?? '').toLowerCase().includes(q) ||
        (m.designation ?? '').toLowerCase().includes(q)
      );
    });
  }, [members, roleFilter, statusFilter, genderFilter, renewalFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredMembers.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedMembers = filteredMembers.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE
  );

  const handleResetFilters = () => {
    setSearchQuery('');
    setRoleFilter('ALL');
    setStatusFilter('ALL');
    setGenderFilter('ALL');
    setRenewalFilter('ALL');
    setCurrentPage(1);
  };

  const openRenewModal = (member: ApiAdminMemberDirectoryItem) => {
    setRenewTarget(member);
    setRenewPaymentMethod('UPI_ONSITE');
    setRenewReferenceNo('');
    setRenewNotes('');
    setRenewError(null);
  };

  const closeRenewModal = () => {
    if (renewSubmitting) return;
    setRenewTarget(null);
    setRenewReferenceNo('');
    setRenewNotes('');
    setRenewError(null);
  };

  const handleConfirmOnSiteRenewal = async () => {
    if (!renewTarget?.membership_id || renewSubmitting) return;
    setRenewSubmitting(true);
    setRenewError(null);
    try {
      const res = await adminApi.renewMembershipOnSite(renewTarget.membership_id, {
        payment_method: renewPaymentMethod,
        ...(renewReferenceNo.trim() ? { reference_no: renewReferenceNo.trim() } : {}),
        ...(renewNotes.trim() ? { notes: renewNotes.trim() } : {}),
      });
      setRenewTarget(null);
      setRenewReferenceNo('');
      setRenewNotes('');
      setToast({
        message: `Renewed ${renewTarget.full_name} (Locked Receipt #${res.renewal.admin_receipt_no}) via ${res.renewal.payment_method_label} · ${formatInrAmount(
          res.renewal.pricing_breakdown.final_total_paid
        )} · Valid until ${formatDob(res.renewal.new_valid_until) ?? res.renewal.new_valid_until}. Logged to Audit & Revenue.`,
        tone: 'success',
      });
      await loadMembers();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorizedAdminRedirect(
          'Authentication required — your officer session expired. Please sign in again to process on-site renewals.'
        );
        return;
      }
      setRenewError(
        error instanceof ApiError
          ? error.message
          : 'Unable to complete on-site renewal right now. Please try again.'
      );
    } finally {
      setRenewSubmitting(false);
    }
  };

  const openResetPasswordModal = (member: ApiAdminMemberDirectoryItem) => {
    setResetTarget(member);
    setResetReason('');
    setResetError(null);
    setIssuedTempPassword(null);
    setCopiedTempPassword(false);
  };

  const closeResetPasswordModal = () => {
    if (resetSubmitting) return;
    setResetTarget(null);
    setResetReason('');
    setResetError(null);
    setIssuedTempPassword(null);
    setCopiedTempPassword(false);
  };

  const handleConfirmDeskPasswordReset = async () => {
    if (!resetTarget || resetSubmitting) return;
    setResetSubmitting(true);
    setResetError(null);
    try {
      const res = await adminApi.resetUserPassword(resetTarget.id, resetReason);
      setIssuedTempPassword(res.temporary_password);
      setToast({
        message: `Desk password reset completed for @${resetTarget.username}. Active sessions revoked.`,
        tone: 'success',
      });
      await loadMembers();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorizedAdminRedirect(
          'Authentication required — your officer session expired or was signed out in another tab. Please sign in again to reset member passwords.'
        );
        return;
      }
      setResetError(
        error instanceof ApiError
          ? error.message
          : 'Unable to reset member password right now. Please try again.'
      );
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleCopyTempPassword = async () => {
    if (!issuedTempPassword) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(issuedTempPassword);
      } else {
        const tempInput = document.createElement('textarea');
        tempInput.value = issuedTempPassword;
        tempInput.setAttribute('readonly', '');
        tempInput.style.position = 'fixed';
        tempInput.style.opacity = '0';
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
      }
      setCopiedTempPassword(true);
      window.setTimeout(() => setCopiedTempPassword(false), 2500);
    } catch {
      // Fallback if clipboard permissions are blocked; password remains select-all in UI
    }
  };

  const openStatusModerationModal = (
    member: ApiAdminMemberDirectoryItem,
    initialStatus?: BackendAccountStatus
  ) => {
    const resolvedNext: BackendAccountStatus =
      initialStatus ?? (member.account_status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
    setStatusModalTarget(member);
    setNextAccountStatus(resolvedNext);
    setStatusReason('');
    setStatusError(null);
  };

  const closeStatusModerationModal = () => {
    if (statusSubmitting) return;
    setStatusModalTarget(null);
    setStatusReason('');
    setStatusError(null);
  };

  const handleConfirmAccountStatusChange = async () => {
    if (!statusModalTarget || statusSubmitting) return;
    const trimmedReason = statusReason.trim();
    const isRestricting = nextAccountStatus !== 'ACTIVE';

    if (isRestricting && trimmedReason.length < 3) {
      setStatusError('Please provide a clear administrative reason (at least 3 characters).');
      return;
    }

    setStatusSubmitting(true);
    setStatusError(null);
    try {
      const effectiveReason =
        trimmedReason || 'Account reactivated by Kannur City Police Sports Administration.';
      await adminApi.updateUserStatus(statusModalTarget.id, {
        account_status: nextAccountStatus,
        ban_reason: effectiveReason,
      });
      setToast({
        message: `${statusModalTarget.full_name} (@${statusModalTarget.username}) marked ${nextAccountStatus}. Logged to Audit.`,
        tone: nextAccountStatus === 'ACTIVE' ? 'success' : 'warning',
      });
      setStatusModalTarget(null);
      setStatusReason('');
      await loadMembers();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorizedAdminRedirect(
          'Authentication required — your officer session expired. Please sign in again to moderate accounts.'
        );
        return;
      }
      setStatusError(
        error instanceof ApiError
          ? error.message
          : 'Unable to update account status right now. Please try again.'
      );
    } finally {
      setStatusSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col w-full">
      <div className="relative w-full max-w-[1440px] mx-auto overflow-hidden px-4 sm:px-6 lg:px-margin-desktop py-space-lg lg:py-space-xl flex flex-col gap-space-lg lg:gap-space-xl">
        {/* Ambient Glows */}
        <div className="absolute -top-32 left-1/3 w-[600px] h-[350px] bg-primary/10 rounded-full blur-[120px] pointer-events-none -z-10" />
        <div className="absolute top-64 right-10 w-[400px] h-[250px] bg-secondary-container/30 rounded-full blur-[100px] pointer-events-none -z-10" />

        {/* 1. Page Header */}
        <AdminPageHeader
          shiftBadge="Self-Service Member Registry"
          officerLabel={user ? `${user.full_name} (@${user.username})` : currentStaff.name}
          title="Member Directory"
          groundsBadge="Kannur Armed Reserve Police Grounds"
          subtitle="Complete directory of registered public and government personnel members with demographics, residential addresses, and active pass records."
          actions={
            <>
              <Link
                to="/admin/dashboard"
                className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-surface-container-lowest text-on-surface shadow-sm hover:bg-surface-container-low font-label-primary text-label-primary font-semibold transition-all"
              >
                <MaterialIcon name="arrow_back" className="text-[18px] text-primary" />
                <span>Dashboard</span>
              </Link>
              <button
                type="button"
                onClick={loadMembers}
                className="flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary text-on-primary shadow-md shadow-primary/20 hover:bg-primary-container font-label-primary text-label-primary font-semibold transition-all"
              >
                <MaterialIcon name="refresh" className="text-[20px]" />
                <span>Refresh Directory</span>
              </button>
            </>
          }
        />

        {/* 2. Summary KPI Strip — 4 Equal-Width Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-space-md items-stretch">
          <StatCard
            label="Total Registered Members"
            value={summary.total_members}
            icon="groups"
            iconTone="primary"
          >
            <span className="font-caption text-caption text-on-surface-variant">
              Self-registered portal user accounts
            </span>
          </StatCard>

          <StatCard
            label="Active Accounts"
            value={summary.active_count}
            valueTone="primary"
            valueSuffix={
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-caption text-caption font-semibold">
                Immediate Access
              </span>
            }
            icon="verified_user"
            iconTone="secondary"
          >
            <span className="font-caption text-caption text-on-surface-variant">
              {summary.active_track_passes} active Synthetic Track pass(es)
            </span>
          </StatCard>

          <StatCard
            label="General Public"
            value={summary.public_count}
            icon="person"
            iconTone="tertiary"
          >
            <span className="font-caption text-caption text-on-surface-variant">
              Standard citizen facility access accounts
            </span>
          </StatCard>

          <StatCard
            label="Govt / Police Personnel"
            value={summary.govt_count}
            icon="local_police"
            iconTone="surface"
          >
            <span className="font-caption text-caption text-on-surface-variant">
              Departmental &amp; government employee accounts
            </span>
          </StatCard>
        </div>

        {/* 3. Member Directory Table Card */}
        <section className="bg-surface-container-lowest rounded-3xl p-space-lg shadow-sm flex flex-col gap-space-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-sm">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary-fixed flex items-center justify-center text-primary">
                <MaterialIcon name="group" className="text-[20px]" />
              </div>
              <div>
                <h2 className="font-headline-card text-headline-card text-on-surface font-semibold tracking-tight">
                  Registered Members Registry
                </h2>
                <p className="font-caption text-caption text-secondary">
                  Click any member record to view full onboarding demographics, residential address, and track profile.
                </p>
              </div>
            </div>
            <span className="self-start sm:self-auto px-3 py-1 rounded-full bg-secondary-fixed text-on-secondary-fixed font-caption text-caption font-bold">
              {filteredMembers.length} Registered Members
            </span>
          </div>

          {/* Search & Role Filter Chips */}
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-space-sm pt-1">
            <div className="relative flex-1">
              <MaterialIcon
                name="search"
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-outline text-[18px]"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search by locked receipt no. (000001), name, email, @username, PEN, pass code, locality, address, PIN, or designation..."
                className="w-full h-10 pl-10 pr-4 rounded-xl bg-surface-container-low font-label-meta text-label-meta text-on-surface placeholder:text-outline focus:outline-none focus:bg-surface-container transition-all"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0 admin-memberships-scroll">
              {ROLE_FILTERS.map((chip) => {
                const active = roleFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => {
                      setRoleFilter(chip.id);
                      setCurrentPage(1);
                    }}
                    className={
                      active
                        ? 'px-3 py-1.5 rounded-lg bg-primary text-on-primary font-label-meta text-label-meta font-medium whitespace-nowrap shadow-sm'
                        : 'px-3 py-1.5 rounded-lg bg-surface-container-low text-on-surface-variant hover:bg-surface-container font-label-meta text-label-meta font-medium whitespace-nowrap transition-colors'
                    }
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Renewal Alerts Quick Filter Pills + Gender & Status Filter Strip */}
          <div className="flex flex-col gap-2.5 pt-2 border-t border-surface-container-low">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-caption text-caption text-secondary font-semibold">
                  Subscription Alerts:
                </span>

                <button
                  type="button"
                  onClick={() => {
                    setRenewalFilter('ALL');
                    setCurrentPage(1);
                  }}
                  className={
                    renewalFilter === 'ALL'
                      ? 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900 text-white font-caption text-caption font-bold transition-colors'
                      : 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container font-caption text-caption font-semibold transition-colors'
                  }
                >
                  <span>All Subscriptions</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setRenewalFilter(
                      renewalFilter === 'RENEWAL_NEEDED' ? 'ALL' : 'RENEWAL_NEEDED'
                    );
                    setCurrentPage(1);
                  }}
                  className={
                    renewalFilter === 'RENEWAL_NEEDED'
                      ? 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#dc2626] text-white font-caption text-caption font-bold shadow-sm transition-colors'
                      : 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-50 hover:bg-red-100 text-red-800 border border-red-200/90 font-caption text-caption font-bold transition-colors'
                  }
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      renewalFilter === 'RENEWAL_NEEDED' ? 'bg-white' : 'bg-[#dc2626]'
                    }`}
                  />
                  <span>Renewal Needed</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[11px] font-bold tabular-nums ${
                      renewalFilter === 'RENEWAL_NEEDED'
                        ? 'bg-white/20 text-white'
                        : 'bg-[#dc2626] text-white'
                    }`}
                  >
                    {summary.renewal_needed_count}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setRenewalFilter(
                      renewalFilter === 'EXPIRING_SOON' ? 'ALL' : 'EXPIRING_SOON'
                    );
                    setCurrentPage(1);
                  }}
                  className={
                    renewalFilter === 'EXPIRING_SOON'
                      ? 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#d97706] text-white font-caption text-caption font-bold shadow-sm transition-colors'
                      : 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300/80 font-caption text-caption font-bold transition-colors'
                  }
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      renewalFilter === 'EXPIRING_SOON' ? 'bg-white' : 'bg-[#d97706]'
                    }`}
                  />
                  <span>Expiring Soon</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[11px] font-bold tabular-nums ${
                      renewalFilter === 'EXPIRING_SOON'
                        ? 'bg-white/20 text-white'
                        : 'bg-[#d97706] text-white'
                    }`}
                  >
                    {summary.expiring_soon_count}
                  </span>
                </button>
              </div>

              {(searchQuery ||
                roleFilter !== 'ALL' ||
                statusFilter !== 'ALL' ||
                genderFilter !== 'ALL' ||
                renewalFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="font-caption text-caption text-primary font-semibold hover:underline"
                >
                  Reset Filters
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-space-md flex-wrap">
              <div className="flex items-center gap-4 flex-wrap">
                <div className="flex items-center gap-1.5 overflow-x-auto py-1 admin-memberships-scroll">
                  <span className="font-caption text-caption text-secondary font-semibold mr-1">
                    Gender:
                  </span>
                  {GENDER_FILTERS.map((gf) => {
                    const active = genderFilter === gf.id;
                    return (
                      <button
                        key={gf.id}
                        type="button"
                        onClick={() => {
                          setGenderFilter(gf.id);
                          setCurrentPage(1);
                        }}
                        className={
                          active
                            ? 'px-2.5 py-1 rounded-full bg-primary-fixed text-on-primary-fixed font-caption text-caption font-bold whitespace-nowrap'
                            : 'px-2.5 py-1 rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container font-caption text-caption font-medium whitespace-nowrap transition-colors'
                        }
                      >
                        {gf.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto py-1 admin-memberships-scroll">
                  <span className="font-caption text-caption text-secondary font-semibold mr-1">
                    Status:
                  </span>
                  {STATUS_FILTERS.map((st) => {
                    const active = statusFilter === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setStatusFilter(st.id);
                          setCurrentPage(1);
                        }}
                        className={
                          active
                            ? 'px-2.5 py-1 rounded-full bg-secondary-fixed text-on-secondary-fixed font-caption text-caption font-bold whitespace-nowrap'
                            : 'px-2.5 py-1 rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container font-caption text-caption font-medium whitespace-nowrap transition-colors'
                        }
                      >
                        {st.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Member Rows Table */}
          <div className="overflow-x-auto rounded-2xl border border-surface-container">
            <table className="w-full text-left border-collapse min-w-[1120px]">
              <thead>
                <tr className="bg-surface-container-low text-secondary font-caption text-caption uppercase tracking-wider">
                  <th scope="col" className="py-3.5 px-4 font-semibold whitespace-nowrap">
                    Receipt No.
                  </th>
                  <th scope="col" className="py-3.5 px-4 font-semibold">
                    Member
                  </th>
                  <th scope="col" className="py-3.5 px-4 font-semibold">
                    Category &amp; Gender
                  </th>
                  <th scope="col" className="py-3.5 px-4 font-semibold">
                    Subscription &amp; Renewal Status
                  </th>
                  <th scope="col" className="py-3.5 px-4 font-semibold text-right">
                    Actions &amp; Record
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container bg-surface-container-lowest">
                {loading ? (
                  <tr>
                    <td colSpan={5}>
                      <PageLoader
                        compact
                        kind="wave"
                        caption="Loading member directory..."
                      />
                    </td>
                  </tr>
                ) : paginatedMembers.length > 0 ? (
                  paginatedMembers.map((member) => {
                    const isGovt = member.role === 'GOVT_PERSONNEL';
                    const isActive = member.account_status === 'ACTIVE';
                    const genderBadge = formatGenderBadge(member.gender);
                    const dobFormatted = formatDob(member.date_of_birth);
                    const isSelected = selectedMember?.id === member.id;
                    const passDisplay = formatAdminMemberPassDisplay(member);
                    const renewalStatus = passDisplay.renewalStatus;
                    const validUntilLabel = passDisplay.validUntilLabel;
                    const memberPen = member.pen_number ?? member.penNumber ?? null;
                    const memberDept = member.govt_department ?? member.govtDepartment ?? null;
                    const memberPenStatus =
                      member.govt_verification_status ?? member.govtVerificationStatus ?? null;
                    const penBadge = formatGovtVerificationBadge(memberPenStatus);

                    return (
                      <tr
                        key={member.id}
                        onClick={() => setSelectedMember(isSelected ? null : member)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-primary-fixed/30'
                            : renewalStatus === 'RENEWAL_NEEDED'
                              ? 'bg-red-50/35 hover:bg-red-50/60'
                              : renewalStatus === 'EXPIRING_SOON'
                                ? 'bg-amber-50/35 hover:bg-amber-50/60'
                                : 'hover:bg-surface-container-low/50'
                        }`}
                      >
                        <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                          <div
                            title="Permanent 6-digit receipt number locked to this member (Admin-only)"
                            className="inline-flex flex-col items-start gap-0.5"
                          >
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 text-white font-mono text-[12.5px] font-bold tracking-wider shadow-xs">
                              <MaterialIcon name="lock" className="text-[13px] text-slate-300" />
                              <span>{member.admin_receipt_no ?? '—'}</span>
                            </span>
                            <span className="font-caption text-[10.5px] text-secondary">
                              Locked to member
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <div
                              className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-label-meta shrink-0 ${
                                isGovt
                                  ? 'bg-primary-fixed text-primary'
                                  : 'bg-secondary-fixed text-secondary'
                              }`}
                            >
                              {getInitials(member.full_name)}
                            </div>
                            <div className="flex flex-col min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-label-primary text-label-primary font-semibold text-on-surface truncate">
                                  {member.full_name}
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full font-caption text-[10.5px] font-semibold ${
                                    isActive
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                      : 'bg-error-container/50 text-on-error-container border border-error/20'
                                  }`}
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                      isActive ? 'bg-emerald-500' : 'bg-error'
                                    }`}
                                  />
                                  {isActive ? 'Active' : member.account_status}
                                </span>
                              </div>
                              <span className="font-caption text-caption text-secondary font-mono truncate">
                                @{member.username}
                              </span>
                              {member.email && (
                                <span className="inline-flex items-center gap-1 font-caption text-[11.5px] text-secondary truncate">
                                  <MaterialIcon name="mail" className="text-[13px] text-outline shrink-0" />
                                  <span className="truncate">{member.email}</span>
                                </span>
                              )}
                              {isGovt && member.designation && (
                                <span className="font-caption text-[11px] text-primary font-medium truncate">
                                  {member.designation}
                                </span>
                              )}
                              {(memberPen || memberDept || penBadge) && (
                                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                  {memberPen && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/80 font-mono text-[10.5px] font-semibold text-slate-700">
                                      PEN {memberPen}
                                    </span>
                                  )}
                                  {penBadge && (
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold ${penBadge.className}`}
                                    >
                                      {penBadge.label}
                                    </span>
                                  )}
                                  {memberDept && (
                                    <span className="font-caption text-[11px] text-secondary truncate max-w-[180px]">
                                      {memberDept}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`px-2 py-0.5 rounded-md font-caption text-caption font-semibold ${
                                  isGovt
                                    ? 'bg-primary-fixed text-on-primary-fixed'
                                    : 'bg-surface-container text-secondary'
                                }`}
                              >
                                {isGovt ? 'Govt / Police' : 'General Public'}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-md font-caption text-caption font-semibold ${genderBadge.className}`}
                              >
                                {genderBadge.label}
                              </span>
                            </div>
                            {dobFormatted && (
                              <span className="font-caption text-[11px] text-secondary">
                                DOB: {dobFormatted}
                              </span>
                            )}
                            {(member.city_locality || member.pin_code) && (
                              <span className="font-caption text-[11px] text-secondary truncate max-w-[190px]">
                                {[member.city_locality, member.pin_code].filter(Boolean).join(' • ')}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="flex flex-col items-start gap-1">
                            {member.membership_id ? (
                              <>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {renewalStatus === 'RENEWAL_NEEDED' && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-200 font-caption text-[11px] font-bold">
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#dc2626]" />
                                      Renewal Needed
                                      {member.days_overdue > 0 ? ` (${member.days_overdue}d overdue)` : ''}
                                    </span>
                                  )}
                                  {renewalStatus === 'EXPIRING_SOON' && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300/80 font-caption text-[11px] font-bold">
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#d97706]" />
                                      Expiring Soon ({formatDaysLeftLabel(passDisplay.daysRemaining)})
                                    </span>
                                  )}
                                  {renewalStatus === 'ACTIVE' && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-caption text-[11px] font-bold">
                                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                      Active Pass
                                      {typeof passDisplay.daysRemaining === 'number'
                                        ? ` (${passDisplay.daysRemaining}d left)`
                                        : ''}
                                    </span>
                                  )}
                                  {!renewalStatus && member.membership_status === 'APPROVED_UNPAID' && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-caption text-[11px] font-bold">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                      Payment Pending
                                    </span>
                                  )}
                                  <span className="font-mono text-[11px] font-semibold text-secondary">
                                    {member.membership_pass_code}
                                  </span>
                                </div>
                                <span className="font-caption text-[12px] font-semibold text-on-surface">
                                  {passDisplay.planLabel}
                                </span>
                                <span className="font-caption text-[11px] text-secondary">
                                  {renewalStatus === 'RENEWAL_NEEDED' ? 'Expired' : 'Valid until'}:{' '}
                                  <strong className="text-on-surface">
                                    {validUntilLabel ?? '—'}
                                  </strong>{' '}
                                  · {member.confirmed_bookings_count} Booking
                                  {member.confirmed_bookings_count === 1 ? '' : 's'}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="font-label-meta text-label-meta font-semibold text-on-surface">
                                  {member.confirmed_bookings_count} Confirmed Booking
                                  {member.confirmed_bookings_count === 1 ? '' : 's'}
                                </span>
                                <span className="font-caption text-caption text-secondary">
                                  Hourly Slot Member
                                </span>
                              </>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2 justify-end flex-wrap">
                            {member.membership_id && renewalStatus === 'RENEWAL_NEEDED' && (
                              <DitherButton
                                tone="danger"
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openRenewModal(member);
                                }}
                              >
                                Renewal Needed — Renew On-Site
                              </DitherButton>
                            )}

                            {member.membership_id && renewalStatus === 'EXPIRING_SOON' && (
                              <DitherButton
                                tone="warning"
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openRenewModal(member);
                                }}
                              >
                                Expiring Soon — Renew On-Site
                              </DitherButton>
                            )}

                            {member.must_change_password && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200/80 font-caption text-[11px] font-semibold">
                                Reset Pending
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openIdCardModal(member);
                              }}
                              title={
                                member.membership_status === 'ACTIVE' ||
                                member.membership_status === 'EXPIRED'
                                  ? 'View, download, or print official Member ID Card'
                                  : 'Check ID Card status for this user'
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/10 hover:bg-primary/15 text-primary border border-primary/20 font-caption text-caption font-semibold transition-colors"
                            >
                              <IdCard className="w-3.5 h-3.5" />
                              <span>ID Card</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openResetPasswordModal(member);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100/90 text-amber-900 border border-amber-200/80 font-caption text-caption font-semibold transition-colors"
                            >
                              <MaterialIcon name="lock_reset" className="text-[15px]" />
                              <span>Reset Password</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openStatusModerationModal(member);
                              }}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-caption text-caption font-semibold transition-colors ${
                                isActive
                                  ? 'bg-rose-50 hover:bg-rose-100/90 text-rose-800 border-rose-200/80'
                                  : 'bg-emerald-50 hover:bg-emerald-100/90 text-emerald-800 border-emerald-200/80'
                              }`}
                            >
                              <MaterialIcon
                                name={isActive ? 'block' : 'verified_user'}
                                className="text-[15px]"
                              />
                              <span>{isActive ? 'Moderate' : 'Reactivate'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedMember(isSelected ? null : member);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-surface-container-low hover:bg-primary-fixed hover:text-primary text-on-surface-variant font-caption text-caption font-semibold transition-colors"
                            >
                              {isSelected ? 'Close' : 'Details'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-12 px-4 text-center font-label-primary text-label-primary text-on-surface-variant"
                    >
                      No registered members match your current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Selected Member Onboarding Record Detail Panel */}
          {selectedMember && (
            <div className="rounded-2xl bg-surface-container-low/80 border border-primary/20 p-5 sm:p-6 flex flex-col gap-5">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-surface-container-high">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-primary text-on-primary flex items-center justify-center font-bold text-[16px] shrink-0">
                    {getInitials(selectedMember.full_name)}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-headline-card text-headline-card font-bold text-on-surface">
                        {selectedMember.full_name}
                      </h3>
                      <span
                        title="Permanent 6-digit receipt number locked to this member (Admin-only)"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-slate-900 text-white font-mono text-[12px] font-bold tracking-wider"
                      >
                        <MaterialIcon name="lock" className="text-[13px] text-slate-300" />
                        <span>Receipt #{selectedMember.admin_receipt_no ?? '—'}</span>
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md font-caption text-caption font-semibold ${
                          formatGenderBadge(selectedMember.gender).className
                        }`}
                      >
                        {formatGenderBadge(selectedMember.gender).label}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-primary-fixed text-on-primary-fixed font-caption text-caption font-semibold">
                        {selectedMember.role === 'GOVT_PERSONNEL'
                          ? 'Govt / Police'
                          : 'General Public'}
                      </span>
                    </div>
                    <p className="font-caption text-caption text-secondary mt-0.5">
                      @{selectedMember.username}
                      {selectedMember.email ? ` • ${selectedMember.email}` : ''} • Joined{' '}
                      {formatJoinedDate(selectedMember.created_at)} • Locked Admin Receipt (never shown to citizen)
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {selectedMember.membership_id &&
                    selectedMember.renewal_status === 'RENEWAL_NEEDED' && (
                      <DitherButton
                        tone="danger"
                        size="sm"
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Renewal Needed — Renew On-Site
                      </DitherButton>
                    )}
                  {selectedMember.membership_id &&
                    selectedMember.renewal_status === 'EXPIRING_SOON' && (
                      <DitherButton
                        tone="warning"
                        size="sm"
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Expiring Soon — Renew On-Site
                      </DitherButton>
                    )}
                  {selectedMember.membership_id &&
                    selectedMember.renewal_status === 'ACTIVE' && (
                      <DitherButton
                        tone="primary"
                        quiet
                        size="sm"
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Renew On-Site
                      </DitherButton>
                    )}
                  <button
                    type="button"
                    onClick={() => openIdCardModal(selectedMember)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white hover:bg-primary/95 font-caption text-caption font-semibold shadow-xs transition-colors"
                  >
                    <IdCard className="w-4 h-4" />
                    <span>ID Card</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openStatusModerationModal(selectedMember)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-caption text-caption font-semibold transition-colors ${
                      selectedMember.account_status === 'ACTIVE'
                        ? 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-200/80'
                        : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200/80'
                    }`}
                  >
                    <MaterialIcon
                      name={selectedMember.account_status === 'ACTIVE' ? 'block' : 'verified_user'}
                      className="text-[16px]"
                    />
                    <span>
                      {selectedMember.account_status === 'ACTIVE'
                        ? 'Suspend / Ban'
                        : 'Reactivate Account'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openResetPasswordModal(selectedMember)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/80 font-caption text-caption font-semibold transition-colors"
                  >
                    <MaterialIcon name="lock_reset" className="text-[16px]" />
                    <span>Reset Password</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedMember(null)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-container-lowest text-secondary hover:text-on-surface font-caption text-caption font-semibold shadow-xs"
                  >
                    <MaterialIcon name="close" className="text-[16px]" />
                    <span>Close Record</span>
                  </button>
                </div>
              </div>

              {/* Subscription & Renewal Status Banner inside Detail Panel */}
              {selectedMember.membership_id && (
                <div
                  className={`rounded-xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    selectedMember.renewal_status === 'RENEWAL_NEEDED'
                      ? 'bg-red-50/90 border-red-200 text-red-950'
                      : selectedMember.renewal_status === 'EXPIRING_SOON'
                        ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                        : 'bg-emerald-50/75 border-emerald-200 text-emerald-950'
                  }`}
                >
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-caption text-[11px] font-bold uppercase tracking-wider">
                        {selectedMember.renewal_status === 'RENEWAL_NEEDED'
                          ? 'Renewal Needed (Expired)'
                          : selectedMember.renewal_status === 'EXPIRING_SOON'
                            ? `Expiring Soon · ${formatDaysLeftLabel(selectedMember.days_remaining)}`
                            : `Active Subscription · ${selectedMember.days_remaining ?? 0} days left`}
                      </span>
                      <span className="font-mono text-[11.5px] font-semibold opacity-80">
                        Pass {selectedMember.membership_pass_code}
                      </span>
                    </div>
                    <p className="text-[13px] font-semibold">
                      {selectedMember.renewal_fee_preview?.plan_label ??
                        selectedMember.membership_facility_name}{' '}
                      · {selectedMember.renewal_status === 'RENEWAL_NEEDED' ? 'Expired' : 'Valid until'}{' '}
                      {formatDob(selectedMember.valid_until) ?? '—'}
                    </p>
                    {selectedMember.renewal_fee_preview && (
                      <p className="text-[12px] opacity-85">
                        On-site renewal extends to{' '}
                        <strong>
                          {formatDob(selectedMember.renewal_fee_preview.projected_valid_until)}
                        </strong>{' '}
                        · Official Fee:{' '}
                        <strong>
                          {formatInrAmount(
                            selectedMember.renewal_fee_preview.pricing_breakdown.final_total_paid
                          )}
                        </strong>{' '}
                        (Receipt #{selectedMember.admin_receipt_no} stays locked)
                      </p>
                    )}
                  </div>
                  <div className="shrink-0">
                    {selectedMember.renewal_status === 'RENEWAL_NEEDED' ? (
                      <DitherButton
                        tone="danger"
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Renew On-Site
                      </DitherButton>
                    ) : selectedMember.renewal_status === 'EXPIRING_SOON' ? (
                      <DitherButton
                        tone="warning"
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Renew On-Site
                      </DitherButton>
                    ) : (
                      <DitherButton
                        tone="primary"
                        quiet
                        onClick={() => openRenewModal(selectedMember)}
                      >
                        Renew Early On-Site
                      </DitherButton>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
                {/* Demographics */}
                <div className="rounded-xl bg-surface-container-lowest p-4 flex flex-col gap-2 shadow-xs">
                  <span className="font-caption text-caption font-bold uppercase tracking-wider text-primary">
                    Account &amp; Personal Demographics
                  </span>
                  <div>
                    <span className="text-secondary block text-[11px]">
                      Locked Admin Receipt No. (Admin-Only)
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-mono font-bold text-on-surface mt-0.5">
                      <MaterialIcon name="lock" className="text-[14px] text-primary" />
                      <span>{selectedMember.admin_receipt_no ?? '—'}</span>
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">Registered Email</span>
                    <span className="font-semibold text-on-surface break-all">
                      {selectedMember.email ?? 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">Gender</span>
                    <span className="font-semibold text-on-surface">
                      {formatGenderBadge(selectedMember.gender).label}
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">Date of Birth</span>
                    <span className="font-semibold text-on-surface">
                      {formatDob(selectedMember.date_of_birth) ?? 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">
                      Father&apos;s / Mother&apos;s Name
                    </span>
                    <span className="font-medium text-on-surface">
                      {selectedMember.parent_name ?? 'Not provided'}
                    </span>
                  </div>
                </div>

                {/* Residential Address */}
                <div className="rounded-xl bg-surface-container-lowest p-4 flex flex-col gap-2 shadow-xs">
                  <span className="font-caption text-caption font-bold uppercase tracking-wider text-primary">
                    Residential Address
                  </span>
                  <div>
                    <span className="text-secondary block text-[11px]">Present Address</span>
                    <span className="font-medium text-on-surface leading-snug block">
                      {[
                        selectedMember.present_address,
                        selectedMember.city_locality,
                        selectedMember.pin_code ? `PIN ${selectedMember.pin_code}` : null,
                      ]
                        .filter(Boolean)
                        .join(', ') || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">Permanent Address</span>
                    <span className="font-medium text-on-surface leading-snug block">
                      {selectedMember.permanent_address ?? 'Not provided'}
                    </span>
                  </div>
                </div>

                {/* Track & Department Profile */}
                <div className="rounded-xl bg-surface-container-lowest p-4 flex flex-col gap-2 shadow-xs">
                  <span className="font-caption text-caption font-bold uppercase tracking-wider text-primary">
                    {selectedMember.role === 'GOVT_PERSONNEL'
                      ? 'Department & Track Profile'
                      : 'Track & Athletic Profile'}
                  </span>
                  {(selectedMember.role === 'GOVT_PERSONNEL' ||
                    selectedMember.pen_number ||
                    selectedMember.penNumber ||
                    selectedMember.govt_department ||
                    selectedMember.govtDepartment ||
                    (selectedMember.govt_verification_status ??
                      selectedMember.govtVerificationStatus) !== 'NONE') && (
                    <div className="rounded-lg bg-surface-container-low/80 border border-surface-container p-2.5 flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono text-[12px] font-bold text-on-surface">
                          PEN:{' '}
                          {selectedMember.pen_number ?? selectedMember.penNumber ?? 'Not provided'}
                        </span>
                        {formatGovtVerificationBadge(
                          selectedMember.govt_verification_status ??
                            selectedMember.govtVerificationStatus
                        ) && (
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold ${
                              formatGovtVerificationBadge(
                                selectedMember.govt_verification_status ??
                                  selectedMember.govtVerificationStatus
                              )!.className
                            }`}
                          >
                            {
                              formatGovtVerificationBadge(
                                selectedMember.govt_verification_status ??
                                  selectedMember.govtVerificationStatus
                              )!.label
                            }
                          </span>
                        )}
                      </div>
                      {(selectedMember.govt_department ?? selectedMember.govtDepartment) && (
                        <span className="text-[12px] text-secondary block">
                          Department: {selectedMember.govt_department ?? selectedMember.govtDepartment}
                        </span>
                      )}
                      {selectedMember.designation && (
                        <span className="font-semibold text-on-surface text-[12.5px] block">
                          {selectedMember.designation}
                        </span>
                      )}
                      {selectedMember.office_address && (
                        <span className="text-secondary text-[12px] block">
                          {selectedMember.office_address}
                        </span>
                      )}
                    </div>
                  )}
                  <div>
                    <span className="text-secondary block text-[11px]">Track Purpose</span>
                    <span className="font-medium text-on-surface block">
                      {selectedMember.track_purpose ?? 'Not specified'}
                    </span>
                  </div>
                  <div>
                    <span className="text-secondary block text-[11px]">
                      Registered Sportsperson
                    </span>
                    <span className="font-medium text-on-surface block">
                      {selectedMember.is_registered_sportsperson
                        ? `Yes — ${selectedMember.sport_discipline ?? 'Unspecified'}${
                            selectedMember.association_details
                              ? ` (${selectedMember.association_details})`
                              : ''
                          }`
                        : 'No'}
                    </span>
                  </div>
                  {selectedMember.active_pass_code && (
                    <div className="pt-1 border-t border-surface-container">
                      <span className="text-secondary block text-[11px]">Active Pass</span>
                      <span className="font-mono font-bold text-primary">
                        {selectedMember.active_pass_code}
                      </span>
                      {selectedMember.active_pass_plan && (
                        <span className="text-secondary text-[11.5px] block">
                          {selectedMember.active_pass_plan}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Pagination Footer */}
          <PaginationControls
            currentPage={safePage}
            totalPages={totalPages}
            totalItems={filteredMembers.length}
            pageSize={PAGE_SIZE}
            itemLabel={`matching members (${members.length} total)`}
            onPageChange={setCurrentPage}
          />
        </section>
      </div>

      {/* Admin On-Site Subscription Renewal Modal (Department UPI / Cash) */}
      {renewTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="onsite-renewal-modal-title"
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
        >
          <div
            className="absolute inset-0 bg-slate-900/50 backdrop-blur-[5px]"
            onClick={closeRenewModal}
          />
          <div className="relative z-10 w-full max-w-[540px] max-h-[92vh] overflow-y-auto rounded-3xl bg-white border border-slate-200/90 p-6 sm:p-7 shadow-[0_24px_60px_-14px_rgba(15,23,42,0.32)] flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
                    renewTarget.renewal_status === 'RENEWAL_NEEDED'
                      ? 'bg-red-50 border-red-200 text-[#dc2626]'
                      : renewTarget.renewal_status === 'EXPIRING_SOON'
                        ? 'bg-amber-50 border-amber-200 text-[#d97706]'
                        : 'bg-primary-fixed border-primary/20 text-primary'
                  }`}
                >
                  <MaterialIcon name="autorenew" className="text-[24px]" />
                </div>
                <div>
                  <h3
                    id="onsite-renewal-modal-title"
                    className="font-headline-card text-headline-card font-bold text-on-surface"
                  >
                    On-Site Subscription Renewal
                  </h3>
                  <p className="font-caption text-caption text-secondary">
                    {renewTarget.full_name} (<span className="font-mono">@{renewTarget.username}</span>)
                    {renewTarget.email ? ` • ${renewTarget.email}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={renewSubmitting}
                onClick={closeRenewModal}
                aria-label="Close renewal modal"
                className="w-8 h-8 rounded-full bg-surface-container-low hover:bg-surface-container text-secondary flex items-center justify-center transition-colors"
              >
                <MaterialIcon name="close" className="text-[18px]" />
              </button>
            </div>

            {/* Locked 6-Digit Receipt No. Banner */}
            <div className="rounded-2xl bg-slate-900 text-white px-4 py-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                  <MaterialIcon name="lock" className="text-[17px] text-emerald-300" />
                </span>
                <div className="min-w-0">
                  <span className="block text-[10.5px] uppercase tracking-wider text-slate-300 font-semibold">
                    Locked Member Receipt No. (Admin-Only)
                  </span>
                  <span className="block text-[12px] text-slate-200">
                    Stays permanently locked to this member · Zero duplicate records created
                  </span>
                </div>
              </div>
              <span className="px-3 py-1 rounded-xl bg-white/15 font-mono text-[16px] font-bold tracking-widest text-emerald-300 shrink-0">
                #{renewTarget.admin_receipt_no ?? '—'}
              </span>
            </div>

            {/* Plan, Validity Window & Official Fee + GST Breakdown */}
            <div className="rounded-2xl bg-surface-container-low p-4 flex flex-col gap-3 text-[13px]">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-surface-container-high">
                <div>
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-secondary">
                    Existing Subscription
                  </span>
                  <span className="font-bold text-on-surface text-[14px]">
                    {renewTarget.renewal_fee_preview?.plan_label ??
                      renewTarget.membership_facility_name ??
                      'Facility Subscription'}
                  </span>
                </div>
                <span className="font-mono text-[12px] font-bold px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-primary">
                  {renewTarget.membership_pass_code}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-white border border-slate-200/80 px-3 py-2">
                  <span className="block text-[11px] text-secondary">
                    {renewTarget.renewal_status === 'RENEWAL_NEEDED'
                      ? 'Expired Validity'
                      : 'Current Valid Until'}
                  </span>
                  <span
                    className={`font-bold text-[13.5px] ${
                      renewTarget.renewal_status === 'RENEWAL_NEEDED'
                        ? 'text-[#dc2626]'
                        : 'text-on-surface'
                    }`}
                  >
                    {formatDob(
                      renewTarget.renewal_fee_preview?.current_valid_until ??
                        renewTarget.valid_until
                    ) ?? '—'}
                  </span>
                </div>
                <div className="rounded-xl bg-emerald-50/80 border border-emerald-200 px-3 py-2">
                  <span className="block text-[11px] text-emerald-800 font-medium">
                    New Valid Until (+{renewTarget.renewal_fee_preview?.duration_months ?? renewTarget.membership_duration_months ?? 6} mo)
                  </span>
                  <span className="font-bold text-[13.5px] text-emerald-900">
                    {formatDob(renewTarget.renewal_fee_preview?.projected_valid_until) ?? 'Calculated on submit'}
                  </span>
                </div>
              </div>

              {renewTarget.renewal_fee_preview && (
                <div className="rounded-xl bg-white border border-slate-200/80 p-3 flex flex-col gap-1.5 tabular-nums text-[12.5px]">
                  <div className="flex items-center justify-between text-secondary">
                    <span>Standard Plan Fee</span>
                    <span className="font-semibold text-on-surface">
                      {formatInrAmount(renewTarget.renewal_fee_preview.pricing_breakdown.base_fee)}
                    </span>
                  </div>
                  {Number(renewTarget.renewal_fee_preview.pricing_breakdown.concession_discount) > 0 && (
                    <div className="flex items-center justify-between text-emerald-700">
                      <span>
                        {renewTarget.renewal_fee_preview.is_police_waiver
                          ? 'Serving / Retired Police Waiver (100%)'
                          : `Govt Concession (${renewTarget.renewal_fee_preview.pricing_breakdown.concession_percent}%)`}
                      </span>
                      <span className="font-semibold">
                        −{formatInrAmount(renewTarget.renewal_fee_preview.pricing_breakdown.concession_discount)}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-secondary">
                    <span>Taxable Subtotal</span>
                    <span className="font-semibold text-on-surface">
                      {formatInrAmount(
                        renewTarget.renewal_fee_preview.pricing_breakdown.taxable_subtotal
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-secondary">
                    <span>
                      GST ({renewTarget.renewal_fee_preview.pricing_breakdown.gst_rate}%{' '}
                      {renewTarget.renewal_fee_preview.gst_mode === 'INCLUSIVE'
                        ? 'Inclusive'
                        : 'Exclusive'}
                      )
                    </span>
                    <span className="font-semibold text-on-surface">
                      +{formatInrAmount(renewTarget.renewal_fee_preview.pricing_breakdown.gst_amount)}
                    </span>
                  </div>
                  {renewTarget.renewal_fee_preview.facility_code === 'BADMINTON_COURT' && (
                    <div className="flex items-center justify-between text-emerald-700">
                      <span>Admission Fee (No duplicate fee on renewal)</span>
                      <span className="font-semibold">₹0.00</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2 mt-1 border-t border-slate-200 text-[14px] font-extrabold text-on-surface">
                    <span>Official Renewal Total</span>
                    <span className="text-primary">
                      {formatInrAmount(
                        renewTarget.renewal_fee_preview.pricing_breakdown.final_total_paid
                      )}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* On-Site Payment Mode Toggle */}
            <div className="flex flex-col gap-2">
              <span className="font-caption text-caption font-bold text-on-surface">
                On-Site Payment Mode
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setRenewPaymentMethod('UPI_ONSITE')}
                  className={`p-3 rounded-2xl border text-left transition-all flex items-center gap-2.5 ${
                    renewPaymentMethod === 'UPI_ONSITE'
                      ? 'bg-primary-fixed/60 border-primary text-on-surface shadow-xs'
                      : 'bg-surface-container-low border-transparent text-secondary hover:bg-surface-container'
                  }`}
                >
                  <MaterialIcon
                    name="qr_code_2"
                    className={`text-[22px] shrink-0 ${
                      renewPaymentMethod === 'UPI_ONSITE' ? 'text-primary' : 'text-outline'
                    }`}
                  />
                  <div>
                    <span className="block text-[13px] font-bold leading-tight">
                      Department UPI
                    </span>
                    <span className="block text-[11px] opacity-80">On-Site QR Scan</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setRenewPaymentMethod('CASH')}
                  className={`p-3 rounded-2xl border text-left transition-all flex items-center gap-2.5 ${
                    renewPaymentMethod === 'CASH'
                      ? 'bg-primary-fixed/60 border-primary text-on-surface shadow-xs'
                      : 'bg-surface-container-low border-transparent text-secondary hover:bg-surface-container'
                  }`}
                >
                  <MaterialIcon
                    name="payments"
                    className={`text-[22px] shrink-0 ${
                      renewPaymentMethod === 'CASH' ? 'text-primary' : 'text-outline'
                    }`}
                  />
                  <div>
                    <span className="block text-[13px] font-bold leading-tight">
                      Cash (Counter)
                    </span>
                    <span className="block text-[11px] opacity-80">Sports Complex Desk</span>
                  </div>
                </button>
              </div>
            </div>

            {/* Optional UPI Ref / Note */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="onsite-renew-ref"
                  className="font-caption text-caption font-semibold text-on-surface"
                >
                  {renewPaymentMethod === 'UPI_ONSITE'
                    ? 'UPI Transaction Ref (optional)'
                    : 'Counter Voucher / Ref (optional)'}
                </label>
                <input
                  id="onsite-renew-ref"
                  type="text"
                  maxLength={120}
                  value={renewReferenceNo}
                  onChange={(e) => setRenewReferenceNo(e.target.value)}
                  placeholder={
                    renewPaymentMethod === 'UPI_ONSITE'
                      ? 'e.g. UTR429812345678'
                      : 'e.g. CASH-DESK-042'
                  }
                  className="w-full h-10 px-3.5 rounded-xl bg-surface-container-low text-[13px] text-on-surface placeholder:text-outline focus:outline-none focus:bg-surface-container transition-colors"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="onsite-renew-notes"
                  className="font-caption text-caption font-semibold text-on-surface"
                >
                  Desk Note (optional)
                </label>
                <input
                  id="onsite-renew-notes"
                  type="text"
                  maxLength={500}
                  value={renewNotes}
                  onChange={(e) => setRenewNotes(e.target.value)}
                  placeholder="e.g. Collected at morning counter"
                  className="w-full h-10 px-3.5 rounded-xl bg-surface-container-low text-[13px] text-on-surface placeholder:text-outline focus:outline-none focus:bg-surface-container transition-colors"
                />
              </div>
            </div>

            {renewError && (
              <div
                role="alert"
                className="rounded-xl bg-error-container/50 border border-error/25 px-3.5 py-2.5 text-[12.5px] font-medium text-on-error-container"
              >
                {renewError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={renewSubmitting}
                onClick={closeRenewModal}
                className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-label-primary text-label-primary font-semibold transition-colors"
              >
                Cancel
              </button>
              <DitherButton
                tone={
                  renewTarget.renewal_status === 'RENEWAL_NEEDED'
                    ? 'danger'
                    : renewTarget.renewal_status === 'EXPIRING_SOON'
                      ? 'warning'
                      : 'primary'
                }
                disabled={renewSubmitting}
                onClick={handleConfirmOnSiteRenewal}
                className="text-[13.5px]"
              >
                {renewSubmitting
                  ? 'Processing Renewal...'
                  : `Confirm ${
                      renewPaymentMethod === 'UPI_ONSITE' ? 'Department UPI' : 'Cash'
                    } Renewal`}
              </DitherButton>
            </div>
          </div>
        </div>
      )}

      {/* Admin Desk Password Reset Confirmation & One-Time Display Modal */}
      {resetTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="desk-reset-modal-title"
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
        >
          <div
            className="absolute inset-0 bg-slate-900/45 backdrop-blur-[5px]"
            onClick={closeResetPasswordModal}
          />
          <div className="relative z-10 w-full max-w-[490px] rounded-3xl bg-white border border-slate-200/90 p-6 sm:p-7 shadow-[0_24px_60px_-14px_rgba(15,23,42,0.3)] flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0">
                  <MaterialIcon name="lock_reset" className="text-[24px]" />
                </div>
                <div>
                  <h3
                    id="desk-reset-modal-title"
                    className="font-headline-card text-headline-card font-bold text-on-surface"
                  >
                    {issuedTempPassword ? 'One-Time Temporary Password' : 'Confirm Desk Password Reset'}
                  </h3>
                  <p className="font-caption text-caption text-secondary">
                    {resetTarget.full_name} (<span className="font-mono">@{resetTarget.username}</span>)
                  </p>
                  {resetTarget.email && (
                    <p className="font-caption text-[11.5px] text-secondary inline-flex items-center gap-1 mt-0.5">
                      <MaterialIcon name="mail" className="text-[13px] text-outline shrink-0" />
                      <span>{resetTarget.email}</span>
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={resetSubmitting}
                onClick={closeResetPasswordModal}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full bg-surface-container-low hover:bg-surface-container text-secondary flex items-center justify-center transition-colors"
              >
                <MaterialIcon name="close" className="text-[18px]" />
              </button>
            </div>

            {issuedTempPassword ? (
              <div className="flex flex-col gap-4">
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 px-4 py-3.5 text-[13px] text-amber-950 leading-relaxed font-medium">
                  <strong>Desk Handover Instructions:</strong> Share this one-time temporary
                  password securely with <strong>{resetTarget.full_name}</strong>. They can sign in
                  using{' '}
                  <code className="font-mono font-bold">@{resetTarget.username}</code>
                  {resetTarget.email ? (
                    <>
                      {' '}
                      or <code className="font-mono font-bold">{resetTarget.email}</code>
                    </>
                  ) : null}{' '}
                  and will be required to choose a personal password immediately. This code will
                  not be shown again.
                </div>

                <div className="rounded-2xl bg-slate-900 text-white px-5 py-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                      One-Time Temporary Password
                    </span>
                    <code className="block font-mono text-[22px] font-bold tracking-wider text-emerald-300 mt-0.5 select-all">
                      {issuedTempPassword}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyTempPassword}
                    className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shrink-0 transition"
                  >
                    <MaterialIcon
                      name={copiedTempPassword ? 'check' : 'content_copy'}
                      className="text-[16px]"
                    />
                    <span>{copiedTempPassword ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <p className="font-caption text-caption text-secondary">
                  All previous active sessions for <strong>@{resetTarget.username}</strong> have
                  been revoked immediately, and an immutable <code>ADMIN_PASSWORD_RESET</code>{' '}
                  record has been appended to the Audit Log.
                </p>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={closeResetPasswordModal}
                    className="px-5 py-2.5 rounded-xl bg-primary text-on-primary font-label-primary text-label-primary font-semibold hover:bg-primary-container transition-colors"
                  >
                    Done &amp; Clear from Screen
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="rounded-2xl bg-surface-container-low p-4 text-[13px] text-on-surface-variant leading-relaxed">
                  Issuing a desk password reset for{' '}
                  <strong className="text-on-surface">{resetTarget.full_name}</strong> (
                  <code className="font-mono text-on-surface">@{resetTarget.username}</code>
                  {resetTarget.email ? (
                    <>
                      {' '}
                      • <span className="font-medium text-on-surface">{resetTarget.email}</span>
                    </>
                  ) : null}
                  ) will:
                  <ul className="list-disc pl-5 mt-2 space-y-1">
                    <li>Generate a cryptographically random one-time temporary password (<code>KCP-XXXX-XXXX</code>).</li>
                    <li>Immediately revoke all active login sessions for this member.</li>
                    <li>Require the member to set a new personal password upon next sign-in.</li>
                    <li>Record an immutable officer entry in the Audit Log.</li>
                  </ul>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="desk-reset-reason"
                    className="font-caption text-caption font-semibold text-on-surface"
                  >
                    Desk Verification Note (optional)
                  </label>
                  <input
                    id="desk-reset-reason"
                    type="text"
                    maxLength={500}
                    value={resetReason}
                    onChange={(e) => setResetReason(e.target.value)}
                    placeholder="e.g. Member verified in person at Sports Cell office desk"
                    className="w-full h-10 px-3.5 rounded-xl bg-surface-container-low text-[13px] text-on-surface placeholder:text-outline focus:outline-none focus:bg-surface-container transition-colors"
                  />
                </div>

                {resetError && (
                  <div
                    role="alert"
                    className="rounded-xl bg-error-container/50 border border-error/25 px-3.5 py-2.5 text-[12.5px] font-medium text-on-error-container"
                  >
                    {resetError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={resetSubmitting}
                    onClick={closeResetPasswordModal}
                    className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-label-primary text-label-primary font-semibold transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={resetSubmitting}
                    onClick={handleConfirmDeskPasswordReset}
                    className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-label-primary text-label-primary font-semibold inline-flex items-center gap-2 transition-colors disabled:opacity-60"
                  >
                    <MaterialIcon name="lock_reset" className="text-[18px]" />
                    <span>{resetSubmitting ? 'Resetting...' : 'Reset Password'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Account Status Moderation Modal (Suspend / Ban / Reactivate) */}
      {statusModalTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-moderation-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-lg rounded-3xl bg-surface-container-lowest border border-surface-container-high shadow-2xl p-6 flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200/80 font-caption text-[11px] font-bold uppercase tracking-wider mb-2">
                  <MaterialIcon name="admin_panel_settings" className="text-[14px]" />
                  Account Status Moderation
                </span>
                <h3
                  id="account-moderation-modal-title"
                  className="font-headline-card text-headline-card font-bold text-on-surface"
                >
                  {statusModalTarget.account_status === 'ACTIVE'
                    ? `Restrict @${statusModalTarget.username}?`
                    : `Reactivate @${statusModalTarget.username}?`}
                </h3>
                <p className="font-caption text-caption text-secondary mt-0.5">
                  {statusModalTarget.full_name} • Current status:{' '}
                  <strong className="text-on-surface">{statusModalTarget.account_status}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={statusSubmitting}
                onClick={closeStatusModerationModal}
                className="p-1.5 rounded-lg hover:bg-surface-container text-secondary"
                aria-label="Close moderation dialog"
              >
                <MaterialIcon name="close" className="text-[20px]" />
              </button>
            </div>

            {statusModalTarget.account_status === 'ACTIVE' && (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setNextAccountStatus('SUSPENDED')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    nextAccountStatus === 'SUSPENDED'
                      ? 'bg-amber-50 border-amber-400 text-amber-950 shadow-xs'
                      : 'bg-surface-container-low border-surface-container text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <p className="font-label-primary text-[13px] font-bold">Suspend</p>
                  <p className="font-caption text-[11px] opacity-85 mt-0.5">
                    Temporary login &amp; gate hold
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setNextAccountStatus('BANNED')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    nextAccountStatus === 'BANNED'
                      ? 'bg-rose-50 border-rose-400 text-rose-950 shadow-xs'
                      : 'bg-surface-container-low border-surface-container text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <p className="font-label-primary text-[13px] font-bold">Ban</p>
                  <p className="font-caption text-[11px] opacity-85 mt-0.5">
                    Permanent access revocation
                  </p>
                </button>
              </div>
            )}

            <div>
              <label
                htmlFor="moderation-reason-input"
                className="block font-caption text-caption font-semibold text-secondary mb-1.5"
              >
                {nextAccountStatus === 'ACTIVE'
                  ? 'Reactivation Note (Optional)'
                  : 'Reason for Restriction (Required)'}
              </label>
              <input
                id="moderation-reason-input"
                type="text"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder={
                  nextAccountStatus === 'ACTIVE'
                    ? 'e.g. Verified clearance from Sports Administration'
                    : 'e.g. Repeated no-shows / disciplinary violation'
                }
                className="w-full h-10 px-3.5 rounded-xl bg-surface-container-low text-[13px] text-on-surface placeholder:text-outline focus:outline-none focus:bg-surface-container transition-colors"
              />
            </div>

            {statusError && (
              <div
                role="alert"
                className="rounded-xl bg-error-container/50 border border-error/25 px-3.5 py-2.5 text-[12.5px] font-medium text-on-error-container"
              >
                {statusError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={statusSubmitting}
                onClick={closeStatusModerationModal}
                className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-label-primary text-label-primary font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={statusSubmitting}
                onClick={handleConfirmAccountStatusChange}
                className={`px-5 py-2.5 rounded-xl text-white font-label-primary text-label-primary font-semibold inline-flex items-center gap-2 transition-colors disabled:opacity-60 ${
                  nextAccountStatus === 'ACTIVE'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : nextAccountStatus === 'BANNED'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                <MaterialIcon
                  name={nextAccountStatus === 'ACTIVE' ? 'verified_user' : 'block'}
                  className="text-[18px]"
                />
                <span>
                  {statusSubmitting
                    ? 'Updating...'
                    : nextAccountStatus === 'ACTIVE'
                      ? 'Confirm Reactivation'
                      : nextAccountStatus === 'BANNED'
                        ? 'Confirm Ban'
                        : 'Confirm Suspension'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Official Admin Member ID Card Preview, Download & Print Modal */}
      <AdminUserIdCardModal
        target={idCardTarget}
        onClose={() => setIdCardTarget(null)}
      />

      <AdminToast
        message={toast?.message ?? null}
        tone={toast?.tone}
        onDismiss={() => setToast(null)}
      />
    </div>
  );
}
