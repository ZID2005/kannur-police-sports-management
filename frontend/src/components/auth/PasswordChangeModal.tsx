import { type FormEvent, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  KeyRound,
  Loader2,
  LogOut,
  ShieldAlert,
  X,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { PasswordInput } from '@/components/home/PasswordInput';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';

interface PasswordChangeModalProps {
  open: boolean;
  mandatory?: boolean;
  onClose?: () => void;
}

export function evaluatePasswordPolicy(password: string) {
  return {
    minLength: password.length >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasDigit: /[0-9]/.test(password),
    get isValid() {
      return this.minLength && this.hasUpper && this.hasLower && this.hasDigit;
    },
  };
}

/**
 * Reusable password update modal:
 * - `mandatory={false}`: User-initiated "Change Password" dialog from account menu / Account page.
 * - `mandatory={true}`: Non-dismissible "Set Your New Password" gate shown whenever
 *   `user.must_change_password === true` (after an Admin Desk Password Reset),
 *   blocking booking and pass actions until a strong new password is set.
 */
export function PasswordChangeModal({
  open,
  mandatory = false,
  onClose,
}: PasswordChangeModalProps) {
  const { user, changePassword, logout } = useAuth();
  const { t } = useLanguage();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
      setSuccess(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || mandatory) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, mandatory, submitting, onClose]);

  if (!open || !user) return null;

  const policy = evaluatePasswordPolicy(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit =
    currentPassword.length > 0 && policy.isValid && passwordsMatch && !submitting;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    if (!currentPassword) {
      setError(
        mandatory
          ? t('Please enter the temporary password issued at the desk.')
          : t('Please enter your current password.')
      );
      return;
    }

    if (!policy.isValid) {
      setError(
        t('New password must be at least 8 characters and include 1 uppercase letter, 1 lowercase letter, and 1 number.')
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setError(t('New passwords do not match.'));
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      await changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setSuccess(
        t('Your password has been updated and your session has been refreshed.')
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      if (!mandatory && onClose) {
        window.setTimeout(() => {
          onClose();
        }, 1000);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : t('Unable to update password right now. Please try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const criteriaItems = [
    { ok: policy.minLength, label: t('8+ characters') },
    { ok: policy.hasUpper, label: t('1 uppercase (A–Z)') },
    { ok: policy.hasLower, label: t('1 lowercase (a–z)') },
    { ok: policy.hasDigit, label: t('1 number (0–9)') },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="password-modal-title"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
    >
      <div
        className="absolute inset-0 bg-slate-900/45 backdrop-blur-[6px]"
        onClick={() => {
          if (!mandatory && !submitting) onClose?.();
        }}
      />

      <div
        className="relative z-10 w-full max-w-[460px] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-[26px] p-5 sm:p-7 text-[#0F172A] shadow-[0_28px_64px_-16px_rgba(15,23,42,0.32)]"
        style={{
          background: 'rgba(255, 255, 255, 0.97)',
          backdropFilter: 'blur(36px)',
          WebkitBackdropFilter: 'blur(36px)',
          border: '1px solid rgba(255, 255, 255, 0.95)',
        }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                mandatory
                  ? 'bg-amber-50 text-amber-600 border border-amber-200/80'
                  : 'bg-[#165DF5]/10 text-[#165DF5]'
              }`}
            >
              {mandatory ? <ShieldAlert className="w-5 h-5" /> : <KeyRound className="w-5 h-5" />}
            </span>
            <div>
              <h2
                id="password-modal-title"
                className="font-display text-[20px] font-bold text-[#0F172A] leading-tight"
              >
                {mandatory
                  ? t('Set Your New Password')
                  : t('Change Password')}
              </h2>
              <p className="text-[12.5px] text-[#64748B] mt-0.5">
                {mandatory
                  ? t('Required before booking slots or accessing passes.')
                  : t('Updates your password and revokes other active sessions.')}
              </p>
            </div>
          </div>

          {!mandatory && onClose && (
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              aria-label="Close modal"
              className="w-11 h-11 sm:w-9 sm:h-9 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[#475569] flex items-center justify-center transition shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {mandatory && (
          <div className="mt-4 rounded-[14px] bg-amber-50/90 border border-amber-200/80 px-3.5 py-2.5 text-[12.5px] text-amber-900 leading-relaxed">
            {t('Your account password was reset by the Kannur City Police Sports Administration Desk. Enter your one-time temporary password and choose a strong personal password to continue.')}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
          <PasswordInput
            id="modal-current-password"
            label={
              mandatory
                ? t('Temporary Password (from Desk)')
                : t('Current Password')
            }
            required
            autoComplete="current-password"
            placeholder={
              mandatory
                ? t('Enter temporary password (e.g. KCP-...)')
                : t('Enter your current password')
            }
            value={currentPassword}
            onChange={(val) => {
              setCurrentPassword(val);
              if (error) setError(null);
            }}
          />

          <div>
            <PasswordInput
              id="modal-new-password"
              label={t('New Password')}
              required
              autoComplete="new-password"
              placeholder={t('Create a strong new password')}
              value={newPassword}
              onChange={(val) => {
                setNewPassword(val);
                if (error) setError(null);
              }}
            />

            <div className="grid grid-cols-2 gap-1.5 mt-2.5">
              {criteriaItems.map((item) => (
                <span
                  key={item.label}
                  className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium transition-colors ${
                    item.ok ? 'text-emerald-700' : 'text-[#64748B]'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full flex items-center justify-center shrink-0 ${
                      item.ok
                        ? 'bg-emerald-500/15 text-emerald-600'
                        : 'bg-slate-200/80 text-slate-400'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5" strokeWidth={3} />
                  </span>
                  {item.label}
                </span>
              ))}
            </div>
          </div>

          <PasswordInput
            id="modal-confirm-password"
            label={t('Confirm New Password')}
            required
            autoComplete="new-password"
            placeholder={t('Re-enter your new password')}
            value={confirmPassword}
            hasError={confirmPassword.length > 0 && !passwordsMatch}
            onChange={(val) => {
              setConfirmPassword(val);
              if (error) setError(null);
            }}
          />

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[12px] bg-red-50 border border-red-200/80 px-3.5 py-2.5 text-[12.5px] text-[#B91C1C] font-medium"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-[12px] bg-emerald-50 border border-emerald-200/80 px-3.5 py-2.5 text-[12.5px] text-emerald-800 font-medium"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span>{success}</span>
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2">
            {mandatory ? (
              <button
                type="button"
                onClick={() => logout()}
                className="min-h-[44px] px-4 inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold text-[#64748B] hover:text-[#E5484D] transition"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>{t('Sign out')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#334155] text-[13.5px] font-semibold transition w-full sm:w-auto"
              >
                {t('Cancel')}
              </button>
            )}

            <button
              type="submit"
              disabled={!canSubmit}
              className="btn-primary w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-6 text-[13.5px] inline-flex items-center justify-center gap-2 text-center disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('Updating...')}</span>
                </>
              ) : (
                <span>
                  {mandatory
                    ? t('Save New Password & Continue')
                    : t('Update Password')}
                </span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
