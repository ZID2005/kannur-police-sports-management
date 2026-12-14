import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Home,
  IdCard,
  KeyRound,
  LogIn,
  LogOut,
  Menu,
  ReceiptText,
  ShieldCheck,
  UserCircle2,
  UserPlus,
  X,
} from 'lucide-react';
import { AmbientBackground } from '@/components/ui/AmbientBackground';
import { PageLoader } from '@/components/ui/PageLoader';
import { PasswordChangeModal } from '@/components/auth/PasswordChangeModal';
import { PendingApprovalGate } from '@/components/auth/PendingApprovalGate';
import { BrandMark } from '@/components/ui/BrandMark';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { PortalFooter } from '@/components/layout/PortalFooter';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { publicNav } from '@/data/mockData';
import { prefetchUserMemberships } from '@/utils/idCardCache';
import { getUserRoleDisplayLabel, isVerifiedGovtUser } from '@/utils/userAccess';

interface PublicLayoutProps {
  /**
   * `app`  – public portal header (brand, floating nav pills, auth / account controls)
   * `auth` – minimal header used on Sign in / Create account (brand lockup)
   */
  variant?: 'app' | 'auth';
}

const mobileIcons = {
  Home,
  Bookings: CalendarDays,
  'My Bookings': ReceiptText,
  Membership: CreditCard,
} as const;

function getInitials(name?: string | null): string {
  if (!name) return 'U';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * Shared shell for all Member Portal routes.
 */
export function PublicLayout({ variant = 'app' }: PublicLayoutProps) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, loading: authLoading, membershipSummary, pendingIdCardSave, logout } = useAuth();
  const { t } = useLanguage();
  const prefersReducedMotion = Boolean(useReducedMotion());

  const isPendingApprovalGateActive = Boolean(
    variant === 'app' &&
      user &&
      user.role !== 'STAFF_ADMIN' &&
      (user.govtVerificationStatus === 'PENDING' ||
        user.govtVerificationStatus === 'DECLINED')
  );
  const isIdCardSaveGateActive = Boolean(
    variant === 'app' &&
      !isPendingApprovalGateActive &&
      user &&
      user.role !== 'STAFF_ADMIN' &&
      pendingIdCardSave
  );
  const hasMembership = Boolean(membershipSummary);
  const isIdCardRoute = location.pathname === '/id-card';
  const isHomeRoute = location.pathname === '/';
  const showFooter = authLoading
    ? false
    : user
      ? isHomeRoute && !isPendingApprovalGateActive && !isIdCardSaveGateActive
      : true;
  const handlePrefetchIdCard = () => {
    prefetchUserMemberships(user?.id);
  };

  const navLabel = (label: string) => label;

  const handleLogout = async () => {
    setAccountOpen(false);
    setMobileOpen(false);
    await logout();
    navigate('/login');
  };

  useEffect(() => {
    setAccountOpen(false);
    setMobileOpen(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 14);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setAccountOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  useEffect(() => {
    if (!mobileOpen && !accountOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setAccountOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, accountOpen]);

  useEffect(() => {
    if (!mobileOpen || isIdCardSaveGateActive) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileOpen, isIdCardSaveGateActive]);

  if (variant === 'auth') {
    return (
      <div className="kcp-app-shell min-h-screen relative flex flex-col selection:bg-blue-100 selection:text-blue-900">
        <div className="print:hidden">
          <AmbientBackground />
        </div>
        <div className="min-h-[calc(100svh-1rem)] flex flex-col">
          <header className="print:hidden relative z-20 w-full">
            <div className="w-full max-w-[1200px] mx-auto h-[60px] px-4 md:px-6 flex items-center justify-between">
              <BrandMark variant="tint" />
            </div>
          </header>
          <main className="relative z-10 flex-1 flex flex-col">
            <Suspense
              fallback={
                <PageLoader
                  kind="wave"
                  caption={t('Loading Kannur City Police Sports Portal...')}
                />
              }
            >
              <Outlet />
            </Suspense>
          </main>
        </div>
        {showFooter && <PortalFooter />}
      </div>
    );
  }

  if (isIdCardSaveGateActive && location.pathname !== '/id-card') {
    return <Navigate to="/id-card" replace />;
  }

  const isStaffAdmin = user?.role === 'STAFF_ADMIN';
  const isVerifiedGovt = isVerifiedGovtUser(user);
  const userCategoryLabel = t(getUserRoleDisplayLabel(user));

  return (
    <div className="kcp-app-shell min-h-screen relative flex flex-col selection:bg-blue-100 selection:text-blue-900">
      <div className="print:hidden">
        <AmbientBackground />
      </div>

      {/* Sticky Floating / Container-Aligned Header (hidden when printing receipts) */}
      <header className="print:hidden sticky top-0 z-50 w-full px-3 sm:px-4 md:px-6 pt-3 md:pt-4">
        <div
          className={`w-full max-w-[1200px] mx-auto h-[62px] md:h-[68px] px-3 sm:px-4 lg:px-5 rounded-[22px] md:rounded-full flex items-center justify-between gap-2 transition-[background-color,border-color,box-shadow] duration-300 ${
            scrolled
              ? 'bg-white/80 backdrop-blur-md md:backdrop-blur-2xl border border-white/90 shadow-[0_14px_38px_-12px_rgba(15,23,42,0.12),0_1px_0_rgba(255,255,255,0.9)_inset]'
              : 'bg-transparent border border-transparent shadow-none'
          }`}
        >
          {/* Left: Brand Lockup */}
          <div className="flex items-center min-w-0 flex-1 lg:flex-none">
            {isIdCardSaveGateActive ? (
              <div className="pointer-events-none select-none min-w-0">
                <BrandMark />
              </div>
            ) : (
              <BrandMark />
            )}
          </div>

          {/* Center: Floating Glass Navigation Capsule (desktop) — locked during mandatory Save ID Card gate */}
          {isIdCardSaveGateActive ? (
            <div className="hidden lg:flex items-center gap-2 px-4 py-2 rounded-full bg-blue-50/90 border border-blue-200/80 text-[#0F50DC] text-[13px] font-semibold shadow-sm">
              <IdCard className="w-4 h-4" />
              <span>{t('Save Official ID Card to Unlock Portal')}</span>
            </div>
          ) : (
            <nav
              aria-label="Primary navigation"
              className={`hidden lg:flex items-center gap-1 rounded-full p-1 transition-[background-color,border-color,box-shadow] duration-300 ${
                scrolled
                  ? 'bg-[#111418]/[0.035] border border-black/[0.04]'
                  : 'bg-white/70 backdrop-blur-2xl border border-white/90 shadow-[0_8px_24px_-8px_rgba(31,111,255,0.12),inset_0_1px_0_rgba(255,255,255,0.95)]'
              }`}
            >
              {publicNav.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    isActive
                      ? 'px-4 lg:px-5 py-2 rounded-full bg-white text-[#1F6FFF] text-[13.5px] lg:text-[14px] font-semibold shadow-[0_2px_10px_rgba(31,111,255,0.14)] transition-all duration-200 whitespace-nowrap'
                      : 'px-4 lg:px-5 py-2 rounded-full text-[#4B5563] hover:text-[#111418] hover:bg-white/60 text-[13.5px] lg:text-[14px] font-medium transition-all duration-200 whitespace-nowrap'
                  }
                >
                  {navLabel(item.label)}
                </NavLink>
              ))}
              {user && hasMembership && (
                <NavLink
                  to="/id-card"
                  onPointerEnter={handlePrefetchIdCard}
                  onFocus={handlePrefetchIdCard}
                  className={({ isActive }) =>
                    isActive
                      ? 'px-4 lg:px-5 py-2 rounded-full bg-white text-[#1F6FFF] text-[13.5px] lg:text-[14px] font-semibold shadow-[0_2px_10px_rgba(31,111,255,0.14)] transition-all duration-200 whitespace-nowrap inline-flex items-center gap-1.5'
                      : 'px-4 lg:px-5 py-2 rounded-full text-[#4B5563] hover:text-[#111418] hover:bg-white/60 text-[13.5px] lg:text-[14px] font-medium transition-all duration-200 whitespace-nowrap inline-flex items-center gap-1.5'
                  }
                >
                  <IdCard className="w-3.5 h-3.5" />
                  <span>{navLabel('My ID Card')}</span>
                </NavLink>
              )}
            </nav>
          )}

          {/* Right: Auth-Aware Controls (single shared NotificationBell mounted once across breakpoints) */}
          <div className="flex items-center justify-end gap-1.5 sm:gap-2 shrink-0">
            {!authLoading && user && !isIdCardSaveGateActive && (
              <NotificationBell userId={user.id} />
            )}

            {/* Desktop right controls */}
            <div className="hidden lg:flex items-center justify-end gap-2 shrink-0">
              {authLoading ? (
                <div
                  aria-hidden="true"
                  className="h-10 w-[148px] rounded-full bg-white/55 border border-white/80 animate-pulse motion-reduce:animate-none"
                />
              ) : user && isIdCardSaveGateActive ? (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="h-10 px-4 rounded-full bg-white/85 hover:bg-red-50 border border-slate-200 hover:border-red-200 text-[#E5484D] text-[13.5px] font-semibold inline-flex items-center gap-2 shadow-sm transition"
                >
                  <LogOut className="w-4 h-4" />
                  <span>{t('Sign out')}</span>
                </button>
              ) : user ? (
                <div className="relative" ref={menuRef}>
                  <button
                    type="button"
                    aria-label="Account"
                    aria-expanded={accountOpen}
                    onClick={() => setAccountOpen((o) => !o)}
                    className={`h-10 pl-1.5 pr-3 rounded-full flex items-center gap-2 transition-all duration-200 shadow-sm ${
                      accountOpen
                        ? 'bg-[#1F6FFF] text-white shadow-blue-500/25'
                        : 'bg-white/80 backdrop-blur-xl border border-white/95 text-[#111418] hover:bg-white'
                    }`}
                  >
                    <span
                      className={`w-7 h-7 rounded-full text-[12px] font-bold flex items-center justify-center ${
                        accountOpen
                          ? 'bg-white/20 text-white'
                          : 'bg-[#1F6FFF]/12 text-[#1F6FFF]'
                      }`}
                    >
                      {getInitials(user.full_name)}
                    </span>
                    <span className="text-[13.5px] font-semibold max-w-[110px] truncate">
                      {user.full_name.split(' ')[0]}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-200 ${
                        accountOpen ? 'rotate-180 text-white/80' : 'text-[#6B7280]'
                      }`}
                    />
                  </button>

                  {accountOpen && (
                    <div
                      className="absolute right-0 top-[calc(100%+12px)] w-[276px] rounded-[24px] p-4 z-50 text-left"
                      style={{
                        background: 'rgba(255, 255, 255, 0.96)',
                        backdropFilter: 'blur(40px)',
                        WebkitBackdropFilter: 'blur(40px)',
                        border: '1px solid rgba(255, 255, 255, 0.95)',
                        boxShadow: '0 18px 44px rgba(15, 23, 42, 0.14)',
                      }}
                    >
                      <div className="pb-3 px-1">
                        <p className="font-display text-[16px] font-bold text-[#111418] leading-tight truncate">
                          {user.full_name}
                        </p>
                        <p className="text-[12.5px] font-mono text-[#6B7280] mt-0.5 truncate">
                          @{user.username}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                              isStaffAdmin
                                ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                                : isVerifiedGovt
                                  ? 'bg-blue-50 border-blue-200 text-[#0F50DC]'
                                  : 'bg-slate-100 border-slate-200 text-[#334155]'
                            }`}
                          >
                            <ShieldCheck className="w-3 h-3" />
                            {userCategoryLabel}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            {t('Active')}
                          </span>
                        </div>
                      </div>

                      <div className="h-px bg-black/[0.06] my-1" />

                      <div className="py-1 flex flex-col gap-0.5">
                        {isStaffAdmin && (
                          <Link
                            to="/admin/dashboard"
                            className="flex items-center justify-between px-2.5 py-2 rounded-xl text-[13.5px] font-semibold text-indigo-700 bg-indigo-50/70 hover:bg-indigo-50 transition mb-0.5"
                          >
                            <span className="inline-flex items-center gap-2">
                              <ShieldCheck className="w-4 h-4 text-indigo-600" />
                              {t('Admin Console')}
                            </span>
                            <ChevronRight className="w-4 h-4 text-indigo-400" />
                          </Link>
                        )}
                        {hasMembership && (
                          <Link
                            to="/id-card"
                            onPointerEnter={handlePrefetchIdCard}
                            onFocus={handlePrefetchIdCard}
                            className="flex items-center justify-between px-2.5 py-2 rounded-xl text-[13.5px] font-medium text-[#111418] hover:bg-black/[0.04] transition"
                          >
                            <span className="inline-flex items-center gap-2">
                              <IdCard className="w-4 h-4 text-[#1F6FFF]" />
                              {t('My ID Card')}
                            </span>
                            <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                          </Link>
                        )}
                        <Link
                          to="/my-bookings"
                          className="flex items-center justify-between px-2.5 py-2 rounded-xl text-[13.5px] font-medium text-[#111418] hover:bg-black/[0.04] transition"
                        >
                          <span className="inline-flex items-center gap-2">
                            <ReceiptText className="w-4 h-4 text-[#1F6FFF]" />
                            {t('My Bookings & Receipts')}
                          </span>
                          <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                        </Link>
                        <Link
                          to="/account"
                          className="flex items-center justify-between px-2.5 py-2 rounded-xl text-[13.5px] font-medium text-[#111418] hover:bg-black/[0.04] transition"
                        >
                          <span className="inline-flex items-center gap-2">
                            <UserCircle2 className="w-4 h-4 text-[#1F6FFF]" />
                            {t('Account & Profile')}
                          </span>
                          <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            setAccountOpen(false);
                            setChangePasswordOpen(true);
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13.5px] font-medium text-[#111418] hover:bg-black/[0.04] transition text-left"
                        >
                          <span className="inline-flex items-center gap-2">
                            <KeyRound className="w-4 h-4 text-[#1F6FFF]" />
                            {t('Change Password')}
                          </span>
                          <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                        </button>
                      </div>

                      <div className="h-px bg-black/[0.06] my-1" />

                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13.5px] font-semibold text-[#E5484D] hover:bg-red-500/[0.06] transition"
                        >
                          <LogOut className="w-4 h-4" />
                          <span>{t('Log out')}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Link
                    to="/login"
                    className="h-10 px-4 rounded-full bg-white/75 backdrop-blur-xl border border-white/95 hover:bg-white text-[#111418] text-[14px] font-semibold inline-flex items-center gap-1.5 shadow-sm transition-all duration-200 hover:-translate-y-[1px]"
                  >
                    <span>{t('Sign in')}</span>
                  </Link>
                  <Link
                    to="/register"
                    className="h-10 px-5 rounded-full bg-[#1F6FFF] hover:bg-[#155EE6] text-white text-[14px] font-semibold inline-flex items-center gap-1.5 shadow-[0_8px_20px_rgba(31,111,255,0.28)] transition-all duration-200 hover:-translate-y-[1px] hover:shadow-[0_10px_24px_rgba(31,111,255,0.36)]"
                  >
                    <span>{t('Get started')}</span>
                  </Link>
                </div>
              )}
            </div>

            {/* Mobile right controls */}
            <div className="lg:hidden flex items-center gap-1.5 sm:gap-2 shrink-0">
              {authLoading ? (
                <>
                  <div
                    aria-hidden="true"
                    className="h-11 w-[72px] rounded-full bg-white/55 border border-white/80 animate-pulse motion-reduce:animate-none"
                  />
                  <button
                    type="button"
                    aria-label="Open menu"
                    aria-expanded={mobileOpen}
                    aria-controls="kcp-mobile-nav-drawer"
                    onClick={() => setMobileOpen(true)}
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-white/85 border border-white flex items-center justify-center text-[#191C20] shadow-sm"
                  >
                    <Menu className="w-5 h-5" />
                  </button>
                </>
              ) : user && isIdCardSaveGateActive ? (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="h-11 px-4 rounded-full bg-white/90 border border-red-200 text-[#E5484D] text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-sm"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{t('Sign out')}</span>
                </button>
              ) : (
                <>
                  {user ? (
                    <Link
                      to="/account"
                      aria-label="Account & Profile"
                      className="h-11 w-11 min-[430px]:w-auto px-1 min-[430px]:pl-1.5 min-[430px]:pr-3 rounded-full bg-white/85 border border-white text-[#111418] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm"
                    >
                      <span className="w-8 h-8 rounded-full bg-[#1F6FFF]/12 text-[#1F6FFF] text-[11px] font-bold flex items-center justify-center shrink-0">
                        {getInitials(user.full_name)}
                      </span>
                      <span className="hidden min-[430px]:inline max-w-[76px] truncate">
                        {user.full_name.split(' ')[0]}
                      </span>
                    </Link>
                  ) : (
                    <Link
                      to="/login"
                      className="h-11 px-4 rounded-full bg-[#1F6FFF] text-white text-[13px] font-semibold inline-flex items-center shadow-sm shadow-blue-500/25"
                    >
                      {t('Sign in')}
                    </Link>
                  )}
                  <button
                    type="button"
                    aria-label="Open menu"
                    aria-expanded={mobileOpen}
                    aria-controls="kcp-mobile-nav-drawer"
                    onClick={() => setMobileOpen(true)}
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-white/85 border border-white flex items-center justify-center text-[#191C20] shadow-sm"
                  >
                    <Menu className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile sliding glass sheet */}
      <AnimatePresence>
        {mobileOpen && !isIdCardSaveGateActive && (
          <div className="print:hidden lg:hidden fixed inset-0 z-[60]">
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.2 }}
              className="absolute inset-0 bg-slate-900/25 backdrop-blur-[5px]"
              onClick={() => setMobileOpen(false)}
            />
            <motion.aside
              id="kcp-mobile-nav-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Mobile navigation"
              initial={prefersReducedMotion ? false : { opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -16 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.24, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 w-full max-h-[100dvh] overflow-y-auto overscroll-contain rounded-b-[34px] px-6 pt-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] flex flex-col gap-1.5 bg-white/95 backdrop-blur-md md:backdrop-blur-2xl border border-white/95 shadow-[0_20px_50px_rgba(15,23,42,0.15)]"
            >
              <div className="flex items-center justify-between gap-2 pb-2">
                <div onClick={() => setMobileOpen(false)} className="min-w-0 flex-1">
                  <BrandMark />
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setMobileOpen(false)}
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-white/90 border border-white hover:bg-white active:scale-95 flex items-center justify-center text-[#191C20] transition shadow-sm shrink-0"
                >
                  <X className="w-5 h-5" strokeWidth={1.6} />
                </button>
              </div>
              <nav className="flex flex-col gap-1">
                {publicNav.map((item) => {
                  const Icon = mobileIcons[item.label as keyof typeof mobileIcons] ?? Home;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        isActive
                          ? 'h-12 px-3.5 rounded-2xl bg-[#0053CD]/10 text-[#0053CD] flex items-center justify-between font-semibold text-[15px] transition'
                          : 'h-12 px-3.5 rounded-2xl text-[#191C20] hover:bg-black/[0.03] active:bg-black/[0.06] flex items-center justify-between font-medium text-[15px] transition'
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <div className="flex items-center gap-3">
                            <Icon className="w-5 h-5" strokeWidth={1.8} />
                            <span>{navLabel(item.label)}</span>
                          </div>
                          {isActive && (
                            <div className="w-7 h-7 rounded-full bg-[#0053CD]/15 flex items-center justify-center">
                              <Check className="w-4 h-4" />
                            </div>
                          )}
                        </>
                      )}
                    </NavLink>
                  );
                })}

                {user && (
                  <>
                    {isStaffAdmin && (
                      <NavLink
                        to="/admin/dashboard"
                        onClick={() => setMobileOpen(false)}
                        className={({ isActive }) =>
                          isActive
                            ? 'h-12 px-3.5 rounded-2xl bg-indigo-50 text-indigo-700 flex items-center justify-between font-semibold text-[15px] transition'
                            : 'h-12 px-3.5 rounded-2xl bg-indigo-50/60 text-indigo-700 hover:bg-indigo-50 flex items-center justify-between font-semibold text-[15px] transition'
                        }
                      >
                        <div className="flex items-center gap-3">
                          <ShieldCheck className="w-5 h-5" strokeWidth={1.8} />
                          <span>{t('Admin Console')}</span>
                        </div>
                        <ChevronRight className="w-4 h-4 text-indigo-400" />
                      </NavLink>
                    )}
                    {hasMembership && (
                      <NavLink
                        to="/id-card"
                        onClick={() => setMobileOpen(false)}
                        onPointerEnter={handlePrefetchIdCard}
                        onFocus={handlePrefetchIdCard}
                        className={({ isActive }) =>
                          isActive
                            ? 'h-12 px-3.5 rounded-2xl bg-[#0053CD]/10 text-[#0053CD] flex items-center justify-between font-semibold text-[15px] transition'
                            : 'h-12 px-3.5 rounded-2xl text-[#191C20] hover:bg-black/[0.03] flex items-center justify-between font-medium text-[15px] transition'
                        }
                      >
                        <div className="flex items-center gap-3">
                          <IdCard className="w-5 h-5" strokeWidth={1.8} />
                          <span>{t('My ID Card')}</span>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                      </NavLink>
                    )}
                    <NavLink
                      to="/account"
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        isActive
                          ? 'h-12 px-3.5 rounded-2xl bg-[#0053CD]/10 text-[#0053CD] flex items-center justify-between font-semibold text-[15px] transition'
                          : 'h-12 px-3.5 rounded-2xl text-[#191C20] hover:bg-black/[0.03] flex items-center justify-between font-medium text-[15px] transition'
                      }
                    >
                      <div className="flex items-center gap-3">
                        <UserCircle2 className="w-5 h-5" strokeWidth={1.8} />
                        <span>{t('Account & Profile')}</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                    </NavLink>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileOpen(false);
                        setChangePasswordOpen(true);
                      }}
                      className="h-12 px-3.5 rounded-2xl text-[#191C20] hover:bg-black/[0.03] flex items-center justify-between font-medium text-[15px] transition text-left"
                    >
                      <div className="flex items-center gap-3">
                        <KeyRound className="w-5 h-5" strokeWidth={1.8} />
                        <span>{t('Change Password')}</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#9CA3AF]" />
                    </button>
                  </>
                )}

                <div className="my-1.5 border-t border-black/[0.07]" />

                {authLoading ? null : user ? (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="h-12 px-3.5 rounded-2xl text-[#E5484D] hover:bg-red-50/60 flex items-center gap-3 font-semibold text-[15px] transition text-left"
                  >
                    <LogOut className="w-5 h-5" strokeWidth={1.8} />
                    <span>{t('Log out')}</span>
                  </button>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <Link
                      to="/login"
                      onClick={() => setMobileOpen(false)}
                      className="h-11 rounded-2xl bg-[#1F6FFF]/10 text-[#0053CD] hover:bg-[#1F6FFF]/15 flex items-center justify-center gap-2 font-semibold text-[14px] transition"
                    >
                      <LogIn className="w-4 h-4" strokeWidth={2} />
                      <span>{t('Sign in')}</span>
                    </Link>
                    <Link
                      to="/register"
                      onClick={() => setMobileOpen(false)}
                      className="h-11 rounded-2xl bg-[#1F6FFF] text-white hover:bg-[#155EE6] flex items-center justify-center gap-2 font-semibold text-[14px] shadow-sm shadow-blue-500/25 transition"
                    >
                      <UserPlus className="w-4 h-4" strokeWidth={2} />
                      <span>{t('Register')}</span>
                    </Link>
                  </div>
                )}
              </nav>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      <main
        className={`relative z-10 flex-1 flex flex-col ${
          isIdCardRoute ? 'bg-transparent p-0 m-0' : ''
        }`}
      >
        <Suspense
          fallback={
            <PageLoader
              kind="wave"
              caption={t('Loading Kannur City Police Sports Portal...')}
            />
          }
        >
          <Outlet />
        </Suspense>
      </main>

      {showFooter && <PortalFooter />}

      {/* Voluntary Change Password Modal */}
      <PasswordChangeModal
        open={changePasswordOpen && !user?.must_change_password}
        mandatory={false}
        onClose={() => setChangePasswordOpen(false)}
      />

      {/* Mandatory Password Replacement Gate (blocks booking/pass actions after Desk Reset) */}
      <PasswordChangeModal open={Boolean(user?.must_change_password)} mandatory />

      {/* Mandatory Govt / Police PEN Verification Gate (portaled to document.body) */}
      <PendingApprovalGate />
    </div>
  );
}
