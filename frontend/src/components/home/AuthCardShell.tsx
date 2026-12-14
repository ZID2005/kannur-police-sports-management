import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CalendarClock, ReceiptText, ShieldCheck, X } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import type { AuthPageContent, AuthTabMode } from '@/types/home';

interface AuthCardShellProps {
  mode: AuthTabMode;
  content: AuthPageContent;
  shaking: boolean;
  noticeTitle?: string | null;
  noticeMessage?: string | null;
  onCloseNotice?: () => void;
  children: ReactNode;
}

const showcaseByMode: Record<
  AuthTabMode,
  {
    imageUrl: string;
    badge: string;
    headlineLine1: string;
    headlineLine2: string;
    caption: string;
    formTitle: string;
    formSubtitle: string;
  }
> = {
  signin: {
    imageUrl: '/images/facilities/synthetic-track.jpg',
    badge: 'Kannur City Police • Sports Complex',
    headlineLine1: 'Your portal to Kannur’s',
    headlineLine2: 'premier athletic arenas.',
    caption:
      'Manage hourly court bookings, monthly synthetic track memberships, and official GST fee receipts from one portal.',
    formTitle: 'Sign in to your account',
    formSubtitle: 'Enter your email or username and password to access bookings and receipts.',
  },
  create: {
    imageUrl: '/images/facilities/football-ground.jpg',
    badge: 'Citizen & Govt / Police Registration',
    headlineLine1: 'Start booking courts',
    headlineLine2: 'right away.',
    caption:
      'Create an active portal account in seconds — check real-time court slots and receive instant booking confirmation receipts.',
    formTitle: 'Create your account',
    formSubtitle: 'Enter your details below to activate your account immediately.',
  },
};

const portalHighlights = [
  {
    icon: CalendarClock,
    label: 'Real-time hourly court scheduling',
  },
  {
    icon: ReceiptText,
    label: 'Instant confirmation & GST fee receipts',
  },
  {
    icon: ShieldCheck,
    label: 'Active immediately — Public & Govt/Police tariffs',
  },
] as const;

export function AuthCardShell({
  mode,
  content,
  shaking,
  noticeTitle,
  noticeMessage,
  onCloseNotice,
  children,
}: AuthCardShellProps) {
  const { t } = useLanguage();
  const copy = showcaseByMode[mode];

  return (
    <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-2.5 sm:py-4 md:py-5 w-full">
      <div className="ambient-glow-tr" aria-hidden="true" />
      <div className="ambient-glow-bl" aria-hidden="true" />

      <div
        id="auth-card"
        className={`auth-shell-frame relative z-10 w-full max-w-[1040px] p-2.5 sm:p-3 grid grid-cols-1 lg:grid-cols-12 gap-2.5 lg:gap-0 ${
          shaking ? 'shake-active' : ''
        }`}
      >
        {/* Left Showcase Panel (Desktop) */}
        <div className="hidden lg:flex lg:col-span-5 relative rounded-[20px] overflow-hidden min-h-[510px] flex-col justify-between p-6 bg-[#0B172A] text-white select-none">
          <img
            src={copy.imageUrl}
            alt="Kannur City Police Sports Facility"
            className="absolute inset-0 w-full h-full object-cover object-center opacity-75 transition-transform duration-700"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(11, 23, 42, 0.72) 0%, rgba(11, 23, 42, 0.38) 45%, rgba(11, 23, 42, 0.92) 100%)',
            }}
          />

          {/* Top Portal Badge */}
          <div className="relative z-10 flex items-center justify-between">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/12 backdrop-blur-md border border-white/20 text-[11.5px] font-semibold tracking-[0.02em] text-white/95">
              <span className="w-1.5 h-1.5 rounded-full bg-[#60A5FA]" />
              {copy.badge}
            </span>
          </div>

          {/* Bottom Editorial Copy + Highlights */}
          <div className="relative z-10 flex flex-col gap-5">
            <div>
              <h2 className="font-display text-[28px] font-bold tracking-[-0.03em] leading-[1.15] text-white">
                <span className="text-reveal-mask block">
                  <span className="animate-text-reveal" style={{ animationDelay: '70ms' }}>
                    {copy.headlineLine1}
                  </span>
                </span>
                <span className="text-reveal-mask block">
                  <span className="animate-text-reveal" style={{ animationDelay: '150ms' }}>
                    {copy.headlineLine2}
                  </span>
                </span>
              </h2>
              <p className="text-[13.5px] text-slate-200/85 leading-relaxed mt-3">
                {copy.caption}
              </p>
            </div>

            <div className="pt-4 border-t border-white/15 flex flex-col gap-2.5">
              {portalHighlights.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.label}
                    className="flex items-center gap-2.5 text-[12.5px] font-medium text-slate-100/90"
                  >
                    <span className="w-6 h-6 rounded-lg bg-white/12 border border-white/15 flex items-center justify-center text-[#93C5FD] shrink-0">
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <span>{item.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Form Workspace */}
        <div className="lg:col-span-7 flex flex-col justify-between px-4 py-4 sm:px-7 sm:py-5 md:px-9 md:py-6">
          <div>
            {/* Top Utility Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors group"
              >
                <ArrowLeft className="w-3.5 h-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
                <span>{t('Back to home')}</span>
              </Link>
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[#64748B]">
                {mode === 'signin'
                  ? t('Member Access')
                  : t('Instant Signup')}
              </span>
            </div>

            {/* Mode-Specific Headline & Subtitle */}
            <div className="mb-4">
              <h1 className="font-display text-[24px] sm:text-[26px] font-bold text-[#0F172A] tracking-[-0.03em] leading-[1.15]">
                <span className="text-reveal-mask">
                  <span className="animate-text-reveal" style={{ animationDelay: '50ms' }}>
                    {copy.formTitle}
                  </span>
                </span>
              </h1>
              <p className="text-[13.5px] text-[#64748B] mt-1 leading-snug">
                {copy.formSubtitle}
              </p>
            </div>

            {/* Modern Neutral Segmented Switcher */}
            <div className="auth-segmented w-full flex items-center" role="tablist">
              <div
                className="auth-segmented-thumb"
                style={{
                  transform: mode === 'signin' ? 'translateX(0%)' : 'translateX(100%)',
                }}
              />
              <Link
                to="/login"
                role="tab"
                aria-selected={mode === 'signin'}
                className={
                  mode === 'signin'
                    ? 'relative z-10 w-1/2 h-full text-[13.5px] font-semibold text-[#0F172A] transition-colors flex items-center justify-center'
                    : 'relative z-10 w-1/2 h-full text-[13.5px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors flex items-center justify-center'
                }
              >
                {t(content.signInTabLabel)}
              </Link>
              <Link
                to="/register"
                role="tab"
                aria-selected={mode === 'create'}
                className={
                  mode === 'create'
                    ? 'relative z-10 w-1/2 h-full text-[13.5px] font-semibold text-[#0F172A] transition-colors flex items-center justify-center'
                    : 'relative z-10 w-1/2 h-full text-[13.5px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors flex items-center justify-center'
                }
              >
                {t(content.createAccountTabLabel)}
              </Link>
            </div>

            {/* Form Body */}
            {children}

            {/* Optional Portal Notice / Policy Drawer */}
            {noticeMessage && (
              <div
                role="status"
                className="mt-5 rounded-[14px] bg-slate-50 border border-slate-200/90 px-4 py-3 text-[13px] text-[#0F172A] flex items-start justify-between gap-3"
              >
                <div>
                  {noticeTitle && (
                    <p className="font-semibold text-[#0F172A] mb-0.5">{noticeTitle}</p>
                  )}
                  <p className="text-[#475569] leading-relaxed">{noticeMessage}</p>
                </div>
                {onCloseNotice && (
                  <button
                    type="button"
                    aria-label="Dismiss notice"
                    onClick={onCloseNotice}
                    className="text-[#64748B] hover:text-[#0F172A] p-1 rounded-lg hover:bg-slate-200/60 transition shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bottom Mode Switch Footer */}
          <div className="mt-4 pt-3.5 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[13px] text-[#64748B]">
            <span>
              {mode === 'signin'
                ? t('New to the sports portal?')
                : t('Already have an account?')}
            </span>
            <Link
              to={mode === 'signin' ? '/register' : '/login'}
              className="font-semibold text-[#165DF5] hover:text-[#0F50DC] transition-colors"
            >
              {mode === 'signin'
                ? t('Create an account →')
                : t('Sign in instead →')}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
