import {
  chromeStorageLocalGet,
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  enqueuePendingBookmark,
  getChromeGlobal,
  ICON_FALLBACK_COLORS,
  type PendingExtensionBookmark,
  pickFallbackColor,
  QUOTA_LIMITS,
} from '@webdesk/shared';
import {
  Check,
  CheckCircle2,
  ExternalLink,
  Folder,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  PanelBottom,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type ServerConnectionTestResult, testServerConnection } from '@/api/client';
import {
  type ExtensionMetadata,
  type ExtensionMetaPage,
  hasExtensionHostPermission,
  normalizeServerBaseUrl,
  readExtensionAuthTokenAndMode,
} from '@/utils/extensionBridge';
import { getFallbackIconText } from '@/utils/layout';
import {
  type AuthTokenState,
  createExtensionBookmarkId,
  getCachedPopupServerHealth,
  hasActiveWebDeskNewTab,
  healStaleActionFeedbackBadge,
  inspectAuthTokenState,
  openOrFocusWebDeskTab,
  setCachedPopupServerHealth,
  syncPendingQueueActionBadge,
} from '../shared/extensionUx.ts';
import {
  type PopupSelectableSize,
  type PopupTargetType,
  validatePopupBookmarkForm,
} from '../shared/formValidation.ts';
import {
  deriveFaviconFromUrl,
  extractWebHostname,
  MAX_FAVICON_URL_LENGTH,
  sanitizeBookmarkFaviconUrl,
  validateAndNormalizeWebUrl,
  validateCustomFaviconUrl,
} from '../shared/urlUtils.ts';

type TargetType = PopupTargetType;
type SelectableSize = PopupSelectableSize;

const SIZE_OPTIONS: { value: SelectableSize; label: string; desc: string }[] = [
  { value: '1x1', label: '1×1', desc: '标准' },
  { value: '2x1', label: '2×1', desc: '宽卡' },
  { value: '2x2', label: '2×2', desc: '大块' },
];

const DEFAULT_FALLBACK_PAGES: ExtensionMetaPage[] = [
  { id: 'page-home', name: '常用主页', folders: [] },
];

function getChromeSafe(): typeof chrome | null {
  const api = getChromeGlobal<typeof chrome>();
  return api?.runtime?.id ? api : null;
}

/**
 * Sanitize a tab `favIconUrl` or manually entered icon URL in a single pass via `@webdesk/shared`'s
 * `sanitizeBookmarkFaviconUrl` (enforcing safe protocols, rejecting `data:image/svg+xml`, capping
 * at `MAX_FAVICON_URL_LENGTH`, and falling back to derived `/favicon.ico`).
 */
function sanitizePopupFavicon(rawIcon: string | undefined | null, pageUrl: string): string {
  return sanitizeBookmarkFaviconUrl(rawIcon, pageUrl, MAX_FAVICON_URL_LENGTH);
}

export default function PopupApp() {
  const titleInputId = useId();
  const urlInputId = useId();
  const customIconInputId = useId();
  const targetTypeLabelId = useId();
  const pageSelectId = useId();
  const folderSelectId = useId();

  const mountedRef = useRef(true);
  const pingRequestSeqRef = useRef(0);

  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [favicon, setFavicon] = useState('');
  const [isFaviconManuallyEdited, setIsFaviconManuallyEdited] = useState(false);
  const [showCustomIconInput, setShowCustomIconInput] = useState(false);
  const [faviconError, setFaviconError] = useState(false);
  const [bgColor, setBgColor] = useState<string>(ICON_FALLBACK_COLORS[0]);
  const [size, setSize] = useState<SelectableSize>('1x1');

  const [targetType, setTargetType] = useState<TargetType>('page');
  const [selectedPageId, setSelectedPageId] = useState<string>('');
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');

  const [serverUrl, setServerUrl] = useState<string>(DEFAULT_OFFICIAL_SERVER_URL);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [meta, setMeta] = useState<ExtensionMetadata | null>(null);
  const [health, setHealth] = useState<ServerConnectionTestResult | null>(null);
  const [hostPermissionMissing, setHostPermissionMissing] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(true);
  const [nonWebTabNotice, setNonWebTabNotice] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [addedInfo, setAddedInfo] = useState<{
    title: string;
    targetLabel: string;
    liveSynced: boolean;
    authState: AuthTokenState;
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

  const foldersInCurrentPage = useMemo(() => currentPage?.folders ?? [], [currentPage]);

  const pingBackend = useCallback(
    async (targetUrl: string, options?: { forceRefresh?: boolean }) => {
      const seq = ++pingRequestSeqRef.current;
      const isStale = () => !mountedRef.current || pingRequestSeqRef.current !== seq;

      // Short-circuit immediately when offline unless the user explicitly clicked manual refresh.
      if (
        !options?.forceRefresh &&
        typeof navigator !== 'undefined' &&
        navigator.onLine === false
      ) {
        if (isStale()) return;
        setHostPermissionMissing(false);
        setHealth({
          ok: false,
          latencyMs: 0,
          error: '当前处于离线状态（本地队列可用）',
        });
        setCheckingHealth(false);
        return;
      }

      const hasPerm = await hasExtensionHostPermission(targetUrl);
      if (isStale()) return;
      if (!hasPerm) {
        setHostPermissionMissing(true);
        setHealth(null);
        setCheckingHealth(false);
        return;
      }
      setHostPermissionMissing(false);

      if (!options?.forceRefresh) {
        const cached = await getCachedPopupServerHealth<ServerConnectionTestResult>(targetUrl);
        if (isStale()) return;
        if (cached) {
          setHealth(cached);
          setCheckingHealth(false);
          return;
        }
      }

      setCheckingHealth(true);
      const result = await testServerConnection(targetUrl);
      if (isStale()) return;
      await setCachedPopupServerHealth(targetUrl, result);
      if (isStale()) return;
      setHealth(result);
      setCheckingHealth(false);
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    const api = getChromeSafe();

    const loadInitialState = async () => {
      // Self-heal stale `'✓'` / `'!'` transient feedback badge if SW suspended before clearing it
      void healStaleActionFeedbackBadge();

      let resolvedServerUrl: string = DEFAULT_OFFICIAL_SERVER_URL;

      if (api?.storage?.local) {
        try {
          const [data, authSnapshot] = await Promise.all([
            chromeStorageLocalGet([EXTENSION_STORAGE_KEYS.META, EXTENSION_STORAGE_KEYS.SERVER_URL]),
            readExtensionAuthTokenAndMode(),
          ]);
          if (!active) return;

          const rawServer = data[EXTENSION_STORAGE_KEYS.SERVER_URL];
          if (typeof rawServer === 'string' && rawServer.trim()) {
            resolvedServerUrl = normalizeServerBaseUrl(rawServer) || DEFAULT_OFFICIAL_SERVER_URL;
          }
          setServerUrl(resolvedServerUrl);
          setAuthToken(authSnapshot.token);

          const rawMeta = data[EXTENSION_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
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
          const validTabUrl = /^https?:\/\//i.test(tabUrl)
            ? validateAndNormalizeWebUrl(tabUrl)
            : null;
          if (validTabUrl) {
            const tabTitle = tab?.title?.trim() || extractWebHostname(validTabUrl);
            setTitle(tabTitle);
            setUrl(validTabUrl);
            setFavicon(sanitizePopupFavicon(tab?.favIconUrl, validTabUrl));
            setIsFaviconManuallyEdited(false);
            setFaviconError(false);
            setBgColor(pickFallbackColor(tabTitle + validTabUrl));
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
      mountedRef.current = false;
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

  const authState = useMemo(() => inspectAuthTokenState(authToken), [authToken]);

  const customIconValidation = useMemo(
    () =>
      isFaviconManuallyEdited
        ? validateCustomFaviconUrl(favicon)
        : { ok: true as const, sanitized: '' },
    [favicon, isFaviconManuallyEdited],
  );

  const previewTitle = title.trim() || (url.trim() ? extractWebHostname(url) : '网页标题');
  const previewMonogram = getFallbackIconText(previewTitle, url);
  const resolvedFavicon = useMemo(() => {
    if (isFaviconManuallyEdited) {
      if (!customIconValidation.ok) return '';
      return customIconValidation.sanitized
        ? sanitizePopupFavicon(customIconValidation.sanitized, url)
        : deriveFaviconFromUrl(url);
    }
    return sanitizePopupFavicon(favicon, url) || deriveFaviconFromUrl(url);
  }, [customIconValidation, favicon, isFaviconManuallyEdited, url]);

  const handleOpenWebDesk = () => {
    void openOrFocusWebDeskTab().finally(() => {
      window.close();
    });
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

    const validated = validatePopupBookmarkForm(
      {
        title,
        url,
        favicon,
        isFaviconManuallyEdited,
        bgColor,
        size,
        targetType,
        targetPageId: currentPage?.id,
        targetFolderId: selectedFolderId,
      },
      sanitizePopupFavicon,
    );
    if (!validated.ok) {
      setErrorMsg(validated.error);
      return;
    }

    const entry: PendingExtensionBookmark = {
      id: createExtensionBookmarkId(),
      title: validated.finalTitle,
      url: validated.normalizedUrl,
      icon: validated.safeIcon || undefined,
      bgColor,
      size: validated.finalSize,
      targetType: validated.targetType,
      targetPageId: validated.targetPageId,
      targetFolderId: validated.targetFolderId,
      createdAt: Date.now(),
    };

    setSubmitting(true);
    try {
      const api = getChromeSafe();
      if (!api?.storage?.local) {
        setErrorMsg('当前非扩展运行时环境，无法写入扩展存储，请在浏览器扩展弹窗中重试');
        return;
      }

      await enqueuePendingBookmark(entry, QUOTA_LIMITS.MAX_PENDING_BOOKMARKS);
      const liveSynced = await hasActiveWebDeskNewTab();
      void syncPendingQueueActionBadge();

      const targetLabel =
        targetType === 'dock'
          ? '底部 Dock'
          : targetType === 'folder'
            ? `${currentPage?.name ?? '桌面'} / ${
                foldersInCurrentPage.find((f) => f.id === selectedFolderId)?.name ?? '文件夹'
              }`
            : (currentPage?.name ?? '桌面主页');

      if (!mountedRef.current) return;
      setAddedInfo({
        title: validated.finalTitle,
        targetLabel,
        liveSynced,
        authState,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const detail = err instanceof Error && err.message ? `（${err.message}）` : '';
      setErrorMsg(`保存失败，扩展存储写入异常，请检查存储空间或权限后重试${detail}`);
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const userDisplay =
    authState === 'valid' ? meta?.user?.nickname || meta?.user?.username || '已登录用户' : null;

  return (
    <div className="w-[360px] p-3 ext-text-primary select-none">
      {/* Main Frosted Glass Container */}
      <div className="ext-glass-panel rounded-2xl overflow-hidden">
        {/* Header */}
        <header className="px-3.5 py-3 border-b ext-border-subtle flex items-center justify-between gap-2 ext-header-bar">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./icons/icon-32.png"
              alt="WebDesk"
              className="w-7 h-7 rounded-lg shadow-md shrink-0"
            />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold tracking-tight ext-text-primary leading-tight truncate">
                WebDesk 云桌面
              </div>
              {hostPermissionMissing ? (
                <button
                  type="button"
                  onClick={handleOpenOptions}
                  title={`自定义后端 ${serverUrl} 尚未获得扩展域名访问权限，点击打开设置页完成授权`}
                  className="mt-0.5 flex items-center gap-1.5 text-[11px] ext-text-amber hover:opacity-100 opacity-90 transition-opacity cursor-pointer"
                >
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500" />
                  <span className="truncate">未授权域名 · 前往设置授权</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void pingBackend(serverUrl, { forceRefresh: true })}
                  title={`Rust 后端: ${serverUrl}${health?.version ? ` (v${health.version})` : ''}\n点击重新检测`}
                  className="mt-0.5 flex items-center gap-1.5 text-[11px] ext-text-secondary hover:opacity-100 opacity-85 transition-opacity cursor-pointer"
                >
                  <span
                    className={`inline-block w-1.5 h-1.5 rounded-full ${
                      checkingHealth
                        ? 'bg-sky-500 animate-pulse'
                        : health?.ok
                          ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]'
                          : 'bg-rose-500'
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
              )}
            </div>
          </div>

          <div
            className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] ${
              authState === 'valid'
                ? 'ext-badge-sky'
                : authState === 'expired'
                  ? 'ext-badge-amber'
                  : authState === 'invalid'
                    ? 'ext-badge-rose'
                    : 'ext-badge-neutral'
            }`}
            title={
              authState === 'valid'
                ? `当前登录账号：${userDisplay}`
                : authState === 'expired'
                  ? '登录已过期（待重登），请打开 WebDesk 新标签页重新登录以恢复云同步'
                  : authState === 'invalid'
                    ? '本地登录凭证无效，请打开 WebDesk 新标签页重新登录以恢复云同步'
                    : '未登录，可在 WebDesk 新标签页登录以开启云同步'
            }
          >
            <User className="w-3 h-3 shrink-0" />
            <span className="max-w-[74px] truncate">
              {authState === 'valid'
                ? userDisplay
                : authState === 'expired'
                  ? '登录已过期'
                  : authState === 'invalid'
                    ? '凭证无效'
                    : '游客模式'}
            </span>
          </div>
        </header>

        {/* Body */}
        {addedInfo ? (
          <div className="p-5 text-center animate-ext-pop">
            <div className="w-12 h-12 mx-auto rounded-2xl ext-badge-emerald flex items-center justify-center shadow-[0_0_24px_rgba(16,185,129,0.22)]">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h2 className="mt-3 text-[15px] font-semibold ext-text-primary">已添加到云桌面</h2>
            <p className="mt-1 text-xs ext-text-secondary truncate px-2">
              「{addedInfo.title}」→ {addedInfo.targetLabel}
            </p>
            <div className="mt-3 px-3 py-2 rounded-xl ext-glass-card text-[11px] ext-text-secondary leading-relaxed">
              {addedInfo.liveSynced
                ? '已实时推送到打开的 WebDesk 新标签页'
                : '已加入待同步队列，打开 WebDesk 新标签页将自动落盘'}
              {addedInfo.authState === 'valid'
                ? '，并自动触发云端同步。'
                : addedInfo.authState === 'expired'
                  ? '，但当前登录已过期（待重登），请在新标签页重新登录后同步云端。'
                  : addedInfo.authState === 'invalid'
                    ? '，但当前本地登录凭证无效，请在新标签页重新登录后同步云端。'
                    : '。'}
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
                className="h-9 px-3 rounded-xl ext-btn-subtle text-xs transition-colors cursor-pointer"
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
                className={`rounded-xl shrink-0 flex items-center justify-center shadow-lg border border-white/25 overflow-hidden transition-all ${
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
                <div className="text-[13px] font-medium ext-text-primary truncate">
                  {previewTitle}
                </div>
                <div className="mt-0.5 text-[11px] ext-text-muted truncate flex items-center gap-1">
                  <Globe className="w-3 h-3 shrink-0 opacity-75" />
                  <span className="truncate">{url.trim() || '请填写要收藏的网址'}</span>
                </div>
              </div>
            </div>

            {nonWebTabNotice && (
              <div className="px-2.5 py-1.5 rounded-lg ext-badge-amber text-[11px] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>当前标签页非普通网页，你可以手动输入标题与网址。</span>
              </div>
            )}

            {/* Title, URL & Optional Custom Icon Inputs */}
            <div className="space-y-2">
              <div>
                <label htmlFor={titleInputId} className="block text-[11px] ext-text-secondary mb-1">
                  网站名称
                </label>
                <input
                  id={titleInputId}
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：GitHub"
                  className="ext-input w-full h-8.5 px-2.5 rounded-lg text-xs"
                  maxLength={60}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor={urlInputId} className="block text-[11px] ext-text-secondary">
                    网页地址
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowCustomIconInput((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[10px] ext-link-accent transition-colors cursor-pointer"
                  >
                    <ImageIcon className="w-2.5 h-2.5" />
                    <span>{showCustomIconInput ? '收起图标地址' : '自定义图标'}</span>
                  </button>
                </div>
                <input
                  id={urlInputId}
                  type="text"
                  value={url}
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setUrl(nextUrl);
                    setFaviconError(false);
                    if (!isFaviconManuallyEdited) {
                      setFavicon(deriveFaviconFromUrl(nextUrl));
                    }
                  }}
                  placeholder="https://example.com"
                  className="ext-input w-full h-8.5 px-2.5 rounded-lg text-xs font-mono"
                />
              </div>

              {showCustomIconInput && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={customIconInputId}
                      className="block text-[11px] ext-text-secondary"
                    >
                      图标地址（可选，留空自动按网址派生）
                    </label>
                    {isFaviconManuallyEdited && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsFaviconManuallyEdited(false);
                          setFavicon(deriveFaviconFromUrl(url));
                          setFaviconError(false);
                        }}
                        className="text-[10px] ext-text-muted hover:opacity-100 opacity-85 transition-opacity cursor-pointer"
                      >
                        恢复自动
                      </button>
                    )}
                  </div>
                  <input
                    id={customIconInputId}
                    type="text"
                    value={isFaviconManuallyEdited ? favicon : ''}
                    onChange={(e) => {
                      const nextIcon = e.target.value;
                      setFaviconError(false);
                      setErrorMsg(null);
                      if (nextIcon.trim()) {
                        setIsFaviconManuallyEdited(true);
                        setFavicon(nextIcon);
                      } else {
                        setIsFaviconManuallyEdited(false);
                        setFavicon(deriveFaviconFromUrl(url));
                      }
                    }}
                    placeholder={deriveFaviconFromUrl(url) || 'https://example.com/favicon.ico'}
                    maxLength={MAX_FAVICON_URL_LENGTH}
                    className={`ext-input w-full h-8 px-2.5 rounded-lg text-[11px] font-mono ${
                      isFaviconManuallyEdited && !customIconValidation.ok
                        ? '!border-rose-500/70'
                        : ''
                    }`}
                  />
                  {isFaviconManuallyEdited && !customIconValidation.ok && (
                    <p className="mt-1 text-[10px] ext-text-rose leading-snug">
                      {customIconValidation.error}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Target Type Segmented Control */}
            <div>
              <span id={targetTypeLabelId} className="block text-[11px] ext-text-secondary mb-1">
                收藏位置
              </span>
              <div
                role="group"
                aria-labelledby={targetTypeLabelId}
                className="grid grid-cols-3 gap-1 p-1 rounded-xl ext-surface-inset"
              >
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
                      aria-pressed={active}
                      onClick={() => {
                        setTargetType(item.id);
                        setErrorMsg(null);
                      }}
                      className={`h-7.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                        active
                          ? 'bg-gradient-to-r from-blue-500 to-indigo-500 text-white shadow'
                          : 'ext-seg-btn'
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
              <div
                className={`grid gap-2 ${targetType === 'folder' ? 'grid-cols-2' : 'grid-cols-1'}`}
              >
                <div>
                  <label
                    htmlFor={pageSelectId}
                    className="block text-[11px] ext-text-secondary mb-1"
                  >
                    目标页面
                  </label>
                  <select
                    id={pageSelectId}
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
                    {foldersInCurrentPage.length > 0 ? (
                      <>
                        <label
                          htmlFor={folderSelectId}
                          className="block text-[11px] ext-text-secondary mb-1"
                        >
                          目标文件夹
                        </label>
                        <select
                          id={folderSelectId}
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
                      </>
                    ) : (
                      <>
                        <span className="block text-[11px] ext-text-secondary mb-1">
                          目标文件夹
                        </span>
                        <div className="h-8 px-2 rounded-lg ext-surface-inset text-[11px] ext-text-muted flex items-center truncate">
                          该页暂无文件夹
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tile Size & Color Swatches */}
            <div className="space-y-2">
              {targetType === 'page' && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] ext-text-secondary">图标尺寸</span>
                  <div className="flex items-center gap-1">
                    {SIZE_OPTIONS.map((opt) => {
                      const active = size === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setSize(opt.value)}
                          className={`px-2 py-1 rounded-md text-[11px] transition-all cursor-pointer ${
                            active ? 'ext-size-pill-active font-medium' : 'ext-size-pill'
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
                  <span className="text-[11px] ext-text-secondary">图标底色</span>
                  <span className="text-[10px] font-mono ext-text-muted uppercase">{bgColor}</span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  {ICON_FALLBACK_COLORS.map((swatch) => {
                    const active = bgColor.toLowerCase() === swatch.toLowerCase();
                    return (
                      <button
                        key={swatch}
                        type="button"
                        onClick={() => setBgColor(swatch)}
                        title={swatch}
                        aria-label={`选择图标底色 ${swatch}`}
                        aria-pressed={active}
                        className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform cursor-pointer ${
                          active
                            ? 'ext-swatch-active scale-110'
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
              <div className="px-2.5 py-1.5 rounded-lg ext-badge-rose text-[11px]">{errorMsg}</div>
            )}

            {/* Primary Submit CTA */}
            <button
              type="submit"
              disabled={
                submitting || (targetType === 'folder' && foldersInCurrentPage.length === 0)
              }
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
        <footer className="px-3.5 py-2.5 border-t ext-border-subtle ext-footer-bar flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleOpenWebDesk}
            className="flex-1 h-7.5 rounded-lg ext-btn-subtle text-[11px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5 ext-text-sky" />
            <span>打开云桌面</span>
          </button>
          <button
            type="button"
            onClick={handleOpenOptions}
            className="flex-1 h-7.5 rounded-lg ext-btn-subtle text-[11px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 ext-text-violet" />
            <span>服务器设置</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
