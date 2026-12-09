import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eraser,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  Ticket,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { AdminInviteCodeItem, AdminInviteStatus, AdminInviteSummary } from '@webdesk/shared';
import { MacCloseButton, ModalShell } from '@/components/modals/ModalShell';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { StatCard } from '../components/ui/StatCard.tsx';
import { type BadgeTone, StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import type { AdminRouteId } from '../router.ts';
import { formatDateTime, formatNumber } from '../utils/formatters.ts';

export interface InvitesPageProps {
  onNavigate: (route: AdminRouteId, query?: Record<string, string | undefined>) => void;
}

type InviteStatusFilter = 'all' | AdminInviteStatus;
type ExpiryPreset = 'never' | '24h' | '7d' | '30d' | 'custom';
type PendingConfirmAction =
  | { kind: 'revoke'; item: AdminInviteCodeItem }
  | { kind: 'delete'; item: AdminInviteCodeItem }
  | { kind: 'purge' };

const COUNT_PRESETS = [1, 5, 10, 20] as const;

const EMPTY_SUMMARY: AdminInviteSummary = {
  total: 0,
  available: 0,
  used: 0,
  expired: 0,
  revoked: 0,
};

function buildInviteLink(code: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return `${origin}/?invite=${encodeURIComponent(code)}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function getStatusTone(status: AdminInviteStatus): BadgeTone {
  switch (status) {
    case 'available':
      return 'success';
    case 'used':
      return 'info';
    case 'expired':
      return 'warning';
    case 'revoked':
      return 'danger';
  }
}

export const InvitesPage: React.FC<InvitesPageProps> = ({ onNavigate }) => {
  const { t } = useAdminI18n();

  const [rows, setRows] = useState<AdminInviteCodeItem[]>([]);
  const [summary, setSummary] = useState<AdminInviteSummary>(EMPTY_SUMMARY);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<InviteStatusFilter>('all');
  const [loading, setLoading] = useState(true);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [countInput, setCountInput] = useState('1');
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>('7d');
  const [customHoursInput, setCustomHoursInput] = useState('48');
  const [noteInput, setNoteInput] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createdItems, setCreatedItems] = useState<AdminInviteCodeItem[] | null>(null);

  // Confirm modal state
  const [pendingAction, setPendingAction] = useState<PendingConfirmAction | null>(null);

  const countInputId = useId();
  const customHoursInputId = useId();
  const noteInputId = useId();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const loadInvites = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await adminApi.listInvites(
          {
            page,
            pageSize,
            status: statusFilter,
            q: appliedSearch || undefined,
          },
          signal,
        );
        setRows(res.items);
        setTotal(res.total);
        setSummary(res.summary ?? EMPTY_SUMMARY);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [page, statusFilter, appliedSearch],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadInvites(controller.signal);
    return () => controller.abort();
  }, [loadInvites]);

  const handleCopy = useCallback(
    async (key: string, value: string, successToast: string) => {
      const ok = await copyTextSafe(value);
      if (!ok) {
        toast.error(t('invites.copyFailed'));
        return;
      }
      setCopiedKey(key);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
        copyTimerRef.current = null;
      }, 1800);
      toast.success(successToast);
    },
    [t],
  );

  const openCreateModal = () => {
    setCountInput('1');
    setExpiryPreset('7d');
    setCustomHoursInput('48');
    setNoteInput('');
    setCreateError(null);
    setCreatedItems(null);
    setCreateOpen(true);
  };

  const resetCreateForm = () => {
    setCreatedItems(null);
    setCreateError(null);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError(null);

    const parsedCount = Number(countInput);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 50) {
      setCreateError(t('invites.form.countInvalid'));
      return;
    }

    let expiresInHours: number | null = null;
    if (expiryPreset === '24h') {
      expiresInHours = 24;
    } else if (expiryPreset === '7d') {
      expiresInHours = 168;
    } else if (expiryPreset === '30d') {
      expiresInHours = 720;
    } else if (expiryPreset === 'custom') {
      const parsedHours = Number(customHoursInput);
      if (!Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 87600) {
        setCreateError(t('invites.form.hoursInvalid'));
        return;
      }
      expiresInHours = parsedHours;
    }

    setCreating(true);
    try {
      const res = await adminApi.createInvites({
        count: parsedCount,
        expiresInHours,
        note: noteInput.trim() || null,
      });
      setCreatedItems(res.items);
      void loadInvites();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const formatExpiryMeta = (item: AdminInviteCodeItem): React.ReactNode => {
    if (!item.expiresAt) {
      return (
        <span className="text-[11px] text-[var(--mac-text-secondary)]">
          {t('invites.neverExpires')}
        </span>
      );
    }
    const ts = Date.parse(item.expiresAt);
    const diffMs = Number.isNaN(ts) ? null : ts - Date.now();
    let remainingLabel: string | null = null;
    if (item.status === 'available' && diffMs !== null && diffMs > 0) {
      const hours = Math.floor(diffMs / 3_600_000);
      if (hours >= 24) {
        remainingLabel = t('invites.remainingDays', { count: Math.ceil(hours / 24) });
      } else if (hours >= 1) {
        remainingLabel = t('invites.remainingHours', { count: hours });
      } else {
        remainingLabel = t('invites.remainingSoon');
      }
    }

    return (
      <div className="space-y-0.5">
        <div className="tabular-nums text-[11px] text-[var(--mac-text-primary)] whitespace-nowrap">
          {formatDateTime(item.expiresAt)}
        </div>
        {remainingLabel && (
          <div className="text-[10px] text-emerald-600 dark:text-emerald-400">{remainingLabel}</div>
        )}
      </div>
    );
  };

  const getStatusLabel = (status: AdminInviteStatus): string => {
    switch (status) {
      case 'available':
        return t('invites.status.available');
      case 'used':
        return t('invites.status.used');
      case 'expired':
        return t('invites.status.expired');
      case 'revoked':
        return t('invites.status.revoked');
    }
  };

  const applySearch = () => {
    setAppliedSearch(search.trim());
    setPage(1);
  };

  const toggleStatusFilter = (next: InviteStatusFilter) => {
    setStatusFilter((prev) => (prev === next && next !== 'all' ? 'all' : next));
    setPage(1);
  };

  const inactiveCount = summary.expired + summary.revoked;

  const columns: DataTableColumn<AdminInviteCodeItem>[] = [
    {
      key: 'code',
      header: t('invites.col.code'),
      render: (item) => (
        <span className="font-mono text-xs font-semibold tracking-wider text-[var(--mac-text-primary)] select-all whitespace-nowrap">
          {item.code}
        </span>
      ),
    },
    {
      key: 'status',
      header: t('invites.col.status'),
      render: (item) => (
        <div className="space-y-0.5">
          <StatusBadge tone={getStatusTone(item.status)}>{getStatusLabel(item.status)}</StatusBadge>
          {item.status === 'revoked' && item.revokedByUsername && (
            <div className="text-[10px] text-[var(--mac-text-secondary)]">
              {t('invites.revokedBy', { username: item.revokedByUsername })}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'note',
      header: t('invites.col.note'),
      render: (item) => (
        <span
          title={item.note ?? undefined}
          className="block max-w-[200px] truncate text-xs text-[var(--mac-text-secondary)]"
        >
          {item.note || '—'}
        </span>
      ),
    },
    {
      key: 'expiresAt',
      header: t('invites.col.expiresAt'),
      render: (item) => formatExpiryMeta(item),
    },
    {
      key: 'usedBy',
      header: t('invites.col.usedBy'),
      render: (item) =>
        item.usedByUsername ? (
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => onNavigate('users', { q: item.usedByUsername ?? '' })}
              aria-label={t('invites.inspectUserAria', { username: item.usedByUsername })}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--p-c)] hover:underline cursor-pointer"
            >
              <span>@{item.usedByUsername}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
            {item.usedAt && (
              <div className="text-[10px] tabular-nums text-[var(--mac-text-secondary)] whitespace-nowrap">
                {formatDateTime(item.usedAt)}
              </div>
            )}
          </div>
        ) : (
          <span className="text-xs text-[var(--mac-text-secondary)]">—</span>
        ),
    },
    {
      key: 'createdBy',
      header: t('invites.col.createdBy'),
      render: (item) => (
        <div className="space-y-0.5">
          <div className="text-xs font-medium text-[var(--mac-text-primary)]">
            @{item.createdByUsername}
          </div>
          <div className="text-[10px] tabular-nums text-[var(--mac-text-secondary)] whitespace-nowrap">
            {formatDateTime(item.createdAt)}
          </div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (item) => {
        const codeCopyKey = `row-code:${item.id}`;
        const linkCopyKey = `row-link:${item.id}`;
        return (
          <div className="inline-flex items-center justify-end gap-1">
            {item.status === 'available' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy(
                      codeCopyKey,
                      item.code,
                      t('invites.copiedCode', { code: item.code }),
                    )
                  }
                  title={t('invites.action.copyCode')}
                  aria-label={t('invites.action.copyCode')}
                  className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
                >
                  {copiedKey === codeCopyKey ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy(
                      linkCopyKey,
                      buildInviteLink(item.code),
                      t('invites.copiedLink'),
                    )
                  }
                  title={t('invites.action.copyLink')}
                  aria-label={t('invites.action.copyLink')}
                  className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
                >
                  {copiedKey === linkCopyKey ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingAction({ kind: 'revoke', item })}
                  title={t('invites.action.revoke')}
                  aria-label={t('invites.action.revoke')}
                  className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-amber-600 hover:bg-amber-500/10 transition-colors cursor-pointer"
                >
                  <Ban className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setPendingAction({ kind: 'delete', item })}
              title={t('app.delete')}
              aria-label={t('app.delete')}
              className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      },
    },
  ];

  const confirmModalMeta = (() => {
    if (!pendingAction) return null;
    if (pendingAction.kind === 'revoke') {
      return {
        title: t('invites.revokeTitle', { code: pendingAction.item.code }),
        description: t('invites.revokeDesc'),
        confirmLabel: t('invites.action.revoke'),
        onConfirm: async () => {
          await adminApi.revokeInvite(pendingAction.item.id);
          toast.success(t('invites.revokeSuccess', { code: pendingAction.item.code }));
          void loadInvites();
        },
      };
    }
    if (pendingAction.kind === 'delete') {
      return {
        title: t('invites.deleteTitle', { code: pendingAction.item.code }),
        description: t('invites.deleteDesc'),
        confirmLabel: t('app.delete'),
        onConfirm: async () => {
          await adminApi.deleteInvite(pendingAction.item.id);
          toast.success(t('invites.deleteSuccess', { code: pendingAction.item.code }));
          void loadInvites();
        },
      };
    }
    return {
      title: t('invites.purgeTitle'),
      description: t('invites.purgeDesc'),
      confirmLabel: t('invites.purgeBtn'),
      onConfirm: async () => {
        const res = await adminApi.purgeInactiveInvites();
        toast.success(t('invites.purgeSuccess', { count: res.purgedCount }));
        void loadInvites();
      },
    };
  })();

  const expiryPresetOptions: ReadonlyArray<{ value: ExpiryPreset; label: string }> = [
    { value: 'never', label: t('invites.form.expiryNever') },
    { value: '24h', label: t('invites.form.expiry24h') },
    { value: '7d', label: t('invites.form.expiry7d') },
    { value: '30d', label: t('invites.form.expiry30d') },
    { value: 'custom', label: t('invites.form.expiryCustom') },
  ];

  return (
    <div className="space-y-4">
      {/* Summary Stat Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => toggleStatusFilter('all')}
          className={`text-left cursor-pointer rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] ${
            statusFilter === 'all' ? 'ring-2 ring-[var(--p-c)]/60' : ''
          }`}
        >
          <StatCard
            label={t('invites.stat.total')}
            value={formatNumber(summary.total)}
            icon={Ticket}
            accentClass="bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
          />
        </button>

        <button
          type="button"
          onClick={() => toggleStatusFilter('available')}
          className={`text-left cursor-pointer rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] ${
            statusFilter === 'available' ? 'ring-2 ring-emerald-500/70' : ''
          }`}
        >
          <StatCard
            label={t('invites.stat.available')}
            value={formatNumber(summary.available)}
            icon={CheckCircle2}
            accentClass="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
          />
        </button>

        <button
          type="button"
          onClick={() => toggleStatusFilter('used')}
          className={`text-left cursor-pointer rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] ${
            statusFilter === 'used' ? 'ring-2 ring-[var(--p-c)]/70' : ''
          }`}
        >
          <StatCard
            label={t('invites.stat.used')}
            value={formatNumber(summary.used)}
            icon={UserCheck}
            accentClass="bg-sky-500/15 text-sky-600 dark:text-sky-400"
          />
        </button>

        <button
          type="button"
          onClick={() => toggleStatusFilter('expired')}
          className={`text-left cursor-pointer rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] ${
            statusFilter === 'expired' ? 'ring-2 ring-amber-500/70' : ''
          }`}
        >
          <StatCard
            label={t('invites.stat.expired')}
            value={formatNumber(summary.expired)}
            icon={Clock}
            accentClass="bg-amber-500/15 text-amber-600 dark:text-amber-400"
          />
        </button>

        <button
          type="button"
          onClick={() => toggleStatusFilter('revoked')}
          className={`text-left cursor-pointer rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] ${
            statusFilter === 'revoked' ? 'ring-2 ring-rose-500/70' : ''
          }`}
        >
          <StatCard
            label={t('invites.stat.revoked')}
            value={formatNumber(summary.revoked)}
            icon={XCircle}
            accentClass="bg-rose-500/15 text-rose-600 dark:text-rose-400"
          />
        </button>
      </section>

      {/* Filter & Actions Toolbar */}
      <FilterBar
        searchValue={search}
        onSearchChange={(val) => {
          setSearch(val);
          if (!val) {
            setAppliedSearch('');
            setPage(1);
          }
        }}
        onSearchSubmit={applySearch}
        searchPlaceholder={t('invites.searchPlaceholder')}
        onRefresh={() => void loadInvites()}
        refreshing={loading}
        filters={
          <>
            <select
              aria-label={t('invites.filterStatus')}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as InviteStatusFilter);
                setPage(1);
              }}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="all">{`${t('invites.filterStatus')}: ${t('app.all')}`}</option>
              <option value="available">{t('invites.status.available')}</option>
              <option value="used">{t('invites.status.used')}</option>
              <option value="expired">{t('invites.status.expired')}</option>
              <option value="revoked">{t('invites.status.revoked')}</option>
            </select>
            <button
              type="button"
              onClick={applySearch}
              className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 cursor-pointer"
            >
              {t('app.search')}
            </button>
          </>
        }
        actions={
          <>
            <button
              type="button"
              disabled={inactiveCount === 0}
              onClick={() => setPendingAction({ kind: 'purge' })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-rose-500/50 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{t('invites.purgeBtn')}</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:brightness-95 transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('invites.createBtn')}</span>
            </button>
          </>
        }
      />

      {/* Invites Data Table */}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        renderMobileCard={(item) => (
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="font-mono text-xs font-semibold tracking-wider text-[var(--mac-text-primary)] select-all break-all">
                  {item.code}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <StatusBadge tone={getStatusTone(item.status)}>
                    {getStatusLabel(item.status)}
                  </StatusBadge>
                  {item.note && (
                    <span className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                      {item.note}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {item.status === 'available' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy(
                          `m-code:${item.id}`,
                          item.code,
                          t('invites.copiedCode', { code: item.code }),
                        )
                      }
                      aria-label={t('invites.action.copyCode')}
                      className="p-1.5 rounded-lg bg-black/5 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy(
                          `m-link:${item.id}`,
                          buildInviteLink(item.code),
                          t('invites.copiedLink'),
                        )
                      }
                      aria-label={t('invites.action.copyLink')}
                      className="p-1.5 rounded-lg bg-[var(--p-c)]/12 text-[var(--p-c)] cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="text-[11px] text-[var(--mac-text-secondary)] flex flex-wrap gap-x-3 gap-y-1">
              <span>@{item.createdByUsername}</span>
              <span>
                {item.expiresAt ? formatDateTime(item.expiresAt) : t('invites.neverExpires')}
              </span>
              {item.usedByUsername && (
                <button
                  type="button"
                  onClick={() => onNavigate('users', { q: item.usedByUsername ?? '' })}
                  className="text-[var(--p-c)] font-semibold hover:underline cursor-pointer"
                >
                  @{item.usedByUsername}
                </button>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-[var(--mac-divider)]">
              {item.status === 'available' && (
                <button
                  type="button"
                  onClick={() => setPendingAction({ kind: 'revoke', item })}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 cursor-pointer"
                >
                  {t('invites.action.revoke')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPendingAction({ kind: 'delete', item })}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-500/12 text-rose-600 dark:text-rose-400 cursor-pointer"
              >
                {t('app.delete')}
              </button>
            </div>
          </div>
        )}
      />

      {/* Generate Invite Codes Modal (Form -> Result Panel) */}
      <ModalShell
        open={createOpen}
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        closeOnBackdrop={!creating}
        closeOnEscape={!creating}
        ariaLabel={
          createdItems
            ? t('invites.result.title', { count: createdItems.length })
            : t('invites.createModalTitle')
        }
        className="w-[520px] max-w-[94vw] mac-window-content"
      >
        <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[var(--p-c)]/12 text-[var(--p-c)] flex items-center justify-center shrink-0">
              {createdItems ? <CheckCircle2 className="w-4 h-4" /> : <Ticket className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[var(--mac-text-primary)] truncate">
                {createdItems
                  ? t('invites.result.title', { count: createdItems.length })
                  : t('invites.createModalTitle')}
              </h2>
              <p className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                {createdItems ? t('invites.result.desc') : t('invites.createModalDesc')}
              </p>
            </div>
          </div>
          <MacCloseButton
            onClick={() => {
              if (!creating) setCreateOpen(false);
            }}
          />
        </div>

        {createdItems ? (
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleCopy(
                    'batch-all-codes',
                    createdItems.map((i) => i.code).join('\n'),
                    t('invites.copiedAllCodes', { count: createdItems.length }),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-95 transition-all cursor-pointer"
              >
                {copiedKey === 'batch-all-codes' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{t('invites.result.copyAllCodes')}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleCopy(
                    'batch-all-links',
                    createdItems.map((i) => buildInviteLink(i.code)).join('\n'),
                    t('invites.copiedAllLinks', { count: createdItems.length }),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer"
              >
                {copiedKey === 'batch-all-links' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Link2 className="w-3.5 h-3.5 text-[var(--p-c)]" />
                )}
                <span>{t('invites.result.copyAllLinks')}</span>
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto mac-scrollbar divide-y divide-[var(--mac-divider)] rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)]">
              {createdItems.map((item) => {
                const inviteUrl = buildInviteLink(item.code);
                const itemCodeKey = `res-code:${item.id}`;
                const itemLinkKey = `res-link:${item.id}`;
                return (
                  <div
                    key={item.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-mono text-xs font-semibold tracking-wider text-[var(--mac-text-primary)] select-all">
                        {item.code}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--mac-text-secondary)] truncate select-all">
                        {inviteUrl}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(
                            itemCodeKey,
                            item.code,
                            t('invites.copiedCode', { code: item.code }),
                          )
                        }
                        title={t('invites.action.copyCode')}
                        aria-label={t('invites.action.copyCode')}
                        className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
                      >
                        {copiedKey === itemCodeKey ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(itemLinkKey, inviteUrl, t('invites.copiedLink'))
                        }
                        title={t('invites.action.copyLink')}
                        aria-label={t('invites.action.copyLink')}
                        className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
                      >
                        {copiedKey === itemLinkKey ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={resetCreateForm}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15 transition-colors cursor-pointer"
              >
                {t('invites.result.generateMore')}
              </button>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 transition-all cursor-pointer"
              >
                {t('invites.result.done')}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleCreateSubmit(e)} className="p-5 space-y-4">
            {/* Count Input & Quick Presets */}
            <div className="space-y-2">
              <label
                htmlFor={countInputId}
                className="block text-xs font-semibold text-[var(--mac-text-primary)]"
              >
                {t('invites.form.countLabel')}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id={countInputId}
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  value={countInput}
                  onChange={(e) => setCountInput(e.target.value)}
                  className="admin-input rounded-lg px-3 py-1.5 text-xs w-24 tabular-nums"
                />
                <div className="flex items-center gap-1.5 flex-wrap">
                  {COUNT_PRESETS.map((preset) => {
                    const active = Number(countInput) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setCountInput(String(preset))}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--p-c)] text-white shadow-sm'
                            : 'bg-black/6 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15'
                        }`}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Expiry Presets */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                {t('invites.form.expiryLabel')}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {expiryPresetOptions.map((opt) => {
                  const active = expiryPreset === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setExpiryPreset(opt.value)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--p-c)] text-white shadow-sm'
                          : 'bg-black/6 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {expiryPreset === 'custom' && (
                <input
                  id={customHoursInputId}
                  type="number"
                  min={1}
                  max={87600}
                  step={1}
                  aria-label={t('invites.form.expiryCustom')}
                  value={customHoursInput}
                  onChange={(e) => setCustomHoursInput(e.target.value)}
                  placeholder={t('invites.form.customHoursPlaceholder')}
                  className="admin-input w-full rounded-lg px-3 py-1.5 text-xs tabular-nums"
                />
              )}
            </div>

            {/* Optional Note */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={noteInputId}
                  className="text-xs font-semibold text-[var(--mac-text-primary)]"
                >
                  {t('invites.form.noteLabel')}
                </label>
                <span className="text-[10px] tabular-nums text-[var(--mac-text-secondary)]">
                  {noteInput.length} / 120
                </span>
              </div>
              <input
                id={noteInputId}
                type="text"
                maxLength={120}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={t('invites.form.notePlaceholder')}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>

            {createError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {createError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 text-[var(--mac-text-primary)] hover:bg-black/10 dark:hover:bg-white/15 transition-colors cursor-pointer disabled:opacity-50"
              >
                {t('app.cancel')}
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white shadow-sm hover:brightness-95 transition-all cursor-pointer disabled:opacity-55"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{creating ? t('invites.form.submitting') : t('invites.form.submit')}</span>
              </button>
            </div>
          </form>
        )}
      </ModalShell>

      {/* Revoke / Delete / Purge Confirm Modal */}
      {confirmModalMeta && (
        <DangerConfirmModal
          open={pendingAction !== null}
          onClose={() => setPendingAction(null)}
          title={confirmModalMeta.title}
          description={confirmModalMeta.description}
          confirmLabel={confirmModalMeta.confirmLabel}
          onConfirm={confirmModalMeta.onConfirm}
        />
      )}
    </div>
  );
};
