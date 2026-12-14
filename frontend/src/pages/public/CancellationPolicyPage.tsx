import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useFeatures } from '@/context/FeaturesContext';
import { useLanguage } from '@/context/LanguageContext';

export default function CancellationPolicyPage() {
  const { bookingRefundsEnabled } = useFeatures();
  const { t } = useLanguage();

  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 pt-5 md:pt-8 pb-12 max-w-4xl mx-auto">
      <div className="mb-6">
        <Link
          to="/bookings"
          className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#165DF5] hover:text-[#0F50DC] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{t('Back to Facility Bookings')}</span>
        </Link>
      </div>

      <section className="rounded-[26px] bg-white/85 backdrop-blur-2xl border border-slate-200/90 shadow-[0_18px_46px_-20px_rgba(15,23,42,0.14)] overflow-hidden">
        <div className="px-6 sm:px-8 py-6 bg-[#0B1E47] text-white">
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-blue-200">
            {t('Kannur City Police • Sports Complex')}
          </p>
          <h1 className="font-display text-[24px] sm:text-[30px] font-extrabold tracking-[-0.025em] mt-1">
            {bookingRefundsEnabled
              ? t('Cancellation & Refund Policy')
              : t('Booking & Cancellation Policy')}
          </h1>
          <p className="text-[13.5px] text-slate-300 mt-1.5 max-w-2xl leading-relaxed">
            {bookingRefundsEnabled
              ? t('Official self-service cancellation windows and automated Razorpay refund tiers for booked sports facility slots.')
              : t('Official terms governing slot reservations, payment holds, and confirmed bookings at Kannur City Police Sports Complex.')}
          </p>
        </div>

        <div className="p-4 sm:p-8 flex flex-col gap-5">
          {!bookingRefundsEnabled ? (
            <>
              <div className="rounded-2xl bg-amber-50/90 border border-amber-200 px-4 py-3.5 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-display text-[15px] font-bold text-[#0F172A]">
                    {t('No-Refund Policy for Confirmed Bookings & Memberships')}
                  </h2>
                  <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                    {t(
                      'All confirmed slot bookings and active memberships are final, non-cancellable, and non-refundable once payment is completed and a confirmation receipt is issued.'
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
                  <Clock className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                      {t('Unpaid 10-Minute Reservation Holds')}
                    </h3>
                    <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                      {t(
                        'Pending-payment slot reservations hold a time window for 10 minutes. If payment is not completed, the hold expires automatically without any charge, or can be released by you before paying under My Bookings.'
                      )}
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
                  <RefreshCw className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                      {t('Failed or Duplicate Payment Deductions')}
                    </h3>
                    <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                      {t(
                        'If an online payment is deducted after a 10-minute reservation hold has expired or fails to result in a confirmed booking, the payment is automatically reversed to your original payment method as per bank and payment gateway timelines.'
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/85 bg-white px-4 py-3.5 flex items-start gap-3 text-[13px] text-[#475569]">
                <AlertCircle className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  {t(
                    'Please carefully review your facility, court partition, date, and time slot on the booking summary card before completing payment.'
                  )}
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-2xl bg-[#EFF5FF] border border-blue-200 px-4 py-3.5 flex items-start gap-3">
                <RefreshCw className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
                <div>
                  <h2 className="font-display text-[15px] font-bold text-[#0F172A]">
                    {t('Tiered Self-Service Cancellation & Refund Schedule')}
                  </h2>
                  <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                    {t(
                      'Confirmed slot bookings may be cancelled through My Bookings more than 4 hours prior to the scheduled slot start time. Eligible refunds are returned to the original online payment source.'
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-2xl bg-emerald-50/70 border border-emerald-200 p-4">
                  <span className="inline-block px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold uppercase">
                    {t('> 24 Hours Notice')}
                  </span>
                  <h3 className="font-display text-[18px] font-extrabold text-[#0F172A] mt-2">
                    {t('100% Refund')}
                  </h3>
                  <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
                    {t('Full booking fee refund when cancelled more than 24 hours before slot start.')}
                  </p>
                </div>

                <div className="rounded-2xl bg-amber-50/70 border border-amber-200 p-4">
                  <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[11px] font-bold uppercase">
                    {t('4 – 24 Hours Notice')}
                  </span>
                  <h3 className="font-display text-[18px] font-extrabold text-[#0F172A] mt-2">
                    {t('50% Refund')}
                  </h3>
                  <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
                    {t('Half of the paid booking amount is refunded when cancelled between 4 and 24 hours ahead.')}
                  </p>
                </div>

                <div className="rounded-2xl bg-rose-50/70 border border-rose-200 p-4">
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[11px] font-bold uppercase">
                    <XCircle className="w-3 h-3" />
                    {t('< 4 Hours Notice')}
                  </span>
                  <h3 className="font-display text-[18px] font-extrabold text-[#0F172A] mt-2">
                    {t('Non-Refundable')}
                  </h3>
                  <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
                    {t('Bookings within 4 hours of the scheduled slot start cannot be cancelled or refunded.')}
                  </p>
                </div>
              </div>
            </>
          )}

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
              <Link to="/terms" className="text-[#334155] hover:text-[#165DF5]">
                {t('Terms & Conditions')}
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
