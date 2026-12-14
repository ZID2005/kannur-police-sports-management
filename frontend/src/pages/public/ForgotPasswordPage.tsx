import { type FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { ApiError, authApi, type ApiRecoveryConfig } from '@/api/client';
import { PageLoader } from '@/components/ui/PageLoader';
import { useLanguage } from '@/context/LanguageContext';
import '@/styles/home.css';

/**
 * Dual-mode Forgot Password view (`/forgot-password`):
 * - When `smtp_enabled === true`: renders self-service email recovery form with generic confirmation.
 * - When `smtp_enabled === false`: renders a clean Kannur City Police Sports Complex Desk recovery card.
 */
export default function ForgotPasswordPage() {
  const { t } = useLanguage();

  const [config, setConfig] = useState<ApiRecoveryConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    authApi
      .getRecoveryConfig()
      .then((res) => {
        if (active) setConfig(res);
      })
      .catch(() => {
        if (active) {
          setConfig({
            smtp_enabled: false,
            desk_phone: '0497-2763333 (Kannur City Police Sports Cell)',
            desk_hours: 'Monday – Saturday, 09:30 AM – 05:00 PM IST (Sports Complex Office Desk)',
          });
        }
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError(t('Please enter a valid registered email address.'));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await authApi.forgotPassword({ email: trimmedEmail });
      setSubmittedMessage(
        res.message ||
          'If an account exists with this email, a password reset link has been sent.'
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : t('Unable to process your password recovery request right now. Please try again later.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-8 md:py-12 w-full">
      <div className="ambient-glow-tr" aria-hidden="true" />
      <div className="ambient-glow-bl" aria-hidden="true" />

      <div className="auth-shell-frame relative z-10 w-full max-w-[540px] p-5 sm:p-9">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors group"
          >
            <ArrowLeft className="w-3.5 h-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
            <span>{t('Back to Sign In')}</span>
          </Link>
          <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#165DF5]">
            {t('Account Recovery')}
          </span>
        </div>

        {loadingConfig ? (
          <PageLoader
            compact
            kind="think"
            caption={t('Loading recovery options...')}
          />
        ) : config?.smtp_enabled ? (
          <div>
            <div className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center mb-4">
              <Mail className="w-6 h-6" />
            </div>

            <h1 className="font-display text-[26px] font-bold text-[#0F172A] tracking-[-0.03em] leading-tight">
              {t('Reset your password')}
            </h1>
            <p className="text-[14px] text-[#64748B] mt-1.5 leading-relaxed">
              {t('Enter the email address registered with your Kannur City Police Sports Portal account. We will send a single-use reset link valid for 15 minutes.')}
            </p>

            {submittedMessage ? (
              <div className="mt-6 flex flex-col gap-4">
                <div
                  role="status"
                  className="rounded-[16px] bg-emerald-50 border border-emerald-200/80 p-4 flex items-start gap-3 text-[13.5px] text-emerald-900"
                >
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      {t('Check your email inbox')}
                    </p>
                    <p className="mt-1 text-emerald-800/90 leading-relaxed">{submittedMessage}</p>
                  </div>
                </div>

                <Link
                  to="/login"
                  className="btn-primary w-full inline-flex items-center justify-center gap-2"
                >
                  <span>{t('Return to Sign In')}</span>
                </Link>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
                <div className="flex flex-col">
                  <label
                    htmlFor="forgot-email"
                    className="text-[13px] font-semibold text-[#1E293B] mb-1.5"
                  >
                    {t('Registered Email Address')}
                  </label>
                  <div className="relative flex items-center">
                    <Mail
                      className="w-[16px] h-[16px] absolute left-3.5 text-[#94A3B8] pointer-events-none"
                      strokeWidth={1.9}
                    />
                    <input
                      id="forgot-email"
                      type="email"
                      autoComplete="email"
                      required
                      placeholder="name@example.org"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (error) setError(null);
                      }}
                      className={`auth-input pl-10 pr-4 w-full ${error ? 'input-error' : ''}`}
                    />
                  </div>
                </div>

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
                  disabled={submitting}
                  className="btn-primary w-full mt-1 inline-flex items-center justify-center gap-2"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{t('Sending reset link...')}</span>
                    </>
                  ) : (
                    <span>{t('Send Password Reset Link')}</span>
                  )}
                </button>
              </form>
            )}

            <div className="mt-6 pt-5 border-t border-slate-200/80 text-[12.5px] text-[#64748B]">
              {t('Need in-person assistance? Contact the Sports Complex Desk at')}{' '}
              <a
                href={`tel:${(config.desk_phone ?? '0497-2763333').match(/[\d-]+/)?.[0]?.replace(/-/g, '') || '04972763333'}`}
                className="font-semibold text-[#165DF5] hover:underline tabular-nums"
              >
                {config.desk_phone}
              </a>
              .
            </div>
          </div>
        ) : (
          /* Offline / Unconfigured SMTP Desk Recovery Card */
          <div>
            <div className="w-12 h-12 rounded-2xl bg-[#165DF5]/10 text-[#165DF5] flex items-center justify-center mb-4">
              <ShieldCheck className="w-6 h-6" />
            </div>

            <h1 className="font-display text-[25px] font-bold text-[#0F172A] tracking-[-0.03em] leading-tight">
              {t('Kannur City Police Sports Complex Desk Recovery')}
            </h1>
            <p className="text-[14px] text-[#64748B] mt-2 leading-relaxed">
              {t('For member account security on our on-premise intranet portal, password resets are issued directly by an authorized Sports Administration Officer after verifying your account.')}
            </p>

            <div className="mt-6 rounded-[18px] bg-slate-50/90 border border-slate-200/85 p-5 flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0 shadow-xs">
                  <Phone className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-[11.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Sports Cell Desk Helpline')}
                  </p>
                  <p className="text-[14.5px] font-bold text-[#0F172A] mt-0.5">
                    <a
                      href={`tel:${(config?.desk_phone ?? '0497-2763333').match(/[\d-]+/)?.[0]?.replace(/-/g, '') || '04972763333'}`}
                      className="text-[#165DF5] hover:underline tabular-nums"
                    >
                      {config?.desk_phone}
                    </a>
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0 shadow-xs">
                  <Clock className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-[11.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('Office Desk Hours')}
                  </p>
                  <p className="text-[13.5px] font-medium text-[#1E293B] mt-0.5">
                    {config?.desk_hours}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-xl bg-white border border-slate-200/80 text-[#165DF5] flex items-center justify-center shrink-0 shadow-xs">
                  <Building2 className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-[11.5px] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    {t('How Desk Reset Works')}
                  </p>
                  <p className="text-[13px] text-[#475569] mt-0.5 leading-relaxed">
                    {t('Visit the Kannur City Police Sports Complex Office Desk with your registered email, username, or full name. An officer will issue a one-time temporary password (KCP-XXXX-XXXX); you will be prompted to set a personal password on your next sign-in.')}
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-6">
              <Link
                to="/login"
                className="btn-primary w-full inline-flex items-center justify-center gap-2"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{t('Back to Sign In')}</span>
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
