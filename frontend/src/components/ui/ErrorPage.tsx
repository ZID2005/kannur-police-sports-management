import {
  PortalErrorState,
  type PortalErrorAction,
  type PortalErrorTone,
} from './PortalErrorState';

export interface ErrorPageAction {
  /** Visible button/link text. */
  label: string;
  /** Internal SPA navigation target rendered with React Router `<Link>`. */
  to?: string;
  /** Standard browser navigation target rendered with `<a>` (safe outside Router context). */
  href?: string;
  /** Click handler rendered with `<button type="button">`. */
  onClick?: () => void;
  /** Suppresses primary `.dh-oops-main` emphasis even when first in the list. */
  quiet?: boolean;
  /** Optional button icon. */
  icon?: PortalErrorAction['icon'];
}

export interface ErrorPageProps {
  /** Large halftone dot-fade display code (e.g. `"404"`, `"500"`, `"IST"`). */
  code: string;
  /** Short headline under the code. */
  title: string;
  /** Supporting message under the headline. */
  text: string;
  /** Optional list of navigation links or button actions. */
  actions?: ErrorPageAction[];
  /** Use full viewport height (`min-h-screen`) when standalone vs `min-h-[70vh]` inside a layout. */
  standalone?: boolean;
  /** Optional extra classes for the outer wrapper. */
  className?: string;
  /** Visual severity tone. Defaults by error code. */
  tone?: PortalErrorTone;
}

function defaultToneForCode(code: string): PortalErrorTone {
  if (code === '404') return 'info';
  if (code === '500') return 'error';
  return 'warning';
}

/**
 * Unified error/status page powered by `PortalErrorState` (`framer-motion` animations + halftone code).
 * Works both inside React Router (via `to`) and standalone in an Error Boundary (via `href` / `onClick`).
 */
export function ErrorPage({
  code,
  title,
  text,
  actions = [],
  standalone = false,
  className = '',
  tone,
}: ErrorPageProps) {
  const mappedActions: PortalErrorAction[] = actions.map((action, index) => ({
    label: action.label,
    to: action.to,
    href: action.href,
    onClick: action.onClick,
    icon: action.icon,
    variant: action.quiet ? 'secondary' : index === 0 ? 'primary' : 'secondary',
  }));

  return (
    <PortalErrorState
      variant="page"
      tone={tone ?? defaultToneForCode(code)}
      code={code}
      title={title}
      description={text}
      actions={mappedActions}
      standalone={standalone}
      className={className}
    />
  );
}

export default ErrorPage;
