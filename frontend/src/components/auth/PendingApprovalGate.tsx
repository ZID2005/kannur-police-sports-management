import { type FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Hash,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { ApiError, usersApi } from '@/api/client';
import { DotMatrix } from '@/components/ui/DotMatrix';
import { useAuth } from '@/context/AuthContext';
import { formatIstTime } from '@/utils/istDate';
import './pending-approval-gate.css';

const PEN_NUMBER_REGEX = /^\d{6}$/;

/**
 * Full-viewport approval gate rendered via React Portal into `document.body`
 * whenever a logged-in non-admin user has `govtVerificationStatus === 'PENDING'`
 * or `'DECLINED'`. Cleanly blocks interaction with the background portal until
 * Kannur City Police Administration approves the officer's PEN or the user switches
 * to General Public access.
 */
export function PendingApprovalGate() {
  const { user, refreshUser, logout } = useAuth();
  const navigate = useNavigate();

  const status = user?.govtVerificationStatus;
  const isGateActive = Boolean(
    user &&
      user.role !== 'STAFF_ADMIN' &&
      (status === 'PENDING' || status === 'DECLINED')
  );

  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<{
    tone: 'info' | 'success' | 'error';
    message: string;
  } | null>(null);

  // Declined state inline resubmit form
  const [penInput, setPenInput] = useState('');
  const [departmentInput, setDepartmentInput] = useState('');
  const [submittingResubmit, setSubmittingResubmit] = useState(false);
  const [switchingPublic, setSwitchingPublic] = useState(false);
  const [confirmingSwitchPublic, setConfirmingSwitchPublic] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [editingPendingPen, setEditingPendingPen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isGateActive) return;
    setPenInput(user?.penNumber ?? '');
    setDepartmentInput(user?.govtDepartment ?? '');
    setEditingPendingPen(false);
    setConfirmingSwitchPublic(false);
    setFormError(null);
    setStatusFeedback(null);
  }, [isGateActive, status, user?.penNumber, user?.govtDepartment]);

  // Prevent background scrolling while the approval gate overlay is open
  useEffect(() => {
    if (!isGateActive) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isGateActive]);

  if (!isGateActive || !user || typeof document === 'undefined') {
    return null;
  }

  const isDeclined = status === 'DECLINED';

  const handleCheckStatus = async () => {
    if (checkingStatus) return;
    setCheckingStatus(true);
    setStatusFeedback(null);
    try {
      const refreshed = await refreshUser();
      if (!refreshed) {
        navigate('/login', { replace: true });
        return;
      }
      if (refreshed.govtVerificationStatus === 'PENDING') {
        const checkedAt = formatIstTime(new Date(), {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: true,
        });
        setStatusFeedback({
          tone: 'info',
          message: `Still under review by Kannur City Police Administration. Last checked at ${checkedAt} IST.`,
        });
      } else if (refreshed.govtVerificationStatus === 'APPROVED') {
        setStatusFeedback({
          tone: 'success',
          message: 'Verification approved! Unlocking the sports portal...',
        });
      }
    } catch (err) {
      setStatusFeedback({
        tone: 'error',
        message:
          err instanceof ApiError
            ? err.message
            : 'Unable to check approval status right now. Please try again shortly.',
      });
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleResubmitPen = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingResubmit) return;

    const cleanPen = penInput.trim();
    if (!PEN_NUMBER_REGEX.test(cleanPen)) {
      setFormError(
        'Please enter a valid 6-digit Kerala Govt / SPARK Permanent Employee Number.'
      );
      return;
    }

    setSubmittingResubmit(true);
    setFormError(null);
    setStatusFeedback(null);

    try {
      await usersApi.resubmitPen({
        penNumber: cleanPen,
        govtDepartment: departmentInput.trim() || null,
      });
      await refreshUser();
      if (!isDeclined) {
        setEditingPendingPen(false);
        setStatusFeedback({
          tone: 'success',
          message: `PEN details updated to ${cleanPen} and resubmitted for Admin verification.`,
        });
      }
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Unable to resubmit PEN details right now. Please try again.'
      );
    } finally {
      setSubmittingResubmit(false);
    }
  };

  const handleSwitchToPublic = async () => {
    if (switchingPublic) return;
    setSwitchingPublic(true);
    setFormError(null);
    setStatusFeedback(null);

    try {
      await usersApi.switchToPublic();
      setConfirmingSwitchPublic(false);
      await refreshUser();
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Unable to switch account category right now. Please try again.'
      );
    } finally {
      setSwitchingPublic(false);
    }
  };

  const renderSwitchPublicConfirmation = () => (
    <div
      role="alertdialog"
      aria-labelledby="confirm-switch-public-title"
      className="w-full rounded-2xl bg-amber-50/90 border border-amber-200/90 p-3.5 sm:p-4 text-left flex flex-col gap-3"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p id="confirm-switch-public-title" className="text-[13px] font-bold text-[#0F172A]">
            Switch to General Public account?
          </p>
          <p className="text-[12px] text-[#475569] mt-0.5 leading-relaxed">
            This removes Govt / Police concession eligibility and unlocks immediate portal access at standard General Public tariffs.
          </p>
        </div>
      </div>
      <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
        <button
          type="button"
          disabled={switchingPublic}
          onClick={() => setConfirmingSwitchPublic(false)}
          className="btn-glass min-h-[44px] !h-auto py-2 px-4 text-[13px] flex-1"
        >
          Keep Pending
        </button>
        <button
          type="button"
          disabled={switchingPublic}
          onClick={handleSwitchToPublic}
          className="btn-primary min-h-[44px] !h-auto py-2 px-4 text-[13px] flex-1 inline-flex items-center justify-center gap-2"
        >
          {switchingPublic ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>Switching...</span>
            </>
          ) : (
            <>
              <Users className="w-4 h-4 shrink-0" />
              <span>Confirm Switch</span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pen-verification-gate-title"
      className="pen-gate-backdrop fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-md flex items-center justify-center p-4 sm:p-6 overflow-y-auto"
    >
      <div
        className="pen-gate-card relative w-full max-w-[490px] rounded-[28px] p-6 sm:p-8 text-[#0F172A] shadow-[0_32px_72px_-16px_rgba(15,23,42,0.38)] my-auto"
        style={{
          background: 'rgba(255, 255, 255, 0.97)',
          backdropFilter: 'blur(36px)',
          WebkitBackdropFilter: 'blur(36px)',
          border: '1px solid rgba(255, 255, 255, 0.95)',
        }}
      >
        {!isDeclined ? (
          /* ====================== PENDING VERIFICATION VIEW ====================== */
          <div className="flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-2xl bg-blue-50/90 border border-blue-200/80 flex items-center justify-center shadow-[0_10px_24px_-8px_rgba(22,93,245,0.22)]">
              <DotMatrix
                kind="think"
                size={24}
                color="#165df5"
                label="Verification in progress"
              />
            </div>

            <span className="pen-gate-text-reveal pen-gate-delay-1 mt-4 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200/80 text-amber-800 text-[11.5px] font-bold tracking-wide uppercase">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse motion-reduce:animate-none" />
              Pending Admin Verification
            </span>

            <h2
              id="pen-verification-gate-title"
              className="pen-gate-text-reveal pen-gate-delay-1 font-display text-[23px] sm:text-[25px] font-bold text-[#0F172A] tracking-[-0.02em] leading-tight mt-3"
            >
              Profile Verification in Progress
            </h2>

            <p className="pen-gate-text-reveal pen-gate-delay-2 text-[14px] text-[#475569] leading-relaxed mt-2.5 max-w-[410px]">
              Kannur City Police Administration is verifying your Govt / Police PEN details.
              Once approved, court bookings and 6-month synthetic track membership will unlock
              automatically.
            </p>

            {/* Submitted PEN & Department Summary */}
            <div className="pen-gate-text-reveal pen-gate-delay-2 w-full mt-5 rounded-2xl bg-slate-50/90 border border-slate-200/85 px-4 py-3.5 text-left">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-[#64748B]">
                  <ShieldCheck className="w-4 h-4 text-[#165DF5]" />
                  <span>Submitted PEN Number</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200/85 font-mono text-[13.5px] font-bold tracking-wider text-[#0F50DC]">
                    {user.penNumber || 'Not provided'}
                  </span>
                  <button
                    type="button"
                    disabled={checkingStatus || submittingResubmit || switchingPublic || signingOut}
                    onClick={() => {
                      setEditingPendingPen((prev) => {
                        const next = !prev;
                        if (next) {
                          setPenInput(user.penNumber ?? '');
                          setDepartmentInput(user.govtDepartment ?? '');
                        }
                        setFormError(null);
                        setStatusFeedback(null);
                        return next;
                      });
                    }}
                    className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50 border border-slate-200 hover:border-blue-200 text-[12px] font-semibold text-[#165DF5] transition disabled:opacity-50"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0" />
                    <span>{editingPendingPen ? 'Cancel' : 'Edit PEN'}</span>
                  </button>
                </div>
              </div>

              {user.govtDepartment && (
                <div className="mt-2.5 pt-2.5 border-t border-slate-200/75 flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="text-[#64748B] font-medium shrink-0">Station / Unit</span>
                  <span className="font-semibold text-[#1E293B] text-right truncate">
                    {user.govtDepartment}
                  </span>
                </div>
              )}

              <div className="mt-2.5 pt-2.5 border-t border-slate-200/75 flex items-center justify-between gap-3 text-[12.5px]">
                <span className="text-[#64748B] font-medium shrink-0">Account</span>
                <span className="font-semibold text-[#1E293B] text-right truncate">
                  {user.full_name} (@{user.username})
                </span>
              </div>
            </div>

            {/* Inline Edit PEN Form for mistyped PEN while PENDING */}
            {editingPendingPen && (
              <form
                onSubmit={handleResubmitPen}
                className="w-full mt-4 rounded-2xl bg-blue-50/60 border border-blue-200/80 p-4 flex flex-col gap-3 text-left"
                noValidate
              >
                <div className="flex flex-col">
                  <label
                    htmlFor="pending-edit-pen-number"
                    className="text-[12.5px] font-semibold text-[#1E293B] mb-1"
                  >
                    Update 6-Digit PEN Number <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <Hash
                      className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                      strokeWidth={1.9}
                    />
                    <input
                      id="pending-edit-pen-number"
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      placeholder="e.g. 482915"
                      value={penInput}
                      onChange={(e) => {
                        const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setPenInput(digitsOnly);
                        if (formError) setFormError(null);
                      }}
                      className="auth-input !h-[44px] sm:!h-[42px] pl-9 pr-3 w-full font-mono tracking-wider text-[16px] sm:text-[14px]"
                    />
                  </div>
                </div>

                <div className="flex flex-col">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="pending-edit-govt-department"
                      className="text-[12.5px] font-semibold text-[#1E293B]"
                    >
                      Police Station / Department
                    </label>
                    <span className="text-[11px] text-[#94A3B8]">Optional</span>
                  </div>
                  <div className="relative flex items-center">
                    <Building2
                      className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                      strokeWidth={1.9}
                    />
                    <input
                      id="pending-edit-govt-department"
                      type="text"
                      maxLength={200}
                      placeholder="e.g. Kannur Town Police Station"
                      value={departmentInput}
                      onChange={(e) => {
                        setDepartmentInput(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      className="auth-input !h-[44px] sm:!h-[42px] text-[16px] sm:text-[13.5px] pl-9 pr-3 w-full"
                    />
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-0.5">
                  <button
                    type="submit"
                    disabled={submittingResubmit || checkingStatus || switchingPublic || signingOut}
                    className="btn-primary min-h-[44px] !h-auto py-2 sm:flex-1 px-4 inline-flex items-center justify-center gap-2 text-[13px]"
                  >
                    {submittingResubmit ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span>Saving PEN...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5 shrink-0" />
                        <span>Save &amp; Update PEN</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={submittingResubmit}
                    onClick={() => {
                      setEditingPendingPen(false);
                      setFormError(null);
                    }}
                    className="btn-glass min-h-[44px] !h-auto py-2 px-4 text-[13px]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {formError && (
              <div
                role="alert"
                className="w-full mt-4 flex items-start gap-2 rounded-xl bg-red-50 border border-red-200/80 px-3.5 py-2.5 text-[12.5px] text-[#B91C1C] font-medium text-left"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                <span>{formError}</span>
              </div>
            )}

            {/* Live Check Status Feedback */}
            {statusFeedback && (
              <div
                role="status"
                className={`w-full mt-4 flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-[12.5px] font-medium text-left border ${
                  statusFeedback.tone === 'success'
                    ? 'bg-emerald-50 border-emerald-200/80 text-emerald-800'
                    : statusFeedback.tone === 'error'
                      ? 'bg-red-50 border-red-200/80 text-[#B91C1C]'
                      : 'bg-blue-50/80 border-blue-200/80 text-[#1E3A8A]'
                }`}
              >
                {statusFeedback.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : statusFeedback.tone === 'error' ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#165DF5]" />
                )}
                <span>{statusFeedback.message}</span>
              </div>
            )}

            {/* Primary Actions */}
            <div className="pen-gate-text-reveal pen-gate-delay-3 w-full mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleCheckStatus}
                disabled={checkingStatus || submittingResubmit || switchingPublic || signingOut}
                className="btn-primary !h-11 w-full px-5 inline-flex items-center justify-center gap-2 text-[13.5px]"
              >
                {checkingStatus ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Checking Status...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4" />
                    <span>Check Approval Status</span>
                  </>
                )}
              </button>

              {confirmingSwitchPublic ? (
                renderSwitchPublicConfirmation()
              ) : (
                <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setConfirmingSwitchPublic(true)}
                    disabled={switchingPublic || checkingStatus || submittingResubmit || signingOut}
                    className="btn-glass min-h-[44px] !h-auto py-2 flex-1 px-4 inline-flex items-center justify-center gap-2 text-[13px] text-[#0F172A]"
                  >
                    <Users className="w-4 h-4 text-[#165DF5] shrink-0" />
                    <span>Switch to General Public</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={signingOut || checkingStatus || submittingResubmit || switchingPublic}
                    className="btn-glass min-h-[44px] !h-auto py-2 px-4 inline-flex items-center justify-center gap-1.5 text-[13px] text-[#475569] hover:text-[#DC2626] hover:border-red-200"
                  >
                    {signingOut ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : (
                      <LogOut className="w-4 h-4 shrink-0" />
                    )}
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* ====================== DECLINED VERIFICATION VIEW ====================== */
          <div className="flex flex-col">
            <div className="flex flex-col items-center text-center">
              <div className="w-14 h-14 rounded-2xl bg-red-50 border border-red-200/80 text-[#DC2626] flex items-center justify-center shadow-sm">
                <ShieldAlert className="w-7 h-7" />
              </div>

              <span className="pen-gate-text-reveal pen-gate-delay-1 mt-3.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-50 border border-red-200/80 text-[#B91C1C] text-[11.5px] font-bold tracking-wide uppercase">
                Verification Declined
              </span>

              <h2
                id="pen-verification-gate-title"
                className="pen-gate-text-reveal pen-gate-delay-1 font-display text-[22px] sm:text-[24px] font-bold text-[#0F172A] tracking-[-0.02em] leading-tight mt-2.5"
              >
                PEN Verification Not Approved
              </h2>

              <p className="pen-gate-text-reveal pen-gate-delay-2 text-[13.5px] text-[#475569] leading-relaxed mt-2">
                Your submitted Govt / Police PEN details could not be approved. Please update
                and resubmit your 6-digit PEN Number below, or continue immediately as a General
                Public member.
              </p>
            </div>

            {user.govtReviewNote && (
              <div
                role="alert"
                className="mt-4 rounded-2xl bg-red-50/90 border border-red-200/85 px-4 py-3 text-[13px] text-[#991B1B]"
              >
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#B91C1C] mb-0.5">
                  Admin Review Note
                </p>
                <p className="font-medium leading-relaxed">{user.govtReviewNote}</p>
              </div>
            )}

            <form onSubmit={handleResubmitPen} className="mt-5 flex flex-col gap-3" noValidate>
              <div className="flex flex-col">
                <label
                  htmlFor="resubmit-pen-number"
                  className="text-[12.5px] font-semibold text-[#1E293B] mb-1"
                >
                  PEN Number <span className="text-[#DC2626]">*</span>
                </label>
                <div className="relative flex items-center">
                  <Hash
                    className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                    strokeWidth={1.9}
                  />
                  <input
                    id="resubmit-pen-number"
                    type="text"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    placeholder="e.g. 482915"
                    value={penInput}
                    onChange={(e) => {
                      const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setPenInput(digitsOnly);
                      if (formError) setFormError(null);
                    }}
                    className="auth-input !h-[44px] sm:!h-[42px] pl-9 pr-3 w-full font-mono tracking-wider text-[16px] sm:text-[14px]"
                  />
                </div>
                <p className="text-[11px] text-[#64748B] mt-1">
                  6-digit Kerala Govt / SPARK Permanent Employee Number
                </p>
              </div>

              <div className="flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label
                    htmlFor="resubmit-govt-department"
                    className="text-[12.5px] font-semibold text-[#1E293B]"
                  >
                    Police Station / Department
                  </label>
                  <span className="text-[11px] text-[#94A3B8]">Optional</span>
                </div>
                <div className="relative flex items-center">
                  <Building2
                    className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                    strokeWidth={1.9}
                  />
                  <input
                    id="resubmit-govt-department"
                    type="text"
                    maxLength={200}
                    placeholder="e.g. Kannur Town Police Station"
                    value={departmentInput}
                    onChange={(e) => {
                      setDepartmentInput(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    className="auth-input !h-[44px] sm:!h-[42px] text-[16px] sm:text-[13.5px] pl-9 pr-3 w-full"
                  />
                </div>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200/80 px-3.5 py-2.5 text-[12.5px] text-[#B91C1C] font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                  <span>{formError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submittingResubmit || switchingPublic || signingOut}
                className="btn-primary !h-11 w-full mt-1 inline-flex items-center justify-center gap-2 text-[13.5px]"
              >
                {submittingResubmit ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Resubmitting PEN...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Update &amp; Resubmit PEN Number</span>
                  </>
                )}
              </button>
            </form>

            <div className="mt-4 pt-4 border-t border-slate-200/80">
              {confirmingSwitchPublic ? (
                renderSwitchPublicConfirmation()
              ) : (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setConfirmingSwitchPublic(true)}
                    disabled={switchingPublic || submittingResubmit || signingOut}
                    className="btn-glass min-h-[44px] !h-auto py-2 flex-1 px-4 inline-flex items-center justify-center gap-2 text-[13px] text-[#0F172A]"
                  >
                    <Users className="w-4 h-4 text-[#165DF5] shrink-0" />
                    <span>Continue as General Public</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={signingOut || submittingResubmit || switchingPublic}
                    className="btn-glass min-h-[44px] !h-auto py-2 px-4 inline-flex items-center justify-center gap-1.5 text-[13px] text-[#64748B] hover:text-[#DC2626] hover:border-red-200"
                  >
                    {signingOut ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : (
                      <LogOut className="w-4 h-4 shrink-0" />
                    )}
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export default PendingApprovalGate;
