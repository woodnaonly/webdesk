import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Laptop, LogOut, ShieldCheck, Smartphone, UserX } from 'lucide-react';
import type { AdminSessionItem } from '@webdesk/shared';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import { formatDateTime } from '../utils/formatters.ts';

export interface SessionsPageProps {
  initialUserId?: string;
}

function isMobileUa(deviceLabel: string, ua: string): boolean {
  return /iphone|ipad|android|mobile|ios|phone/i.test(`${deviceLabel} ${ua}`);
}

type PendingSessionAction =
  | { kind: 'one'; session: AdminSessionItem }
  | { kind: 'allUser'; userId: string; username: string };

export const SessionsPage: React.FC<SessionsPageProps> = ({ initialUserId = '' }) => {
  const { t } = useAdminI18n();
  const [rows, setRows] = useState<AdminSessionItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [userIdInput, setUserIdInput] = useState(initialUserId);
  const [appliedUserId, setAppliedUserId] = useState(initialUserId);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<PendingSessionAction | null>(null);

  const includeRevokedId = useId();

  useEffect(() => {
    setUserIdInput(initialUserId);
    setAppliedUserId(initialUserId);
    setPage(1);
  }, [initialUserId]);

  const loadSessions = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await adminApi.listSessions(
          {
            page,
            pageSize,
            userId: appliedUserId || undefined,
            q: appliedSearch || undefined,
            includeRevoked,
          },
          signal,
        );
        setRows(res.items);
        setTotal(res.total);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [page, appliedUserId, appliedSearch, includeRevoked],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSessions(controller.signal);
    return () => controller.abort();
  }, [loadSessions]);

  const executeAction = async () => {
    if (!pendingAction) return;
    if (pendingAction.kind === 'one') {
      await adminApi.revokeSession(pendingAction.session.id);
      toast.success(t('sessions.revokeOneSuccess'));
    } else {
      const res = await adminApi.revokeAllUserSessions(pendingAction.userId);
      toast.success(
        t('sessions.revokeAllSuccess', {
          username: pendingAction.username,
          count: res.revokedCount,
        }),
      );
    }
    void loadSessions();
  };

  const columns: DataTableColumn<AdminSessionItem>[] = [
    {
      key: 'user',
      header: t('sessions.col.user'),
      render: (s) => (
        <div className="min-w-0">
          <div className="font-semibold text-[var(--mac-text-primary)]">@{s.username}</div>
          <div className="font-mono text-[10px] text-[var(--mac-text-secondary)] truncate max-w-[140px]">
            {s.userId}
          </div>
        </div>
      ),
    },
    {
      key: 'device',
      header: t('sessions.col.device'),
      render: (s) => {
        const Icon = isMobileUa(s.deviceLabel, s.userAgent) ? Smartphone : Laptop;
        return (
          <div className="flex items-start gap-2 min-w-0 max-w-[260px]">
            <Icon className="w-4 h-4 text-[var(--mac-text-secondary)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-medium text-[var(--mac-text-primary)] truncate">
                  {s.deviceLabel || 'WebDesk Client'}
                </span>
                {s.isCurrent && (
                  <StatusBadge tone="success">
                    <ShieldCheck className="w-3 h-3" />
                    {t('sessions.currentBadge')}
                  </StatusBadge>
                )}
              </div>
              <div
                className="text-[10px] text-[var(--mac-text-secondary)] truncate"
                title={s.userAgent}
              >
                {s.userAgent || '—'}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      key: 'ip',
      header: t('sessions.col.ip'),
      render: (s) => <span className="font-mono text-[11px]">{s.ipPrefix || '—'}</span>,
    },
    {
      key: 'status',
      header: t('sessions.col.status'),
      render: (s) => (
        <StatusBadge tone={s.revokedAt ? 'neutral' : 'success'}>
          {s.revokedAt ? t('sessions.status.revoked') : t('sessions.status.active')}
        </StatusBadge>
      ),
    },
    {
      key: 'lastSeen',
      header: t('sessions.col.lastSeen'),
      render: (s) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(s.lastSeenAt)}
        </span>
      ),
    },
    {
      key: 'expiresAt',
      header: t('sessions.col.expiresAt'),
      render: (s) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(s.expiresAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (s) => (
        <div className="inline-flex items-center gap-1.5">
          {!s.revokedAt && !s.isCurrent && (
            <button
              type="button"
              onClick={() => setPendingAction({ kind: 'one', session: s })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-500/18 transition-colors cursor-pointer"
            >
              <LogOut className="w-3 h-3" />
              <span>{t('sessions.revokeOne')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setPendingAction({ kind: 'allUser', userId: s.userId, username: s.username })
            }
            title={t('sessions.revokeAllUser')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/18 transition-colors cursor-pointer"
          >
            <UserX className="w-3 h-3" />
            <span className="hidden xl:inline">{t('sessions.revokeAllUser')}</span>
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <FilterBar
        searchValue={search}
        onSearchChange={(val) => {
          setSearch(val);
          if (!val) {
            setAppliedSearch('');
            setPage(1);
          }
        }}
        onSearchSubmit={() => {
          setAppliedSearch(search.trim());
          setAppliedUserId(userIdInput.trim());
          setPage(1);
        }}
        searchPlaceholder={t('sessions.searchPlaceholder')}
        onRefresh={() => void loadSessions()}
        refreshing={loading}
        filters={
          <>
            <input
              type="text"
              value={userIdInput}
              onChange={(e) => setUserIdInput(e.target.value)}
              placeholder={t('sessions.userIdFilter')}
              aria-label={t('sessions.userIdFilter')}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs font-mono w-36 sm:w-44"
            />
            <label
              htmlFor={includeRevokedId}
              className="inline-flex items-center gap-1.5 text-xs text-[var(--mac-text-secondary)] cursor-pointer select-none px-1"
            >
              <input
                id={includeRevokedId}
                type="checkbox"
                checked={includeRevoked}
                onChange={(e) => {
                  setIncludeRevoked(e.target.checked);
                  setPage(1);
                }}
                className="rounded accent-[var(--p-c)] cursor-pointer"
              />
              <span>{t('sessions.includeRevoked')}</span>
            </label>
            <button
              type="button"
              onClick={() => {
                setAppliedSearch(search.trim());
                setAppliedUserId(userIdInput.trim());
                setPage(1);
              }}
              className="rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-95 transition-all cursor-pointer"
            >
              {t('app.search')}
            </button>
          </>
        }
      />

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(s) => s.id}
        loading={loading}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        renderMobileCard={(s) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold">@{s.username}</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                  {s.deviceLabel || 'WebDesk Client'}
                </div>
              </div>
              <StatusBadge tone={s.revokedAt ? 'neutral' : 'success'}>
                {s.revokedAt ? t('sessions.status.revoked') : t('sessions.status.active')}
              </StatusBadge>
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] flex flex-wrap gap-x-3 gap-y-0.5">
              <span className="font-mono">{s.ipPrefix || '—'}</span>
              <span className="tabular-nums">{formatDateTime(s.lastSeenAt)}</span>
            </div>
            <div className="flex justify-end gap-1.5 pt-1 border-t border-[var(--mac-divider)]">
              {!s.revokedAt && !s.isCurrent && (
                <button
                  type="button"
                  onClick={() => setPendingAction({ kind: 'one', session: s })}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-500/10 text-rose-600 dark:text-rose-300 cursor-pointer"
                >
                  {t('sessions.revokeOne')}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setPendingAction({ kind: 'allUser', userId: s.userId, username: s.username })
                }
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-300 cursor-pointer"
              >
                {t('sessions.revokeAllUser')}
              </button>
            </div>
          </div>
        )}
      />

      {pendingAction && (
        <DangerConfirmModal
          open
          onClose={() => setPendingAction(null)}
          title={
            pendingAction.kind === 'one'
              ? t('sessions.revokeOneTitle')
              : t('sessions.revokeAllTitle', { username: pendingAction.username })
          }
          description={
            pendingAction.kind === 'one'
              ? t('sessions.revokeOneDesc', {
                  username: pendingAction.session.username,
                  device: pendingAction.session.deviceLabel || 'WebDesk Client',
                })
              : t('sessions.revokeAllDesc')
          }
          onConfirm={executeAction}
        />
      )}
    </div>
  );
};
