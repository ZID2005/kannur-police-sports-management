import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  CalendarX2,
  Clock,
  Footprints,
  RefreshCw,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';

export default function TermsConditionsPage() {
  const { bookingRefundsEnabled } = useFeatures();
  const { t } = useLanguage();

  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 pt-5 md:pt-8 pb-12 max-w-4xl mx-auto">
      <div className="mb-6">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#165DF5] hover:text-[#0F50DC] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{t('Back to Home')}</span>
        </Link>
      </div>

      <section className="rounded-[26px] bg-white/85 backdrop-blur-2xl border border-slate-200/90 shadow-[0_18px_46px_-20px_rgba(15,23,42,0.14)] overflow-hidden">
        <div className="px-6 sm:px-8 py-6 bg-[#0B1E47] text-white">
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-blue-200">
            {t('Kannur City Police • Sports Complex')}
          </p>
          <h1 className="font-display text-[24px] sm:text-[30px] font-extrabold tracking-[-0.025em] mt-1">
            {t('Terms & Conditions')}
          </h1>
          <p className="text-[13.5px] text-slate-300 mt-1.5 max-w-2xl leading-relaxed">
            {t(
              'Rules and conditions governing account registration, concessional eligibility, slot reservations, track passes, and ground conduct.',
            )}
          </p>
        </div>

        <div className="p-4 sm:p-8 flex flex-col gap-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Eligibility & Account Accuracy */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <UserCheck className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('1. Eligibility & Account Accuracy')}
                </h2>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'All portal users must provide accurate identity and contact details during registration and safeguard their login credentials. Accounts found submitting false details or engaging in automated or abusive bookings may be suspended without prior notice.',
                  )}
                </p>
              </div>
            </div>

            {/* Govt / Police PEN Verification */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('2. Govt / Police PEN Verification & Concessions')}
                </h2>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'Subsidized Govt / Police tariffs apply strictly to verified personnel holding a valid 6-digit PEN number. Misuse of concessional status or booking subsidized slots on behalf of unauthorized individuals will result in immediate pass revocation and disciplinary reporting.',
                  )}
                </p>
              </div>
            </div>

            {/* Slot Booking & 10-Minute Payment Hold Expiry */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <Clock className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('3. Slot Booking & 10-Minute Hold Expiry')}
                </h2>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'Pending-payment court reservations are held temporarily for 10 minutes. If online checkout is not completed within this window, the hold expires automatically and the slot returns to live availability for other users.',
                  )}
                </p>
              </div>
            </div>

            {/* Monthly Synthetic Track Membership & Gate Access */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <BadgeCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('4. Synthetic Track Membership & Gate Access')}
                </h2>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'Monthly track memberships are non-transferable and valid strictly for the allotted morning or evening session window. Members must carry and present their QR-backed digital ID Card or official fee receipt to complex gate staff upon entry.',
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* Ground Etiquette & Footwear */}
          <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
            <Footprints className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                {t('5. Ground Etiquette & Footwear Requirements')}
              </h2>
              <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                {t(
                  'Clean non-marking athletic shoes are strictly mandatory inside the Indoor Wooden Badminton Court Complex, and proper turf/track footwear is required on outdoor venues. Users must vacate courts promptly at slot end and observe strict complex safety, cleanliness, and no-smoking rules.',
                )}
              </p>
            </div>
          </div>

          {/* Official Police Duties / Maintenance */}
          <div className="rounded-2xl bg-amber-50/80 border border-amber-200 p-4 flex items-start gap-3">
            <CalendarX2 className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                {t('6. Department Right to Reschedule or Block Slots')}
              </h2>
              <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                {t(
                  'Kannur City Police reserves the right to block, suspend, or reschedule facility access (including Friday morning parades, official athletic meets, urgent law-and-order deployments, inclement weather, or essential maintenance) with appropriate operational coordination.',
                )}
              </p>
            </div>
          </div>

          {/* Dynamic Cancellation & Refund Terms */}
          <div
            className={`rounded-2xl border p-4 flex items-start gap-3 ${
              bookingRefundsEnabled
                ? 'bg-[#EFF5FF] border-blue-200'
                : 'bg-white border-slate-200/90'
            }`}
          >
            {bookingRefundsEnabled ? (
              <RefreshCw className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            )}
            <div>
              <h2 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                {t('7. Cancellation & Refund Terms')}
              </h2>
              <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                {bookingRefundsEnabled
                  ? t(
                      'Eligible slot bookings may be cancelled through My Bookings ahead of slot start according to our tiered refund schedule (> 24 hours: 100% refund; 4–24 hours: 50% refund; < 4 hours: non-refundable).',
                    )
                  : t(
                      'All confirmed slot bookings and active monthly memberships are final, non-cancellable, and non-refundable once payment is completed and a confirmation receipt is issued. Duplicate or failed deductions on expired holds are automatically reversed per bank and gateway timelines.',
                    )}{' '}
                <Link
                  to="/cancellation-policy"
                  className="font-semibold text-[#165DF5] hover:underline"
                >
                  {t('Read full Cancellation Policy')}
                </Link>
              </p>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12.5px] text-[#64748B]">
              {t('Sports Complex Office Desk:')}{' '}
              <a
                href="tel:04972763333"
                className="font-semibold text-[#165DF5] hover:underline tabular-nums"
              >
                0497-2763333
              </a>{' '}
              · {t('Kannur City Police')}
            </span>
            <div className="flex flex-wrap items-center gap-4 text-[13px] font-semibold">
              <Link to="/privacy-policy" className="text-[#165DF5] hover:underline">
                {t('Privacy Policy')}
              </Link>
              <Link
                to="/cancellation-policy"
                className="text-[#334155] hover:text-[#165DF5]"
              >
                {t('Cancellation Policy')}
              </Link>
              <Link to="/bookings" className="text-[#334155] hover:text-[#165DF5]">
                {t('Book a Slot')}
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
