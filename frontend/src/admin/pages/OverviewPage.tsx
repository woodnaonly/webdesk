import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  FolderKanban,
  HardDrive,
  Laptop,
  Loader2,
  RefreshCw,
  ScrollText,
  Server,
  Share2,
  Users,
} from 'lucide-react';
import type { AdminOverviewResponse } from '@webdesk/shared';
import { adminApi } from '../api/adminApi.ts';
import { StatCard } from '../components/ui/StatCard.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import type { AdminRouteId } from '../router.ts';
import { formatBytes, formatDateTime, formatNumber, formatUptime } from '../utils/formatters.ts';

export interface OverviewPageProps {
  onNavigate: (route: AdminRouteId) => void;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({ onNavigate }) => {
  const { t, locale } = useAdminI18n();
  const isEn = locale === 'en-US';
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchOverview = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getOverview(signal);
      setData(res);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchOverview(controller.signal);
    return () => controller.abort();
  }, [fetchOverview]);

  if (loading && !data) {
    return (
      <div className="admin-card p-12 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
        <span>{t('app.loading')}</span>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="admin-card p-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs text-rose-600 dark:text-rose-400">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
        <button
          type="button"
          onClick={() => void fetchOverview()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{t('app.retrying')}</span>
        </button>
      </div>
    );
  }

  if (!data) return null;

  const isHealthy =
    data.health.overall === 'ok' && data.health.dbOk && data.health.uploadDirWritable;
  const maxTableRows = Math.max(1, ...data.database.tables.map((tb) => tb.rows));
  const l1MemRatio =
    data.runtime.l1Cache.maxBytes > 0
      ? (data.runtime.l1Cache.bytes / data.runtime.l1Cache.maxBytes) * 100
      : 0;
  const cmsTotal =
    data.counts.directoryCategories + data.counts.directoryLinks + data.counts.wallpapers;

  return (
    <div className="space-y-5">
      {/* Service Health Banner */}
      <section className="admin-card p-4 sm:p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isHealthy
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
              }`}
            >
              {isHealthy ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold text-[var(--mac-text-primary)]">
                  {isHealthy ? t('overview.health.ok') : t('overview.health.degraded')}
                </h2>
                <StatusBadge tone={isHealthy ? 'success' : 'warning'}>
                  {data.service.environment}
                </StatusBadge>
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span>
                  {t('overview.version')}:{' '}
                  <strong className="font-mono">v{data.service.version}</strong>
                </span>
                <span>
                  {t('overview.uptime')}:{' '}
                  <strong className="tabular-nums">
                    {formatUptime(data.service.uptimeSeconds, isEn)}
                  </strong>
                </span>
                <span>
                  {t('overview.startedAt')}: {formatDateTime(data.service.startedAt)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <StatusBadge tone={data.health.dbOk ? 'success' : 'danger'}>
              {t('overview.dbHealth')}: {data.health.dbOk ? 'OK' : 'ERR'}
            </StatusBadge>
            <StatusBadge tone={data.health.uploadDirWritable ? 'success' : 'danger'}>
              {t('overview.uploadDir')}: {data.health.uploadDirWritable ? 'OK' : 'ERR'}
            </StatusBadge>
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchOverview()}
              aria-label={t('app.refresh')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--mac-text-primary)] hover:border-[var(--p-c)]/50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[var(--p-c)]' : ''}`}
              />
              <span className="hidden sm:inline">{t('app.refresh')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Primary KPI Grid */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('users')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.users')}
            value={formatNumber(data.counts.users)}
            subtitle={t('overview.stat.usersSub', {
              admins: data.counts.admins,
              disabled: data.counts.disabledUsers,
            })}
            badge={
              <StatusBadge tone="info">
                {t('overview.stat.invitesBadge', {
                  available: data.counts.invitesAvailable ?? 0,
                  total: data.counts.invitesTotal ?? 0,
                })}
              </StatusBadge>
            }
            icon={Users}
            accentClass="bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('sessions')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.sessions')}
            value={formatNumber(data.counts.activeSessions)}
            subtitle={t('overview.stat.sessionsSub', { backups: data.counts.backups })}
            icon={Laptop}
            accentClass="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('storage')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.uploads')}
            value={formatNumber(data.counts.uploads)}
            subtitle={t('overview.stat.uploadsSub', {
              bytes: formatBytes(data.counts.uploadsTotalBytes),
            })}
            icon={HardDrive}
            accentClass="bg-amber-500/15 text-amber-600 dark:text-amber-400"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('storage')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.shares')}
            value={formatNumber(data.counts.activeShares)}
            subtitle={t('overview.stat.sharesSub', {
              active: data.counts.activeShares,
              total: data.counts.shares,
            })}
            icon={Share2}
            accentClass="bg-sky-500/15 text-sky-600 dark:text-sky-400"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('content')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.cms')}
            value={formatNumber(cmsTotal)}
            subtitle={t('overview.stat.cmsSub', {
              categories: data.counts.directoryCategories,
              links: data.counts.directoryLinks,
              wallpapers: data.counts.wallpapers,
            })}
            icon={FolderKanban}
            accentClass="bg-violet-500/15 text-violet-600 dark:text-violet-400"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('audit')}
          className="text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
        >
          <StatCard
            label={t('overview.stat.audit')}
            value={formatNumber(data.counts.auditLogs)}
            subtitle={t('overview.stat.auditSub', {
              auditLogs: data.counts.auditLogs,
              cacheEntries: data.counts.cacheEntries,
            })}
            icon={ScrollText}
            accentClass="bg-slate-500/15 text-slate-600 dark:text-slate-300"
          />
        </button>
      </section>

      {/* Database & Runtime Details */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* SQLite Overview */}
        <div className="admin-card p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[var(--p-c)]" />
            <h3 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              {t('overview.dbCardTitle')}
            </h3>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.dbMainSize')}
              </div>
              <div className="text-sm font-bold tabular-nums mt-0.5 text-[var(--mac-text-primary)]">
                {formatBytes(data.database.dbSizeBytes)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.dbWalSize')}
              </div>
              <div className="text-sm font-bold tabular-nums mt-0.5 text-[var(--mac-text-primary)]">
                {formatBytes(data.database.walSizeBytes)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.dbJournalMode')}
              </div>
              <div className="text-sm font-bold uppercase font-mono mt-0.5 text-[var(--mac-text-primary)]">
                {data.database.journalMode}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
              {t('overview.tableDistribution')}
            </div>
            <div className="space-y-2 max-h-72 overflow-y-auto mac-scrollbar pr-1">
              {data.database.tables.map((tb) => {
                const pct = Math.min(100, (tb.rows / maxTableRows) * 100);
                return (
                  <div key={tb.name} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-[11px] text-[var(--mac-text-primary)]">
                        {tb.name}
                      </span>
                      <span className="tabular-nums font-medium text-[var(--mac-text-secondary)]">
                        {formatNumber(tb.rows)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-black/8 dark:bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--p-c)]/80 transition-all duration-300"
                        style={{ width: `${tb.rows > 0 ? Math.max(2, pct) : 0}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Runtime & Metrics */}
        <div className="admin-card p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-[var(--p-c)]" />
            <h3 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              {t('overview.runtimeCardTitle')}
            </h3>
          </div>

          {/* L1 Cache Footprint */}
          <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[var(--mac-text-primary)]">
                {t('overview.l1Cache')}
              </span>
              <span className="tabular-nums text-[var(--mac-text-secondary)]">
                {formatBytes(data.runtime.l1Cache.bytes)} /{' '}
                {formatBytes(data.runtime.l1Cache.maxBytes)}
              </span>
            </div>
            <div className="h-2 rounded-full bg-black/8 dark:bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  l1MemRatio >= 85 ? 'bg-amber-500' : 'bg-[var(--p-c)]'
                }`}
                style={{ width: `${l1MemRatio > 0 ? Math.max(2, Math.min(100, l1MemRatio)) : 0}%` }}
              />
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] tabular-nums">
              {t('overview.l1Entries', {
                entries: data.runtime.l1Cache.entries,
                maxEntries: data.runtime.l1Cache.maxEntries,
              })}
            </div>
          </div>

          {/* AppMetrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.metrics.httpTotal')}
              </div>
              <div className="text-base font-bold tabular-nums mt-0.5 text-[var(--mac-text-primary)]">
                {formatNumber(data.runtime.metrics.httpRequestsTotal)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.metrics.http5xx')}
              </div>
              <div
                className={`text-base font-bold tabular-nums mt-0.5 ${
                  data.runtime.metrics.httpErrors5xx > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-[var(--mac-text-primary)]'
                }`}
              >
                {formatNumber(data.runtime.metrics.httpErrors5xx)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.metrics.rateLimitHits')}
              </div>
              <div className="text-base font-bold tabular-nums mt-0.5 text-[var(--mac-text-primary)]">
                {formatNumber(data.runtime.metrics.rateLimitHits)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.metrics.loginSuccess')}
              </div>
              <div className="text-base font-bold tabular-nums mt-0.5 text-emerald-600 dark:text-emerald-400">
                {formatNumber(data.runtime.metrics.authLoginSuccess)}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.metrics.loginFailure')}
              </div>
              <div className="text-base font-bold tabular-nums mt-0.5 text-amber-600 dark:text-amber-400">
                {formatNumber(data.runtime.metrics.authLoginFailure)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('invites')}
              className="text-left rounded-xl bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] p-3 hover:border-[var(--p-c)]/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)]"
            >
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {t('overview.stat.invites')}
              </div>
              <div className="text-base font-bold tabular-nums mt-0.5 text-[var(--p-c)]">
                {formatNumber(data.counts.invitesAvailable ?? 0)}
                <span className="text-xs font-medium text-[var(--mac-text-secondary)]">
                  {' '}
                  / {formatNumber(data.counts.invitesTotal ?? 0)}
                </span>
              </div>
            </button>
          </div>

          {/* Upstream Circuit Breakers */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--mac-text-secondary)]">
              <Activity className="w-3.5 h-3.5" />
              <span>{t('overview.circuitBreakers')}</span>
            </div>
            {data.runtime.circuitBreakers.length === 0 ? (
              <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-3 text-xs text-[var(--mac-text-secondary)]">
                {t('overview.noCircuitBreakers')}
              </div>
            ) : (
              <div className="divide-y divide-[var(--mac-divider)] rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] overflow-hidden">
                {data.runtime.circuitBreakers.map((cb) => {
                  const tone =
                    cb.state.toLowerCase() === 'closed'
                      ? 'success'
                      : cb.state.toLowerCase() === 'half_open'
                        ? 'warning'
                        : 'danger';
                  return (
                    <div
                      key={cb.name}
                      className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-mono font-medium text-[var(--mac-text-primary)]">
                        {cb.name}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[var(--mac-text-secondary)]">
                          {t('overview.breakerFailures', { count: cb.failures })}
                        </span>
                        <StatusBadge tone={tone}>{cb.state}</StatusBadge>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
