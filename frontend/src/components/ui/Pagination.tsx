import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';

export type PaginationSize = 'sm' | 'md' | 'lg';
export type PaginationVariant = 'default' | 'outline' | 'ghost';

type PageToken = number | 'ellipsis-start' | 'ellipsis-end';

const SIZE_CLASSES: Record<PaginationSize, string> = {
  sm: 'h-7 min-w-7 px-2 text-[12px] rounded-lg',
  md: 'h-10 sm:h-8 min-w-10 sm:min-w-8 px-2.5 text-[12.5px] rounded-lg',
  lg: 'h-10 sm:h-9 min-w-10 sm:min-w-9 px-3 text-[13.5px] rounded-xl',
};

const NAV_SIZE_CLASSES: Record<PaginationSize, string> = {
  sm: 'h-7 px-2 sm:px-2.5 text-[12px] rounded-lg',
  md: 'h-10 sm:h-8 px-3 sm:px-3 text-[12.5px] rounded-lg',
  lg: 'h-10 sm:h-9 px-3 sm:px-3.5 text-[13.5px] rounded-xl',
};

function getItemVariantClass(variant: PaginationVariant, isActive: boolean): string {
  if (isActive) {
    return 'bg-[#165DF5] border border-[#165DF5] text-white font-bold shadow-[0_2px_8px_-2px_rgba(22,93,245,0.45)]';
  }

  switch (variant) {
    case 'ghost':
      return 'bg-transparent border border-transparent text-slate-600 font-semibold hover:bg-slate-100/90 hover:text-[#0F172A]';
    case 'outline':
      return 'bg-white border border-slate-200 text-slate-600 font-semibold hover:bg-slate-50 hover:border-slate-300 hover:text-[#0F172A]';
    case 'default':
    default:
      return 'bg-white/95 border border-slate-200/90 text-slate-600 font-semibold hover:bg-[#EFF5FF] hover:border-[#BFD9FF] hover:text-[#0053CD] shadow-[0_1px_2px_rgba(15,23,42,0.03)]';
  }
}

const BASE_BUTTON_CLASSES =
  'inline-flex items-center justify-center gap-1 select-none tabular-nums transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#165DF5]/35 disabled:opacity-40 disabled:pointer-events-none';

export interface PaginationProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

export function Pagination({ className = '', children, ...props }: PaginationProps) {
  return (
    <nav
      role="navigation"
      aria-label="Pagination"
      className={`flex items-center justify-center ${className}`}
      {...props}
    >
      <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5">{children}</div>
    </nav>
  );
}

export interface PaginationItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  isActive?: boolean;
  size?: PaginationSize;
  variant?: PaginationVariant;
}

export function PaginationItem({
  isActive = false,
  size = 'md',
  variant = 'default',
  className = '',
  children,
  ...props
}: PaginationItemProps) {
  return (
    <button
      type="button"
      aria-current={isActive ? 'page' : undefined}
      className={`${BASE_BUTTON_CLASSES} ${SIZE_CLASSES[size]} ${getItemVariantClass(variant, isActive)} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export interface PaginationPreviousProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: PaginationSize;
  variant?: PaginationVariant;
  label?: string;
}

export function PaginationPrevious({
  size = 'md',
  variant = 'default',
  label = 'Previous',
  className = '',
  ...props
}: PaginationPreviousProps) {
  return (
    <button
      type="button"
      aria-label="Go to previous page"
      className={`${BASE_BUTTON_CLASSES} ${NAV_SIZE_CLASSES[size]} ${getItemVariantClass(variant, false)} ${className}`}
      {...props}
    >
      <ChevronLeft className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

export interface PaginationNextProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: PaginationSize;
  variant?: PaginationVariant;
  label?: string;
}

export function PaginationNext({
  size = 'md',
  variant = 'default',
  label = 'Next',
  className = '',
  ...props
}: PaginationNextProps) {
  return (
    <button
      type="button"
      aria-label="Go to next page"
      className={`${BASE_BUTTON_CLASSES} ${NAV_SIZE_CLASSES[size]} ${getItemVariantClass(variant, false)} ${className}`}
      {...props}
    >
      <span className="hidden sm:inline">{label}</span>
      <ChevronRight className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
    </button>
  );
}

export interface PaginationEllipsisProps extends HTMLAttributes<HTMLSpanElement> {
  size?: PaginationSize;
}

export function PaginationEllipsis({
  size = 'md',
  className = '',
  ...props
}: PaginationEllipsisProps) {
  const dimClass =
    size === 'sm' ? 'h-7 w-6' : size === 'lg' ? 'h-10 sm:h-9 w-8' : 'h-10 sm:h-8 w-7';
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center text-slate-400 select-none ${dimClass} ${className}`}
      {...props}
    >
      <MoreHorizontal className="w-4 h-4" />
      <span className="sr-only">More pages</span>
    </span>
  );
}

function buildCondensedPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }

  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis-end', totalPages];
  }

  if (currentPage >= totalPages - 3) {
    return [
      1,
      'ellipsis-start',
      totalPages - 4,
      totalPages - 3,
      totalPages - 2,
      totalPages - 1,
      totalPages,
    ];
  }

  return [
    1,
    'ellipsis-start',
    currentPage - 1,
    currentPage,
    currentPage + 1,
    'ellipsis-end',
    totalPages,
  ];
}

export interface PaginationControlsProps {
  currentPage: number;
  totalPages: number;
  totalItems?: number;
  pageSize?: number;
  onPageChange: (page: number) => void;
  size?: PaginationSize;
  variant?: PaginationVariant;
  className?: string;
  itemLabel?: string;
}

export function PaginationControls({
  currentPage,
  totalPages,
  totalItems,
  pageSize = 10,
  onPageChange,
  size = 'md',
  variant = 'default',
  className = '',
  itemLabel,
}: PaginationControlsProps) {
  if (totalPages <= 1) {
    return null;
  }

  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const tokens = buildCondensedPageTokens(safePage, totalPages);

  const hasSummary = typeof totalItems === 'number' && Number.isFinite(totalItems);
  const safeTotalItems = hasSummary ? Math.max(0, totalItems) : 0;
  const safePageSize = Math.max(1, pageSize);
  const rangeStart = safeTotalItems === 0 ? 0 : (safePage - 1) * safePageSize + 1;
  const rangeEnd = Math.min(safePage * safePageSize, safeTotalItems);

  return (
    <div
      className={`pt-3 flex flex-col sm:flex-row items-center ${
        hasSummary ? 'justify-between' : 'justify-center'
      } gap-3 border-t border-slate-200/75 ${className}`}
    >
      {hasSummary && (
        <span className="text-[12.5px] text-slate-500 tabular-nums">
          Showing{' '}
          <strong className="text-[#0F172A] font-semibold">
            {rangeStart}–{rangeEnd}
          </strong>{' '}
          of <strong className="text-[#0F172A] font-semibold">{safeTotalItems}</strong>
          {itemLabel ? ` ${itemLabel}` : ''}
        </span>
      )}

      <Pagination>
        <PaginationPrevious
          size={size}
          variant={variant}
          disabled={safePage <= 1}
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
        />

        {totalPages > 5 && (
          <span className="sm:hidden inline-flex items-center justify-center h-10 px-3 rounded-lg bg-slate-50 border border-slate-200/85 text-[12.5px] font-semibold text-[#334155] tabular-nums">
            Page {safePage} / {totalPages}
          </span>
        )}

        {tokens.map((token) =>
          typeof token === 'number' ? (
            <PaginationItem
              key={token}
              size={size}
              variant={variant}
              isActive={token === safePage}
              aria-label={`Page ${token}`}
              onClick={() => onPageChange(token)}
              className={totalPages > 5 ? '!hidden sm:!inline-flex' : ''}
            >
              {token}
            </PaginationItem>
          ) : (
            <PaginationEllipsis
              key={token}
              size={size}
              className={totalPages > 5 ? '!hidden sm:!inline-flex' : ''}
            />
          )
        )}

        <PaginationNext
          size={size}
          variant={variant}
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
        />
      </Pagination>
    </div>
  );
}
