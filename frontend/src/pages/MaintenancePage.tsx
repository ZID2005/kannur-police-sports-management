import { ErrorPage } from '@/components/ui/ErrorPage';
import { useLanguage } from '@/context/LanguageContext';

export function isMaintenanceModeEnabled(): boolean {
  return import.meta.env.VITE_MAINTENANCE_MODE === 'true';
}

export default function MaintenancePage() {
  const { t } = useLanguage();
  const code = import.meta.env.VITE_MAINTENANCE_UNTIL?.trim() || 'IST';

  return (
    <ErrorPage
      standalone
      code={code}
      title={t('Scheduled Maintenance')}
      text={t('We are updating the Kannur City Police Sports Portal. Your bookings and memberships remain safe.')}
      actions={[
        {
          label: t('Refresh'),
          onClick: () => window.location.reload(),
          quiet: true,
        },
      ]}
    />
  );
}
