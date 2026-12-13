import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import './dither-button.css';

export type DitherButtonTone = 'primary' | 'danger' | 'warning';
export type DitherButtonSize = 'sm' | 'md';

export const DITHER_TONE_COLORS: Record<DitherButtonTone, string> = {
  primary: '#2563ff',
  danger: '#dc2626',
  warning: '#d97706',
};

export interface DitherButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  /** Semantic accent theme: 'danger' (#dc2626 Renewal Needed), 'warning' (#d97706 Expiring Soon), or 'primary' (#2563ff). */
  tone?: DitherButtonTone;
  /** Explicit CSS color override for `--dh-dbutton-colour`. */
  accentColor?: string;
  /** Quiet elevated surface variant (`[data-quiet]`). */
  quiet?: boolean;
  /** Optional compact sizing (`sm`) for table rows while keeping all `em`-scaled dither geometry intact. */
  size?: DitherButtonSize;
  /** Render the built-in animated arrow SVG (defaults to true). */
  arrow?: boolean;
  /** Alias for `arrow` (defaults to true). */
  showArrow?: boolean;
  /** Optional react-router destination to render as a `<Link>` styled identically as `.dh-dbutton`. */
  to?: string;
}

function DitherArrowIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M3.25 8H12.75M12.75 8L8.75 4M12.75 8L8.75 12"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DitherButton({
  children,
  tone = 'primary',
  accentColor,
  quiet = false,
  size = 'md',
  arrow,
  showArrow = true,
  to,
  className = '',
  style,
  type = 'button',
  ...rest
}: DitherButtonProps) {
  const shouldShowArrow = arrow ?? showArrow;
  const resolvedColour = accentColor ?? DITHER_TONE_COLORS[tone];
  const mergedStyle = {
    '--dh-dbutton-colour': resolvedColour,
    ...style,
  } as CSSProperties;

  const classes = ['dh-dbutton', to ? 'dh-dbutton-link' : '', className]
    .filter(Boolean)
    .join(' ');

  const dataProps: Record<string, string | undefined> = {
    'data-tone': tone,
    'data-size': size === 'sm' ? 'sm' : undefined,
    'data-quiet': quiet ? '' : undefined,
  };

  if (to) {
    return (
      <Link
        to={to}
        className={classes}
        style={mergedStyle}
        aria-label={rest['aria-label']}
        {...dataProps}
      >
        <span>{children}</span>
        {shouldShowArrow && <DitherArrowIcon />}
      </Link>
    );
  }

  return (
    <button
      type={type}
      className={classes}
      style={mergedStyle}
      {...dataProps}
      {...rest}
    >
      <span>{children}</span>
      {shouldShowArrow && <DitherArrowIcon />}
    </button>
  );
}

export default DitherButton;
