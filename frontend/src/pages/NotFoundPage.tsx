import { ErrorPage } from '@/components/ui/ErrorPage';
import { useLanguage } from '@/context/LanguageContext';

export default function NotFoundPage() {
  const { t } = useLanguage();

  return (
    <ErrorPage
      standalone
      code="404"
      title={t('This page is not here')}
      text={t('The link may be old, or the page has moved.')}
      actions={[
        { label: t('Back to Home'), to: '/' },
        { label: t('Browse Bookings'), to: '/bookings' },
      ]}
    />
  );
}
