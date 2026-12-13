import type { CSSProperties } from 'react';
import './dot-matrix.css';

export type DotMatrixKind = 'think' | 'spiral' | 'scan' | 'wave' | 'write' | 'spark';

export interface DotMatrixProps {
  /** Animation pattern preset (defaults to "think"). */
  kind?: DotMatrixKind;
  /** Accessible status label announced by screen readers (defaults to "Loading"). */
  label?: string;
  /** Optional extra CSS classes applied to the root `.dh-matrix` element. */
  className?: string;
  /** CSS colour override for `--dh-matrix-colour` (defaults to `#2563ff` portal blue; pass `"currentColor"` inside buttons). */
  color?: string;
  /** Font-size scale for the `em`-based 5x5 dot grid (e.g. `26` -> `26px`, or `"1.5rem"`). */
  size?: number | string;
  /** Optional inline styles merged after colour and size variables. */
  style?: CSSProperties;
}

/* Where a spiral from the top left corner reaches each dot of a 5 by 5 grid. */
const SPIRAL = [
  0, 1, 2, 3, 4,
  15, 16, 17, 18, 5,
  14, 23, 24, 19, 6,
  13, 22, 21, 20, 7,
  12, 11, 10, 9, 8,
] as const;

/* Precompute each dot's static CSS custom properties once for zero per-render allocations
   and cross-browser parity (including browsers without CSS hypot() / mod()). */
const MATRIX_DOTS: ReadonlyArray<{ key: number; style: CSSProperties }> = SPIRAL.map(
  (place, i) => {
    const x = i % 5;
    const y = Math.floor(i / 5);
    const dist = Math.hypot(x - 2, y - 2);
    const spark = (x * 7 + y * 13 + place * 3) % 11;

    return {
      key: i,
      style: {
        '--x': x,
        '--y': y,
        '--s': place,
        '--dist': dist,
        '--spark': spark,
      } as CSSProperties,
    };
  },
);

/**
 * 5x5 CSS Dot Matrix loader.
 * Size follows `font-size` (`size` prop or surrounding text), and colour can be overridden via `color`.
 */
export function DotMatrix({
  kind = 'think',
  label = 'Loading',
  className = '',
  color = '#2563ff',
  size,
  style,
}: DotMatrixProps) {
  const rootStyle = {
    ...(color ? { '--dh-matrix-colour': color } : {}),
    ...(size !== undefined ? { fontSize: typeof size === 'number' ? `${size}px` : size } : {}),
    ...style,
  } as CSSProperties;

  const classes = ['dh-matrix', className].filter(Boolean).join(' ');

  return (
    <span className={classes} data-kind={kind} role="status" aria-label={label} style={rootStyle}>
      {MATRIX_DOTS.map((dot) => (
        <i key={dot.key} style={dot.style} aria-hidden="true" />
      ))}
    </span>
  );
}

export default DotMatrix;
