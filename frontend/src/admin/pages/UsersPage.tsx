import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Eye,
  KeyRound,
  Laptop,
  Loader2,
  Pencil,
  Shield,
  Trash2,
} from 'lucide-react';
import {
  type AdminUserDetailResponse,
  type AdminUserSummary,
  sanitizeHttpUrl,
} from '@webdesk/shared';
import { ModalShell } from '@/components/modals/ModalShell';
import { validateProfileInput } from '@/components/modals/auth/authValidation';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.tsx';
import { DetailDrawer } from '../components/ui/DetailDrawer.tsx';
import { FilterBar } from '../components/ui/FilterBar.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import { useAdminAuthStore } from '../store/useAdminAuthStore.ts';
import { formatBytes, formatDateTime } from '../utils/formatters.ts';

export interface UsersPageProps {
  initialQuery?: string;
  onInspectSessions: (userId: string) => void;
}

type PendingAction =
  | { kind: 'disable'; user: AdminUserSummary }
  | { kind: 'enable'; user: AdminUserSummary }
  | { kind: 'role'; user: AdminUserSummary }
  | { kind: 'resetPassword'; user: AdminUserSummary }
  | { kind: 'delete'; user: AdminUserSummary };

export const UsersPage: React.FC<UsersPageProps> = ({ initialQuery = '', onInspectSessions }) => {
  const { t } = useAdminI18n();
  const currentAdmin = useAdminAuthStore((s) => s.user);

  const [rows, setRows] = useState<AdminUserSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [search, setSearch] = useState(initialQuery);
  const [appliedSearch, setAppliedSearch] = useState(initialQuery.trim());
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [editingUser, setEditingUser] = useState<AdminUserSummary | null>(null);
  const [editNickname, setEditNickname] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [disableReason, setDisableReason] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const editNickId = useId();
  const editEmailId = useId();
  const disableReasonId = useId();
  const newPwdId = useId();

  const loadUsers = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await adminApi.listUsers(
          {
            page,
            pageSize,
            q: appliedSearch || undefined,
            role: roleFilter || undefined,
            status: statusFilter || undefined,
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
    [page, appliedSearch, roleFilter, statusFilter],
  );

  useEffect(() => {
    const normalized = initialQuery.trim();
    setSearch(initialQuery);
    setAppliedSearch(normalized);
    setPage(1);
  }, [initialQuery]);

  useEffect(() => {
    const controller = new AbortController();
    void loadUsers(controller.signal);
    return () => controller.abort();
  }, [loadUsers]);

  useEffect(() => {
    if (!detailUserId) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    void adminApi
      .getUserDetail(detailUserId, controller.signal)
      .then((res) => setDetail(res))
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        toast.error(err instanceof Error ? err.message : String(err));
        setDetailUserId(null);
      })
      .finally(() => setDetailLoading(false));
    return () => controller.abort();
  }, [detailUserId]);

  const openEditModal = (user: AdminUserSummary) => {
    setEditingUser(user);
    setEditNickname(user.nickname || '');
    setEditEmail(user.email || '');
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser || editSaving) return;
    setEditError(null);
    const emailErr = validateProfileInput(editEmail);
    if (emailErr) {
      setEditError(emailErr);
      return;
    }
    setEditSaving(true);
    try {
      await adminApi.updateUser(editingUser.id, {
        nickname: editNickname.trim() || editingUser.username,
        email: editEmail.trim() || null,
      });
      toast.success(t('users.editSuccess'));
      setEditingUser(null);
      void loadUsers();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditSaving(false);
    }
  };

  const openAction = (action: PendingAction) => {
    setDisableReason('');
    setNewPassword('');
    setPendingAction(action);
  };

  const executePendingAction = async (adminPassword: string) => {
    if (!pendingAction) return;
    const target = pendingAction.user;
    switch (pendingAction.kind) {
      case 'disable':
        await adminApi.updateUser(target.id, {
          disabled: true,
          disabledReason: disableReason.trim() || null,
        });
        toast.success(t('users.disableSuccess', { username: target.username }));
        break;
      case 'enable':
        await adminApi.updateUser(target.id, {
          disabled: false,
          disabledReason: null,
        });
        toast.success(t('users.enableSuccess', { username: target.username }));
        break;
      case 'role':
        await adminApi.updateUser(target.id, {
          role: target.role === 'admin' ? 'user' : 'admin',
          adminPassword,
        });
        toast.success(t('users.roleSuccess', { username: target.username }));
        break;
      case 'resetPassword':
        if (newPassword.length < 6) {
          throw new Error(t('users.newPasswordTooShort'));
        }
        await adminApi.resetUserPassword(target.id, {
          newPassword,
          adminPassword,
        });
        toast.success(t('users.resetPwdSuccess', { username: target.username }));
        break;
      case 'delete':
        await adminApi.deleteUser(target.id, { adminPassword });
        toast.success(t('users.deleteSuccess', { username: target.username }));
        if (detailUserId === target.id) setDetailUserId(null);
        break;
    }
    void loadUsers();
  };

  const renderUserIdentity = (u: AdminUserSummary) => {
    const safeAvatar = u.avatar ? sanitizeHttpUrl(u.avatar, true) : '';
    const isSelf = currentAdmin?.id === u.id;
    return (
      <div className="flex items-center gap-2.5 min-w-0">
        {safeAvatar ? (
          <img
            src={safeAvatar}
            alt={u.nickname || u.username}
            className="w-8 h-8 rounded-full object-cover border border-black/10 dark:border-white/15 shrink-0"
          />
        ) : (
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[var(--p-c)] to-indigo-500 text-white flex items-center justify-center text-xs font-semibold shrink-0">
            {(u.nickname || u.username).slice(0, 1).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-[var(--mac-text-primary)] truncate max-w-[140px]">
              {u.nickname || u.username}
            </span>
            {isSelf && <StatusBadge tone="info">{t('users.selfBadge')}</StatusBadge>}
          </div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] truncate max-w-[180px]">
            @{u.username}
            {u.email ? ` · ${u.email}` : ''}
          </div>
        </div>
      </div>
    );
  };

  const renderRowActions = (u: AdminUserSummary) => {
    const isSelf = currentAdmin?.id === u.id;
    const isDisabled = Boolean(u.disabledAt);
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        <button
          type="button"
          onClick={() => setDetailUserId(u.id)}
          title={t('users.action.detail')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => openEditModal(u)}
          title={t('users.action.edit')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] hover:bg-black/6 dark:hover:bg-white/10 transition-colors cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onInspectSessions(u.id)}
          title={t('users.action.sessions')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-[var(--p-c)]/10 transition-colors cursor-pointer"
        >
          <Laptop className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={isSelf}
          onClick={() => openAction({ kind: 'role', user: u })}
          title={t('users.action.toggleRole')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-indigo-500 hover:bg-indigo-500/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
        >
          <Shield className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={isSelf}
          onClick={() => openAction({ kind: isDisabled ? 'enable' : 'disable', user: u })}
          title={isDisabled ? t('users.action.enable') : t('users.action.disable')}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
            isDisabled
              ? 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10'
              : 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
          }`}
        >
          {isDisabled ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => openAction({ kind: 'resetPassword', user: u })}
          title={t('users.action.resetPassword')}
          className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-amber-600 hover:bg-amber-500/10 transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={isSelf}
          onClick={() => openAction({ kind: 'delete', user: u })}
          title={t('users.action.delete')}
          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/12 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  const columns: DataTableColumn<AdminUserSummary>[] = [
    {
      key: 'user',
      header: t('users.col.user'),
      render: (u) => renderUserIdentity(u),
    },
    {
      key: 'role',
      header: t('users.col.role'),
      render: (u) => (
        <StatusBadge tone={u.role === 'admin' ? 'info' : 'neutral'}>
          {u.role === 'admin' ? t('users.role.admin') : t('users.role.user')}
        </StatusBadge>
      ),
    },
    {
      key: 'status',
      header: t('users.col.status'),
      render: (u) => (
        <StatusBadge tone={u.disabledAt ? 'danger' : 'success'}>
          {u.disabledAt ? t('users.status.disabled') : t('users.status.active')}
        </StatusBadge>
      ),
    },
    {
      key: 'usage',
      header: t('users.col.usage'),
      render: (u) => (
        <div className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          <span className="font-medium text-[var(--mac-text-primary)]">{u.activeSessionCount}</span>
          {' / '}
          <span>{u.backupCount}</span>
          {' / '}
          <span>
            {u.uploadCount} ({formatBytes(u.uploadBytes)})
          </span>
        </div>
      ),
    },
    {
      key: 'lastSeen',
      header: t('users.col.lastSeen'),
      render: (u) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(u.lastSeenAt)}
        </span>
      ),
    },
    {
      key: 'createdAt',
      header: t('users.col.createdAt'),
      render: (u) => (
        <span className="tabular-nums text-[11px] text-[var(--mac-text-secondary)] whitespace-nowrap">
          {formatDateTime(u.createdAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('app.actions'),
      align: 'right',
      render: (u) => renderRowActions(u),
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
          setPage(1);
        }}
        searchPlaceholder={t('users.searchPlaceholder')}
        onRefresh={() => void loadUsers()}
        refreshing={loading}
        filters={
          <>
            <select
              aria-label={t('users.filterRole')}
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="">{`${t('users.filterRole')}: ${t('app.all')}`}</option>
              <option value="admin">{t('users.role.admin')}</option>
              <option value="user">{t('users.role.user')}</option>
            </select>
            <select
              aria-label={t('users.filterStatus')}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="admin-input rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="">{`${t('users.filterStatus')}: ${t('app.all')}`}</option>
              <option value="active">{t('users.status.active')}</option>
              <option value="disabled">{t('users.status.disabled')}</option>
            </select>
            <button
              type="button"
              onClick={() => {
                setAppliedSearch(search.trim());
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
        rowKey={(u) => u.id}
        loading={loading}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        renderMobileCard={(u) => (
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              {renderUserIdentity(u)}
              <div className="flex items-center gap-1 shrink-0">
                <StatusBadge tone={u.role === 'admin' ? 'info' : 'neutral'}>
                  {u.role === 'admin' ? t('users.role.admin') : t('users.role.user')}
                </StatusBadge>
                <StatusBadge tone={u.disabledAt ? 'danger' : 'success'}>
                  {u.disabledAt ? t('users.status.disabled') : t('users.status.active')}
                </StatusBadge>
              </div>
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] flex flex-wrap items-center justify-between gap-2">
              <span className="tabular-nums">
                {t('users.col.usage')}: {u.activeSessionCount} / {u.backupCount} /{' '}
                {formatBytes(u.uploadBytes)}
              </span>
              <span className="tabular-nums">{formatDateTime(u.lastSeenAt)}</span>
            </div>
            <div className="pt-1 border-t border-[var(--mac-divider)] flex justify-end">
              {renderRowActions(u)}
            </div>
          </div>
        )}
      />

      {/* User Detail Drawer */}
      <DetailDrawer
        open={detailUserId !== null}
        onClose={() => setDetailUserId(null)}
        title={t('users.detailTitle')}
        subtitle={detail ? `@${detail.user.username} (${detail.user.id})` : undefined}
      >
        {detailLoading || !detail ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
            <span>{t('app.loading')}</span>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="admin-card p-4 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
                {t('users.detailBasic')}
              </div>
              <dl className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">ID</dt>
                  <dd className="font-mono text-[11px] break-all mt-0.5">{detail.user.id}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.col.role')}
                  </dt>
                  <dd className="mt-0.5">
                    <StatusBadge tone={detail.user.role === 'admin' ? 'info' : 'neutral'}>
                      {detail.user.role === 'admin' ? t('users.role.admin') : t('users.role.user')}
                    </StatusBadge>
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.editNickname')}
                  </dt>
                  <dd className="mt-0.5 font-medium">{detail.user.nickname}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">Email</dt>
                  <dd className="mt-0.5 break-all">{detail.user.email || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.col.createdAt')}
                  </dt>
                  <dd className="mt-0.5 tabular-nums">{formatDateTime(detail.user.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.col.lastSeen')}
                  </dt>
                  <dd className="mt-0.5 tabular-nums">{formatDateTime(detail.user.lastSeenAt)}</dd>
                </div>
              </dl>
              {detail.user.disabledAt && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300 space-y-0.5">
                  <div className="font-semibold">
                    {t('users.status.disabled')} · {formatDateTime(detail.user.disabledAt)}
                  </div>
                  {detail.user.disabledReason && (
                    <div>
                      {t('users.detailDisabledReason')}: {detail.user.disabledReason}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="admin-card p-4 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
                {t('users.detailConfig')}
              </div>
              <dl className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.detailConfigExists')}
                  </dt>
                  <dd className="mt-0.5 font-medium">
                    {detail.configMeta.exists ? t('app.yes') : t('app.no')}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.detailConfigVersion')}
                  </dt>
                  <dd className="mt-0.5 font-mono">v{detail.configMeta.version}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.detailConfigSize')}
                  </dt>
                  <dd className="mt-0.5 tabular-nums">
                    {formatBytes(detail.configMeta.sizeBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--mac-text-secondary)]">
                    {t('users.detailConfigUpdated')}
                  </dt>
                  <dd className="mt-0.5 tabular-nums">
                    {formatDateTime(detail.configMeta.updatedAt)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </DetailDrawer>

      {/* Edit Profile Modal */}
      <ModalShell
        open={editingUser !== null}
        onClose={() => {
          if (!editSaving) setEditingUser(null);
        }}
        ariaLabel={t('users.editTitle')}
        className="w-[420px] max-w-[94vw] mac-window-content"
      >
        <form onSubmit={(e) => void handleSaveEdit(e)} className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[var(--mac-text-primary)]">
            {t('users.editTitle')} · @{editingUser?.username}
          </h2>
          {editError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {editError}
            </div>
          )}
          <div className="space-y-1.5">
            <label htmlFor={editNickId} className="block text-xs font-medium">
              {t('users.editNickname')}
            </label>
            <input
              id={editNickId}
              type="text"
              value={editNickname}
              onChange={(e) => setEditNickname(e.target.value)}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={editEmailId} className="block text-xs font-medium">
              {t('users.editEmail')}
            </label>
            <input
              id={editEmailId}
              type="email"
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              className="admin-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={editSaving}
              onClick={() => setEditingUser(null)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-black/5 dark:bg-white/10 cursor-pointer"
            >
              {t('app.cancel')}
            </button>
            <button
              type="submit"
              disabled={editSaving}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] text-white hover:brightness-95 cursor-pointer disabled:opacity-55"
            >
              {editSaving ? t('app.saving') : t('app.save')}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* High-Risk Confirmation Modal */}
      {pendingAction && (
        <DangerConfirmModal
          open
          onClose={() => setPendingAction(null)}
          title={
            pendingAction.kind === 'disable'
              ? t('users.disableTitle', { username: pendingAction.user.username })
              : pendingAction.kind === 'enable'
                ? t('users.enableTitle', { username: pendingAction.user.username })
                : pendingAction.kind === 'role'
                  ? t('users.roleTitle', { username: pendingAction.user.username })
                  : pendingAction.kind === 'resetPassword'
                    ? t('users.resetPwdTitle', { username: pendingAction.user.username })
                    : t('users.deleteTitle', { username: pendingAction.user.username })
          }
          description={
            pendingAction.kind === 'disable'
              ? t('users.disableDesc')
              : pendingAction.kind === 'enable'
                ? t('users.enableDesc')
                : pendingAction.kind === 'role'
                  ? pendingAction.user.role === 'admin'
                    ? t('users.roleDescDemote', { username: pendingAction.user.username })
                    : t('users.roleDescPromote', { username: pendingAction.user.username })
                  : pendingAction.kind === 'resetPassword'
                    ? t('users.resetPwdDesc')
                    : t('users.deleteDesc')
          }
          danger={pendingAction.kind !== 'enable'}
          requireAdminPassword={
            pendingAction.kind === 'role' ||
            pendingAction.kind === 'resetPassword' ||
            pendingAction.kind === 'delete'
          }
          requireConfirmText={
            pendingAction.kind === 'delete' ? pendingAction.user.username : undefined
          }
          onConfirm={({ adminPassword }) => executePendingAction(adminPassword)}
        >
          {pendingAction.kind === 'disable' && (
            <div className="space-y-1.5">
              <label htmlFor={disableReasonId} className="block text-xs font-medium">
                {t('users.disableReasonLabel')}
              </label>
              <input
                id={disableReasonId}
                type="text"
                value={disableReason}
                onChange={(e) => setDisableReason(e.target.value)}
                placeholder={t('users.disableReasonPlaceholder')}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          )}

          {pendingAction.kind === 'resetPassword' && (
            <div className="space-y-1.5">
              <label htmlFor={newPwdId} className="block text-xs font-medium">
                {t('users.newPasswordLabel')}
              </label>
              <input
                id={newPwdId}
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t('users.newPasswordPlaceholder')}
                className="admin-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          )}
        </DangerConfirmModal>
      )}
    </div>
  );
};
