import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Puzzle,
  Search,
  RefreshCw,
  Settings,
  Trash2,
  Loader2,
  Check,
  Copy,
  Sparkles,
  Bookmark,
  MousePointerClick,
  LayoutDashboard,
  ShieldCheck,
  AlertCircle,
  ExternalLink,
  Download,
  Lock,
} from 'lucide-react';
import { isChromeExtension } from '@/utils/extensionBridge';
import {
  type ChromeExtensionInfo,
  hasExtensionPermission,
  isSafeExtensionOptionsUrl,
  listChromeExtensions,
  openExtensionOptionsUrl,
  requestExtensionPermission,
  setChromeExtensionEnabled,
  uninstallChromeExtension,
} from '@/utils/extensionOptionalApis';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, MacSwitch, ModalShell } from './ModalShell';

type FilterMode = 'all' | 'enabled' | 'disabled';

const DEV_EXTENSION_RELATIVE_DIR = 'extension/dist';

const FEATURES = [
  {
    icon: LayoutDashboard,
    title: '新标签页接管',
    desc: '每次新建浏览器标签页即享 macOS 毛玻璃云桌面、快捷搜索与实时小组件。',
    accent: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  },
  {
    icon: Sparkles,
    title: '一键收藏网页弹窗',
    desc: '点击工具栏图标，自动识别当前网页标题与图标，自由存入指定分页、文件夹或 Dock。',
    accent: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
  },
  {
    icon: MousePointerClick,
    title: '浏览器右键收藏',
    desc: '在任意网页空白处或超链接上右键，一秒直达云桌面，无需切换页面。',
    accent: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  },
  {
    icon: Puzzle,
    title: '按需授权扩展管理',
    desc: '遵循最小权限原则，按需授权后可在云桌面内搜索、启用/禁用或卸载浏览器扩展。',
    accent: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  },
  {
    icon: Bookmark,
    title: 'Chrome 书签按需直读',
    desc: '免去手动导出 .html 文件，授权后直接读取浏览器书签栏目录并批量导入桌面。',
    accent: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
];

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

  const [extensions, setExtensions] = useState<ChromeExtensionInfo[]>([]);
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedDevDir, setCopiedDevDir] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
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
    // Skip re-requesting optional permission when already granted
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
    // Skip re-requesting optional permission when already granted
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

  const handleCopyDevDir = async () => {
    try {
      await navigator.clipboard.writeText(DEV_EXTENSION_RELATIVE_DIR);
      setCopiedDevDir(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedDevDir(false);
      }, 1800);
    } catch {
      // Ignore clipboard failure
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
                className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors cursor-pointer disabled:opacity-50"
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
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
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
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  刷新
                </button>
              </div>
            </div>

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
                  {filteredExtensions.map((ext) => {
                    const isBusy = togglingId === ext.id || uninstallingId === ext.id;
                    const confirming = confirmUninstallId === ext.id;
                    const canOpenExtOptions = isSafeExtensionOptionsUrl(ext.optionsUrl);

                    return (
                      <div
                        key={ext.id}
                        className={`bg-mac p-3.5 flex flex-col justify-between gap-3 transition-opacity ${
                          ext.enabled ? 'opacity-100' : 'opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <div className="w-10 h-10 rounded-xl bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] flex items-center justify-center overflow-hidden shrink-0 shadow-sm">
                            {ext.iconUrl ? (
                              <img
                                src={ext.iconUrl}
                                alt={ext.name}
                                className="w-7 h-7 object-contain"
                              />
                            ) : (
                              <Puzzle className="w-5 h-5 text-[#1890ff]" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
                                {ext.name}
                              </span>
                              {ext.version && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)] font-mono">
                                  v{ext.version}
                                </span>
                              )}
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                  ext.enabled
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-black/10 dark:bg-white/10 text-[var(--mac-text-secondary)]'
                                }`}
                              >
                                {ext.enabled ? '已启用' : '已禁用'}
                              </span>
                              {ext.isSelf && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1890ff]/15 text-[#1890ff] font-medium">
                                  当前扩展
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[var(--mac-text-secondary)] mt-1 line-clamp-2 leading-relaxed">
                              {ext.description || '暂无扩展简介'}
                            </p>
                          </div>
                        </div>

                        <div className="pt-2.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {canOpenExtOptions && ext.optionsUrl && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (ext.optionsUrl) openExtensionOptionsUrl(ext.optionsUrl);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
                              >
                                <Settings className="w-3 h-3" />
                                选项
                                <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                              </button>
                            )}

                            {!ext.isSelf &&
                              ext.mayDisable &&
                              (confirming ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleUninstall(ext)}
                                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-red-500 hover:bg-red-600 text-white cursor-pointer disabled:opacity-50"
                                  >
                                    {uninstallingId === ext.id ? '卸载中...' : '确认卸载'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmUninstallId(null)}
                                    className="px-2 py-1 rounded-md text-[11px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmUninstallId(ext.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  卸载
                                </button>
                              ))}
                          </div>

                          <div className="flex items-center gap-2">
                            {togglingId === ext.id && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1890ff]" />
                            )}
                            <MacSwitch
                              checked={ext.enabled}
                              disabled={ext.isSelf || !ext.mayDisable || isBusy}
                              onChange={(val) => void handleToggleEnabled(ext, val)}
                              ariaLabel={`切换 ${ext.name} 启用状态`}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        /* Regular Web Mode: Companion Chrome Extension showcase & install entry */
        <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-5">
          {/* Hero Banner */}
          <div className="rounded-2xl p-5 bg-gradient-to-br from-[#1890ff]/16 via-indigo-500/12 to-emerald-500/12 border border-[#1890ff]/25 flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#1890ff] to-indigo-600 text-white flex items-center justify-center shadow-lg shrink-0">
              <Puzzle className="w-7 h-7" />
            </div>
            <div className="flex-1 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-[var(--mac-text-primary)]">
                  WebDesk 配套 Chrome 扩展（Manifest V3）
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#1890ff] text-white">
                  最小权限安全架构
                </span>
              </div>
              <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                当前正在普通网页模式运行。受浏览器安全沙箱限制，接管新标签页、管理浏览器扩展与直读书签需通过配套插件完成。安装后可无缝同步您的云端桌面数据。
              </p>
              {(storeUrl || zipUrl) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {storeUrl && (
                    <a
                      href={storeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      前往 Chrome 应用商店安装
                    </a>
                  )}
                  {zipUrl && (
                    <a
                      href={zipUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载离线扩展包 (.zip)
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Unlocked Features Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="bg-mac p-3.5 space-y-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${f.accent}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                      {f.title}
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                    {f.desc}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Store / Unpacked Install Guide */}
          <div className="bg-mac p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#1890ff]" />
                <h4 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                  如何安装 WebDesk 浏览器扩展
                </h4>
              </div>
              <span className="text-[11px] text-[var(--mac-text-secondary)]">
                支持 Chrome / Edge / Brave / Arc 等 Chromium 浏览器
              </span>
            </div>

            <ol className="space-y-2.5 text-xs text-[var(--mac-text-primary)]">
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <div className="leading-relaxed">
                  {storeUrl ? (
                    <>
                      推荐直接通过{' '}
                      <a
                        href={storeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#1890ff] font-medium hover:underline"
                      >
                        Chrome 应用商店官方页面
                      </a>{' '}
                      一键添加至浏览器；或获取官方离线扩展包并解压到本地文件夹。
                    </>
                  ) : (
                    <>
                      在 Chrome 应用商店搜索 <strong>WebDesk 云桌面</strong>{' '}
                      一键安装；若使用离线发行包，请先将扩展压缩包解压到本地目录。
                    </>
                  )}
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div className="leading-relaxed">
                  若采用离线包手动安装，在浏览器地址栏打开{' '}
                  <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                    chrome://extensions
                  </code>{' '}
                  （Edge 为{' '}
                  <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                    edge://extensions
                  </code>
                  ），开启右上角「开发者模式」。
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="leading-relaxed">
                    点击「加载已解压的扩展程序」，选择解压后的扩展目录即可完成安装。
                  </div>
                  {isDev && (
                    <div className="flex items-center gap-2 p-2 rounded-lg bg-white/75 dark:bg-black/25 border border-[var(--mac-card-border)]">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium shrink-0">
                        本地开发构建目录
                      </span>
                      <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-[var(--mac-text-primary)]">
                        {DEV_EXTENSION_RELATIVE_DIR}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyDevDir()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white shrink-0 cursor-pointer transition-colors"
                      >
                        {copiedDevDir ? (
                          <>
                            <Check className="w-3 h-3" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            复制相对路径
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </li>
            </ol>
          </div>
        </div>
      )}
    </ModalShell>
  );
};
