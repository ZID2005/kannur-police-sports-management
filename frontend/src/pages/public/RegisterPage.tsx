import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  AtSign,
  BadgeCheck,
  Building2,
  Check,
  Hash,
  Info,
  Loader2,
  Mail,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { AuthCardShell } from '@/components/home/AuthCardShell';
import { PasswordInput } from '@/components/home/PasswordInput';
import { getRoleRedirectPath, useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { authMockCredentials, authPageContent } from '@/data/mockData';
import '@/styles/home.css';

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_FORMAT_REGEX = /^[a-zA-Z0-9_.-]{3,64}$/;
const PEN_NUMBER_REGEX = /^\d{6}$/;

function previewUsernameFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 56);
  if (!slug) return '';
  return slug.length >= 3 ? slug : `${slug}.member`;
}

/**
 * Member Create Account screen (`/register`).
 * Full name + required email address + auto-generated/editable username + strong password + account category.
 * Zero government ID, mobile number, or SMS OTP inputs.
 * Account activates immediately upon signup with no manual approval delay.
 */
export default function RegisterPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { register } = useAuth();
  const { t } = useLanguage();
  const initialErrorMode = searchParams.get('state') === 'error';

  const [fullName, setFullName] = useState(initialErrorMode ? 'Anil Kumar' : '');
  const [email, setEmail] = useState(initialErrorMode ? 'anil.kumar@example.com' : '');
  const [emailTouched, setEmailTouched] = useState(false);
  const [customUsername, setCustomUsername] = useState('');
  const [isUsernameEdited, setIsUsernameEdited] = useState(false);
  const [accountCategory, setAccountCategory] = useState<'PUBLIC' | 'GOVT_PERSONNEL'>('PUBLIC');
  const [penNumber, setPenNumber] = useState('');
  const [penTouched, setPenTouched] = useState(false);
  const [govtDepartment, setGovtDepartment] = useState('');
  const [password, setPassword] = useState(
    initialErrorMode ? authMockCredentials.sampleCreatePassword : '',
  );
  const [confirmPassword, setConfirmPassword] = useState(
    initialErrorMode ? authMockCredentials.sampleMismatchConfirmPassword : '',
  );
  const [acceptedTerms, setAcceptedTerms] = useState(initialErrorMode);
  const [hasError, setHasError] = useState(initialErrorMode);
  const [errorMessage, setErrorMessage] = useState(authPageContent.passwordMismatchErrorMessage);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);

  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => setShaking(false), 320);
    return () => window.clearTimeout(timer);
  }, [shaking]);

  const derivedUsernamePreview = useMemo(() => previewUsernameFromName(fullName), [fullName]);
  const displayedUsername = isUsernameEdited ? customUsername : derivedUsernamePreview;
  const normalizedEmail = email.trim().toLowerCase();
  const isEmailValid = EMAIL_FORMAT_REGEX.test(normalizedEmail);
  const showEmailInlineError = emailTouched && normalizedEmail.length > 0 && !isEmailValid;
  const trimmedUsername = displayedUsername.trim().toLowerCase();
  const isUsernameValid =
    trimmedUsername.length === 0 || USERNAME_FORMAT_REGEX.test(trimmedUsername);

  const isGovtSelected = accountCategory === 'GOVT_PERSONNEL';
  const trimmedPenNumber = penNumber.trim();
  const isPenValid = !isGovtSelected || PEN_NUMBER_REGEX.test(trimmedPenNumber);
  const showPenInlineError = isGovtSelected && penTouched && !PEN_NUMBER_REGEX.test(trimmedPenNumber);

  const hasMinLength = password.length >= 8;
  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const meetsStrongPolicy = hasMinLength && hasUppercase && hasLowercase && hasNumber;
  const passwordsMatch = confirmPassword.length > 0 && password === confirmPassword;

  const isFormComplete =
    fullName.trim().length >= 2 &&
    normalizedEmail.length > 0 &&
    isPenValid &&
    meetsStrongPolicy &&
    confirmPassword.length > 0 &&
    acceptedTerms;

  const triggerError = (message: string) => {
    setErrorMessage(message);
    setHasError(true);
    setShaking(false);
    window.requestAnimationFrame(() => setShaking(true));
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isFormComplete || isSubmitting) return;

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      triggerError(
        t('Full name must be at least 2 characters.'),
      );
      return;
    }

    if (!normalizedEmail || !isEmailValid) {
      setEmailTouched(true);
      triggerError(
        t('Please enter a valid email address (e.g. name@example.com).'),
      );
      return;
    }

    if (trimmedUsername.length > 0 && !USERNAME_FORMAT_REGEX.test(trimmedUsername)) {
      triggerError(
        t('Username must be 3–64 characters and use only letters, numbers, dots, underscores, or hyphens.'),
      );
      return;
    }

    if (isGovtSelected && !PEN_NUMBER_REGEX.test(trimmedPenNumber)) {
      setPenTouched(true);
      triggerError(
        t('Please enter a valid 6-digit Kerala Govt PEN Number.'),
      );
      return;
    }

    if (!meetsStrongPolicy) {
      triggerError(
        t('Password must be at least 8 characters and include 1 uppercase letter, 1 lowercase letter, and 1 number.'),
      );
      return;
    }

    if (password !== confirmPassword) {
      triggerError(authPageContent.passwordMismatchErrorMessage);
      return;
    }

    setIsSubmitting(true);
    setHasError(false);

    try {
      const createdUser = await register({
        full_name: trimmedName,
        email: normalizedEmail,
        ...(trimmedUsername ? { username: trimmedUsername } : {}),
        password,
        role: accountCategory,
        ...(isGovtSelected
          ? {
              penNumber: trimmedPenNumber,
              ...(govtDepartment.trim() ? { govtDepartment: govtDepartment.trim() } : {}),
            }
          : {}),
      });
      navigate(getRoleRedirectPath(createdUser.role), { replace: true });
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : 'Unable to create account. Please verify your details and try again.';
      triggerError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      mode="create"
      content={authPageContent}
      shaking={shaking}
      noticeTitle={notice?.title}
      noticeMessage={notice?.message}
      onCloseNotice={() => setNotice(null)}
    >
      <form
        id="create-section"
        className="mt-3.5 flex flex-col gap-2.5"
        onSubmit={handleSubmit}
        noValidate
      >
        {/* Account Category Selector (Public vs Govt / Police) */}
        <div className="flex flex-col">
          <span className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em] mb-1">
            {t('Account Category')}
          </span>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setAccountCategory('PUBLIC')}
              className={`px-3 py-2 rounded-[12px] border text-left transition-all flex items-center gap-2.5 ${
                accountCategory === 'PUBLIC'
                  ? 'bg-[#165DF5]/8 border-[#165DF5] ring-2 ring-[#165DF5]/15'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                  accountCategory === 'PUBLIC'
                    ? 'bg-[#165DF5] text-white'
                    : 'bg-slate-100 text-[#64748B]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-[12.5px] font-bold text-[#0F172A] leading-tight">
                  {t('General Public')}
                </p>
                <p className="text-[10.5px] text-[#64748B] truncate">
                  {t('Standard sports tariff')}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAccountCategory('GOVT_PERSONNEL')}
              className={`px-3 py-2 rounded-[12px] border text-left transition-all flex items-center gap-2.5 ${
                accountCategory === 'GOVT_PERSONNEL'
                  ? 'bg-[#165DF5]/8 border-[#165DF5] ring-2 ring-[#165DF5]/15'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                  accountCategory === 'GOVT_PERSONNEL'
                    ? 'bg-[#165DF5] text-white'
                    : 'bg-slate-100 text-[#64748B]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-[12.5px] font-bold text-[#0F172A] leading-tight">
                  {t('Govt / Police')}
                </p>
                <p className="text-[10.5px] text-emerald-700 font-medium truncate">
                  {t('Subsidized concession')}
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* Govt / Police PEN Verification Fields (smoothly revealed when Govt / Police is selected) */}
        <div
          aria-hidden={!isGovtSelected}
          className={`grid transition-all duration-300 ease-out motion-reduce:transition-none ${
            isGovtSelected
              ? 'grid-rows-[1fr] opacity-100 mt-0.5'
              : 'grid-rows-[0fr] opacity-0 pointer-events-none -mt-2'
          }`}
        >
          <div className="overflow-hidden">
            <div className="rounded-[14px] bg-blue-50/70 border border-blue-200/80 p-3 flex flex-col gap-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="flex flex-col">
                  <label
                    htmlFor="create-pen-number"
                    className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em] mb-1"
                  >
                    {t('PEN Number')} <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <Hash
                      className={`w-[15px] h-[15px] absolute left-3 pointer-events-none transition-colors ${
                        showPenInlineError ? 'text-[#DC2626]' : 'text-[#94A3B8]'
                      }`}
                      strokeWidth={1.9}
                    />
                    <input
                      id="create-pen-number"
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      required={isGovtSelected}
                      disabled={!isGovtSelected}
                      tabIndex={isGovtSelected ? 0 : -1}
                      placeholder={t('e.g. 482915')}
                      value={penNumber}
                      onBlur={() => setPenTouched(true)}
                      onChange={(e) => {
                        const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setPenNumber(digitsOnly);
                        if (hasError) setHasError(false);
                      }}
                      className={`auth-input !h-[40px] pl-9 pr-3 w-full font-mono tracking-wider !text-[13.5px] ${
                        showPenInlineError ? 'input-error' : ''
                      }`}
                    />
                  </div>
                  {showPenInlineError ? (
                    <p className="text-[11px] text-[#DC2626] font-medium mt-1">
                      {t('Enter a valid 6-digit Kerala Govt PEN Number.')}
                    </p>
                  ) : (
                    <p className="text-[11px] text-[#475569] mt-1 leading-snug">
                      {t('6-digit Kerala Govt / SPARK Permanent Employee Number')}
                    </p>
                  )}
                </div>

                <div className="flex flex-col">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="create-govt-department"
                      className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em]"
                    >
                      {t('Police Station / Department')}
                    </label>
                    <span className="text-[11px] text-[#94A3B8]">{t('Optional')}</span>
                  </div>
                  <div className="relative flex items-center">
                    <Building2
                      className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                      strokeWidth={1.9}
                    />
                    <input
                      id="create-govt-department"
                      type="text"
                      maxLength={200}
                      disabled={!isGovtSelected}
                      tabIndex={isGovtSelected ? 0 : -1}
                      placeholder={t('e.g. Kannur Town Police Station')}
                      value={govtDepartment}
                      onChange={(e) => {
                        setGovtDepartment(e.target.value);
                        if (hasError) setHasError(false);
                      }}
                      className="auth-input !h-[40px] !text-[13.5px] pl-9 pr-3 w-full"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-[10px] bg-white/85 border border-blue-200/75 px-3 py-2 text-[11.5px] text-[#1E3A8A] leading-relaxed">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#165DF5]" />
                <span>
                  {t(
                    'Govt / Police accounts require PEN verification by the Kannur City Police Sports Complex Admin before booking courts or enrolling in memberships.'
                  )}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Row: Full Name + Auto-generated/Editable Username */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="flex flex-col">
            <label
              htmlFor="create-fullname"
              className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em] mb-1"
            >
              {t('Full Name')} <span className="text-[#DC2626]">*</span>
            </label>
            <div className="relative flex items-center">
              <BadgeCheck
                className="w-[15px] h-[15px] absolute left-3 text-[#94A3B8] pointer-events-none"
                strokeWidth={1.9}
              />
              <input
                id="create-fullname"
                type="text"
                autoComplete="name"
                required
                placeholder={t('e.g. Anil Kumar')}
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  if (hasError) setHasError(false);
                }}
                className="auth-input !h-[40px] !text-[13.5px] pl-9 pr-3 w-full"
              />
            </div>
          </div>

          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor="create-username"
                className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em]"
              >
                {t('Username')}
              </label>
              {isUsernameEdited && derivedUsernamePreview ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsUsernameEdited(false);
                    setCustomUsername('');
                    if (hasError) setHasError(false);
                  }}
                  className="text-[11px] font-semibold text-[#165DF5] hover:underline"
                >
                  {t('Auto-fill')}
                </button>
              ) : (
                <span className="text-[11px] text-[#94A3B8]">
                  {t('Auto / editable')}
                </span>
              )}
            </div>
            <div className="relative flex items-center">
              <AtSign
                className={`w-[15px] h-[15px] absolute left-3 pointer-events-none transition-colors ${
                  !isUsernameValid ? 'text-[#DC2626]' : 'text-[#94A3B8]'
                }`}
                strokeWidth={1.9}
              />
              <input
                id="create-username"
                type="text"
                autoComplete="username"
                placeholder={t('e.g. anil.kumar')}
                value={displayedUsername}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  if (nextVal.trim() === '') {
                    setIsUsernameEdited(false);
                    setCustomUsername('');
                  } else {
                    setIsUsernameEdited(true);
                    setCustomUsername(nextVal);
                  }
                  if (hasError) setHasError(false);
                }}
                className={`auth-input !h-[40px] pl-9 pr-3 w-full font-mono !text-[13px] ${
                  !isUsernameValid ? 'input-error' : ''
                }`}
              />
            </div>
            {!isUsernameValid && (
              <p className="text-[11.5px] text-[#DC2626] font-medium mt-1">
                {t('3–64 chars: letters, numbers, ., _, - only.')}
              </p>
            )}
          </div>
        </div>

        {/* Row: Email Address (Required) */}
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-1">
            <label
              htmlFor="create-email"
              className="text-[12.5px] font-semibold text-[#1E293B] tracking-[-0.005em]"
            >
              {t('Email Address')} <span className="text-[#DC2626]">*</span>
            </label>
            <span className="text-[11px] text-[#94A3B8]">
              {t('For sign-in & recovery')}
            </span>
          </div>
          <div className="relative flex items-center">
            <Mail
              className={`w-[15px] h-[15px] absolute left-3 pointer-events-none transition-colors ${
                showEmailInlineError ? 'text-[#DC2626]' : 'text-[#94A3B8]'
              }`}
              strokeWidth={1.9}
            />
            <input
              id="create-email"
              type="email"
              autoComplete="email"
              required
              placeholder={t('name@example.com')}
              value={email}
              onBlur={() => setEmailTouched(true)}
              onChange={(e) => {
                setEmail(e.target.value);
                if (hasError) setHasError(false);
              }}
              className={`auth-input !h-[40px] !text-[13.5px] pl-9 pr-3 w-full ${
                showEmailInlineError ? 'input-error' : ''
              }`}
            />
          </div>
          {showEmailInlineError && (
            <p className="text-[11.5px] text-[#DC2626] font-medium mt-1">
              {t('Enter a valid email address (e.g. name@example.com).')}
            </p>
          )}
        </div>

        {/* Row: Password + Confirm Password side-by-side + compact live criteria */}
        <div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <PasswordInput
              id="create-password"
              label={t('Password')}
              required
              compact
              autoComplete="new-password"
              placeholder={t('Create a strong password')}
              value={password}
              onChange={(val) => {
                setPassword(val);
                if (hasError) setHasError(false);
              }}
            />

            <PasswordInput
              id="create-confirm-password"
              label={t('Confirm password')}
              required
              compact
              autoComplete="new-password"
              placeholder={t('Re-enter your password')}
              value={confirmPassword}
              hasError={hasError || (confirmPassword.length > 0 && !passwordsMatch)}
              onChange={(val) => {
                setConfirmPassword(val);
                if (hasError) setHasError(false);
              }}
            />
          </div>

          {/* Compact live password criteria row */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
            {[
              { ok: hasMinLength, label: t('8+ characters') },
              { ok: hasUppercase, label: t('1 uppercase') },
              { ok: hasLowercase, label: t('1 lowercase') },
              { ok: hasNumber, label: t('1 number') },
            ].map((item) => (
              <span
                key={item.label}
                className={`inline-flex items-center gap-1 text-[11.5px] font-medium transition-colors ${
                  item.ok ? 'text-emerald-600' : 'text-[#64748B]'
                }`}
              >
                <span
                  className={`w-3.5 h-3.5 rounded-full flex items-center justify-center transition-colors ${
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
            {confirmPassword.length > 0 && (
              <span
                className={`inline-flex items-center gap-1 text-[11.5px] font-medium transition-colors ${
                  passwordsMatch ? 'text-emerald-600' : 'text-[#DC2626]'
                }`}
              >
                <span
                  className={`w-3.5 h-3.5 rounded-full flex items-center justify-center transition-colors ${
                    passwordsMatch
                      ? 'bg-emerald-500/15 text-emerald-600'
                      : 'bg-red-500/15 text-[#DC2626]'
                  }`}
                >
                  <Check className="w-2.5 h-2.5" strokeWidth={3} />
                </span>
                {passwordsMatch
                  ? t('Match')
                  : t('Mismatch')}
              </span>
            )}
          </div>
        </div>

        {/* Inline Error Alert */}
        {hasError && (
          <div
            id="create-error-text"
            role="alert"
            className="flex items-start gap-2 rounded-[11px] bg-red-50 border border-red-200/80 px-3 py-2 text-[12.5px] text-[#B91C1C] font-medium"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Terms & Privacy Notice Checkbox */}
        <label className="flex items-start gap-2.5 cursor-pointer pt-0.5 select-none group">
          <span className="relative flex items-center justify-center mt-0.5 shrink-0">
            <input
              id="terms-checkbox"
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              className="peer sr-only"
            />
            <span className="w-[17px] h-[17px] rounded-[5px] border border-[#CBD5E1] bg-white peer-checked:bg-[#165DF5] peer-checked:border-[#165DF5] peer-focus-visible:ring-2 peer-focus-visible:ring-[#165DF5]/40 group-hover:border-[#94A3B8] transition-all flex items-center justify-center shadow-[0_1px_2px_rgba(15,23,42,0.05)]">
              <Check
                className={`w-3 h-3 text-white transition-transform duration-150 ${
                  acceptedTerms ? 'scale-100 opacity-100' : 'scale-50 opacity-0'
                }`}
                strokeWidth={3}
              />
            </span>
          </span>
          <span className="text-[12.5px] text-[#475569] leading-snug">
            {t(authPageContent.termsPrefixText)}{' '}
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                setNotice({
                  title: t(authPageContent.termsLinkLabel),
                  message: authPageContent.termsSummaryText,
                });
              }}
              className="text-[#165DF5] hover:text-[#0F50DC] hover:underline font-semibold"
            >
              {t(authPageContent.termsLinkLabel)}
            </button>{' '}
            {t(authPageContent.termsConjunctionText)}{' '}
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                setNotice({
                  title: t(authPageContent.privacyLinkLabel),
                  message: authPageContent.privacySummaryText,
                });
              }}
              className="text-[#165DF5] hover:text-[#0F50DC] hover:underline font-semibold"
            >
              {t(authPageContent.privacyLinkLabel)}
            </button>{' '}
            {t('')}
          </span>
        </label>

        {/* Primary Submit Button */}
        <button
          id="btn-submit-create"
          type="submit"
          disabled={!isFormComplete || isSubmitting}
          className={`btn-primary !h-[44px] w-full mt-0.5 inline-flex items-center justify-center gap-2 group ${
            !isFormComplete || isSubmitting ? 'disabled' : ''
          }`}
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t('Creating account...')}</span>
            </>
          ) : (
            <>
              <span>
                {isGovtSelected
                  ? t('Submit for PEN verification')
                  : t('Create active account')}
              </span>
              <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </>
          )}
        </button>
      </form>
    </AuthCardShell>
  );
}
