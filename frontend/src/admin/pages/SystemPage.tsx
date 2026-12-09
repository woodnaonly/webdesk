import type React from 'react';
import { useCallback, useEffect, useId, useState } from 'react';
import {
  ArrowRight,
  Database,
  Download,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Wrench,
} from 'lucide-react';
import type { AdminConfigResponse, AdminDynamicSettings, RegistrationMode } from '@webdesk/shared';
import { MacSwitch } from '@/components/modals/ModalShell';
import { toast } from '@/utils/toastBus';
import { adminApi } from '../api/adminApi.ts';
import { DangerConfirmModal } from '../components/ui/DangerConfirmModal.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { useAdminI18n } from '../i18n/index.ts';
import type { AdminRouteId } from '../router.ts';

function normalizeSettings(raw: AdminDynamicSettings): AdminDynamicSettings {
  const registrationMode: RegistrationMode =
    raw.registrationMode === 'open' ||
    raw.registrationMode === 'invite_only' ||
    raw.registrationMode === 'closed'
      ? raw.registrationMode
      : raw.allowRegistration
        ? 'open'
        : 'closed';
  return {
    ...raw,
    registrationMode,
    allowRegistration: registrationMode !== 'closed',
  };
}

export interface SystemPageProps {
  onNavigate?: (route: AdminRouteId) => void;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const SystemPage: React.FC<SystemPageProps> = ({ onNavigate }) => {
  const { t } = useAdminI18n();
  const [config, setConfig] = useState<AdminConfigResponse | null>(null);
  const [draft, setDraft] = useState<AdminDynamicSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);

  const maxUsersId = useId();
  const quotaMbId = useId();
  const regModeLabelId = useId();

  const loadConfig = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const res = await adminApi.getConfig(signal);
      const normalized = normalizeSettings(res.settings);
      setConfig({ ...res, settings: normalized });
      setDraft({ ...normalized });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadConfig(controller.signal);
    return () => controller.abort();
  }, [loadConfig]);

  const isDirty = Boolean(
    config &&
      draft &&
      (config.settings.registrationMode !== draft.registrationMode ||
        config.settings.allowRegistration !== draft.allowRegistration ||
        config.settings.maxUsers !== draft.maxUsers ||
        config.settings.shareRequireAuth !== draft.shareRequireAuth ||
        config.settings.directoryProxyRequireAuth !== draft.directoryProxyRequireAuth ||
        config.settings.maxUploadQuotaMb !== draft.maxUploadQuotaMb),
  );

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    try {
      const res = await adminApi.updateSettings({
        registrationMode: draft.registrationMode,
        allowRegistration: draft.registrationMode !== 'closed',
        maxUsers: Math.max(0, Math.floor(draft.maxUsers)),
        shareRequireAuth: draft.shareRequireAuth,
        directoryProxyRequireAuth: draft.directoryProxyRequireAuth,
        maxUploadQuotaMb: Math.max(1, Math.floor(draft.maxUploadQuotaMb)),
      });
      const normalized = normalizeSettings(res.settings);
      setConfig({ ...res, settings: normalized });
      setDraft({ ...normalized });
      toast.success(t('system.settingsSaved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDbOptimize = async () => {
    if (optimizing) return;
    setOptimizing(true);
    try {
      const res = await adminApi.runDbOptimize();
      toast.success(
        t('system.dbOptimizeSuccess', {
          cache: res.expiredCachePurged,
          shares: res.expiredSharesPurged,
          sessions: res.expiredSessionsPurged,
        }),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setOptimizing(false);
    }
  };

  if (loading && !config) {
    return (
      <div className="admin-card p-12 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--p-c)]" />
        <span>{t('app.loading')}</span>
      </div>
    );
  }

  if (!config || !draft) return null;

  const renderSourceBadge = (
    key: keyof AdminDynamicSettings,
    fallbackKey?: keyof AdminDynamicSettings,
  ) => {
    const src =
      config.settingSources[key] ??
      (fallbackKey ? config.settingSources[fallbackKey] : undefined) ??
      'env';
    return (
      <StatusBadge tone={src === 'db' ? 'info' : 'neutral'}>
        {src === 'db' ? t('system.source.db') : t('system.source.env')}
      </StatusBadge>
    );
  };

  const registrationOptions: ReadonlyArray<{
    value: RegistrationMode;
    label: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      value: 'open',
      label: t('system.registrationMode.open'),
      desc: t('system.registrationMode.openDesc'),
      icon: Globe,
    },
    {
      value: 'invite_only',
      label: t('system.registrationMode.inviteOnly'),
      desc: t('system.registrationMode.inviteOnlyDesc'),
      icon: Ticket,
    },
    {
      value: 'closed',
      label: t('system.registrationMode.closed'),
      desc: t('system.registrationMode.closedDesc'),
      icon: Lock,
    },
  ];
  const selectedRegOption =
    registrationOptions.find((opt) => opt.value === draft.registrationMode) ??
    registrationOptions[0];

  return (
    <div className="space-y-5">
      {/* Section 1: Dynamic Business Settings */}
      <form onSubmit={(e) => void handleSaveSettings(e)} className="admin-card overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-[var(--p-c)] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                {t('system.dynamicTitle')}
              </h2>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.dynamicDesc')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadConfig()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--p-c)]/50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('app.refresh')}</span>
            </button>
            <button
              type="submit"
              disabled={!isDirty || saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3.5 py-1.5 text-xs font-semibold text-white hover:brightness-95 transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{saving ? t('app.saving') : t('system.saveSettings')}</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--mac-divider)]">
          <div className="px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span id={regModeLabelId} className="text-xs font-semibold">
                    {t('system.registrationMode')}
                  </span>
                  {renderSourceBadge('registrationMode', 'allowRegistration')}
                </div>
                <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                  {selectedRegOption.desc}
                </p>
              </div>

              <div
                role="radiogroup"
                aria-labelledby={regModeLabelId}
                className="inline-grid grid-cols-3 p-1 rounded-xl bg-black/6 dark:bg-white/10 gap-1 shrink-0"
              >
                {registrationOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = draft.registrationMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() =>
                        setDraft((s) =>
                          s
                            ? {
                                ...s,
                                registrationMode: opt.value,
                                allowRegistration: opt.value !== 'closed',
                              }
                            : s,
                        )
                      }
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-[var(--p-c)] text-white shadow-sm'
                          : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {(draft.registrationMode === 'invite_only' ||
              config.settings.registrationMode === 'invite_only') &&
              onNavigate && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--p-c)]/25 bg-[var(--p-c)]/8 px-3.5 py-2.5">
                  <div className="flex items-center gap-2 text-xs text-[var(--mac-text-primary)]">
                    <Ticket className="w-4 h-4 text-[var(--p-c)] shrink-0" />
                    <span>{t('system.registrationMode.inviteOnlyDesc')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('invites')}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--p-c)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-95 transition-all cursor-pointer shrink-0"
                  >
                    <span>{t('system.manageInvitesBtn')}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
          </div>

          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <label htmlFor={maxUsersId} className="text-xs font-semibold">
                  {t('system.maxUsers')}
                </label>
                {renderSourceBadge('maxUsers')}
              </div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.maxUsersDesc')}
              </p>
            </div>
            <input
              id={maxUsersId}
              type="number"
              min={0}
              max={1000000}
              value={draft.maxUsers}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setDraft((s) => (s ? { ...s, maxUsers: n } : s));
              }}
              className="admin-input rounded-lg px-3 py-1.5 text-xs w-28 tabular-nums"
            />
          </div>

          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold">{t('system.shareRequireAuth')}</span>
                {renderSourceBadge('shareRequireAuth')}
              </div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.shareRequireAuthDesc')}
              </p>
            </div>
            <MacSwitch
              checked={draft.shareRequireAuth}
              onChange={(checked) => setDraft((s) => (s ? { ...s, shareRequireAuth: checked } : s))}
              ariaLabel={t('system.shareRequireAuth')}
            />
          </div>

          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold">
                  {t('system.directoryProxyRequireAuth')}
                </span>
                {renderSourceBadge('directoryProxyRequireAuth')}
              </div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.directoryProxyRequireAuthDesc')}
              </p>
            </div>
            <MacSwitch
              checked={draft.directoryProxyRequireAuth}
              onChange={(checked) =>
                setDraft((s) => (s ? { ...s, directoryProxyRequireAuth: checked } : s))
              }
              ariaLabel={t('system.directoryProxyRequireAuth')}
            />
          </div>

          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <label htmlFor={quotaMbId} className="text-xs font-semibold">
                  {t('system.maxUploadQuotaMb')}
                </label>
                {renderSourceBadge('maxUploadQuotaMb')}
              </div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.maxUploadQuotaMbDesc')}
              </p>
            </div>
            <input
              id={quotaMbId}
              type="number"
              min={1}
              max={102400}
              value={draft.maxUploadQuotaMb}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setDraft((s) => (s ? { ...s, maxUploadQuotaMb: n } : s));
              }}
              className="admin-input rounded-lg px-3 py-1.5 text-xs w-28 tabular-nums"
            />
          </div>
        </div>
      </form>

      {/* Section 2: Database Maintenance & Backup */}
      <section className="admin-card overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-start gap-2.5">
          <Wrench className="w-4 h-4 text-[var(--p-c)] mt-0.5 shrink-0" />
          <div>
            <h2 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              {t('system.opsTitle')}
            </h2>
            <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              {t('system.opsDesc')}
            </p>
          </div>
        </div>

        <div className="divide-y divide-[var(--mac-divider)]">
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold">{t('system.dbOptimizeBtn')}</div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.dbOptimizeDesc')}
              </p>
            </div>
            <button
              type="button"
              disabled={optimizing}
              onClick={() => void handleDbOptimize()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] px-3.5 py-2 text-xs font-medium hover:border-[var(--p-c)]/50 transition-colors cursor-pointer disabled:opacity-50"
            >
              {optimizing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--p-c)]" />
              ) : (
                <Database className="w-3.5 h-3.5 text-[var(--p-c)]" />
              )}
              <span>{t('system.dbOptimizeBtn')}</span>
            </button>
          </div>

          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold">{t('system.backupBtn')}</div>
              <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                {t('system.backupDesc')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--p-c)] px-3.5 py-2 text-xs font-semibold text-white hover:brightness-95 transition-all cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('system.backupBtn')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Section 3: Sanitized Read-Only Runtime Environment */}
      <section className="admin-card overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--mac-divider)] flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
          <div>
            <h2 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
              {t('system.readonlyTitle')}
            </h2>
            <p className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
              {t('system.readonlyDesc')}
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-5 text-xs">
          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.environment')}
            </dt>
            <dd className="mt-1 font-semibold">
              {config.runtime.environment}{' '}
              {config.runtime.devMode && <StatusBadge tone="warning">DEV_MODE</StatusBadge>}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.listen')}
            </dt>
            <dd className="mt-1 font-mono">
              {config.runtime.host}:{config.runtime.port}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.cookieSecure')}
            </dt>
            <dd className="mt-1">
              <StatusBadge tone={config.runtime.cookieSecure ? 'success' : 'warning'}>
                {config.runtime.cookieSecure ? t('app.enabled') : t('app.disabled')}
              </StatusBadge>
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.jwtSecret')}
            </dt>
            <dd className="mt-1">
              <StatusBadge tone={config.runtime.jwtSecretConfigured ? 'success' : 'danger'}>
                {config.runtime.jwtSecretConfigured ? t('app.configured') : t('app.notConfigured')}
              </StatusBadge>
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.jwtPrev')}
            </dt>
            <dd className="mt-1">
              <StatusBadge tone={config.runtime.jwtPreviousConfigured ? 'info' : 'neutral'}>
                {config.runtime.jwtPreviousConfigured
                  ? t('app.configured')
                  : t('app.notConfigured')}
              </StatusBadge>
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.metricsToken')}
            </dt>
            <dd className="mt-1">
              <StatusBadge tone={config.runtime.metricsTokenConfigured ? 'success' : 'neutral'}>
                {config.runtime.metricsTokenConfigured
                  ? t('app.configured')
                  : t('app.notConfigured')}
              </StatusBadge>
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.trustProxy')}
            </dt>
            <dd className="mt-1 font-mono text-[11px]">
              {config.runtime.trustProxyHeaders ? t('app.enabled') : t('app.disabled')}
              {config.runtime.trustedProxies.length > 0 &&
                ` (${config.runtime.trustedProxies.join(', ')})`}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.adminUsers')}
            </dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {config.runtime.adminUsersConfigured}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.dbPath')}
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all">{config.runtime.dbPathDisplay}</dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.uploadDir')}
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all">{config.runtime.uploadDir}</dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.frontendDist')}
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all">
              {config.runtime.frontendDistDir}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.corsOrigins')}
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all">
              {config.runtime.corsOrigins.length > 0 ? config.runtime.corsOrigins.join(', ') : '—'}
            </dd>
          </div>

          <div className="rounded-xl border border-[var(--mac-card-border)] bg-[var(--mac-form-bg)] p-3">
            <dt className="text-[11px] text-[var(--mac-text-secondary)]">
              {t('system.field.extensionIds')}
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all">
              {config.runtime.allowedExtensionIds.length > 0
                ? config.runtime.allowedExtensionIds.join(', ')
                : '—'}
            </dd>
          </div>
        </dl>
      </section>

      <DangerConfirmModal
        open={backupModalOpen}
        onClose={() => setBackupModalOpen(false)}
        title={t('system.backupTitle')}
        description={t('system.backupConfirmDesc')}
        confirmLabel={t('system.backupBtn')}
        danger={false}
        requireAdminPassword
        onConfirm={async ({ adminPassword }) => {
          const { blob, filename } = await adminApi.exportDatabaseBackup(adminPassword);
          triggerBrowserDownload(blob, filename);
          toast.success(t('system.backupSuccess', { filename }));
        }}
      />
    </div>
  );
};
