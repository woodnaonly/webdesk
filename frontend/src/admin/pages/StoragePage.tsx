import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  Database,
  Eraser,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  type AdminCacheClearScope,
  type AdminCacheStatsResponse,
  type AdminShareItem,
  type AdminUploadItem,
  sanitizeHttpUrl,
} from '@webdesk/shared';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import { formatBytes, formatDateTime, formatNumber } from '../utils/formatters.ts';

type StorageTab = 'uploads' | 'shares' | 'cache';

export const StoragePage: React.FC = () => {
  const { t } = useAdminI18n();
  const [tab, setTab] = useState<StorageTab>('uploads');
  const pageSize = 20;

  // Uploads State
  const [uploads, setUploads] = useState<AdminUploadItem[]>([]);
  const [uploadsTotal, setUploadsTotal] = useState(0);
  const [uploadsPage, setUploadsPage] = useState(1);
  const [uploadsSearch, setUploadsSearch] = useState('');
  const [uploadsAppliedSearch, setUploadsAppliedSearch] = useState('');
  const [uploadsLoading, setUploadsLoading] = useState(true);
  const [deletingUpload, setDeletingUpload] = useState<AdminUploadItem | null>(null);
  const [confirmGcOpen, setConfirmGcOpen] = useState(false);

  // Shares State
  const [shares, setShares] = useState<AdminShareItem[]>([]);
  const [sharesTotal, setSharesTotal] = useState(0);
  const [sharesPage, setSharesPage] = useState(1);
  const [sharesSearch, setSharesSearch] = useState('');
  const [sharesAppliedSearch, setSharesAppliedSearch] = useState('');
  const [sharesStatus, setSharesStatus] = useState('');
  const [sharesLoading, setSharesLoading] = useState(false);
  const [purgingShares, setPurgingShares] = useState(false);
  const [deletingShare, setDeletingShare] = useState<AdminShareItem | null>(null);

  // Cache State
  const [cacheStats, setCacheStats] = useState<AdminCacheStatsResponse | null>(null);
  const [cacheLoading, setCacheLoading] = useState(false);
  const [pendingCacheScope, setPendingCacheScope] = useState<AdminCacheClearScope | null>(null);

  const loadUploads = useCallback(
    async (signal?: AbortSignal) => {
      setUploadsLoading(true);
      try {
        const res = await adminApi.listUploads(
          {
            page: uploadsPage,
            pageSize,
            q: uploadsAppliedSearch || undefined,
          },
          signal,
        );
        setUploads(res.items);
        setUploadsTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setUploadsLoading(false);
      }
    },
    [uploadsPage, uploadsAppliedSearch],
  );

  const loadShares = useCallback(
    async (signal?: AbortSignal) => {
      setSharesLoading(true);
      try {
        const res = await adminApi.listShares(
          {
            page: sharesPage,
            pageSize,
            q: sharesAppliedSearch || undefined,
            status: sharesStatus || undefined,
          },
          signal,
        );
        setShares(res.items);
        setSharesTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSharesLoading(false);
      }
    },
    [sharesPage, sharesAppliedSearch, sharesStatus],
  );

  const loadCache = useCallback(async (signal?: AbortSignal) => {
    setCacheLoading(true);
    try {
      const res = await adminApi.getCacheStats(signal);
      setCacheStats(res);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCacheLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (tab === 'uploads') void loadUploads(controller.signal);
    else if (tab === 'shares') void loadShares(controller.signal);
    else void loadCache(controller.signal);
    return () => controller.abort();
  }, [tab, loadUploads, loadShares, loadCache]);

  const handlePurgeExpiredShares = async () => {
    if (purgingShares) return;
    setPurgingShares(true);
    try {
      const res = await adminApi.purgeExpiredShares();
      toast.success(t('storage.shares.purgeSuccess', { count: res.purgedCount }));
      void loadShares();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setPurgingShares(false);
    }
  };

  const uploadColumns: DataTableColumn<AdminUploadItem>[] = [
    {
      key: 'preview',
      header: t('storage.uploads.col.preview'),
      render: (item) => {
        const safeSrc = sanitizeHttpUrl(item.url, true);
        return (
          <div className="flex items-center gap-2.5 min-w-0 max-w-[260px]">
            <div className="w-12 h-9 rounded-lg overflow-hidden border border-[var(--mac-card-border)] bg-black/10 shrink-0 flex items-center justify-center">
              {safeSrc ? (
                <img
                  src={safeSrc}
                  alt={item.originalName || item.filename}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              ) : (
                <ImageIcon className="w-4 h-4 text-[var(--mac-text-secondary)]" />
              )}
            </div>
            <div className="min-w-0">
              <div className="font-medium truncate">{item.originalName || item.filename}</div>
              <div className="text-[10px] font-mono text-[var(--mac-text-secondary)] truncate">
                {item.mimeType} · {item.filename}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      key: 'owner',
      header: t('storage.uploads.col.owner'),
      render: (item) =>
        item.username ? (
          <span className="font-medium">@{item.username}</span>
        ) : (
          <StatusBadge tone="warning">{t('storage.uploads.orphanOwner')}</StatusBadge>
        ),
    },
    {
      key: 'purpose',
      header: t('storage.uploads.col.purpose'),
      render: (item) => <StatusBadge tone="info">{item.purpose}</StatusBadge>,
    },
    {
      key: 'size',
      header: t('storage.uploads.col.size'),
      render: (item) => <span className="tabular-nums">{formatBytes(item.sizeBytes)}</span>,
    },
    {
      key: 'createdAt',
      header: t('storage.uploads.col.createdAt'),
      render: (item) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(item.createdAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (item) => (
        <button
          type="button"
          onClick={() => setDeletingUpload(item)}
          title={t('app.delete')}
          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      ),
    },
  ];

  const shareColumns: DataTableColumn<AdminShareItem>[] = [
    {
      key: 'code',
      header: t('storage.shares.col.code'),
      render: (s) => <span className="font-mono font-semibold tracking-wider">#{s.code}</span>,
    },
    {
      key: 'size',
      header: t('storage.shares.col.size'),
      render: (s) => <span className="tabular-nums">{formatBytes(s.sizeBytes)}</span>,
    },
    {
      key: 'status',
      header: t('storage.shares.col.status'),
      render: (s) => (
        <StatusBadge tone={s.expired ? 'neutral' : 'success'}>
          {s.expired ? t('storage.shares.status.expired') : t('storage.shares.status.active')}
        </StatusBadge>
      ),
    },
    {
      key: 'createdAt',
      header: t('storage.shares.col.createdAt'),
      render: (s) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)]">
          {formatDateTime(s.createdAt)}
        </span>
      ),
    },
    {
      key: 'expiresAt',
      header: t('storage.shares.col.expiresAt'),
      render: (s) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)]">
          {formatDateTime(s.expiresAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (s) => (
        <button
          type="button"
          onClick={() => setDeletingShare(s)}
          title={t('app.delete')}
          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-navigation Tabs */}
      <div
        role="tablist"
        aria-label={t('nav.storage')}
        className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-card-bg)] p-1"
      >
        {(
          [
            { id: 'uploads', icon: HardDrive, label: t('storage.tab.uploads') },
            { id: 'shares', icon: Share2, label: t('storage.tab.shares') },
            { id: 'cache', icon: Layers, label: t('storage.tab.cache') },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-[var(--p-c)] text-white shadow-sm'
                  : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Uploads */}
      {tab === 'uploads' && (
        <div className="space-y-3">
          <FilterBar
            searchValue={uploadsSearch}
            onSearchChange={(val) => {
              setUploadsSearch(val);
              if (!val) {
                setUploadsAppliedSearch('');
                setUploadsPage(1);
              }
            }}
            onSearchSubmit={() => {
              setUploadsAppliedSearch(uploadsSearch.trim());
              setUploadsPage(1);
            }}
            searchPlaceholder={t('storage.uploads.searchPlaceholder')}
            onRefresh={() => void loadUploads()}
            refreshing={uploadsLoading}
            filters={
              <button
                type="button"
                onClick={() => {
                  setUploadsAppliedSearch(uploadsSearch.trim());
                  setUploadsPage(1);
                }}
                className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
              >
                {t('app.search')}
              </button>
            }
            actions={
              <button
                type="button"
                onClick={() => setConfirmGcOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t('storage.uploads.gcBtn')}</span>
              </button>
            }
          />
          <DataTable
            columns={uploadColumns}
            rows={uploads}
            rowKey={(u) => u.id}
            loading={uploadsLoading}
            pagination={{
              page: uploadsPage,
              pageSize,
              total: uploadsTotal,
              onPageChange: setUploadsPage,
            }}
          />
        </div>
      )}

      {/* Tab 2: Shares */}
      {tab === 'shares' && (
        <div className="space-y-3">
          <FilterBar
            searchValue={sharesSearch}
            onSearchChange={(val) => {
              setSharesSearch(val);
              if (!val) {
                setSharesAppliedSearch('');
                setSharesPage(1);
              }
            }}
            onSearchSubmit={() => {
              setSharesAppliedSearch(sharesSearch.trim());
              setSharesPage(1);
            }}
            searchPlaceholder={t('storage.shares.searchPlaceholder')}
            onRefresh={() => void loadShares()}
            refreshing={sharesLoading}
            filters={
              <>
                <select
                  aria-label={t('storage.shares.filterStatus')}
                  value={sharesStatus}
                  onChange={(e) => {
                    setSharesStatus(e.target.value);
                    setSharesPage(1);
                  }}
                  className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
                >
                  <option value="">{`${t('storage.shares.filterStatus')}: ${t('app.all')}`}</option>
                  <option value="active">{t('storage.shares.status.active')}</option>
                  <option value="expired">{t('storage.shares.status.expired')}</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setSharesAppliedSearch(sharesSearch.trim());
                    setSharesPage(1);
                  }}
                  className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
                >
                  {t('app.search')}
                </button>
              </>
            }
            actions={
              <button
                type="button"
                disabled={purgingShares}
                onClick={() => void handlePurgeExpiredShares()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer disabled:opacity-50"
              >
                {purgingShares ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Eraser className="w-3.5 h-3.5" />
                )}
                <span>{t('storage.shares.purgeExpired')}</span>
              </button>
            }
          />
          <DataTable
            columns={shareColumns}
            rows={shares}
            rowKey={(s) => s.code}
            loading={sharesLoading}
            pagination={{
              page: sharesPage,
              pageSize,
              total: sharesTotal,
              onPageChange: setSharesPage,
            }}
          />
        </div>
      )}

      {/* Tab 3: Cache */}
      {tab === 'cache' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              disabled={cacheLoading}
              onClick={() => void loadCache()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${cacheLoading ? 'animate-spin text-[var(--p-c)]' : ''}`}
              />
              <span>{t('app.refresh')}</span>
            </button>
          </div>

          {cacheLoading && !cacheStats ? (
            <div className="admin-card p-10 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
              <span>{t('app.loading')}</span>
            </div>
          ) : (
            cacheStats && (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="admin-card p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[var(--p-c)]" />
                      <h3 className="text-[13px] font-semibold">{t('storage.cache.l1Title')}</h3>
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
                        <div className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('storage.cache.entries')}
                        </div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {formatNumber(cacheStats.l1.entries)} /{' '}
                          {formatNumber(cacheStats.l1.maxEntries)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
                        <div className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('storage.cache.memory')}
                        </div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {formatBytes(cacheStats.l1.bytes)} / {formatBytes(cacheStats.l1.maxBytes)}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="admin-card p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <Database className="w-4 h-4 text-emerald-500" />
                      <h3 className="text-[13px] font-semibold">{t('storage.cache.l2Title')}</h3>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5 text-xs">
                      <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
                        <div className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('storage.cache.entries')}
                        </div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {formatNumber(cacheStats.l2.totalEntries)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
                        <div className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('storage.cache.expired')}
                        </div>
                        <div className="text-base font-bold tabular-nums mt-0.5 text-amber-600 dark:text-amber-400">
                          {formatNumber(cacheStats.l2.expiredEntries)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
                        <div className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('storage.cache.totalBytes')}
                        </div>
                        <div className="text-base font-bold tabular-nums mt-0.5">
                          {formatBytes(cacheStats.l2.totalBytes)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="admin-card p-5 space-y-3">
                  <h3 className="text-[13px] font-semibold">{t('storage.cache.actionsTitle')}</h3>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setPendingCacheScope('expired_l2')}
                      className="rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-2 text-xs font-medium hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
                    >
                      {t('storage.cache.clearExpiredL2')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCacheScope('l1')}
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/18 transition-colors cursor-pointer"
                    >
                      {t('storage.cache.clearL1')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCacheScope('l2')}
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/18 transition-colors cursor-pointer"
                    >
                      {t('storage.cache.clearL2')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCacheScope('all')}
                      className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-500/18 transition-colors cursor-pointer"
                    >
                      {t('storage.cache.clearAll')}
                    </button>
                  </div>
                </div>
              </>
            )
          )}
        </div>
      )}

      {/* Confirm Modals */}
      {deletingUpload && (
        <DangerConfirmModal
          open
          onClose={() => setDeletingUpload(null)}
          title={t('storage.uploads.deleteTitle', {
            name: deletingUpload.originalName || deletingUpload.filename,
          })}
          description={t('storage.uploads.deleteDesc')}
          onConfirm={async () => {
            await adminApi.deleteUpload(deletingUpload.id);
            toast.success(t('storage.uploads.deleted'));
            void loadUploads();
          }}
        />
      )}

      <DangerConfirmModal
        open={confirmGcOpen}
        onClose={() => setConfirmGcOpen(false)}
        title={t('storage.uploads.gcTitle')}
        description={t('storage.uploads.gcDesc')}
        danger={false}
        onConfirm={async () => {
          const res = await adminApi.runUploadsGc();
          toast.success(
            t('storage.uploads.gcSuccess', {
              scanned: res.scannedFiles,
              removed: res.removedOrphanFiles,
              bytes: formatBytes(res.reclaimedBytes),
            }),
          );
          void loadUploads();
        }}
      />

      {deletingShare && (
        <DangerConfirmModal
          open
          onClose={() => setDeletingShare(null)}
          title={t('storage.shares.deleteTitle', { code: deletingShare.code })}
          description={t('storage.shares.deleteDesc')}
          onConfirm={async () => {
            await adminApi.deleteShare(deletingShare.code);
            toast.success(t('storage.shares.deleted', { code: deletingShare.code }));
            void loadShares();
          }}
        />
      )}

      {pendingCacheScope && (
        <DangerConfirmModal
          open
          onClose={() => setPendingCacheScope(null)}
          title={t('storage.cache.clearConfirmTitle', { scope: pendingCacheScope })}
          description={t('storage.cache.clearConfirmDesc')}
          danger={pendingCacheScope === 'all'}
          onConfirm={async () => {
            const res = await adminApi.clearCache({ scope: pendingCacheScope });
            toast.success(
              t('storage.cache.cleared', {
                l1: res.clearedL1Entries,
                l2: res.clearedL2Entries,
              }),
            );
            void loadCache();
          }}
        />
      )}
    </div>
  );
};
