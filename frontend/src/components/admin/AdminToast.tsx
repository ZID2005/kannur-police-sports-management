import { useEffect } from 'react';
import { MaterialIcon } from '@/components/ui/MaterialIcon';

export type AdminToastTone = 'info' | 'success' | 'warning' | 'error';

export interface AdminToastProps {
  message: string | null;
  tone?: AdminToastTone;
  onDismiss: () => void;
  autoDismissMs?: number;
}

const TONE_STYLES: Record<
  AdminToastTone,
  { container: string; icon: string; iconColor: string }
> = {
  info: {
    container: 'bg-primary-fixed text-on-primary-fixed border-primary/25',
    icon: 'info',
    iconColor: 'text-primary',
  },
  success: {
    container: 'bg-emerald-50 text-emerald-950 border-emerald-200',
    icon: 'check_circle',
    iconColor: 'text-emerald-600',
  },
  warning: {
    container: 'bg-amber-50 text-amber-950 border-amber-200',
    icon: 'warning',
    iconColor: 'text-amber-600',
  },
  error: {
    container: 'bg-error-container text-on-error-container border-error/25',
    icon: 'error',
    iconColor: 'text-error',
  },
};

export function AdminToast({
  message,
  tone = 'info',
  onDismiss,
  autoDismissMs = 5000,
}: AdminToastProps) {
  useEffect(() => {
    if (!message || autoDismissMs <= 0) return undefined;
    const timer = window.setTimeout(onDismiss, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [message, autoDismissMs, onDismiss]);

  if (!message) return null;

  const style = TONE_STYLES[tone];

  return (
    <div
      role="status"
      aria-live="polite"
      className="print:hidden fixed bottom-5 right-5 z-[110] max-w-md w-[calc(100vw-2.5rem)] sm:w-auto pointer-events-auto"
    >
      <div
        className={`flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border shadow-xl backdrop-blur-md ${style.container}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <MaterialIcon
            name={style.icon}
            className={`text-[20px] shrink-0 ${style.iconColor}`}
            filled
          />
          <span className="font-label-primary text-[13.5px] font-semibold leading-snug break-words">
            {message}
          </span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded-lg hover:bg-black/5 transition-colors shrink-0"
          aria-label="Dismiss notification"
        >
          <MaterialIcon name="close" className="text-[18px]" />
        </button>
      </div>
    </div>
  );
}
