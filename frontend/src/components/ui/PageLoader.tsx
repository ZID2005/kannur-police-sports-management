import { DotMatrix, type DotMatrixKind } from '@/components/ui/DotMatrix';

export interface PageLoaderProps {
  /** Animation pattern preset (defaults to "wave"). */
  kind?: DotMatrixKind;
  /** Accessible status label (falls back to `caption` or "Loading"). */
  label?: string;
  /** Optional subtle localized caption text rendered underneath the dot matrix. */
  caption?: string;
  /** Font-size scale passed to `DotMatrix` (defaults to `26` for a calm 24px–28px scale). */
  size?: number | string;
  /** Optional colour override for `--dh-matrix-colour`. */
  color?: string;
  /** Full viewport height layout (for auth/route bootstrap). */
  fullScreen?: boolean;
  /** Compact vertical padding for inline section / table loading states. */
  compact?: boolean;
  /** Additional utility classes for the outer centered container. */
  className?: string;
}

/**
 * Calm, lightweight centered loading view built on `DotMatrix`.
 * Renders directly over the page surface without noisy cards or boxes.
 */
export function PageLoader({
  kind = 'wave',
  label,
  caption,
  size = 26,
  color,
  fullScreen = false,
  compact = false,
  className = '',
}: PageLoaderProps) {
  const accessibleLabel = label ?? caption ?? 'Loading';

  const containerClasses = [
    'w-full flex flex-col items-center justify-center text-center select-none',
    fullScreen
      ? 'min-h-screen px-4 py-12 bg-[#F4F7FB]'
      : compact
        ? 'py-12 px-4'
        : 'min-h-[46vh] px-4 py-16',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={containerClasses}>
      <DotMatrix kind={kind} label={accessibleLabel} size={size} color={color} />
      {caption && (
        <p className="mt-4 text-[13.5px] font-medium text-[#64748B] tracking-[-0.005em] max-w-md">
          {caption}
        </p>
      )}
    </div>
  );
}

export default PageLoader;
