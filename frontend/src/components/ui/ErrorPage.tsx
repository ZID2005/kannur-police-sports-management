import { Link } from 'react-router-dom';
import './error-page.css';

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
  /** Optional extra classes for the outer `.dh-oops` wrapper. */
  className?: string;
}

/**
 * Minimalist error/status page with halftone dot-fade code typography and blur-in motion.
 * Works both inside React Router (via `to`) and standalone in an Error Boundary (via `href` / `onClick`).
 */
export function ErrorPage({
  code,
  title,
  text,
  actions = [],
  standalone = false,
  className = '',
}: ErrorPageProps) {
  const wrapperClasses = [
    'dh-oops',
    standalone ? 'min-h-screen' : 'min-h-[70vh]',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={wrapperClasses}>
      <div className="dh-oops-card">
        <div className="dh-oops-page">
          <p className="dh-oops-code">{code}</p>
          <h2>{title}</h2>
          <p>{text}</p>
          {actions.length > 0 && (
            <div className="dh-oops-actions">
              {actions.map((action, index) => {
                const isMain = index === 0 && !action.quiet;
                const actionClass = isMain ? 'dh-oops-main' : undefined;

                if (action.to) {
                  return (
                    <Link
                      key={`${action.label}-${index}`}
                      to={action.to}
                      className={actionClass}
                    >
                      {action.label}
                    </Link>
                  );
                }

                if (action.href) {
                  return (
                    <a
                      key={`${action.label}-${index}`}
                      href={action.href}
                      className={actionClass}
                    >
                      {action.label}
                    </a>
                  );
                }

                return (
                  <button
                    key={`${action.label}-${index}`}
                    type="button"
                    onClick={action.onClick}
                    className={actionClass}
                  >
                    {action.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default ErrorPage;
