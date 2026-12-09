import type React from 'react';
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react';
import { useAdminI18n } from '../../i18n/index.ts';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'center' | 'right';
  widthClass?: string;
  render: (row: T) => React.ReactNode;
}

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
}

export interface DataTableProps<T> {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  emptyText?: string;
  pagination?: DataTablePagination;
  onRowClick?: (row: T) => void;
  renderMobileCard?: (row: T) => React.ReactNode;
}

const ALIGN_CLASS: Record<'left' | 'center' | 'right', string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  emptyText,
  pagination,
  onRowClick,
  renderMobileCard,
}: DataTableProps<T>) {
  const { t } = useAdminI18n();
  const resolvedEmpty = emptyText ?? t('app.empty');
  const totalPages = pagination
    ? Math.max(1, Math.ceil(pagination.total / Math.max(1, pagination.pageSize)))
    : 1;

  return (
    <div className="admin-card overflow-hidden">
      {/* Desktop Table */}
      <div
        className={
          renderMobileCard
            ? 'hidden md:block overflow-x-auto mac-scrollbar'
            : 'overflow-x-auto mac-scrollbar'
        }
      >
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--mac-divider)] bg-black/[0.03] dark:bg-white/[0.03]">
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={`px-3.5 py-2.5 font-semibold text-[11px] uppercase tracking-wide text-[var(--mac-text-secondary)] whitespace-nowrap ${
                    ALIGN_CLASS[col.align ?? 'left']
                  } ${col.widthClass ?? ''}`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--mac-divider)]">
            {loading && rows.length === 0 ? (
              Array.from({ length: 5 }).map((_, idx) => (
                <tr key={`skeleton-${idx + 1}`}>
                  {columns.map((col) => (
                    <td key={col.key} className="px-3.5 py-3">
                      <div className="h-3.5 w-3/4 rounded bg-black/8 dark:bg-white/10 animate-pulse" />
                    </td>
                  ))}
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-12 text-center">
                  <div className="inline-flex flex-col items-center gap-2 text-[var(--mac-text-secondary)]">
                    <Inbox className="w-7 h-7 opacity-45" />
                    <span className="text-xs">{resolvedEmpty}</span>
                  </div>
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04] ${
                    onRowClick ? 'cursor-pointer' : ''
                  }`}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-3.5 py-2.5 align-middle text-[var(--mac-text-primary)] ${
                        ALIGN_CLASS[col.align ?? 'left']
                      } ${col.widthClass ?? ''}`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Card List (when provided) */}
      {renderMobileCard && (
        <div className="md:hidden divide-y divide-[var(--mac-divider)]">
          {loading && rows.length === 0 ? (
            <div className="p-4 space-y-3">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={`m-skeleton-${idx + 1}`}
                  className="h-20 rounded-xl bg-black/6 dark:bg-white/8 animate-pulse"
                />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--mac-text-secondary)]">
              <Inbox className="w-6 h-6 mx-auto mb-1.5 opacity-45" />
              {resolvedEmpty}
            </div>
          ) : (
            rows.map((row) => (
              <div key={rowKey(row)} className="p-3.5">
                {renderMobileCard(row)}
              </div>
            ))
          )}
        </div>
      )}

      {/* Pagination Footer */}
      {pagination && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-t border-[var(--mac-divider)] bg-black/[0.02] dark:bg-white/[0.02] text-xs text-[var(--mac-text-secondary)]">
          <span className="tabular-nums">{t('table.total', { total: pagination.total })}</span>
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              {t('table.pageInfo', { page: pagination.page, totalPages })}
            </span>
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={pagination.page <= 1 || loading}
                onClick={() => pagination.onPageChange(Math.max(1, pagination.page - 1))}
                aria-label={t('table.prev')}
                className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2 py-1 text-[11px] font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>{t('table.prev')}</span>
              </button>
              <button
                type="button"
                disabled={pagination.page >= totalPages || loading}
                onClick={() => pagination.onPageChange(Math.min(totalPages, pagination.page + 1))}
                aria-label={t('table.next')}
                className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2 py-1 text-[11px] font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span>{t('table.next')}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
