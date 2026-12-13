import { Link } from 'react-router-dom';
import { Clock, MapPin } from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';
import { KannurGroundMap } from '@/components/layout/KannurGroundMap';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Full-bleed edge-to-edge portal footer blending smoothly into the page
 * background with brand details, Portal & Policy navigation, and the
 * alpha-feathered Kannur Parade Ground map.
 */
export function PortalFooter() {
  const { user } = useAuth();
  const { t } = useLanguage();

  const portalLinks = [
    { label: t('Home'), to: '/' },
    { label: t('Book a Slot'), to: '/bookings' },
    { label: t('Track Membership'), to: '/membership' },
    user
      ? { label: t('My Bookings'), to: '/my-bookings' }
      : { label: t('Sign In'), to: '/login' },
  ];

  const policyLinks = [
    { label: t('Privacy Policy'), to: '/privacy-policy' },
    { label: t('Terms & Conditions'), to: '/terms' },
    { label: t('Cancellation Policy'), to: '/cancellation-policy' },
  ];

  return (
    <footer className="kcp-portal-footer print:hidden w-full mt-16 relative overflow-hidden border-t border-slate-200/50 bg-gradient-to-b from-transparent via-white/70 to-white/95 z-10">
      <div className="max-w-7xl mx-auto px-6 md:px-8 pt-12 pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-8 items-stretch">
          {/* Left: Brand Lockup, Portal Description, Hours & Location */}
          <div className="lg:col-span-4 flex flex-col justify-between gap-6 py-1">
            <div>
              <BrandMark subtitle={t('Sports Facilities')} />
              <p className="text-[13.5px] text-slate-600 leading-relaxed mt-4 max-w-sm">
                {t(
                  'Official citizen and Govt/Police sports booking portal for hourly arenas, monthly synthetic track passes, and verified GST fee receipts.',
                )}
              </p>
            </div>

            <div className="flex flex-col gap-2.5 text-[13px] text-slate-600 pt-3 border-t border-slate-200/60">
              <div className="inline-flex items-center gap-2 font-medium text-slate-700">
                <Clock className="w-4 h-4 text-[#165DF5] shrink-0" />
                <span>{t('Open Daily • 5:00 AM – 10:00 PM')}</span>
              </div>
              <div className="inline-flex items-center gap-2 text-slate-600">
                <MapPin className="w-4 h-4 text-[#165DF5] shrink-0" />
                <span>{t('Police Parade Ground, Kannur, Kerala')}</span>
              </div>
            </div>
          </div>

          {/* Middle: Portal & Policies Link Groups */}
          <div className="lg:col-span-4 flex items-start py-1 lg:px-2">
            <div className="grid grid-cols-2 gap-6 w-full">
              <div>
                <h2 className="font-display text-[12px] font-bold uppercase tracking-[0.08em] text-[#0053CD] mb-3.5">
                  {t('Portal')}
                </h2>
                <ul className="flex flex-col gap-2.5">
                  {portalLinks.map((item) => (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        className="text-[13.5px] font-medium text-slate-600 hover:text-[#165DF5] transition-colors whitespace-nowrap"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h2 className="font-display text-[12px] font-bold uppercase tracking-[0.08em] text-[#0053CD] mb-3.5">
                  {t('Policies')}
                </h2>
                <ul className="flex flex-col gap-2.5">
                  {policyLinks.map((item) => (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        className="text-[13.5px] font-medium text-slate-600 hover:text-[#165DF5] transition-colors whitespace-nowrap"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* Right: Alpha-Feathered Interactive Ground Map */}
          <div className="lg:col-span-4 min-h-[270px] lg:min-h-[290px] relative">
            <KannurGroundMap />
          </div>
        </div>

        {/* Bottom Copyright & Legal Links Row */}
        <div className="mt-10 pt-6 border-t border-slate-200/60 flex flex-col md:flex-row items-center justify-between gap-4 text-sm text-slate-500">
          <p className="text-center md:text-left">
            &copy; 2026 Kannur City Police Sports Complex. All rights reserved.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3.5">
            <Link
              to="/privacy-policy"
              className="hover:text-[#165DF5] transition-colors"
            >
              {t('Privacy Policy')}
            </Link>
            <span className="h-3.5 w-px bg-slate-300" aria-hidden="true" />
            <Link to="/terms" className="hover:text-[#165DF5] transition-colors">
              {t('Terms & Conditions')}
            </Link>
            <span className="h-3.5 w-px bg-slate-300" aria-hidden="true" />
            <Link
              to="/cancellation-policy"
              className="hover:text-[#165DF5] transition-colors"
            >
              {t('Cancellation Policy')}
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
