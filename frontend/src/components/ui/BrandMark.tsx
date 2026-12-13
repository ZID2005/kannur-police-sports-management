import { Link } from 'react-router-dom';
import { Shield } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

interface BrandMarkProps {
  /** `solid` = filled blue tile (home), `tint` = tinted tile (auth pages) */
  variant?: 'solid' | 'tint';
  subtitle?: string;
  to?: string;
}

/** Kannur City Police shield lockup used in the public headers. */
export function BrandMark({ variant = 'solid', subtitle, to = '/' }: BrandMarkProps) {
  const { t } = useLanguage();
  const resolvedSubtitle = subtitle ?? t('Sports facilities');

  return (
    <Link to={to} className="group flex items-center gap-2.5 sm:gap-3 select-none min-w-0">
      {variant === 'solid' ? (
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-[13px] sm:rounded-[14px] bg-gradient-to-br from-[#1F6FFF] to-[#0053CD] flex items-center justify-center text-white shadow-[0_6px_18px_rgba(31,111,255,0.28)] transition-transform duration-300 group-hover:scale-[1.04] shrink-0">
          <Shield className="w-[18px] h-[18px] sm:w-[19px] sm:h-[19px]" strokeWidth={2.1} />
        </div>
      ) : (
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-[13px] sm:rounded-[14px] bg-[#1F6FFF]/10 border border-[#1F6FFF]/20 flex items-center justify-center shadow-sm text-[#1F6FFF] transition-transform duration-300 group-hover:scale-[1.04] shrink-0">
          <Shield className="w-[18px] h-[18px] sm:w-[19px] sm:h-[19px]" strokeWidth={2.1} />
        </div>
      )}
      <div className="flex flex-col leading-none min-w-0">
        <span className="font-display text-[14.5px] sm:text-[16px] font-bold text-[#111418] tracking-[-0.02em] truncate">
          {t('Kannur City Police')}
        </span>
        <span className="text-[11px] sm:text-[12px] font-medium text-[#6B7280] mt-0.5 sm:mt-1 tracking-[0.005em] truncate">
          {resolvedSubtitle}
        </span>
      </div>
    </Link>
  );
}
