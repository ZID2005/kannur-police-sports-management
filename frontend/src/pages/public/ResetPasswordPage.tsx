import { type FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  KeyRound,
  Loader2,
} from 'lucide-react';
import { ApiError, authApi } from '@/api/client';
import { evaluatePasswordPolicy } from '@/components/auth/PasswordChangeModal';
import { PasswordInput } from '@/components/home/PasswordInput';
import { useLanguage } from '@/context/LanguageContext';
import '@/styles/home.css';

/**
 * Token-based Self-Service Reset Password view (`/reset-password?token=...`).
 */
export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const { t } = useLanguage();
  const token = (searchParams.get('token') ?? '').trim();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  const policy = evaluatePasswordPolicy(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit = Boolean(token) && policy.isValid && passwordsMatch && !submitting;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!token || submitting) return;

    if (!policy.isValid) {
      setError(
        t('Password must be at least 8 characters and include 1 uppercase letter, 1 lowercase letter, and 1 number.')
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setError(t('Passwords do not match.'));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await authApi.resetPassword({ token, new_password: newPassword });
      setCompleted(true);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : t('This reset link is invalid or has expired. Please request a new password reset.')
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
    <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-8 md:py-12 w-full">
      <div className="ambient-glow-tr" aria-hidden="true" />
      <div className="ambient-glow-bl" aria-hidden="true" />

      <div className="auth-shell-frame relative z-10 w-full max-w-[500px] p-5 sm:p-9">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors group"
          >
            <ArrowLeft className="w-3.5 h-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
            <span>{t('Back to Sign In')}</span>
          </Link>
          <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
            {t('Set New Password')}
          </span>
        </div>

        <div className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center mb-4">
          <KeyRound className="w-6 h-6" />
        </div>

        <h1 className="font-display text-[25px] font-bold text-[#0F172A] tracking-[-0.03em] leading-tight">
          {t('Choose a new password')}
        </h1>

        {completed ? (
          <div className="mt-5 flex flex-col gap-5">
            <div
              role="status"
              className="rounded-[16px] bg-emerald-50 border border-emerald-200/80 p-4 flex items-start gap-3 text-[13.5px] text-emerald-900"
            >
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {t('Password updated successfully')}
                </p>
                <p className="mt-1 text-emerald-800/90 leading-relaxed">
                  {t('All previous sessions have been revoked for your security. You can now sign in with your new password.')}
                </p>
              </div>
            </div>

            <Link
              to="/login"
              className="btn-primary w-full inline-flex items-center justify-center gap-2 group"
            >
              <span>{t('Sign in with new password')}</span>
              <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </Link>
          </div>
        ) : !token ? (
          <div className="mt-5 flex flex-col gap-4">
            <div
              role="alert"
              className="rounded-[14px] bg-red-50 border border-red-200/80 p-4 flex items-start gap-3 text-[13.5px] text-[#B91C1C]"
            >
              <AlertCircle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {t('Missing or invalid reset link')}
                </p>
                <p className="mt-1 leading-relaxed">
                  {t('This password reset link is incomplete. Please request a fresh recovery link or visit the Sports Complex Desk.')}
                </p>
              </div>
            </div>

            <Link
              to="/forgot-password"
              className="btn-primary w-full inline-flex items-center justify-center gap-2"
            >
              <span>{t('Go to Password Recovery')}</span>
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            <p className="text-[13.5px] text-[#64748B] leading-relaxed">
              {t('Enter a strong new password below. This single-use reset link will expire once saved.')}
            </p>

            <div>
              <PasswordInput
                id="reset-new-password"
                label={t('New Password')}
                required
                autoComplete="new-password"
                placeholder={t('Create a strong password')}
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
              id="reset-confirm-password"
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
                className="flex items-start gap-2 rounded-[12px] bg-red-50 border border-red-200/80 px-3.5 py-2.5 text-[13px] text-[#B91C1C] font-medium"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!canSubmit}
              className="btn-primary w-full mt-1 inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('Resetting password...')}</span>
                </>
              ) : (
                <span>{t('Save New Password')}</span>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
