import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  IdCard,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  adminApi,
  type ApiAdminOfficerApprovalItem,
  type BackendGovtVerificationStatus,
} from '@/api/client';
import {
  AdminUserIdCardModal,
  type AdminUserIdCardModalTarget,
} from '@/components/admin/AdminUserIdCardModal';
import { PaginationControls } from '@/components/ui/Pagination';

type ApprovalFilterTab = 'PENDING' | 'APPROVED' | 'DECLINED';

const PAGE_SIZE = 10;

const QUICK_DECLINE_REASONS = [
  'Invalid PEN number',
  'PEN not found in Kerala Police / SPARK records',
  'Name does not match official PEN record',
  'Duplicate or non-government account request',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'KP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatIstDateTime(isoString?: string | null): string {
  if (!isoString) return 'Not recorded';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  const formatted = dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
  return `${formatted} IST`;
}

function getStatusBadgeMeta(status: BackendGovtVerificationStatus) {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Approved',
        className: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80',
        dotClass: 'bg-emerald-500',
      };
    case 'DECLINED':
      return {
        label: 'Declined',
        className: 'bg-rose-50 text-rose-700 border border-rose-200/80',
        dotClass: 'bg-rose-500',
      };
    case 'PENDING':
    default:
      return {
        label: 'Pending',
        className: 'bg-amber-50 text-amber-800 border border-amber-200/80',
        dotClass: 'bg-amber-500',
      };
  }
}

interface OfficerApprovalsPanelProps {
  onPendingCountChange: (count: number) => void;
  onActionSuccess?: (message: string) => void;
}

/**
 * Staff Admin "Officer Approvals" tab content.
 * Lists Kerala Govt / Police PEN verification requests with status filters
 * (`Pending`, `Approved`, `Declined`), highlighted monospace PEN badges,
 * instant Approve, Decline-with-reason modal, and Revoke controls.
 */
export function OfficerApprovalsPanel({
  onPendingCountChange,
  onActionSuccess,
}: OfficerApprovalsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<ApprovalFilterTab>('PENDING');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [approvals, setApprovals] = useState<ApiAdminOfficerApprovalItem[]>([]);
  const [counts, setCounts] = useState({
    pending: 0,
    approved: 0,
    declined: 0,
    total: 0,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actioningUserId, setActioningUserId] = useState<string | null>(null);

  // Decline modal state
  const [declineTarget, setDeclineTarget] = useState<ApiAdminOfficerApprovalItem | null>(null);
  const [declineNote, setDeclineNote] = useState('');
  const [declineSubmitting, setDeclineSubmitting] = useState(false);
  const [declineError, setDeclineError] = useState<string | null>(null);

  // Revoke modal state
  const [revokeTarget, setRevokeTarget] = useState<ApiAdminOfficerApprovalItem | null>(null);
  const [revokeMode, setRevokeMode] = useState<'NONE' | 'DECLINED'>('NONE');
  const [revokeNote, setRevokeNote] = useState('');
  const [revokeSubmitting, setRevokeSubmitting] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  // Admin ID card preview modal state
  const [idCardTarget, setIdCardTarget] = useState<AdminUserIdCardModalTarget | null>(null);

  const fetchApprovals = useCallback(
    async (targetStatus: ApprovalFilterTab, opts?: { silent?: boolean }) => {
      if (!opts?.silent) setRefreshing(true);
      setErrorMessage(null);
      try {
        const res = await adminApi.listApprovals({ status: targetStatus });
        setApprovals(res.approvals);
        setCounts(res.counts);
        onPendingCountChange(res.pendingCount);
      } catch (err) {
        setErrorMessage(
          err instanceof ApiError
            ? err.message
            : 'Unable to load officer PEN verification requests.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onPendingCountChange]
  );

  useEffect(() => {
    void fetchApprovals(statusFilter);
  }, [statusFilter, fetchApprovals]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return approvals;
    return approvals.filter(
      (item) =>
        item.full_name.toLowerCase().includes(q) ||
        item.username.toLowerCase().includes(q) ||
        (item.email ?? '').toLowerCase().includes(q) ||
        (item.penNumber ?? '').toLowerCase().includes(q) ||
        (item.govtDepartment ?? '').toLowerCase().includes(q)
    );
  }, [approvals, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(
    () => filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRows, safePage]
  );

  const handleApprove = async (officer: ApiAdminOfficerApprovalItem) => {
    if (actioningUserId) return;
    setActioningUserId(officer.id);
    setErrorMessage(null);
    try {
      const res = await adminApi.approveOfficer(officer.id);
      // Immediately update local table & badges without full page reload
      setApprovals((prev) =>
        statusFilter === 'APPROVED'
          ? [res.user, ...prev.filter((row) => row.id !== officer.id)]
          : prev.filter((row) => row.id !== officer.id)
      );
      setCounts((prev) => ({
        ...prev,
        pending: res.pendingCount,
        approved:
          officer.govtVerificationStatus === 'APPROVED' ? prev.approved : prev.approved + 1,
        declined:
          officer.govtVerificationStatus === 'DECLINED'
            ? Math.max(0, prev.declined - 1)
            : prev.declined,
      }));
      onPendingCountChange(res.pendingCount);
      onActionSuccess?.(
        `Approved ${officer.full_name} (PEN ${officer.penNumber ?? 'N/A'}) — Govt / Police portal access unlocked immediately.`
      );
      void fetchApprovals(statusFilter, { silent: true });
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : 'Unable to approve officer account right now.'
      );
    } finally {
      setActioningUserId(null);
    }
  };

  const openDeclineModal = (officer: ApiAdminOfficerApprovalItem) => {
    setDeclineTarget(officer);
    setDeclineNote('');
    setDeclineError(null);
  };

  const closeDeclineModal = () => {
    if (declineSubmitting) return;
    setDeclineTarget(null);
    setDeclineNote('');
    setDeclineError(null);
  };

  const handleConfirmDecline = async () => {
    if (!declineTarget || declineSubmitting) return;
    setDeclineSubmitting(true);
    setDeclineError(null);
    try {
      const cleanNote = declineNote.trim() || undefined;
      const res = await adminApi.declineOfficer(declineTarget.id, { note: cleanNote });
      setApprovals((prev) => prev.filter((row) => row.id !== declineTarget.id));
      onPendingCountChange(res.pendingCount);
      onActionSuccess?.(
        `Declined PEN verification for ${declineTarget.full_name}${cleanNote ? ` (${cleanNote})` : ''}.`
      );
      setDeclineTarget(null);
      setDeclineNote('');
      void fetchApprovals(statusFilter, { silent: true });
    } catch (err) {
      setDeclineError(
        err instanceof ApiError
          ? err.message
          : 'Unable to decline officer verification right now.'
      );
    } finally {
      setDeclineSubmitting(false);
    }
  };

  const openRevokeModal = (
    officer: ApiAdminOfficerApprovalItem,
    defaultMode: 'NONE' | 'DECLINED' = 'NONE'
  ) => {
    setRevokeTarget(officer);
    setRevokeMode(defaultMode);
    setRevokeNote('');
    setRevokeError(null);
  };

  const closeRevokeModal = () => {
    if (revokeSubmitting) return;
    setRevokeTarget(null);
    setRevokeNote('');
    setRevokeError(null);
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || revokeSubmitting) return;
    setRevokeSubmitting(true);
    setRevokeError(null);
    try {
      const cleanNote = revokeNote.trim() || undefined;
      const res = await adminApi.revokeOfficer(revokeTarget.id, {
        targetStatus: revokeMode,
        note: cleanNote,
      });
      setApprovals((prev) => prev.filter((row) => row.id !== revokeTarget.id));
      onPendingCountChange(res.pendingCount);
      onActionSuccess?.(
        revokeMode === 'NONE'
          ? `Moved ${revokeTarget.full_name} back to General Public (standard tariffs).`
          : `Revoked Govt / Police approval for ${revokeTarget.full_name} and marked as Declined.`
      );
      setRevokeTarget(null);
      setRevokeNote('');
      void fetchApprovals(statusFilter, { silent: true });
    } catch (err) {
      setRevokeError(
        err instanceof ApiError
          ? err.message
          : 'Unable to revoke officer verification right now.'
      );
    } finally {
      setRevokeSubmitting(false);
    }
  };

  const filterPills: Array<{ id: ApprovalFilterTab; label: string; count: number }> = [
    { id: 'PENDING', label: 'Pending', count: counts.pending },
    { id: 'APPROVED', label: 'Approved', count: counts.approved },
    { id: 'DECLINED', label: 'Declined', count: counts.declined },
  ];

  return (
    <section
      aria-labelledby="officer-approvals-heading"
      className="admin-animate-enter admin-surface-card rounded-[26px] p-6 sm:p-7 flex flex-col gap-5"
    >
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-200/80 flex items-center justify-center text-[#165DF5] shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
          <div>
            <h2
              id="officer-approvals-heading"
              className="font-display text-[20px] font-bold text-[#0F172A] tracking-[-0.02em] leading-snug"
            >
              Officer PEN Verification Approvals
            </h2>
            <p className="text-[13px] text-[#64748B] mt-0.5">
              Cross-check Kerala Govt / SPARK 6-digit PEN numbers before unlocking Govt / Police
              tariffs and booking access.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchApprovals(statusFilter)}
          disabled={refreshing}
          className="admin-btn-secondary px-3.5 self-start md:self-auto inline-flex items-center gap-1.5 text-[13px] text-[#475569]"
        >
          <RefreshCw
            className={`w-4 h-4 text-[#165DF5] ${refreshing ? 'animate-spin' : ''}`}
          />
          <span>Refresh Queue</span>
        </button>
      </div>

      {/* Filter Pills + Search Bar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter officer approval status"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100/90 border border-slate-200/80 self-start"
        >
          {filterPills.map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setStatusFilter(pill.id);
                  setCurrentPage(1);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-2 transition-all duration-150 ${
                  active
                    ? 'bg-[#165DF5] text-white shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A] hover:bg-white/75'
                }`}
              >
                <span>{pill.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums leading-none ${
                    active
                      ? 'bg-white/20 text-white'
                      : pill.id === 'PENDING' && pill.count > 0
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-200/80 text-[#475569]'
                  }`}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8] pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Search officer name, email, PEN number, or station..."
            className="w-full h-10 pl-10 pr-4 rounded-xl bg-slate-50/90 border border-slate-200/90 text-[13.5px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#165DF5] focus:ring-4 focus:ring-[#165DF5]/10 transition-all"
          />
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl bg-red-50 border border-red-200/80 px-4 py-3 text-[13px] text-[#B91C1C] font-medium"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Approvals Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-200/85 bg-white">
        <table className="w-full text-left border-collapse min-w-[760px]">
          <thead>
            <tr className="bg-slate-50/90 border-b border-slate-200/80 text-[#64748B] text-[11px] font-bold uppercase tracking-[0.07em]">
              <th scope="col" className="py-3.5 px-5">
                Officer Name &amp; Email
              </th>
              <th scope="col" className="py-3.5 px-4">
                PEN Number
              </th>
              <th scope="col" className="py-3.5 px-4">
                Police Station / Department &amp; Submitted (IST)
              </th>
              <th scope="col" className="py-3.5 px-4">
                Status
              </th>
              <th scope="col" className="py-3.5 px-5 text-right">
                Actions
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={5} className="py-14 px-5 text-center text-[#64748B]">
                  <div className="inline-flex items-center gap-2 text-[14px] font-medium">
                    <Loader2 className="w-4 h-4 animate-spin text-[#165DF5]" />
                    <span>Loading verification queue...</span>
                  </div>
                </td>
              </tr>
            ) : paginatedRows.length > 0 ? (
              paginatedRows.map((row, idx) => {
                const badge = getStatusBadgeMeta(row.govtVerificationStatus);
                const isBusy = actioningUserId === row.id;

                return (
                  <tr
                    key={row.id}
                    style={{ animationDelay: `${Math.min(idx * 40, 240)}ms` }}
                    className="admin-row-enter admin-table-row"
                  >
                    {/* Officer Name & Email */}
                    <td className="py-4 px-5">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-blue-100/90 text-[#0F50DC] ring-1 ring-blue-200 flex items-center justify-center font-display font-bold text-[12.5px] shrink-0">
                          {getInitials(row.full_name)}
                        </div>
                        <div className="flex flex-col min-w-0">
                          <span className="text-[14px] font-semibold text-[#0F172A] truncate leading-snug">
                            {row.full_name}
                          </span>
                          <span className="text-[12px] text-[#64748B] truncate mt-0.5">
                            {row.email || 'No email'} ·{' '}
                            <span className="font-mono text-[11.5px]">@{row.username}</span>
                          </span>
                        </div>
                      </div>
                    </td>

                    {/* PEN Number (highlighted monospace badge) */}
                    <td className="py-4 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-blue-50 border border-blue-200/85 font-mono text-[13.5px] font-bold tracking-wider text-[#0F50DC] shadow-[0_1px_2px_rgba(22,93,245,0.08)]">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#165DF5]" />
                        {row.penNumber || '—'}
                      </span>
                    </td>

                    {/* Department & Submitted Date (IST) */}
                    <td className="py-4 px-4">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#1E293B] truncate max-w-[260px]">
                          <Building2 className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                          <span className="truncate">
                            {row.govtDepartment || 'Not specified'}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-[12px] text-[#64748B] tabular-nums">
                          <Clock className="w-3 h-3 text-[#94A3B8] shrink-0" />
                          {formatIstDateTime(row.govtSubmittedAt ?? row.created_at)}
                        </span>
                      </div>
                    </td>

                    {/* Status Badge + Optional Review Note */}
                    <td className="py-4 px-4">
                      <div className="flex flex-col items-start gap-1">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold whitespace-nowrap ${badge.className}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                          {badge.label}
                        </span>
                        {row.govtReviewNote && (
                          <span
                            title={row.govtReviewNote}
                            className="text-[11.5px] text-[#64748B] max-w-[200px] truncate"
                          >
                            Note: {row.govtReviewNote}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Actions */}
                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        {row.govtVerificationStatus === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApprove(row)}
                              className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                              )}
                              <span>Approve</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openDeclineModal(row)}
                              className="h-9 px-3.5 rounded-xl bg-white hover:bg-red-50 border border-red-200 text-[#DC2626] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>
                          </>
                        )}

                        {row.govtVerificationStatus === 'APPROVED' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openRevokeModal(row, 'NONE')}
                            className="h-9 px-3.5 rounded-xl bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-300 text-[#475569] hover:text-amber-800 text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Revoke</span>
                          </button>
                        )}

                        {row.govtVerificationStatus === 'DECLINED' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApprove(row)}
                              className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              <span>Approve</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openRevokeModal(row, 'NONE')}
                              className="h-9 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-[#475569] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Move to Public</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setIdCardTarget({
                              userId: row.id,
                              fullName: row.full_name,
                              username: row.username,
                              email: row.email,
                              role: row.role,
                              penNumber: row.penNumber,
                            })
                          }
                          title="View, download, or print this user's official ID Card"
                          className="h-9 px-3 rounded-xl bg-[#165DF5]/10 hover:bg-[#165DF5]/15 border border-[#165DF5]/20 text-[#0F50DC] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition"
                        >
                          <IdCard className="w-3.5 h-3.5" />
                          <span>ID Card</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={5} className="py-14 px-5 text-center">
                  <div className="flex flex-col items-center gap-2 text-[#64748B]">
                    <div className="w-11 h-11 rounded-2xl bg-slate-100 flex items-center justify-center text-[#94A3B8]">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <p className="text-[14.5px] font-semibold text-[#1E293B]">
                      {statusFilter === 'PENDING'
                        ? 'No pending PEN verification requests'
                        : statusFilter === 'APPROVED'
                          ? 'No approved officer accounts match this filter'
                          : 'No declined verification requests found'}
                    </p>
                    <p className="text-[12.5px] text-[#64748B] max-w-sm">
                      {statusFilter === 'PENDING'
                        ? 'New Govt / Police signups will appear here automatically for PEN verification.'
                        : 'Try switching status tabs or clearing the search filter.'}
                    </p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Footer count summary */}
      <div className="pt-2 flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-[#64748B]">
        {totalPages <= 1 ? (
          <span className="tabular-nums">
            Showing <strong className="text-[#0F172A]">{filteredRows.length}</strong>{' '}
            {statusFilter.toLowerCase()} record{filteredRows.length === 1 ? '' : 's'}
          </span>
        ) : (
          <span className="tabular-nums">
            <strong className="text-[#0F172A]">{filteredRows.length}</strong>{' '}
            {statusFilter.toLowerCase()} record{filteredRows.length === 1 ? '' : 's'} in view
          </span>
        )}
        <span className="tabular-nums">
          Queue totals: <strong className="text-amber-700">{counts.pending} Pending</strong> ·{' '}
          <strong className="text-emerald-700">{counts.approved} Approved</strong> ·{' '}
          <strong className="text-rose-700">{counts.declined} Declined</strong>
        </span>
      </div>

      <PaginationControls
        currentPage={safePage}
        totalPages={totalPages}
        totalItems={filteredRows.length}
        pageSize={PAGE_SIZE}
        itemLabel={`${statusFilter.toLowerCase()} record${filteredRows.length === 1 ? '' : 's'}`}
        onPageChange={setCurrentPage}
      />

      {/* Decline Reason Prompt Modal */}
      {declineTarget &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="decline-officer-modal-title"
            className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          >
            <div
              className="admin-backdrop-enter absolute inset-0 bg-slate-950/45 backdrop-blur-sm"
              onClick={closeDeclineModal}
            />
            <div className="admin-modal-enter admin-glass-modal relative z-10 w-full max-w-[460px] rounded-[24px] p-6 text-[#0F172A]">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-red-50 border border-red-200/80 text-[#DC2626] flex items-center justify-center shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="decline-officer-modal-title"
                      className="font-display text-[18px] font-bold text-[#0F172A]"
                    >
                      Decline PEN Verification
                    </h3>
                    <p className="text-[12.5px] text-[#64748B] mt-0.5">
                      {declineTarget.full_name} · PEN{' '}
                      <span className="font-mono font-semibold text-[#0F172A]">
                        {declineTarget.penNumber || '—'}
                      </span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeDeclineModal}
                  disabled={declineSubmitting}
                  aria-label="Close modal"
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-[#475569] flex items-center justify-center transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4">
                <p className="text-[12px] font-semibold text-[#475569] mb-2">
                  Quick decline reasons (optional)
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_DECLINE_REASONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setDeclineNote(preset)}
                      className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition ${
                        declineNote === preset
                          ? 'bg-red-50 border-red-300 text-[#B91C1C]'
                          : 'bg-white border-slate-200 text-[#475569] hover:border-slate-300'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4">
                <label
                  htmlFor="decline-reason-note"
                  className="block text-[12.5px] font-semibold text-[#1E293B] mb-1.5"
                >
                  Verification Note / Reason (shown to applicant)
                </label>
                <textarea
                  id="decline-reason-note"
                  rows={3}
                  maxLength={500}
                  value={declineNote}
                  onChange={(e) => setDeclineNote(e.target.value)}
                  placeholder="e.g. Invalid PEN number — please re-enter your 6-digit SPARK PEN."
                  className="w-full rounded-xl bg-white border border-slate-200 px-3.5 py-2.5 text-[13.5px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#DC2626] focus:ring-4 focus:ring-red-500/10 transition"
                />
              </div>

              {declineError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-[12.5px] text-[#B91C1C] font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                  <span>{declineError}</span>
                </div>
              )}

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={closeDeclineModal}
                  disabled={declineSubmitting}
                  className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#334155] text-[13px] font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmDecline()}
                  disabled={declineSubmitting}
                  className="h-10 px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[13px] font-semibold inline-flex items-center gap-2 shadow-sm transition disabled:opacity-50"
                >
                  {declineSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Declining...</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4" />
                      <span>Confirm Decline</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Revoke / Status Change Prompt Modal */}
      {revokeTarget &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="revoke-officer-modal-title"
            className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          >
            <div
              className="admin-backdrop-enter absolute inset-0 bg-slate-950/45 backdrop-blur-sm"
              onClick={closeRevokeModal}
            />
            <div className="admin-modal-enter admin-glass-modal relative z-10 w-full max-w-[460px] rounded-[24px] p-6 text-[#0F172A]">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0">
                    <RotateCcw className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="revoke-officer-modal-title"
                      className="font-display text-[18px] font-bold text-[#0F172A]"
                    >
                      Revoke Govt / Police Status
                    </h3>
                    <p className="text-[12.5px] text-[#64748B] mt-0.5">
                      {revokeTarget.full_name} (@{revokeTarget.username})
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeRevokeModal}
                  disabled={revokeSubmitting}
                  aria-label="Close modal"
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-[#475569] flex items-center justify-center transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRevokeMode('NONE')}
                  className={`p-3 rounded-xl border text-left transition ${
                    revokeMode === 'NONE'
                      ? 'bg-blue-50/80 border-[#165DF5] ring-2 ring-[#165DF5]/15'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <p className="text-[13px] font-bold text-[#0F172A]">Move to Public</p>
                  <p className="text-[11.5px] text-[#64748B] mt-0.5">
                    Reverts to General Public tariffs with immediate access.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setRevokeMode('DECLINED')}
                  className={`p-3 rounded-xl border text-left transition ${
                    revokeMode === 'DECLINED'
                      ? 'bg-red-50/80 border-[#DC2626] ring-2 ring-red-500/15'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <p className="text-[13px] font-bold text-[#0F172A]">Mark Declined</p>
                  <p className="text-[11.5px] text-[#64748B] mt-0.5">
                    Locks bookings until PEN is re-verified.
                  </p>
                </button>
              </div>

              <div className="mt-4">
                <label
                  htmlFor="revoke-reason-note"
                  className="block text-[12.5px] font-semibold text-[#1E293B] mb-1.5"
                >
                  Audit / Review Note (optional)
                </label>
                <textarea
                  id="revoke-reason-note"
                  rows={2}
                  maxLength={500}
                  value={revokeNote}
                  onChange={(e) => setRevokeNote(e.target.value)}
                  placeholder="e.g. Verified transfer / reverting to General Public category"
                  className="w-full rounded-xl bg-white border border-slate-200 px-3.5 py-2 text-[13.5px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#165DF5] focus:ring-4 focus:ring-[#165DF5]/10 transition"
                />
              </div>

              {revokeError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-[12.5px] text-[#B91C1C] font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                  <span>{revokeError}</span>
                </div>
              )}

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={closeRevokeModal}
                  disabled={revokeSubmitting}
                  className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#334155] text-[13px] font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmRevoke()}
                  disabled={revokeSubmitting}
                  className={`h-10 px-4 rounded-xl text-white text-[13px] font-semibold inline-flex items-center gap-2 shadow-sm transition disabled:opacity-50 ${
                    revokeMode === 'DECLINED'
                      ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                      : 'bg-[#165DF5] hover:bg-[#0F50DC]'
                  }`}
                >
                  {revokeSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Updating...</span>
                    </>
                  ) : (
                    <span>
                      {revokeMode === 'NONE' ? 'Move to Public' : 'Mark as Declined'}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Official Admin Member ID Card Preview, Download & Print Modal */}
      <AdminUserIdCardModal
        target={idCardTarget}
        onClose={() => setIdCardTarget(null)}
      />
    </section>
  );
}

export default OfficerApprovalsPanel;
