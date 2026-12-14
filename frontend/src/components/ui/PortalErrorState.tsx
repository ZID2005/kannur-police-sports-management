import { useReducedMotion, motion } from 'framer-motion';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Compass,
  Home,
  RotateCcw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import './error-page.css';

export type PortalErrorVariant = 'page' | 'card' | 'banner';
export type PortalErrorTone = 'error' | 'warning' | 'info';

export interface PortalErrorAction {
  label: string;
  to?: string;
  href?: string;
  onClick?: () => void;
  icon?: 'retry' | 'home' | 'arrow';
  variant?: 'primary' | 'secondary';
}

export interface PortalErrorStateProps {
  variant?: PortalErrorVariant;
  tone?: PortalErrorTone;
  code?: string | number;
  title?: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  actions?: PortalErrorAction[];
  standalone?: boolean;
  className?: string;
}

interface TonePalette {
  ringBg: string;
  iconBg: string;
  iconText: string;
  cardBorder: string;
  bannerBg: string;
  bannerBorder: string;
  bannerText: string;
  bannerDesc: string;
  bannerBtn: string;
  accentHex: string;
}

const TONE_PALETTES: Record<PortalErrorTone, TonePalette> = {
  error: {
    ringBg: 'bg-rose-400/30',
    iconBg: 'bg-rose-50 border border-rose-200/80',
    iconText: 'text-rose-600',
    cardBorder: 'border-rose-200/90',
    bannerBg: 'bg-rose-50/95',
    bannerBorder: 'border-rose-200',
    bannerText: 'text-rose-950',
    bannerDesc: 'text-rose-800/90',
    bannerBtn: 'bg-white hover:bg-rose-100 border-rose-200 text-rose-800',
    accentHex: '#e11d48',
  },
  warning: {
    ringBg: 'bg-amber-400/30',
    iconBg: 'bg-amber-50 border border-amber-200/80',
    iconText: 'text-amber-600',
    cardBorder: 'border-amber-200/90',
    bannerBg: 'bg-amber-50/95',
    bannerBorder: 'border-amber-200',
    bannerText: 'text-amber-950',
    bannerDesc: 'text-amber-800/90',
    bannerBtn: 'bg-white hover:bg-amber-100 border-amber-200 text-amber-800',
    accentHex: '#d97706',
  },
  info: {
    ringBg: 'bg-blue-400/25',
    iconBg: 'bg-blue-50 border border-blue-200/80',
    iconText: 'text-[#2563ff]',
    cardBorder: 'border-blue-200/90',
    bannerBg: 'bg-blue-50/95',
    bannerBorder: 'border-blue-200',
    bannerText: 'text-slate-900',
    bannerDesc: 'text-slate-700',
    bannerBtn: 'bg-white hover:bg-blue-100 border-blue-200 text-blue-800',
    accentHex: '#2563ff',
  },
};

function ActionIcon({ icon, spinning }: { icon?: PortalErrorAction['icon']; spinning?: boolean }) {
  if (icon === 'home') return <Home className="w-4 h-4 shrink-0" aria-hidden="true" />;
  if (icon === 'arrow') return <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />;
  if (icon === 'retry') {
    return (
      <RotateCcw
        className={`w-4 h-4 shrink-0 ${spinning ? 'animate-spin motion-reduce:animate-none' : ''}`}
        aria-hidden="true"
      />
    );
  }
  return null;
}

function ToneEmblem({
  tone,
  code,
  size,
  reducedMotion,
}: {
  tone: PortalErrorTone;
  code?: string | number;
  size: 'sm' | 'md' | 'lg';
  reducedMotion: boolean;
}) {
  const palette = TONE_PALETTES[tone];
  const Icon =
    tone === 'info' || String(code) === '404'
      ? Compass
      : tone === 'warning'
        ? AlertTriangle
        : AlertCircle;

  const boxClass =
    size === 'sm'
      ? 'w-9 h-9 rounded-xl'
      : size === 'lg'
        ? 'w-14 h-14 rounded-2xl'
        : 'w-12 h-12 rounded-2xl';
  const iconClass = size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-7 h-7' : 'w-6 h-6';

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 ${boxClass}`}>
      {!reducedMotion && (
        <motion.span
          aria-hidden="true"
          className={`absolute inset-0 ${boxClass} ${palette.ringBg}`}
          initial={{ scale: 1, opacity: 0.45 }}
          animate={{ scale: [1, 1.24, 1], opacity: [0.45, 0.08, 0.45] }}
          transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
        />
      )}
      <motion.span
        className={`relative inline-flex items-center justify-center ${boxClass} ${palette.iconBg} ${palette.iconText}`}
        initial={reducedMotion ? false : { scale: 0.88, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <Icon className={iconClass} aria-hidden="true" />
      </motion.span>
    </div>
  );
}

function renderActionButton(
  action: PortalErrorAction,
  index: number,
  retrying?: boolean,
  compact?: boolean,
  bannerBtnClass?: string,
) {
  const isPrimary = action.variant ? action.variant === 'primary' : index === 0;
  const cls = compact
    ? `min-h-[38px] py-2 px-3.5 rounded-full border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition cursor-pointer disabled:opacity-60 ${bannerBtnClass ?? 'bg-white hover:bg-rose-100 border-rose-200 text-rose-800'}`
    : isPrimary
      ? 'btn-primary w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60'
      : 'btn-glass w-full sm:w-auto min-h-[44px] !h-auto py-2.5 px-5 text-[13.5px] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60';

  const content = (
    <>
      <ActionIcon icon={action.icon} spinning={action.icon === 'retry' && retrying} />
      <span>{action.label}</span>
    </>
  );

  if (action.onClick) {
    return (
      <button
        key={`${action.label}-${index}`}
        type="button"
        onClick={action.onClick}
        disabled={action.icon === 'retry' ? Boolean(retrying) : false}
        className={cls}
      >
        {content}
      </button>
    );
  }
  if (action.href) {
    return (
      <a key={`${action.label}-${index}`} href={action.href} className={cls}>
        {content}
      </a>
    );
  }
  if (action.to) {
    return (
      <Link key={`${action.label}-${index}`} to={action.to} className={cls}>
        {content}
      </Link>
    );
  }
  return null;
}

export function PortalErrorState({
  variant = 'card',
  tone = 'error',
  code,
  title,
  description,
  onRetry,
  retryLabel = 'Try Again',
  retrying = false,
  actions,
  standalone = false,
  className = '',
}: PortalErrorStateProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const palette = TONE_PALETTES[tone];

  const resolvedActions: PortalErrorAction[] = actions && actions.length > 0
    ? actions
    : onRetry
      ? [{ label: retryLabel, onClick: onRetry, icon: 'retry', variant: 'primary' }]
      : [];

  const role = tone === 'info' ? 'status' : 'alert';

  if (variant === 'banner') {
    return (
      <motion.div
        role={role}
        aria-live="polite"
        initial={reducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className={`rounded-[18px] border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[13px] shadow-sm ${palette.bannerBg} ${palette.bannerBorder} ${palette.bannerText} ${className}`}
      >
        <div className="flex items-center gap-3 min-w-[200px] flex-1">
          <ToneEmblem tone={tone} code={code} size="sm" reducedMotion={reducedMotion} />
          <div className="min-w-0 flex-1">
            {title && <p className="font-semibold leading-snug">{title}</p>}
            {description && (
              <p className={`text-[12.5px] leading-snug ${title ? 'mt-0.5' : 'font-medium'} ${palette.bannerDesc}`}>
                {description}
              </p>
            )}
          </div>
        </div>
        {resolvedActions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {resolvedActions.map((act, idx) =>
              renderActionButton(act, idx, retrying, true, palette.bannerBtn),
            )}
          </div>
        )}
      </motion.div>
    );
  }

  if (variant === 'page') {
    const pageContent = (
      <motion.section
        role={role}
        aria-live="polite"
        initial={reducedMotion ? false : { opacity: 0, y: 16, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
        style={{ ['--accent' as string]: palette.accentHex }}
        className={`w-full max-w-[620px] rounded-[28px] bg-white/95 border ${palette.cardBorder} px-6 sm:px-10 py-10 sm:py-12 text-center shadow-[0_24px_60px_-24px_rgba(15,23,42,0.16)] backdrop-blur-md flex flex-col items-center gap-5 ${className}`}
      >
        <ToneEmblem tone={tone} code={code} size="lg" reducedMotion={reducedMotion} />
        {code !== undefined && code !== null && String(code).trim() !== '' && (
          <div className="dh-oops-code" aria-hidden="true">
            {code}
          </div>
        )}
        <div className="space-y-2 max-w-[46ch]">
          {title && (
            <h1 className="font-display text-[22px] sm:text-[26px] font-bold tracking-tight text-[#0F172A]">
              {title}
            </h1>
          )}
          {description && (
            <p className="text-[14px] sm:text-[15px] text-[#475569] leading-relaxed">
              {description}
            </p>
          )}
        </div>
        {resolvedActions.length > 0 && (
          <div className="w-full sm:w-auto flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-center gap-2.5 sm:gap-3 pt-1">
            {resolvedActions.map((act, idx) => renderActionButton(act, idx, retrying, false))}
          </div>
        )}
      </motion.section>
    );

    if (standalone) {
      return (
        <div className="dh-oops dh-oops-standalone min-h-screen flex items-center justify-center px-4 py-12">
          {pageContent}
        </div>
      );
    }

    return (
      <div className="w-full min-h-[60vh] flex items-center justify-center px-4 py-10">
        {pageContent}
      </div>
    );
  }

  // Default: 'card'
  return (
    <motion.div
      role={role}
      aria-live="polite"
      initial={reducedMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
      className={`rounded-[24px] bg-white/95 border ${palette.cardBorder} p-6 sm:p-8 text-center shadow-sm flex flex-col items-center justify-center gap-4 ${className}`}
    >
      <ToneEmblem tone={tone} code={code} size="md" reducedMotion={reducedMotion} />
      <div className="space-y-1.5 max-w-[46ch]">
        {title && (
          <h2 className="font-display text-[18px] sm:text-[20px] font-bold text-[#0F172A]">
            {title}
          </h2>
        )}
        {description && (
          <p className="text-[13.5px] text-[#64748B] leading-relaxed">{description}</p>
        )}
      </div>
      {resolvedActions.length > 0 && (
        <div className="w-full sm:w-auto flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-center gap-2.5 pt-0.5">
          {resolvedActions.map((act, idx) => renderActionButton(act, idx, retrying, false))}
        </div>
      )}
    </motion.div>
  );
}

export default PortalErrorState;
