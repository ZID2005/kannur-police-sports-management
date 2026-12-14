import { AlertOctagon, Clock, CalendarDays, Building2 } from 'lucide-react';
import type { ApiMembership } from '@/api/client';
import { DitherButton } from '@/components/ui/DitherButton';
import { useLanguage } from '@/context/LanguageContext';

interface MembershipRenewalAlertBannerProps {
  membership: ApiMembership;
  /** Route destination for the primary DitherButton (e.g. '/membership'). */
  actionTo?: string;
  /** Optional click handler instead of navigating (e.g. opening online renewal modal). */
  onActionClick?: () => void;
  /** Show trailing animated arrow on the DitherButton (default true; pass false on /membership). */
  arrow?: boolean;
}

function formatExpiryDate(dateStr?: string | null): string {
  if (!dateStr) return 'recently';
  const dt = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDaysLeftPhrase(daysRemaining: number | null | undefined): string {
  const days = typeof daysRemaining === 'number' && Number.isFinite(daysRemaining) ? daysRemaining : 0;
  if (days <= 0) return 'Expires Today';
  if (days === 1) return '1 Day Left';
  return `${days} Days Left`;
}

/**
 * Citizen-facing subscription urgency alert banner for Account Profile & Membership pages.
 * Displays ONLY for `RENEWAL_NEEDED` (red) or `EXPIRING_SOON` (amber, <= 5 days remaining).
 * Strictly NEVER renders `admin_receipt_no` (which is Admin-only).
 */
export function MembershipRenewalAlertBanner({
  membership,
  actionTo,
  onActionClick,
  arrow = true,
}: MembershipRenewalAlertBannerProps) {
  const { t } = useLanguage();
  const status = membership.renewal_status;

  if (status !== 'RENEWAL_NEEDED' && status !== 'EXPIRING_SOON') {
    return null;
  }

  const isExpired = status === 'RENEWAL_NEEDED';
  const validUntil = membership.valid_until ?? membership.end_date;
  const formattedValidUntil = formatExpiryDate(validUntil);
  const planName =
    membership.facility?.code === 'BADMINTON_COURT'
      ? 'Monthly Indoor Badminton Batch'
      : membership.facility?.name || 'Synthetic Athletic Track Pass';
  const daysLeftPhrase = formatDaysLeftPhrase(membership.days_remaining);
  const overdueDays = membership.days_overdue ?? 0;

  return (
    <section
      role="alert"
      aria-live="polite"
      data-renewal-status={status}
      className={`rounded-[24px] p-5 sm:p-6 border shadow-[0_14px_36px_-18px_rgba(15,23,42,0.14)] flex flex-col lg:flex-row lg:items-center justify-between gap-5 ${
        isExpired
          ? 'bg-gradient-to-r from-red-50 via-rose-50/90 to-white border-red-200/90 text-red-950'
          : 'bg-gradient-to-r from-amber-50 via-orange-50/85 to-white border-amber-200/90 text-amber-950'
      }`}
    >
      <div className="flex items-start gap-3.5 min-w-0">
        <span
          className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 shadow-sm ${
            isExpired
              ? 'bg-[#dc2626] text-white shadow-red-600/25'
              : 'bg-[#d97706] text-white shadow-amber-600/25'
          }`}
        >
          {isExpired ? <AlertOctagon className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
        </span>

        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-xl sm:rounded-full text-[11px] font-bold uppercase tracking-[0.05em] border ${
                isExpired
                  ? 'bg-red-100/90 text-red-800 border-red-200'
                  : 'bg-amber-100/90 text-amber-900 border-amber-300/80'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isExpired ? 'bg-[#dc2626]' : 'bg-[#d97706]'
                }`}
              />
              {isExpired
                ? t('Subscription Expired · Renewal Needed')
                : t(`Expiring Soon · ${daysLeftPhrase}`)}
            </span>

            <span className="font-mono text-[11.5px] font-semibold text-slate-600">
              {membership.pass_code}
            </span>
          </div>

          <h2 className="font-display text-[17.5px] sm:text-[18.5px] font-extrabold tracking-tight text-slate-900 leading-snug">
            {isExpired
              ? t(`Your ${planName} has expired`)
              : t(`Your ${planName} expires ${
                    (membership.days_remaining ?? 0) <= 0
                      ? 'today'
                      : `in ${membership.days_remaining} ${
                          membership.days_remaining === 1 ? 'day' : 'days'
                        }`
                  }`)}
          </h2>

          <p className="text-[13px] sm:text-[13.5px] text-slate-700 leading-relaxed max-w-[660px]">
            {isExpired
              ? t(`Access validity ended on ${formattedValidUntil}${
                    overdueDays > 0
                      ? ` (${overdueDays} ${overdueDays === 1 ? 'day' : 'days'} ago)`
                      : ''
                  }. Please renew online here or settle your renewal fee via Department UPI QR or Cash at the Kannur City Police Sports Complex office desk to restore active access immediately.`)
              : t(`Your current pass is valid through ${formattedValidUntil}. Renew now online or pay via Department UPI QR / Cash at the Sports Complex office desk to extend your validity uninterrupted without losing remaining days.`)}
          </p>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] font-medium text-slate-600 mt-0.5">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays className="w-3.5 h-3.5 text-slate-500" />
              {isExpired ? t('Expired on') : t('Valid until')}{' '}
              <strong className="text-slate-900">{formattedValidUntil}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-slate-500" />
              {t('Online or Desk Payment (Department UPI / Cash)')}
            </span>
          </div>
        </div>
      </div>

      <div className="shrink-0 flex items-center self-start lg:self-center">
        <DitherButton
          tone={isExpired ? 'danger' : 'warning'}
          arrow={arrow}
          to={onActionClick ? undefined : actionTo}
          onClick={onActionClick}
          className="text-[13.5px] whitespace-nowrap"
        >
          {isExpired
            ? t('Renewal Needed')
            : t(`Expiring Soon · ${daysLeftPhrase}`)}
        </DitherButton>
      </div>
    </section>
  );
}

export default MembershipRenewalAlertBanner;
