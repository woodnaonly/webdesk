import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
} from 'lucide-react';
import {
  type ChromeExtensionInfo,
  isChromeExtension,
  listChromeExtensions,
  setChromeExtensionEnabled,
  uninstallChromeExtension,
} from '@/utils/extensionBridge';
import { MacCloseButton, MacSwitch, ModalShell } from './ModalShell';

type FilterMode = 'all' | 'enabled' | 'disabled';

const EXTENSION_DIST_PATH = 'C:\\UGit\\Web\\webdesk\\extension\\dist';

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
    title: '真实扩展管理',
    desc: '在云桌面内直接搜索、启用/禁用、打开选项页或卸载已安装的 Chrome 扩展。',
    accent: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  },
  {
    icon: Bookmark,
    title: 'Chrome 书签一键直读',
    desc: '免去手动导出 .html 文件，直接读取 Chrome 书签栏目录并导入桌面。',
    accent: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
];

export interface ExtensionManagerModalProps {
  open: boolean;
  onClose: () => void;
}

export const ExtensionManagerModal: React.FC<ExtensionManagerModalProps> = ({ open, onClose }) => {
  const inExtension = isChromeExtension();

  const [extensions, setExtensions] = useState<ChromeExtensionInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const loadExtensions = useCallback(async () => {
    if (!inExtension) return;
    setLoading(true);
    setNotice(null);
    try {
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
    setTogglingId(ext.id);
    setNotice(null);
    try {
      await setChromeExtensionEnabled(ext.id, next);
      setExtensions((prev) =>
        prev.map((item) => (item.id === ext.id ? { ...item, enabled: next } : item)),
      );
      setNotice({
        type: 'ok',
        text: `已${next ? '启用' : '禁用'}扩展「${ext.name}」`,
      });
    } catch (err) {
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
    setUninstallingId(ext.id);
    setNotice(null);
    try {
      await uninstallChromeExtension(ext.id);
      setExtensions((prev) => prev.filter((item) => item.id !== ext.id));
      setConfirmUninstallId(null);
      setNotice({ type: 'ok', text: `已卸载扩展「${ext.name}」` });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '卸载已取消或失败',
      });
    } finally {
      setUninstallingId(null);
    }
  };

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(EXTENSION_DIST_PATH);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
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
          {inExtension && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
              共 {counts.all} 个 · {counts.enabled} 个已启用
            </span>
          )}
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      {inExtension ? (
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
                          {ext.optionsUrl && (
                            <a
                              href={ext.optionsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors"
                            >
                              <Settings className="w-3 h-3" />
                              选项
                              <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                            </a>
                          )}

                          {!ext.isSelf && ext.mayDisable && (
                            confirming ? (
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
                            )
                          )}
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
      ) : (
        /* Regular Web Mode: Companion Chrome Extension showcase & 3-step install guide */
        <div className="flex-1 overflow-y-auto mac-scrollbar p-5 space-y-5">
          {/* Hero Banner */}
          <div className="rounded-2xl p-5 bg-gradient-to-br from-[#1890ff]/16 via-indigo-500/12 to-emerald-500/12 border border-[#1890ff]/25 flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#1890ff] to-indigo-600 text-white flex items-center justify-center shadow-lg shrink-0">
              <Puzzle className="w-7 h-7" />
            </div>
            <div className="flex-1 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-[var(--mac-text-primary)]">
                  WebDesk 配套 Chrome 扩展（Manifest V3）
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#1890ff] text-white">
                  解锁完整浏览器能力
                </span>
              </div>
              <p className="text-xs text-[var(--mac-text-secondary)] leading-relaxed">
                当前正在普通网页模式运行。由于浏览器安全沙箱限制，管理其他扩展与直读 Chrome
                书签需要通过配套插件完成。安装后即可无缝连接同一份 Rust 后端与云端数据。
              </p>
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

          {/* 3-Step Local Load Guide */}
          <div className="bg-mac p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#1890ff]" />
                <h4 className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                  3 步在 Chrome / Edge 本地加载扩展
                </h4>
              </div>
              <span className="text-[11px] text-[var(--mac-text-secondary)]">
                支持 Chrome / Edge / Brave 等 Chromium 浏览器
              </span>
            </div>

            <ol className="space-y-2.5 text-xs text-[var(--mac-text-primary)]">
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <div>
                  在浏览器地址栏打开{' '}
                  <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                    chrome://extensions
                  </code>{' '}
                  （Edge 为{' '}
                  <code className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/12 font-mono text-[11px]">
                    edge://extensions
                  </code>
                  ）。
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div>开启页面右上角（或左侧）的「开发者模式」开关。</div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#1890ff] text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div className="flex-1 min-w-0 space-y-2">
                  <div>点击「加载已解压的扩展程序」，选择下方构建目录即可生效：</div>
                  <div className="flex items-center gap-2 p-2 rounded-lg bg-white/75 dark:bg-black/25 border border-[var(--mac-card-border)]">
                    <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-[var(--mac-text-primary)]">
                      {EXTENSION_DIST_PATH}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyPath()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white shrink-0 cursor-pointer transition-colors"
                    >
                      {copiedPath ? (
                        <>
                          <Check className="w-3 h-3" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          复制路径
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </li>
            </ol>
          </div>
        </div>
      )}
    </ModalShell>
  );
};
