import type React from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { useAdminI18n } from '../../i18n/index.ts';

export interface FilterBarProps {
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  onSearchSubmit?: () => void;
  searchPlaceholder?: string;
  filters?: React.ReactNode;
  actions?: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}

export const FilterBar: React.FC<FilterBarProps> = ({
  searchValue,
  onSearchChange,
  onSearchSubmit,
  searchPlaceholder,
  filters,
  actions,
  onRefresh,
  refreshing = false,
}) => {
  const { t } = useAdminI18n();

  return (
    <div className="admin-card p-3 flex flex-wrap items-center justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
        {onSearchChange !== undefined && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSearchSubmit?.();
            }}
            className="relative flex-1 min-w-[200px] max-w-sm"
          >
            <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchValue ?? ''}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder ?? t('app.search')}
              aria-label={searchPlaceholder ?? t('app.search')}
              className="admin-input w-full rounded-lg pl-8 pr-8 py-1.5 text-xs"
            />
            {searchValue && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label={t('app.reset')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </form>
        )}
        {filters}
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {actions}
        {onRefresh && (
          <button
            type="button"
            disabled={refreshing}
            onClick={onRefresh}
            title={t('app.refresh')}
            aria-label={t('app.refresh')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--p-c)]' : ''}`}
            />
            <span className="hidden sm:inline">{t('app.refresh')}</span>
          </button>
        )}
      </div>
    </div>
  );
};
