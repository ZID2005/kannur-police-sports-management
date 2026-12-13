import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from '@/context/AuthContext';
import { FeaturesProvider } from '@/context/FeaturesContext';
import { LanguageProvider } from '@/context/LanguageContext';
import { AppErrorBoundary } from '@/components/ui/AppErrorBoundary';
import { PageLoader } from '@/components/ui/PageLoader';
import MaintenancePage, { isMaintenanceModeEnabled } from '@/pages/MaintenancePage';
import { router } from '@/router';
import './index.css';

const maintenanceActive = isMaintenanceModeEnabled();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      {maintenanceActive ? (
        <LanguageProvider>
          <MaintenancePage />
        </LanguageProvider>
      ) : (
        <LanguageProvider>
          <FeaturesProvider>
            <AuthProvider>
              <Suspense
                fallback={
                  <PageLoader
                    fullScreen
                    kind="wave"
                    caption="Loading Kannur City Police Sports Portal..."
                  />
                }
              >
                <RouterProvider router={router} />
              </Suspense>
            </AuthProvider>
          </FeaturesProvider>
        </LanguageProvider>
      )}
    </AppErrorBoundary>
  </StrictMode>,
);
