import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorPage } from '@/components/ui/ErrorPage';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  retryAttempts: number;
}

const SERVER_ERROR_TITLE = 'Something broke on our side';
const SERVER_ERROR_TEXT =
  'Please try again in a moment. If the issue persists, contact the Sports Complex Desk (0497-2763333).';

/**
 * Class-based React Error Boundary wrapping the portal routes so unexpected runtime errors
 * never render a blank white screen. Uses a safe static English fallback so it stays
 * resilient even if i18n or router context itself threw.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  public state: AppErrorBoundaryState = {
    hasError: false,
    retryAttempts: 0,
  };

  public static getDerivedStateFromError(): Partial<AppErrorBoundaryState> {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Kannur City Police Sports Portal] Unhandled UI error:', error, info);
  }

  private handleTryAgain = (): void => {
    if (this.state.retryAttempts >= 1) {
      window.location.reload();
      return;
    }
    this.setState((prev) => ({
      hasError: false,
      retryAttempts: prev.retryAttempts + 1,
    }));
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <ErrorPage
          standalone
          tone="error"
          code="500"
          title={SERVER_ERROR_TITLE}
          text={SERVER_ERROR_TEXT}
          actions={[
            { label: 'Try Again', onClick: this.handleTryAgain, icon: 'retry' },
            { label: 'Back to Home', href: '/', icon: 'home' },
          ]}
        />
      );
    }

    return this.props.children;
  }
}

/**
 * Route-level fallback for React Router `errorElement` so uncaught route/chunk render errors
 * display the same minimalist 500 `ErrorPage` instead of the default router error screen.
 */
export function RouteErrorFallback() {
  return (
    <ErrorPage
      standalone
      tone="error"
      code="500"
      title={SERVER_ERROR_TITLE}
      text={SERVER_ERROR_TEXT}
      actions={[
        { label: 'Try Again', onClick: () => window.location.reload(), icon: 'retry' },
        { label: 'Back to Home', href: '/', icon: 'home' },
      ]}
    />
  );
}

export default AppErrorBoundary;
