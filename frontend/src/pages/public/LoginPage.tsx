import { type FormEvent, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Info, Loader2, User } from 'lucide-react';
import { ApiError } from '@/api/client';
import { AuthCardShell } from '@/components/home/AuthCardShell';
import { PasswordInput } from '@/components/home/PasswordInput';
import { getRoleRedirectPath, useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { authPageContent } from '@/data/mockData';
import '@/styles/home.css';

interface LoginLocationState {
  from?: string;
  sessionExpiredMessage?: string;
}

/**
 * Public Sign In screen (`/login`).
 * Supports signing in with either registered Email Address or Username + Password.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading: authLoading, login, sessionExpiredMessage, clearSessionExpiredMessage } =
    useAuth();
  const { t } = useLanguage();
  const routeState = (location.state as LoginLocationState | null) ?? null;

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [hasError, setHasError] = useState(false);
  const [errorMessage, setErrorMessage] = useState(authPageContent.signInErrorMessage);
  const [sessionNotice, setSessionNotice] = useState<string | null>(
    routeState?.sessionExpiredMessage ?? sessionExpiredMessage ?? null
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);

  useEffect(() => {
    const incomingNotice = routeState?.sessionExpiredMessage ?? sessionExpiredMessage ?? null;
    if (incomingNotice) {
      setSessionNotice(incomingNotice);
    }
  }, [routeState?.sessionExpiredMessage, sessionExpiredMessage]);

  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => setShaking(false), 320);
    return () => window.clearTimeout(timer);
  }, [shaking]);

  const triggerError = (message: string) => {
    setErrorMessage(message);
    setHasError(true);
    setShaking(false);
    window.requestAnimationFrame(() => setShaking(true));
  };

  if (!authLoading && user && !isSubmitting) {
    const requestedFrom = routeState?.from;
    const canReturnToRequested =
      Boolean(requestedFrom) &&
      requestedFrom !== '/login' &&
      requestedFrom !== '/register' &&
      (!requestedFrom!.startsWith('/admin') || user.role === 'STAFF_ADMIN');
    return (
      <Navigate
        to={canReturnToRequested ? requestedFrom! : getRoleRedirectPath(user.role)}
        replace
      />
    );
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier || !password) {
      triggerError(authPageContent.signInErrorMessage);
      return;
    }

    setIsSubmitting(true);
    setHasError(false);

    try {
      const signedInUser = await login({
        identifier: trimmedIdentifier,
        password,
      });
      clearSessionExpiredMessage();
      setSessionNotice(null);

      const requestedFrom = routeState?.from;
      const canReturnToRequested =
        Boolean(requestedFrom) &&
        requestedFrom !== '/login' &&
        requestedFrom !== '/register' &&
        (!requestedFrom!.startsWith('/admin') || signedInUser.role === 'STAFF_ADMIN');

      navigate(canReturnToRequested ? requestedFrom! : getRoleRedirectPath(signedInUser.role), {
        replace: true,
      });
    } catch (error) {
      const message =
        error instanceof ApiError ? error.message : authPageContent.signInErrorMessage;
      triggerError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      mode="signin"
      content={authPageContent}
      shaking={shaking}
      noticeTitle={notice?.title}
      noticeMessage={notice?.message}
      onCloseNotice={() => setNotice(null)}
    >
      <form
        id="signin-section"
        className="mt-6 flex flex-col gap-4"
        onSubmit={handleSubmit}
        noValidate
      >
        {/* Session Expired / Re-login Prompt Banner */}
        {sessionNotice && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-[12px] bg-amber-50 border border-amber-200/90 px-3.5 py-2.5 text-[12.5px] text-amber-950 font-medium leading-relaxed"
          >
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span>{sessionNotice}</span>
          </div>
        )}

        {/* Field: Email or Username */}
        <div className="flex flex-col">
          <label
            htmlFor="signin-username"
            className="text-[13px] font-semibold text-[#1E293B] tracking-[-0.005em] mb-1.5"
          >
            {t('Email or Username')}
          </label>
          <div className="relative flex items-center">
            <User
              className={`w-[16px] h-[16px] absolute left-3.5 pointer-events-none transition-colors ${
                hasError ? 'text-[#DC2626]' : 'text-[#94A3B8]'
              }`}
              strokeWidth={1.9}
            />
            <input
              id="signin-username"
              type="text"
              autoComplete="username"
              placeholder={t('name@example.com or @username')}
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (hasError) setHasError(false);
              }}
              className={`auth-input pl-10 pr-4 w-full ${hasError ? 'input-error' : ''}`}
            />
          </div>
        </div>

        {/* Field: Password + inline Forgot password action */}
        <PasswordInput
          id="signin-password"
          label={t('Password')}
          labelAction={
            <Link
              to="/forgot-password"
              className="text-[12.5px] font-semibold text-[#165DF5] hover:text-[#0F50DC] hover:underline focus:outline-none rounded"
            >
              {t(authPageContent.forgotPasswordLabel)}
            </Link>
          }
          autoComplete="current-password"
          placeholder={t('Enter your password')}
          value={password}
          hasError={hasError}
          onChange={(val) => {
            setPassword(val);
            if (hasError) setHasError(false);
          }}
        />

        {/* Inline Error Alert */}
        {hasError && (
          <div
            id="signin-error-text"
            role="alert"
            className="flex items-start gap-2 rounded-[12px] bg-red-50 border border-red-200/80 px-3.5 py-2.5 text-[13px] text-[#B91C1C] font-medium"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Sharp Modern Primary Submit Button */}
        <button
          id="btn-submit-signin"
          type="submit"
          disabled={isSubmitting}
          className="btn-primary w-full mt-2 inline-flex items-center justify-center gap-2 group"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t('Signing in...')}</span>
            </>
          ) : (
            <>
              <span>{t(authPageContent.signInCtaLabel)}</span>
              <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </>
          )}
        </button>
      </form>
    </AuthCardShell>
  );
}
