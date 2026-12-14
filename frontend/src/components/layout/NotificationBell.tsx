import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CalendarX2,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  Clock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { notificationsApi, type ApiUserNotification } from '@/api/client';
import { useFeatures } from '@/context/FeaturesContext';

export const NOTIFICATIONS_REFRESH_EVENT = 'kcp:notifications-refresh';

export function triggerNotificationsRefresh(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_REFRESH_EVENT));
  }
}

const NOTIF_READ_IDS_STORAGE_PREFIX = 'kcp_notif_read_ids:';

function getReadIdsStorageKey(userId: string): string {
  return `${NOTIF_READ_IDS_STORAGE_PREFIX}${userId}`;
}

function loadLocalReadIds(userId: string): string[] {
  if (typeof window === 'undefined' || !userId) return [];
  try {
    const raw = window.localStorage.getItem(getReadIdsStorageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

function saveLocalReadIds(userId: string, ids: string[]): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const key = getReadIdsStorageKey(userId);
    if (ids.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(ids));
    }
  } catch {
    // Ignore storage unavailability
  }
}

function resolveNotificationDestination(item: ApiUserNotification): string {
  if (item.type === 'PEN_APPROVED') return '/bookings';
  return item.link || '/my-bookings';
}

function formatNotificationTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const diffMs = Date.now() - dt.getTime();
  if (diffMs >= 0 && diffMs < 60_000) return 'Just now';
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    const mins = Math.floor(diffMs / 60_000);
    return `${mins}m ago`;
  }
  const formatted = dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
  return `${formatted} IST`;
}

function getNotificationVisual(item: ApiUserNotification) {
  switch (item.type) {
    case 'REFUND_PROCESSED':
      return {
        icon: CheckCircle2,
        iconWrapClass: 'bg-emerald-50 text-emerald-600 border-emerald-200/80',
        pillClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        pillLabel: 'Refund Processed',
      };
    case 'REFUND_INITIATED':
      return {
        icon: Clock,
        iconWrapClass: 'bg-amber-50 text-amber-600 border-amber-200/80',
        pillClass: 'bg-amber-50 text-amber-800 border-amber-200',
        pillLabel: 'Refund Initiated',
      };
    case 'REFUND_FAILED':
      return {
        icon: AlertTriangle,
        iconWrapClass: 'bg-rose-50 text-rose-600 border-rose-200/80',
        pillClass: 'bg-rose-50 text-rose-700 border-rose-200',
        pillLabel: 'Refund Failed',
      };
    case 'PEN_APPROVED':
      return {
        icon: ShieldCheck,
        iconWrapClass: 'bg-blue-50 text-[#165DF5] border-blue-200/80',
        pillClass: 'bg-blue-50 text-[#0F50DC] border-blue-200',
        pillLabel: 'PEN Approved',
      };
    case 'PEN_REJECTED':
      return {
        icon: ShieldAlert,
        iconWrapClass: 'bg-rose-50 text-rose-600 border-rose-200/80',
        pillClass: 'bg-rose-50 text-rose-700 border-rose-200',
        pillLabel: 'PEN Update',
      };
    case 'BOOKING_CANCELLED_BY_ADMIN':
    default:
      return {
        icon: CalendarX2,
        iconWrapClass: 'bg-amber-50 text-amber-700 border-amber-200/80',
        pillClass: 'bg-slate-100 text-slate-700 border-slate-200',
        pillLabel: 'Booking Update',
      };
  }
}

interface NotificationBellProps {
  userId: string;
  compact?: boolean;
}

export function NotificationBell({ userId, compact = false }: NotificationBellProps) {
  const { bookingRefundsEnabled } = useFeatures();
  const [open, setOpen] = useState(false);
  const [rawNotifications, setRawNotifications] = useState<ApiUserNotification[]>([]);
  const [localReadIds, setLocalReadIds] = useState<string[]>(() => loadLocalReadIds(userId));
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 639px)').matches : false,
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const lastFetchMsRef = useRef<number>(0);
  const navigate = useNavigate();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    setLocalReadIds(loadLocalReadIds(userId));
  }, [userId]);

  const fetchNotifications = useCallback(async (showSpinner = false) => {
    if (!userId) return;
    lastFetchMsRef.current = Date.now();
    if (showSpinner) setLoading(true);
    try {
      const res = await notificationsApi.list();
      const raw = res.notifications ?? [];
      setRawNotifications(raw);

      // Prune locally tracked read IDs to items still in the current feed that aren't already marked read on server
      const feedIds = new Set(raw.map((item) => item.id));
      const serverReadIds = new Set(raw.filter((item) => item.read).map((item) => item.id));
      setLocalReadIds((prev) => {
        const pruned = prev.filter((id) => feedIds.has(id) && !serverReadIds.has(id));
        if (pruned.length !== prev.length) {
          saveLocalReadIds(userId, pruned);
        }
        return pruned;
      });
    } catch {
      // Fail quietly in navbar background polling
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [userId]);

  const localReadIdSet = useMemo(() => new Set(localReadIds), [localReadIds]);

  const notifications = useMemo(() => {
    const visible = bookingRefundsEnabled
      ? rawNotifications
      : rawNotifications.filter((item) => item.category !== 'REFUND');
    return visible.map((item) =>
      item.read || localReadIdSet.has(item.id) ? { ...item, read: true } : item
    );
  }, [rawNotifications, bookingRefundsEnabled, localReadIdSet]);

  const unreadCount = useMemo(
    () => notifications.filter((item) => !item.read).length,
    [notifications]
  );

  useEffect(() => {
    void fetchNotifications(true);
  }, [fetchNotifications]);

  useEffect(() => {
    const onRefresh = () => {
      void fetchNotifications(false);
    };
    const onFocus = () => {
      if (Date.now() - lastFetchMsRef.current < 5000) return;
      void fetchNotifications(false);
    };
    window.addEventListener(NOTIFICATIONS_REFRESH_EVENT, onRefresh);
    window.addEventListener('focus', onFocus);
    const intervalId = window.setInterval(() => {
      void fetchNotifications(false);
    }, 60_000);

    return () => {
      window.removeEventListener(NOTIFICATIONS_REFRESH_EVENT, onRefresh);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(intervalId);
    };
  }, [fetchNotifications]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const inContainer = containerRef.current?.contains(target) ?? false;
      const inDropdown = dropdownRef.current?.contains(target) ?? false;
      if (!inContainer && !inDropdown) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        void fetchNotifications(false);
      }
      return next;
    });
  };

  const handleMarkAllAsRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await notificationsApi.markAllRead();
      setRawNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      setLocalReadIds([]);
      saveLocalReadIds(userId, []);
    } catch {
      // Ignore transient error
    } finally {
      setMarkingAll(false);
    }
  };

  const handleItemClick = (item: ApiUserNotification) => {
    if (!item.read) {
      setLocalReadIds((prev) => {
        if (prev.includes(item.id)) return prev;
        const next = [...prev, item.id];
        saveLocalReadIds(userId, next);
        return next;
      });
    }
    setOpen(false);
    navigate(resolveNotificationDestination(item));
  };

  const badgeText = unreadCount > 9 ? '9+' : String(unreadCount);

  const dropdownPanel = open ? (
    <div
      ref={dropdownRef}
      role="dialog"
      aria-label="Recent notifications"
      className={
        isMobileViewport
          ? 'fixed inset-x-3 top-[78px] w-auto rounded-[24px] overflow-hidden z-[55] text-left bg-white/[0.97] backdrop-blur-md border border-slate-200/90 shadow-[0_22px_54px_rgba(15,23,42,0.16)]'
          : 'absolute right-0 top-[calc(100%+12px)] w-[376px] max-w-[calc(100vw-24px)] rounded-[24px] overflow-hidden z-50 text-left bg-white/[0.97] backdrop-blur-2xl border border-slate-200/90 shadow-[0_22px_54px_rgba(15,23,42,0.16)]'
      }
    >
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-slate-200/75 flex items-center justify-between gap-2 bg-slate-50/70">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="font-display text-[15px] font-bold text-[#0F172A] truncate">
            Notifications
          </h3>
          {unreadCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#165DF5]/10 text-[#0F50DC] text-[11px] font-bold tabular-nums">
              {unreadCount} new
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleMarkAllAsRead}
          disabled={unreadCount === 0 || markingAll}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-semibold text-[#165DF5] hover:bg-[#165DF5]/10 disabled:opacity-45 disabled:hover:bg-transparent transition whitespace-nowrap"
        >
          <CheckCheck className="w-3.5 h-3.5" />
          <span>Mark all as read</span>
        </button>
      </div>

      {/* List */}
      <div className="max-h-[min(360px,calc(100dvh-180px))] overflow-y-auto overscroll-contain divide-y divide-slate-100">
        {loading && notifications.length === 0 ? (
          <div className="px-4 py-8 text-center text-[13px] text-[#64748B]">
            Loading notifications...
          </div>
        ) : notifications.length === 0 ? (
          <div className="px-5 py-9 text-center flex flex-col items-center gap-2">
            <span className="w-10 h-10 rounded-2xl bg-slate-100 text-[#64748B] flex items-center justify-center">
              <Bell className="w-5 h-5" />
            </span>
            <p className="font-display text-[14px] font-bold text-[#0F172A]">
              You&apos;re all caught up
            </p>
            <p className="text-[12.5px] text-[#64748B] leading-relaxed">
              {bookingRefundsEnabled
                ? 'Refund updates, PEN verification results, and booking notices will appear here.'
                : 'PEN verification results and booking notices will appear here.'}
            </p>
          </div>
        ) : (
          notifications.map((item) => {
            const visual = getNotificationVisual(item);
            const Icon = visual.icon;
            const timeLabel = formatNotificationTimestamp(item.timestamp);

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleItemClick(item)}
                className={`w-full text-left px-4 py-3.5 flex items-start gap-3 hover:bg-slate-50/90 transition-colors ${
                  !item.read ? 'bg-[#EFF5FF]/50' : 'bg-white'
                }`}
              >
                <span
                  className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${visual.iconWrapClass}`}
                >
                  <Icon className="w-4 h-4" />
                </span>

                <div className="min-w-0 flex-1 flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10.5px] font-bold ${visual.pillClass}`}
                    >
                      {visual.pillLabel}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {timeLabel && (
                        <span className="text-[10.5px] text-[#64748B] tabular-nums">
                          {timeLabel}
                        </span>
                      )}
                      {!item.read && (
                        <span
                          aria-label="Unread"
                          className="w-2 h-2 rounded-full bg-[#165DF5]"
                        />
                      )}
                    </div>
                  </div>

                  <p className="text-[12.5px] text-[#1E293B] leading-snug">
                    {item.message}
                  </p>

                  {(item.bookingCode || item.refundId) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {item.bookingCode && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/80 font-mono text-[10.5px] font-semibold text-[#334155]">
                          {item.bookingCode}
                        </span>
                      )}
                      {bookingRefundsEnabled && item.refundId && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/80 font-mono text-[10.5px] text-[#334155]">
                          <RotateCcw className="w-2.5 h-2.5 text-slate-500 shrink-0" />
                          <span>{item.refundId}</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="px-4 py-2.5 border-t border-slate-200/75 bg-slate-50/70 flex items-center justify-between">
        <Link
          to="/my-bookings"
          onClick={() => setOpen(false)}
          className="w-full inline-flex items-center justify-center gap-1.5 text-[12.5px] font-semibold text-[#165DF5] hover:text-[#0F50DC] py-1 transition"
        >
          <span>
            {bookingRefundsEnabled ? 'View My Bookings & Refunds' : 'View My Bookings'}
          </span>
          <ChevronRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  ) : null;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        aria-expanded={open}
        onClick={handleToggle}
        className={`relative rounded-full flex items-center justify-center transition-all duration-200 shadow-sm min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 ${
          compact ? 'w-11 h-11 lg:w-9 lg:h-9' : 'w-11 h-11 lg:w-10 lg:h-10'
        } ${
          open
            ? 'bg-[#1F6FFF] text-white shadow-blue-500/25'
            : 'bg-white/85 backdrop-blur-md lg:backdrop-blur-xl border border-white/95 text-[#111418] hover:bg-white'
        }`}
      >
        <Bell
          className={compact ? 'w-4 h-4' : 'w-4 h-4 lg:w-[18px] lg:h-[18px]'}
          strokeWidth={2}
        />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold leading-none flex items-center justify-center border-2 border-white shadow-sm tabular-nums"
          >
            {badgeText}
          </span>
        )}
      </button>

      {open &&
        (isMobileViewport && typeof document !== 'undefined'
          ? createPortal(dropdownPanel, document.body)
          : dropdownPanel)}
    </div>
  );
}
