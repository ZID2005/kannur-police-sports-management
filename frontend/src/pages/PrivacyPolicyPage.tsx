import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  CreditCard,
  Database,
  Lock,
  MapPin,
  QrCode,
  ShieldCheck,
} from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

export default function PrivacyPolicyPage() {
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
            {t('Privacy Policy')}
          </h1>
          <p className="text-[13.5px] text-slate-300 mt-1.5 max-w-2xl leading-relaxed">
            {t(
              'How the Kannur City Police Sports Facilities Portal collects, safeguards, and processes member, booking, and verification records.',
            )}
          </p>
        </div>

        <div className="p-4 sm:p-8 flex flex-col gap-5">
          {/* Information Collected */}
          <div className="rounded-2xl bg-[#EFF5FF]/85 border border-blue-200/90 p-3.5 sm:p-5 flex items-start gap-3.5">
            <Database className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <h2 className="font-display text-[15.5px] font-bold text-[#0F172A]">
                {t('1. Information Collected')}
              </h2>
              <p className="text-[13px] text-[#475569] mt-1.5 leading-relaxed">
                {t(
                  'We collect only the details necessary to operate sports facility reservations and track passes: your full name, email address, username, account category (General Public or Govt / Police), and PEN number/department details when applying for Govt / Police concessions, along with your booking history, membership records, and Razorpay transaction references.',
                )}
              </p>
              <div className="mt-3 rounded-xl bg-white/90 border border-blue-100 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-[#334155]">
                <CreditCard className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
                <span>
                  {t(
                    'Online payments are processed securely through Razorpay. Debit/credit card numbers, CVV codes, net-banking passwords, and UPI PINs or credentials are never stored on Kannur City Police portal servers.',
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Purpose of Use */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('2. Purpose of Use')}
                </h3>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'Collected information is used strictly to manage your portal account, verify Govt / Police concession eligibility, schedule hourly court bookings, issue monthly synthetic track passes, generate official GST fee receipts, and maintain administrative audit trails.',
                  )}
                </p>
              </div>
            </div>

            {/* Data Security & Retention */}
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
              <Lock className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                  {t('3. Data Security & Retention')}
                </h3>
                <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                  {t(
                    'Access to member and payment records is protected by encrypted authentication tokens, role-based officer permissions, and tamper-evident audit logs. Booking and GST receipt records are retained in accordance with Kerala Police departmental audit and accounting guidelines.',
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* Gate Verification & ID Cards */}
          <div className="rounded-2xl bg-slate-50/90 border border-slate-200/85 p-4 flex items-start gap-3">
            <QrCode className="w-5 h-5 text-[#165DF5] shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-[14.5px] font-bold text-[#0F172A]">
                {t('4. Gate Verification & Official ID Cards')}
              </h3>
              <p className="text-[13px] text-[#475569] mt-1 leading-relaxed">
                {t(
                  'Active Synthetic Track members are issued a QR-backed digital ID Card displaying member name, pass code, session window, and validity status. Authorized Kannur City Police Sports Complex staff scan these passes at the gate solely to verify active membership and slot entry.',
                )}
              </p>
            </div>
          </div>

          {/* Contact Details */}
          <div className="rounded-2xl border border-slate-200/85 bg-white px-4 py-3.5 flex items-start gap-3 text-[13px] text-[#475569]">
            <MapPin className="w-4 h-4 text-[#165DF5] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong className="text-[#0F172A] font-semibold">
                {t('5. Contact & Data Inquiries:')}
              </strong>{' '}
              {t('Kannur City Police Sports Complex, Police Parade Ground, Kannur, Kerala · Office Desk:')}{' '}
              <a
                href="tel:04972763333"
                className="font-semibold text-[#165DF5] hover:underline tabular-nums"
              >
                0497-2763333
              </a>{' '}
              {t('(Monday – Saturday, 09:30 AM – 05:00 PM IST).')}
            </p>
          </div>

          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12.5px] text-[#64748B]">
              {t('Kannur City Police Sports Complex · Official Portal Policy')}
            </span>
            <div className="flex flex-wrap items-center gap-4 text-[13px] font-semibold">
              <Link to="/terms" className="text-[#165DF5] hover:underline">
                {t('Terms & Conditions')}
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
