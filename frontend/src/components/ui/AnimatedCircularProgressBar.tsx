import { useEffect, useState, type CSSProperties } from 'react';

export interface AnimatedCircularProgressBarProps {
  /** Current numeric progress value (clamped between `min` and `max`). */
  value: number;
  /** Minimum scale value (defaults to `0`). */
  min?: number;
  /** Maximum scale value (defaults to `100`). */
  max?: number;
  /** Primary arc stroke colour. */
  gaugePrimaryColor: string;
  /** Secondary remaining-track stroke colour. */
  gaugeSecondaryColor: string;
  /** Additional sizing / typography utility classes (e.g. `size-24 text-[20px]`). */
  className?: string;
  /** Accessible label for `role="progressbar"`. */
  label?: string;
}

const RADIUS = 45;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const PERCENT_TO_PX = CIRCUMFERENCE / 100;
const GAP_PERCENT = 5;
const PERCENT_TO_DEG = 3.6;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Pure-SVG Magic UI circular progress gauge (`viewBox="0 0 100 100"`, `r="45"`, `strokeWidth="10"`).
 * Animates cleanly once on mount from `0` to the target percentage with a symmetric gap between
 * primary and secondary arcs, respecting `prefers-reduced-motion`.
 */
export function AnimatedCircularProgressBar({
  value,
  min = 0,
  max = 100,
  gaugePrimaryColor,
  gaugeSecondaryColor,
  className = '',
  label = 'Progress',
}: AnimatedCircularProgressBarProps) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 100;
  const clampedValue = Math.min(safeMax, Math.max(safeMin, Number.isFinite(value) ? value : safeMin));
  const currentPercent = Math.round(((clampedValue - safeMin) / (safeMax - safeMin)) * 100);

  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const [displayPercent, setDisplayPercent] = useState<number>(() =>
    prefersReducedMotion() ? currentPercent : 0,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.('change', handleChange);
    return () => mq.removeEventListener?.('change', handleChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setDisplayPercent(currentPercent);
      return;
    }

    let rafInner = 0;
    const rafOuter = window.requestAnimationFrame(() => {
      rafInner = window.requestAnimationFrame(() => {
        setDisplayPercent(currentPercent);
      });
    });

    return () => {
      window.cancelAnimationFrame(rafOuter);
      window.cancelAnimationFrame(rafInner);
    };
  }, [currentPercent, reducedMotion]);

  const primaryArcPx = displayPercent * PERCENT_TO_PX;
  const showSecondary = displayPercent <= 90;
  const secondaryPercent =
    displayPercent === 0 ? 100 : Math.max(0, 100 - displayPercent - GAP_PERCENT * 2);
  const secondaryArcPx = secondaryPercent * PERCENT_TO_PX;
  const secondaryRotationDeg = 360 - 90 - GAP_PERCENT * PERCENT_TO_DEG;

  const strokeTransition = reducedMotion
    ? 'none'
    : 'stroke-dasharray 1s ease 0s, stroke 1s ease 0s, opacity 0.35s ease 0s';

  const containerStyle = {
    '--circle-size': '100px',
    '--circumference': CIRCUMFERENCE,
    '--percent-to-px': `${PERCENT_TO_PX}px`,
    '--gap-percent': GAP_PERCENT,
    '--percent-to-deg': `${PERCENT_TO_DEG}deg`,
  } as CSSProperties;

  const hasCustomSize = /\b(?:size-|w-|h-)/.test(className);

  return (
    <div
      role="progressbar"
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      aria-valuenow={clampedValue}
      aria-label={label}
      style={containerStyle}
      className={`relative ${hasCustomSize ? '' : 'size-24 '}text-[20px] font-bold text-[#0F172A] select-none ${className}`}
    >
      <svg fill="none" className="size-full" strokeWidth="2" viewBox="0 0 100 100" aria-hidden="true">
        {/* Secondary remaining track arc */}
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          strokeWidth="10"
          strokeDashoffset="0"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="motion-reduce:transition-none"
          style={{
            stroke: gaugeSecondaryColor,
            strokeDasharray: `${secondaryArcPx} ${CIRCUMFERENCE}`,
            transform: `rotate(${secondaryRotationDeg}deg) scaleY(-1)`,
            transformOrigin: '50% 50%',
            opacity: showSecondary && secondaryArcPx > 0 ? 1 : 0,
            transition: strokeTransition,
          }}
        />

        {/* Primary progress arc */}
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          strokeWidth="10"
          strokeDashoffset="0"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="motion-reduce:transition-none"
          style={{
            stroke: gaugePrimaryColor,
            strokeDasharray: `${primaryArcPx} ${CIRCUMFERENCE}`,
            transform: 'rotate(-90deg)',
            transformOrigin: '50% 50%',
            opacity: displayPercent > 0 ? 1 : 0,
            transition: strokeTransition,
          }}
        />
      </svg>

      <span
        data-current-value={currentPercent}
        className="absolute inset-0 m-auto size-fit font-display tabular-nums leading-none tracking-[-0.03em]"
      >
        {currentPercent}%
      </span>
    </div>
  );
}

export default AnimatedCircularProgressBar;
