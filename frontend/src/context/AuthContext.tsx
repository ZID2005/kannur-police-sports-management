import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import {
  ApiError,
  authApi,
  subscribeUnauthorizedSession,
  type ApiMembershipRenewalSummary,
  type ApiPendingIdCardSave,
  type AuthUser,
  type BackendUserRole,
  type MemberOnboardingFields,
} from '@/api/client';
import { clearIdCardCache } from '@/utils/idCardCache';
import { clearUserSessionCaches } from '@/utils/userAccess';
import { useLanguage } from '@/context/LanguageContext';
import { PageLoader } from '@/components/ui/PageLoader';

const AUTH_SYNC_STORAGE_KEY = 'kcp_auth_session_sync';

function broadcastAuthSessionChange(): void {
  try {
    window.localStorage.setItem(AUTH_SYNC_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore storage unavailability (e.g., strict private browsing quotas)
  }
}

export interface LoginPayload {
  identifier?: string;
  username?: string;
  email?: string;
  password: string;
}

export interface RegisterPayload {
  username?: string;
  password: string;
  full_name: string;
  email?: string | null;
  role?: 'PUBLIC' | 'GOVT_PERSONNEL';
  penNumber?: string | null;
  govtDepartment?: string | null;
}

export type UpdateProfilePayload = {
  full_name?: string;
  email?: string | null;
  photo_data_url?: string | null;
} & MemberOnboardingFields;

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  membershipSummary: ApiMembershipRenewalSummary | null;
  pendingIdCardSave: ApiPendingIdCardSave | null;
  loading: boolean;
  sessionExpiredMessage: string | null;
  clearSessionExpiredMessage: () => void;
  setPendingIdCardSaveState: (next: ApiPendingIdCardSave | null) => void;
  login: (payload: LoginPayload) => Promise<AuthUser>;
  register: (payload: RegisterPayload) => Promise<AuthUser>;
  updateProfile: (payload: UpdateProfilePayload) => Promise<AuthUser>;
  changePassword: (payload: ChangePasswordPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: (options?: { markExpiredIfSignedOut?: boolean }) => Promise<AuthUser | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function getRoleRedirectPath(role: BackendUserRole): string {
  switch (role) {
    case 'STAFF_ADMIN':
      return '/admin/dashboard';
    case 'PUBLIC':
    case 'GOVT_PERSONNEL':
    default:
      return '/';
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [membershipSummary, setMembershipSummary] =
    useState<ApiMembershipRenewalSummary | null>(null);
  const [pendingIdCardSave, setPendingIdCardSave] = useState<ApiPendingIdCardSave | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);
  const userRef = useRef<AuthUser | null>(null);
  const lastUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    const nextUserId = user?.id ?? null;
    if (lastUserIdRef.current !== null && lastUserIdRef.current !== nextUserId) {
      clearUserSessionCaches();
    }
    lastUserIdRef.current = nextUserId;
  }, [user?.id]);

  const applyMeSnapshot = useCallback(
    (data: {
      user: AuthUser;
      photo_data_url?: string | null;
      membership_summary?: ApiMembershipRenewalSummary | null;
      pending_id_card_save?: ApiPendingIdCardSave | null;
    }): AuthUser => {
      const mergedUser: AuthUser = {
        ...data.user,
        photo_data_url:
          data.photo_data_url !== undefined
            ? data.photo_data_url
            : data.user.photo_data_url !== undefined
              ? data.user.photo_data_url
              : null,
      };
      if (userRef.current && userRef.current.id !== mergedUser.id) {
        clearIdCardCache();
        clearUserSessionCaches();
      }
      userRef.current = mergedUser;
      setUser(mergedUser);
      setMembershipSummary(data.membership_summary ?? null);
      setPendingIdCardSave(data.pending_id_card_save ?? null);
      return mergedUser;
    },
    []
  );

  const clearSessionState = useCallback(() => {
    clearIdCardCache();
    clearUserSessionCaches();
    userRef.current = null;
    setUser(null);
    setMembershipSummary(null);
    setPendingIdCardSave(null);
  }, []);

  const clearSessionExpiredMessage = useCallback(() => {
    setSessionExpiredMessage(null);
  }, []);

  const setPendingIdCardSaveState = useCallback((next: ApiPendingIdCardSave | null) => {
    setPendingIdCardSave(next);
  }, []);

  const refreshUser = useCallback(
    async (options?: { markExpiredIfSignedOut?: boolean }): Promise<AuthUser | null> => {
      const hadActiveUser = userRef.current !== null;
      try {
        const data = await authApi.me();
        const merged = applyMeSnapshot(data);
        setSessionExpiredMessage(null);
        return merged;
      } catch (error) {
        clearSessionState();
        if (
          hadActiveUser &&
          error instanceof ApiError &&
          error.status === 403 &&
          (error.errorCode === 'ACCOUNT_BANNED' || error.errorCode === 'ACCOUNT_SUSPENDED')
        ) {
          setSessionExpiredMessage(error.message);
          return null;
        }
        if (
          options?.markExpiredIfSignedOut &&
          hadActiveUser &&
          error instanceof ApiError &&
          error.status === 401
        ) {
          setSessionExpiredMessage(
            error.errorCode === 'SESSION_REVOKED'
              ? 'Your previous session was revoked or signed out. Please sign in again to continue.'
              : 'Your session expired or was signed out in another tab. Please sign in again to continue.'
          );
        }
        return null;
      }
    },
    [applyMeSnapshot, clearSessionState]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await authApi.me();
        if (active) {
          applyMeSnapshot(data);
        }
      } catch (err) {
        if (active) {
          clearSessionState();
          if (
            err instanceof ApiError &&
            err.status === 403 &&
            (err.errorCode === 'ACCOUNT_BANNED' || err.errorCode === 'ACCOUNT_SUSPENDED')
          ) {
            setSessionExpiredMessage(err.message);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [applyMeSnapshot, clearSessionState]);

  // Automatically clear stale UI state and prompt clean re-login if any authenticated API call returns 401 or ACCOUNT_BANNED/SUSPENDED
  useEffect(() => {
    return subscribeUnauthorizedSession((error) => {
      if (userRef.current !== null) {
        clearSessionState();
        if (
          error.status === 403 &&
          (error.errorCode === 'ACCOUNT_BANNED' || error.errorCode === 'ACCOUNT_SUSPENDED')
        ) {
          setSessionExpiredMessage(error.message);
          return;
        }
        setSessionExpiredMessage(
          error.errorCode === 'SESSION_REVOKED'
            ? 'Your session was revoked or replaced by another sign-in. Please sign in again.'
            : 'Authentication required — your session expired or was signed out. Please sign in again.'
        );
      }
    });
  }, [clearSessionState]);

  // Keep open tabs synchronized when switching accounts (e.g. member logout -> admin login) or returning focus
  useEffect(() => {
    let lastCheckMs = 0;

    const revalidateLiveCookie = () => {
      if (!userRef.current) return;
      const now = Date.now();
      if (now - lastCheckMs < 5000) return;
      lastCheckMs = now;
      void refreshUser({ markExpiredIfSignedOut: true });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        revalidateLiveCookie();
      }
    };

    const handleStorageSync = (event: StorageEvent) => {
      if (event.key === AUTH_SYNC_STORAGE_KEY) {
        void refreshUser({ markExpiredIfSignedOut: true });
      }
    };

    window.addEventListener('focus', revalidateLiveCookie);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      window.removeEventListener('focus', revalidateLiveCookie);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [refreshUser]);

  const login = useCallback(async (payload: LoginPayload): Promise<AuthUser> => {
    const data = await authApi.login(payload);
    // Validate the live HttpOnly kcp_session cookie via GET /api/auth/me before entering protected screens
    try {
      const liveSession = await authApi.me();
      const merged = applyMeSnapshot(liveSession);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return merged;
    } catch (verifyError) {
      if (verifyError instanceof ApiError && verifyError.status === 401) {
        clearSessionState();
        throw new ApiError(
          'Sign-in succeeded, but your browser did not retain the session cookie. Please ensure cookies are enabled for this address and try again.',
          401,
          'SESSION_COOKIE_NOT_PERSISTED'
        );
      }
      userRef.current = data.user;
      setUser(data.user);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return data.user;
    }
  }, [applyMeSnapshot, clearSessionState]);

  const register = useCallback(async (payload: RegisterPayload): Promise<AuthUser> => {
    const data = await authApi.register(payload);
    try {
      const liveSession = await authApi.me();
      const merged = applyMeSnapshot(liveSession);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return merged;
    } catch (verifyError) {
      if (verifyError instanceof ApiError && verifyError.status === 401) {
        clearSessionState();
        throw new ApiError(
          'Your account was created, but your browser did not retain the login session cookie. Please allow cookies for this site and sign in.',
          401,
          'SESSION_COOKIE_NOT_PERSISTED'
        );
      }
      if (
        verifyError instanceof ApiError &&
        verifyError.status === 403 &&
        (verifyError.errorCode === 'ACCOUNT_BANNED' || verifyError.errorCode === 'ACCOUNT_SUSPENDED')
      ) {
        clearSessionState();
        setSessionExpiredMessage(verifyError.message);
        throw verifyError;
      }
      userRef.current = data.user;
      setUser(data.user);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return data.user;
    }
  }, [applyMeSnapshot, clearSessionState]);

  const updateProfile = useCallback(async (payload: UpdateProfilePayload): Promise<AuthUser> => {
    const data = await authApi.updateProfile(payload);
    const mergedUser: AuthUser = {
      ...data.user,
      photo_data_url:
        data.photo_data_url !== undefined
          ? data.photo_data_url
          : data.user.photo_data_url !== undefined
            ? data.user.photo_data_url
            : userRef.current?.photo_data_url ?? null,
    };
    userRef.current = mergedUser;
    setUser(mergedUser);
    return mergedUser;
  }, []);

  const changePassword = useCallback(async (payload: ChangePasswordPayload): Promise<AuthUser> => {
    const data = await authApi.changePassword(payload);
    // Verify the freshly issued HttpOnly kcp_session cookie via GET /api/auth/me (matching login())
    try {
      const liveSession = await authApi.me();
      const merged = applyMeSnapshot(liveSession);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return merged;
    } catch (verifyError) {
      if (verifyError instanceof ApiError && verifyError.status === 401) {
        clearSessionState();
        throw new ApiError(
          'Your password was updated, but your browser did not retain the refreshed session cookie. Please sign in with your new password.',
          401,
          'SESSION_COOKIE_NOT_PERSISTED'
        );
      }
      userRef.current = data.user;
      setUser(data.user);
      setSessionExpiredMessage(null);
      broadcastAuthSessionChange();
      return data.user;
    }
  }, [applyMeSnapshot, clearSessionState]);

  const logout = useCallback(async (): Promise<void> => {
    clearSessionState();
    setSessionExpiredMessage(null);
    try {
      await authApi.logout();
    } finally {
      clearSessionState();
      broadcastAuthSessionChange();
    }
  }, [clearSessionState]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      membershipSummary,
      pendingIdCardSave,
      loading,
      sessionExpiredMessage,
      clearSessionExpiredMessage,
      setPendingIdCardSaveState,
      login,
      register,
      updateProfile,
      changePassword,
      logout,
      refreshUser,
    }),
    [
      user,
      membershipSummary,
      pendingIdCardSave,
      loading,
      sessionExpiredMessage,
      clearSessionExpiredMessage,
      setPendingIdCardSaveState,
      login,
      register,
      updateProfile,
      changePassword,
      logout,
      refreshUser,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return context;
}

interface ProtectedRouteProps {
  allowedRoles?: BackendUserRole[];
  children?: ReactNode;
}

export function ProtectedRoute({ allowedRoles, children }: ProtectedRouteProps) {
  const { user, loading, sessionExpiredMessage } = useAuth();
  const { t } = useLanguage();
  const location = useLocation();

  if (loading) {
    return (
      <PageLoader
        fullScreen
        kind="think"
        caption={t('Verifying Kannur City Police session...')}
      />
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        state={{
          from: `${location.pathname}${location.search}`,
          sessionExpiredMessage: sessionExpiredMessage ?? undefined,
        }}
        replace
      />
    );
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getRoleRedirectPath(user.role)} replace />;
  }

  return children ? <>{children}</> : <Outlet />;
}
