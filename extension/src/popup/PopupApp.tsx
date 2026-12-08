import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ExternalLink,
  Folder,
  Globe,
  LayoutGrid,
  Loader2,
  PanelBottom,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  User,
} from 'lucide-react';
import type { ItemSize } from '@/types';
import {
  DEFAULT_EXT_SERVER_URL,
  EXT_STORAGE_KEYS,
  normalizeServerBaseUrl,
  type ExtensionMetaPage,
  type ExtensionMetadata,
  type PendingExtensionBookmark,
} from '@/utils/extensionBridge';
import {
  createId,
  extractDomain,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { testServerConnection, type ServerConnectionTestResult } from '@/api/client';

type TargetType = 'page' | 'folder' | 'dock';
type SelectableSize = Extract<ItemSize, '1x1' | '2x1' | '2x2'>;

const COLOR_SWATCHES = [
  '#2563EB',
  '#4F46E5',
  '#7C3AED',
  '#0EA5E9',
  '#0D9488',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#EC4899',
  '#334155',
] as const;

const SIZE_OPTIONS: { value: SelectableSize; label: string; desc: string }[] = [
  { value: '1x1', label: '1×1', desc: '标准' },
  { value: '2x1', label: '2×1', desc: '宽卡' },
  { value: '2x2', label: '2×2', desc: '大块' },
];

const DEFAULT_FALLBACK_PAGES: ExtensionMetaPage[] = [
  { id: 'page-home', name: '常用主页', folders: [] },
];

function getChromeSafe(): typeof chrome | null {
  if (typeof chrome !== 'undefined' && chrome?.runtime?.id) {
    return chrome;
  }
  return null;
}

export default function PopupApp() {
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [favicon, setFavicon] = useState('');
  const [faviconError, setFaviconError] = useState(false);
  const [bgColor, setBgColor] = useState<string>(COLOR_SWATCHES[0]);
  const [size, setSize] = useState<SelectableSize>('1x1');

  const [targetType, setTargetType] = useState<TargetType>('page');
  const [selectedPageId, setSelectedPageId] = useState<string>('');
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');

  const [serverUrl, setServerUrl] = useState<string>(DEFAULT_EXT_SERVER_URL);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [meta, setMeta] = useState<ExtensionMetadata | null>(null);
  const [health, setHealth] = useState<ServerConnectionTestResult | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(true);
  const [nonWebTabNotice, setNonWebTabNotice] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [addedInfo, setAddedInfo] = useState<{
    title: string;
    targetLabel: string;
    liveSynced: boolean;
    hasCloudAuth: boolean;
  } | null>(null);

  const pages = useMemo<ExtensionMetaPage[]>(() => {
    if (meta?.pages && meta.pages.length > 0) {
      return meta.pages;
    }
    return DEFAULT_FALLBACK_PAGES;
  }, [meta]);

  const currentPage = useMemo(
    () => pages.find((p) => p.id === selectedPageId) ?? pages[0],
    [pages, selectedPageId],
  );

  const foldersInCurrentPage = useMemo(
    () => currentPage?.folders ?? [],
    [currentPage],
  );

  const pingBackend = useCallback(async (targetUrl: string) => {
    setCheckingHealth(true);
    const result = await testServerConnection(targetUrl);
    setHealth(result);
    setCheckingHealth(false);
  }, []);

  useEffect(() => {
    let active = true;
    const api = getChromeSafe();

    const loadInitialState = async () => {
      let resolvedServerUrl = DEFAULT_EXT_SERVER_URL;

      if (api?.storage?.local) {
        try {
          const data = await api.storage.local.get([
            EXT_STORAGE_KEYS.META,
            EXT_STORAGE_KEYS.SERVER_URL,
            EXT_STORAGE_KEYS.AUTH_TOKEN,
          ]);
          if (!active) return;

          const rawServer = data[EXT_STORAGE_KEYS.SERVER_URL];
          if (typeof rawServer === 'string' && rawServer.trim()) {
            resolvedServerUrl = normalizeServerBaseUrl(rawServer);
          }
          setServerUrl(resolvedServerUrl);

          const rawToken = data[EXT_STORAGE_KEYS.AUTH_TOKEN];
          setAuthToken(typeof rawToken === 'string' && rawToken.trim() ? rawToken.trim() : null);

          const rawMeta = data[EXT_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
          if (rawMeta && Array.isArray(rawMeta.pages)) {
            setMeta(rawMeta);
            if (rawMeta.pages.length > 0) {
              setSelectedPageId(rawMeta.pages[0].id);
              if (rawMeta.pages[0].folders.length > 0) {
                setSelectedFolderId(rawMeta.pages[0].folders[0].id);
              }
            }
          } else {
            setSelectedPageId(DEFAULT_FALLBACK_PAGES[0].id);
          }
        } catch {
          setSelectedPageId(DEFAULT_FALLBACK_PAGES[0].id);
        }
      } else {
        setSelectedPageId(DEFAULT_FALLBACK_PAGES[0].id);
      }

      if (api?.tabs?.query) {
        try {
          const tabs = await api.tabs.query({ active: true, currentWindow: true });
          if (!active) return;
          const tab = tabs[0];
          const tabUrl = tab?.url?.trim() ?? '';
          const isWeb = /^https?:\/\//i.test(tabUrl);
          if (isWeb) {
            const tabTitle = tab?.title?.trim() || extractDomain(tabUrl);
            setTitle(tabTitle);
            setUrl(tabUrl);
            setFavicon(tab?.favIconUrl?.trim() || getFaviconUrl(tabUrl));
            setFaviconError(false);
            setBgColor(getFallbackColor(tabTitle + tabUrl));
            setNonWebTabNotice(false);
          } else {
            setNonWebTabNotice(true);
          }
        } catch {
          // Ignore tab query errors
        }
      }

      if (active) {
        void pingBackend(resolvedServerUrl);
      }
    };

    void loadInitialState();
    return () => {
      active = false;
    };
  }, [pingBackend]);

  // Keep selected folder valid when switching pages
  useEffect(() => {
    if (!currentPage) return;
    if (currentPage.folders.length === 0) {
      setSelectedFolderId('');
      return;
    }
    const stillExists = currentPage.folders.some((f) => f.id === selectedFolderId);
    if (!stillExists) {
      setSelectedFolderId(currentPage.folders[0].id);
    }
  }, [currentPage, selectedFolderId]);

  const previewTitle = title.trim() || (url.trim() ? extractDomain(url) : '网页标题');
  const previewMonogram = getFallbackIconText(previewTitle, url);
  const resolvedFavicon = favicon.trim() || (url.trim() ? getFaviconUrl(url) : '');

  const handleOpenWebDesk = () => {
    const api = getChromeSafe();
    if (api?.tabs?.create) {
      void api.tabs.create({ url: 'chrome://newtab' });
      window.close();
    }
  };

  const handleOpenOptions = () => {
    const api = getChromeSafe();
    if (api?.runtime?.openOptionsPage) {
      api.runtime.openOptionsPage();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const normalized = normalizeUrl(url);
    if (!normalized || !/^https?:\/\/.+\..+/i.test(normalized) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(normalized)) {
      setErrorMsg('请输入有效的网页地址（例如 https://github.com）');
      return;
    }

    if (targetType === 'folder' && !selectedFolderId) {
      setErrorMsg('当前页面暂无文件夹，请切换页面或改选「桌面页面」');
      return;
    }

    const finalTitle = title.trim() || extractDomain(normalized);
    const entry: PendingExtensionBookmark = {
      id: createId('ext'),
      title: finalTitle,
      url: normalized,
      icon: resolvedFavicon || undefined,
      bgColor,
      size: targetType === 'page' ? size : '1x1',
      targetType,
      targetPageId: targetType === 'page' || targetType === 'folder' ? currentPage?.id : undefined,
      targetFolderId: targetType === 'folder' ? selectedFolderId : undefined,
      createdAt: Date.now(),
    };

    setSubmitting(true);
    try {
      const api = getChromeSafe();
      let liveSynced = false;

      if (api?.storage?.local) {
        const stored = await api.storage.local.get([EXT_STORAGE_KEYS.PENDING_ADDS]);
        const existing = Array.isArray(stored[EXT_STORAGE_KEYS.PENDING_ADDS])
          ? (stored[EXT_STORAGE_KEYS.PENDING_ADDS] as PendingExtensionBookmark[])
          : [];
        await api.storage.local.set({
          [EXT_STORAGE_KEYS.PENDING_ADDS]: [...existing, entry],
        });

        if (typeof api.runtime?.getContexts === 'function') {
          try {
            const newtabUrl = api.runtime.getURL('newtab.html');
            const contexts = await api.runtime.getContexts({
              contextTypes: ['TAB' as chrome.runtime.ContextType],
              documentUrls: [newtabUrl],
            });
            liveSynced = Array.isArray(contexts) && contexts.length > 0;
          } catch {
            liveSynced = false;
          }
        }
      }

      const targetLabel =
        targetType === 'dock'
          ? '底部 Dock'
          : targetType === 'folder'
            ? `${currentPage?.name ?? '桌面'} / ${
                foldersInCurrentPage.find((f) => f.id === selectedFolderId)?.name ?? '文件夹'
              }`
            : currentPage?.name ?? '桌面主页';

      setAddedInfo({
        title: finalTitle,
        targetLabel,
        liveSynced,
        hasCloudAuth: Boolean(authToken),
      });
    } catch {
      setErrorMsg('保存失败，请检查扩展存储权限后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const userDisplay = meta?.user?.nickname || meta?.user?.username || (authToken ? '已登录用户' : null);

  return (
    <div className="w-[360px] p-3 text-slate-100 select-none">
      {/* Main Frosted Glass Container */}
      <div className="ext-glass-panel rounded-2xl overflow-hidden">
        {/* Header */}
        <header className="px-3.5 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-white/[0.03]">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./icons/icon-32.png"
              alt="WebDesk"
              className="w-7 h-7 rounded-lg shadow-md shrink-0"
            />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold tracking-tight text-white leading-tight truncate">
                WebDesk 云桌面
              </div>
              <button
                type="button"
                onClick={() => void pingBackend(serverUrl)}
                title={`Rust 后端: ${serverUrl}${health?.version ? ` (v${health.version})` : ''}\n点击重新检测`}
                className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-300/85 hover:text-white transition-colors cursor-pointer"
              >
                <span
                  className={`inline-block w-1.5 h-1.5 rounded-full ${
                    checkingHealth
                      ? 'bg-sky-400 animate-pulse'
                      : health?.ok
                        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                        : 'bg-rose-400'
                  }`}
                />
                <span className="truncate">
                  {checkingHealth
                    ? '检测后端中...'
                    : health?.ok
                      ? `后端在线 · ${health.latencyMs}ms`
                      : '后端离线（本地队列可用）'}
                </span>
                {!checkingHealth && <RefreshCw className="w-2.5 h-2.5 opacity-60 shrink-0" />}
              </button>
            </div>
          </div>

          <div
            className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] border ${
              userDisplay
                ? 'bg-sky-500/15 border-sky-400/30 text-sky-200'
                : 'bg-white/5 border-white/10 text-slate-300'
            }`}
            title={userDisplay ? `当前登录账号：${userDisplay}` : '未登录，可在 WebDesk 新标签页登录以开启云同步'}
          >
            <User className="w-3 h-3 shrink-0" />
            <span className="max-w-[74px] truncate">{userDisplay ?? '游客模式'}</span>
          </div>
        </header>

        {/* Body */}
        {addedInfo ? (
          <div className="p-5 text-center animate-ext-pop">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shadow-[0_0_24px_rgba(16,185,129,0.28)]">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h2 className="mt-3 text-[15px] font-semibold text-white">已添加到云桌面</h2>
            <p className="mt-1 text-xs text-slate-300 truncate px-2">
              「{addedInfo.title}」→ {addedInfo.targetLabel}
            </p>
            <div className="mt-3 px-3 py-2 rounded-xl bg-white/[0.06] border border-white/10 text-[11px] text-slate-300 leading-relaxed">
              {addedInfo.liveSynced
                ? '已实时推送到打开的 WebDesk 新标签页'
                : '已加入待同步队列，打开 WebDesk 新标签页将自动落盘'}
              {addedInfo.hasCloudAuth ? '，并自动触发云端同步。' : '。'}
            </div>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={handleOpenWebDesk}
                className="flex-1 h-9 rounded-xl bg-gradient-to-r from-blue-500 to-violet-500 hover:from-blue-400 hover:to-violet-400 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-lg shadow-blue-500/25 transition-all cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                打开云桌面查看
              </button>
              <button
                type="button"
                onClick={() => setAddedInfo(null)}
                className="h-9 px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/12 text-xs text-slate-200 transition-colors cursor-pointer"
              >
                继续收藏
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-3.5 space-y-3">
            {/* Live Preview Tile */}
            <div className="ext-glass-card rounded-xl p-2.5 flex items-center gap-3">
              <div
                className={`rounded-xl shrink-0 flex items-center justify-center shadow-lg border border-white/20 overflow-hidden transition-all ${
                  targetType === 'page' && size === '2x1'
                    ? 'w-16 h-10'
                    : targetType === 'page' && size === '2x2'
                      ? 'w-12 h-12'
                      : 'w-11 h-11'
                }`}
                style={{ backgroundColor: bgColor }}
              >
                {resolvedFavicon && !faviconError ? (
                  <img
                    src={resolvedFavicon}
                    alt=""
                    className="w-6 h-6 object-contain rounded"
                    onError={() => setFaviconError(true)}
                  />
                ) : (
                  <span className="text-sm font-bold text-white tracking-wide">
                    {previewMonogram}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-white truncate">{previewTitle}</div>
                <div className="mt-0.5 text-[11px] text-slate-400 truncate flex items-center gap-1">
                  <Globe className="w-3 h-3 shrink-0 opacity-75" />
                  <span className="truncate">{url.trim() || '请填写要收藏的网址'}</span>
                </div>
              </div>
            </div>

            {nonWebTabNotice && (
              <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-400/25 text-[11px] text-amber-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>当前标签页非普通网页，你可以手动输入标题与网址。</span>
              </div>
            )}

            {/* Title & URL Inputs */}
            <div className="space-y-2">
              <div>
                <label className="block text-[11px] text-slate-300/90 mb-1">网站名称</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：GitHub"
                  className="ext-input w-full h-8.5 px-2.5 rounded-lg text-xs"
                  maxLength={60}
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-300/90 mb-1">网页地址</label>
                <input
                  type="text"
                  value={url}
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setUrl(nextUrl);
                    setFaviconError(false);
                    if (!favicon) {
                      setFavicon(getFaviconUrl(nextUrl));
                    }
                  }}
                  placeholder="https://example.com"
                  className="ext-input w-full h-8.5 px-2.5 rounded-lg text-xs font-mono"
                />
              </div>
            </div>

            {/* Target Type Segmented Control */}
            <div>
              <label className="block text-[11px] text-slate-300/90 mb-1">收藏位置</label>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-950/50 border border-white/10">
                {(
                  [
                    { id: 'page', label: '桌面页面', icon: LayoutGrid },
                    { id: 'folder', label: '文件夹', icon: Folder },
                    { id: 'dock', label: '底部 Dock', icon: PanelBottom },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = targetType === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setTargetType(item.id);
                        setErrorMsg(null);
                      }}
                      className={`h-7.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                        active
                          ? 'bg-gradient-to-r from-blue-500/85 to-indigo-500/85 text-white shadow'
                          : 'text-slate-300 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Page & Folder Dropdowns */}
            {targetType !== 'dock' && (
              <div className={`grid gap-2 ${targetType === 'folder' ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <div>
                  <label className="block text-[11px] text-slate-300/90 mb-1">目标页面</label>
                  <select
                    value={currentPage?.id ?? ''}
                    onChange={(e) => setSelectedPageId(e.target.value)}
                    className="ext-select w-full h-8 px-2 rounded-lg text-xs"
                  >
                    {pages.map((page) => (
                      <option key={page.id} value={page.id}>
                        {page.name}
                      </option>
                    ))}
                  </select>
                </div>

                {targetType === 'folder' && (
                  <div>
                    <label className="block text-[11px] text-slate-300/90 mb-1">目标文件夹</label>
                    {foldersInCurrentPage.length > 0 ? (
                      <select
                        value={selectedFolderId}
                        onChange={(e) => setSelectedFolderId(e.target.value)}
                        className="ext-select w-full h-8 px-2 rounded-lg text-xs"
                      >
                        {foldersInCurrentPage.map((folder) => (
                          <option key={folder.id} value={folder.id}>
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="h-8 px-2 rounded-lg bg-white/5 border border-white/10 text-[11px] text-slate-400 flex items-center truncate">
                        该页暂无文件夹
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tile Size & Color Swatches */}
            <div className="space-y-2">
              {targetType === 'page' && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300/90">图标尺寸</span>
                  <div className="flex items-center gap-1">
                    {SIZE_OPTIONS.map((opt) => {
                      const active = size === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setSize(opt.value)}
                          className={`px-2 py-1 rounded-md text-[11px] border transition-all cursor-pointer ${
                            active
                              ? 'bg-blue-500/25 border-blue-400/70 text-white font-medium'
                              : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-slate-300/90">图标底色</span>
                  <span className="text-[10px] font-mono text-slate-400 uppercase">{bgColor}</span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  {COLOR_SWATCHES.map((swatch) => {
                    const active = bgColor.toLowerCase() === swatch.toLowerCase();
                    return (
                      <button
                        key={swatch}
                        type="button"
                        onClick={() => setBgColor(swatch)}
                        title={swatch}
                        className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform cursor-pointer ${
                          active
                            ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900 scale-110'
                            : 'hover:scale-110 opacity-85 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: swatch }}
                      >
                        {active && <Check className="w-3 h-3 text-white drop-shadow" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {errorMsg && (
              <div className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 border border-rose-400/35 text-[11px] text-rose-200">
                {errorMsg}
              </div>
            )}

            {/* Primary Submit CTA */}
            <button
              type="submit"
              disabled={submitting || (targetType === 'folder' && foldersInCurrentPage.length === 0)}
              className="w-full h-9.5 rounded-xl bg-gradient-to-r from-blue-500 via-indigo-500 to-violet-500 hover:from-blue-400 hover:via-indigo-400 hover:to-violet-400 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在添加...</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>添加到云桌面</span>
                </>
              )}
            </button>
          </form>
        )}

        {/* Footer Quick Actions */}
        <footer className="px-3.5 py-2.5 border-t border-white/10 bg-black/15 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleOpenWebDesk}
            className="flex-1 h-7.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11px] text-slate-200 hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5 text-sky-300" />
            <span>打开云桌面</span>
          </button>
          <button
            type="button"
            onClick={handleOpenOptions}
            className="flex-1 h-7.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11px] text-slate-200 hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-violet-300" />
            <span>服务器设置</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
