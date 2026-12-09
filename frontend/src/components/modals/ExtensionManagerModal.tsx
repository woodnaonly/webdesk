import {
  AlertCircle,
  Check,
  Loader2,
  Lock,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { persistAndScheduleSync } from '@/store/desktop/cloudSyncEngine';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { ExtensionProfile } from '@/types';
import { isChromeExtension } from '@/utils/extensionBridge';
import {
  type ChromeExtensionInfo,
  hasExtensionPermission,
  listChromeExtensions,
  requestExtensionPermission,
  setChromeExtensionEnabled,
  uninstallChromeExtension,
} from '@/utils/extensionOptionalApis';
import { createId } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { ExtensionItemCard } from './extension-manager/ExtensionItemCard';
import {
  type ApplyingProfileProgress,
  ExtensionProfilesBar,
} from './extension-manager/ExtensionProfilesBar';
import { WebExtensionShowcase } from './extension-manager/WebExtensionShowcase';
import { MacCloseButton, ModalShell } from './ModalShell';

type FilterMode = 'all' | 'enabled' | 'disabled';
const MAX_EXTENSION_PROFILES = 20;

export interface ExtensionManagerModalProps {
  open: boolean;
  onClose: () => void;
}

export const ExtensionManagerModal: React.FC<ExtensionManagerModalProps> = ({ open, onClose }) => {
  const inExtension = isChromeExtension();
  const isDev = import.meta.env.DEV;
  const storeUrl = sanitizeHttpUrl(
    (import.meta.env.VITE_EXTENSION_STORE_URL as string | undefined) ?? '',
  );
  const zipUrl = sanitizeHttpUrl(
    (import.meta.env.VITE_EXTENSION_ZIP_URL as string | undefined) ?? '',
    true,
  );

  const extensionProfiles = useDesktopStore((s) => s.widgetData.extensionProfiles) ?? [];

  const [extensions, setExtensions] = useState<ChromeExtensionInfo[]>([]);
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [applyingProfile, setApplyingProfile] = useState<ApplyingProfileProgress | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const saveExtensionProfiles = useCallback((nextProfiles: ExtensionProfile[]) => {
    const store = useDesktopStore.getState() as {
      setExtensionProfiles?: (profiles: ExtensionProfile[]) => void;
    };
    if (typeof store.setExtensionProfiles === 'function') {
      store.setExtensionProfiles(nextProfiles);
      return;
    }
    useDesktopStore.setState((s) => ({
      widgetData: {
        ...s.widgetData,
        extensionProfiles: nextProfiles,
      },
    }));
    persistAndScheduleSync();
  }, []);

  const loadExtensions = useCallback(async () => {
    if (!inExtension) return;
    setLoading(true);
    setNotice(null);
    try {
      // Read-only permission check: safe inside useEffect without requiring a user gesture
      const granted = await hasExtensionPermission('management');
      setPermissionGranted(granted);
      if (!granted) {
        setExtensions([]);
        return;
      }
      const list = await listChromeExtensions();
      setExtensions(list);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '读取已安装扩展列表失败',
      });
    } finally {
      setLoading(false);
    }
  }, [inExtension]);

  const handleRequestManagementPermission = async () => {
    if (!inExtension) return;
    // CRITICAL: Trigger chrome.permissions.request synchronously on the click call stack
    // before any `await` so Transient User Activation is never lost.
    const permissionPromise = requestExtensionPermission('management');
    setLoading(true);
    setNotice(null);
    try {
      const granted = await permissionPromise;
      setPermissionGranted(granted);
      if (!granted) {
        setExtensions([]);
        setNotice({
          type: 'err',
          text: '未获得扩展管理授权，请在浏览器弹出的权限确认框中点击「允许」',
        });
        return;
      }
      const list = await listChromeExtensions();
      setExtensions(list);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '申请扩展管理权限失败',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && inExtension) {
      void loadExtensions();
    }
    if (open) {
      setConfirmUninstallId(null);
    }
  }, [open, inExtension, loadExtensions]);

  const counts = useMemo(() => {
    const enabled = extensions.filter((e) => e.enabled).length;
    return {
      all: extensions.length,
      enabled,
      disabled: extensions.length - enabled,
    };
  }, [extensions]);

  const filteredExtensions = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return extensions.filter((ext) => {
      if (filter === 'enabled' && !ext.enabled) return false;
      if (filter === 'disabled' && ext.enabled) return false;
      if (!q) return true;
      return `${ext.name} ${ext.description} ${ext.id}`.toLowerCase().includes(q);
    });
  }, [extensions, keyword, filter]);

  const handleToggleEnabled = async (ext: ChromeExtensionInfo, next: boolean) => {
    if (ext.isSelf || !ext.mayDisable) return;
    const permissionPromise =
      permissionGranted === true ? null : requestExtensionPermission('management');
    setTogglingId(ext.id);
    setNotice(null);
    try {
      if (permissionPromise) {
        const granted = await permissionPromise;
        setPermissionGranted(granted);
        if (!granted) {
          setNotice({ type: 'err', text: '需要授予扩展管理权限后才能启用或禁用扩展' });
          return;
        }
      }
      await setChromeExtensionEnabled(ext.id, next);
      setExtensions((prev) =>
        prev.map((item) => (item.id === ext.id ? { ...item, enabled: next } : item)),
      );
      setNotice({
        type: 'ok',
        text: `已${next ? '启用' : '禁用'}扩展「${ext.name}」`,
      });
    } catch (err) {
      const stillGranted = await hasExtensionPermission('management').catch(() => false);
      if (!stillGranted) {
        setPermissionGranted(false);
      }
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '切换扩展状态失败',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleUninstall = async (ext: ChromeExtensionInfo) => {
    if (ext.isSelf || !ext.mayDisable) return;
    const permissionPromise =
      permissionGranted === true ? null : requestExtensionPermission('management');
    setUninstallingId(ext.id);
    setNotice(null);
    try {
      if (permissionPromise) {
        const granted = await permissionPromise;
        setPermissionGranted(granted);
        if (!granted) {
          setNotice({ type: 'err', text: '需要授予扩展管理权限后才能卸载扩展' });
          return;
        }
      }
      await uninstallChromeExtension(ext.id);
      setExtensions((prev) => prev.filter((item) => item.id !== ext.id));
      setConfirmUninstallId(null);
      setNotice({ type: 'ok', text: `已卸载扩展「${ext.name}」` });
    } catch (err) {
      const stillGranted = await hasExtensionPermission('management').catch(() => false);
      if (!stillGranted) {
        setPermissionGranted(false);
      }
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '卸载已取消或失败',
      });
    } finally {
      setUninstallingId(null);
    }
  };

  const handleSaveCurrentProfile = (rawName: string) => {
    const name = rawName.trim().slice(0, 32);
    if (!name) return;

    const manageable = extensions.filter((ext) => !ext.isSelf && ext.mayDisable);
    const enabledIds = manageable.filter((ext) => ext.enabled).map((ext) => ext.id);
    const disabledIds = manageable.filter((ext) => !ext.enabled).map((ext) => ext.id);
    const nowIso = new Date().toISOString();

    const existingIdx = extensionProfiles.findIndex(
      (p) => p.name.trim().toLowerCase() === name.toLowerCase(),
    );

    if (existingIdx >= 0) {
      const updated = extensionProfiles.map((p, idx) =>
        idx === existingIdx ? { ...p, name, enabledIds, disabledIds, updatedAt: nowIso } : p,
      );
      saveExtensionProfiles(updated);
      setNotice({
        type: 'ok',
        text: `已更新场景预设「${name}」（${enabledIds.length} 个启用，${disabledIds.length} 个禁用）`,
      });
      return;
    }

    if (extensionProfiles.length >= MAX_EXTENSION_PROFILES) {
      setNotice({
        type: 'err',
        text: `最多保存 ${MAX_EXTENSION_PROFILES} 个场景预设，请先删除不需要的预设`,
      });
      return;
    }

    const nextProfile: ExtensionProfile = {
      id: createId('extprof'),
      name,
      enabledIds,
      disabledIds,
      updatedAt: nowIso,
    };
    saveExtensionProfiles([...extensionProfiles, nextProfile]);
    setNotice({
      type: 'ok',
      text: `已保存场景预设「${name}」（${enabledIds.length} 个启用，${disabledIds.length} 个禁用）`,
    });
  };

  const handleDeleteProfile = (profileId: string) => {
    const target = extensionProfiles.find((p) => p.id === profileId);
    if (!target) return;
    saveExtensionProfiles(extensionProfiles.filter((p) => p.id !== profileId));
    setNotice({
      type: 'ok',
      text: `已删除场景预设「${target.name}」`,
    });
  };

  const handleApplyProfile = async (profile: ExtensionProfile) => {
    if (applyingProfile) return;
    const permissionPromise =
      permissionGranted === true ? null : requestExtensionPermission('management');
    setNotice(null);

    try {
      if (permissionPromise) {
        const granted = await permissionPromise;
        setPermissionGranted(granted);
        if (!granted) {
          setNotice({ type: 'err', text: '需要授予扩展管理权限后才能应用场景预设' });
          return;
        }
      }

      const enabledSet = new Set(profile.enabledIds);
      const disabledSet = new Set(profile.disabledIds);
      const tasks: Array<{ ext: ChromeExtensionInfo; targetEnabled: boolean }> = [];

      for (const ext of extensions) {
        if (ext.isSelf || !ext.mayDisable) continue;
        if (enabledSet.has(ext.id) && !ext.enabled) {
          tasks.push({ ext, targetEnabled: true });
        } else if (disabledSet.has(ext.id) && ext.enabled) {
          tasks.push({ ext, targetEnabled: false });
        }
      }

      if (tasks.length === 0) {
        setNotice({
          type: 'ok',
          text: `当前扩展状态已符合场景「${profile.name}」，无需变更`,
        });
        return;
      }

      let enabledCount = 0;
      let disabledCount = 0;
      let failedCount = 0;

      setApplyingProfile({ id: profile.id, name: profile.name, done: 0, total: tasks.length });

      for (let i = 0; i < tasks.length; i += 1) {
        const task = tasks[i];
        try {
          await setChromeExtensionEnabled(task.ext.id, task.targetEnabled);
          setExtensions((prev) =>
            prev.map((item) =>
              item.id === task.ext.id ? { ...item, enabled: task.targetEnabled } : item,
            ),
          );
          if (task.targetEnabled) {
            enabledCount += 1;
          } else {
            disabledCount += 1;
          }
        } catch {
          failedCount += 1;
        }
        setApplyingProfile({
          id: profile.id,
          name: profile.name,
          done: i + 1,
          total: tasks.length,
        });
      }

      const parts: string[] = [];
      if (enabledCount > 0) parts.push(`启用 ${enabledCount} 个`);
      if (disabledCount > 0) parts.push(`禁用 ${disabledCount} 个`);
      if (failedCount > 0) parts.push(`${failedCount} 个失败`);

      setNotice({
        type: failedCount > 0 && enabledCount + disabledCount === 0 ? 'err' : 'ok',
        text: `已切换至「${profile.name}」：${parts.join('，')}`,
      });
    } finally {
      setApplyingProfile(null);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={inExtension ? '扩展管理' : '配套 Chrome 插件'}
      className="w-[820px] max-w-[95vw] max-h-[86vh] mac-window-content flex flex-col"
    >
      {/* Header */}
      <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-md bg-emerald-500 text-white flex items-center justify-center shrink-0">
            <Puzzle className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {inExtension ? 'Chrome 扩展管理' : '配套 Chrome 插件'}
          </h2>
          {inExtension && permissionGranted && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
              共 {counts.all} 个 · {counts.enabled} 个已启用
            </span>
          )}
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      {inExtension ? (
        permissionGranted === false ? (
          <div className="flex-1 overflow-y-auto mac-scrollbar p-8 flex items-center justify-center">
            <div className="max-w-md w-full bg-mac p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-sm font-bold text-[var(--mac-text-primary)]">
                  需要授权「扩展管理」可选权限
                </h3>
                <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                  为保护您的隐私并遵循 Chrome 应用商店最小权限规范，WebDesk
                  默认不常驻申请扩展管理权限。点击下方按钮并在浏览器弹窗中允许后，即可在此快速搜索、开关或卸载扩展。
                </p>
              </div>
              {notice && (
                <div className="px-3 py-2 rounded-xl text-xs bg-red-500/12 text-red-600 dark:text-red-300 border border-red-500/25">
                  {notice.text}
                </div>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleRequestManagementPermission()}
                className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                {notice ? '重新授权扩展管理' : '立即授权并开启扩展管理'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col">
            {/* Toolbar */}
            <div className="px-5 py-3 border-b border-[var(--mac-divider)] flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索扩展名称、描述或 ID..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="inline-flex p-0.5 rounded-lg bg-black/8 dark:bg-white/10">
                  {(
                    [
                      { id: 'all', label: `全部 (${counts.all})` },
                      { id: 'enabled', label: `已启用 (${counts.enabled})` },
                      { id: 'disabled', label: `已禁用 (${counts.disabled})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all cursor-pointer ${
                        filter === tab.id
                          ? 'bg-white dark:bg-white/20 text-[var(--mac-text-primary)] shadow-sm'
                          : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadExtensions()}
                  title="刷新扩展列表"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  刷新
                </button>
              </div>
            </div>

            {/* Scenario Presets Bar */}
            <ExtensionProfilesBar
              profiles={extensionProfiles}
              maxProfiles={MAX_EXTENSION_PROFILES}
              applyingProfile={applyingProfile}
              disabled={loading || togglingId !== null || uninstallingId !== null}
              onSaveCurrent={handleSaveCurrentProfile}
              onApplyProfile={(profile) => void handleApplyProfile(profile)}
              onDeleteProfile={handleDeleteProfile}
            />

            <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-3">
              {notice && (
                <div
                  className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
                    notice.type === 'ok'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                      : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {notice.type === 'ok' ? (
                      <Check className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    {notice.text}
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotice(null)}
                    className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    关闭
                  </button>
                </div>
              )}

              {loading && extensions.length === 0 ? (
                <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在读取浏览器已安装扩展...
                </div>
              ) : filteredExtensions.length === 0 ? (
                <div className="py-16 text-center space-y-1.5">
                  <Puzzle className="w-9 h-9 mx-auto text-[var(--mac-text-secondary)]/40" />
                  <div className="text-sm font-medium text-[var(--mac-text-primary)]">
                    未找到匹配的浏览器扩展
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)]">
                    试试调整搜索关键词或切换筛选状态
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredExtensions.map((ext) => (
                    <ExtensionItemCard
                      key={ext.id}
                      ext={ext}
                      isToggling={togglingId === ext.id}
                      isUninstalling={uninstallingId === ext.id}
                      confirmingUninstall={confirmUninstallId === ext.id}
                      onRequestConfirmUninstall={setConfirmUninstallId}
                      onCancelConfirmUninstall={() => setConfirmUninstallId(null)}
                      onConfirmUninstall={(target) => void handleUninstall(target)}
                      onToggleEnabled={(target, val) => void handleToggleEnabled(target, val)}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        <WebExtensionShowcase storeUrl={storeUrl} zipUrl={zipUrl} isDev={isDev} />
      )}
    </ModalShell>
  );
};
