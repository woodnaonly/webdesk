import { chromeStorageLocalGet, getChromeGlobal } from '@webdesk/shared/chrome';
import {
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  type ExtensionAuthStorageMode,
  type ExtensionMetadata,
  normalizeExtensionAuthStorageMode,
  normalizeExtensionContextMenuEnabled,
} from '@webdesk/shared/contracts';
import { normalizeServerBaseUrl } from '@webdesk/shared/url';
import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Globe,
  Keyboard,
  Languages,
  Layers,
  Loader2,
  Lock,
  LogOut,
  MousePointerClick,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { inspectAuthTokenState, resolveExtensionOriginInfo } from '../shared/authInspect.ts';
import {
  clearExtensionAuthTokenEverywhere,
  clearExtensionStoredMetadataUser,
  clearLocalAccountPrivacyCaches,
  type GrantedExtensionPermissionsSnapshot,
  isSessionAuthStorageSupported,
  listGrantedExtensionPermissions,
  type OptionalExtensionApiPermission,
  readExtensionAuthTokenAndMode,
  revokeOptionalExtensionPermission,
  revokeOptionalHostOriginPattern,
  revokeRemoteSessionBestEffort,
  setAuthStorageMode,
  setExtensionContextMenuEnabled,
} from '../shared/extensionRuntime.ts';
import { useExtensionLocale } from '../shared/i18n.ts';
import { clearCachedPopupServerHealth } from '../shared/popupHealthCache.ts';
import { openOrFocusWebDeskTab } from '../shared/tabFocus.ts';
import { useExtensionTheme } from '../shared/themeSync.ts';
import { useOptionsServerForm } from './useOptionsServerForm.ts';

function getChromeSafe(): typeof chrome | null {
  const api = getChromeGlobal<typeof chrome>();
  return api?.runtime?.id ? api : null;
}

export default function OptionsApp() {
  useExtensionTheme();
  const { locale, isEn, toggleLocale } = useExtensionLocale({
    zh: 'WebDesk 云桌面 - 扩展设置',
    en: 'WebDesk Cloud Desktop - Extension Options',
  });

  const [authToken, setAuthToken] = useState<string | null>(null);
  const authTokenRef = useRef<string | null>(null);
  authTokenRef.current = authToken;

  const [authStorageMode, setAuthStorageModeState] = useState<ExtensionAuthStorageMode>('local');
  const [switchingAuthMode, setSwitchingAuthMode] = useState(false);
  const [authModeNotice, setAuthModeNotice] = useState<string | null>(null);
  const [authModeError, setAuthModeError] = useState<string | null>(null);
  const authStorageModeRef = useRef<ExtensionAuthStorageMode>('local');
  const [contextMenuEnabled, setContextMenuEnabledState] = useState(true);
  const [savingContextMenu, setSavingContextMenu] = useState(false);
  const [contextMenuNotice, setContextMenuNotice] = useState<string | null>(null);
  const [contextMenuError, setContextMenuError] = useState<string | null>(null);
  const [meta, setMeta] = useState<ExtensionMetadata | null>(null);

  const [clearingAuth, setClearingAuth] = useState(false);
  const [confirmingClearAuth, setConfirmingClearAuth] = useState(false);
  const [authClearNotice, setAuthClearNotice] = useState<string | null>(null);
  const [authClearWarning, setAuthClearWarning] = useState<string | null>(null);
  const [copiedExtId, setCopiedExtId] = useState(false);
  const [copyExtIdError, setCopyExtIdError] = useState<string | null>(null);
  const copiedExtIdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [grantedPermissions, setGrantedPermissions] = useState<GrantedExtensionPermissionsSnapshot>(
    {
      permissions: [],
      origins: [],
      customOrigins: [],
    },
  );
  const [loadingPermissions, setLoadingPermissions] = useState(false);
  const [revokingPermissionKey, setRevokingPermissionKey] = useState<string | null>(null);
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  const chromeApi = getChromeSafe();
  const originInfo = resolveExtensionOriginInfo(chromeApi, locale);
  const extensionOriginId = originInfo.originId;
  const manifestVersion =
    chromeApi?.runtime?.getManifest?.().version ??
    (typeof __WEBDESK_APP_VERSION__ !== 'undefined' ? __WEBDESK_APP_VERSION__ : '1.0.0');

  const presetServers = useMemo(
    () => [
      {
        label: isEn ? 'Cloud webdesk.dyos.top' : '线上 webdesk.dyos.top',
        url: DEFAULT_OFFICIAL_SERVER_URL,
      },
      {
        label: isEn ? 'Local 127.0.0.1:3000' : '本机 127.0.0.1:3000',
        url: 'http://127.0.0.1:3000',
      },
      {
        label: isEn ? 'Local localhost:3000' : '本机 localhost:3000',
        url: 'http://localhost:3000',
      },
    ],
    [isEn],
  );

  const refreshGrantedPermissions = useCallback(async () => {
    setLoadingPermissions(true);
    try {
      const snapshot = await listGrantedExtensionPermissions();
      setGrantedPermissions(snapshot);
    } finally {
      setLoadingPermissions(false);
    }
  }, []);

  const passiveTestRef = useRef<(url: string) => Promise<void>>(async () => {});

  const {
    serverInput,
    savedServerUrl,
    insecureHttpConfirmed,
    testing,
    saving,
    testResult,
    noticeMsg: saveNotice,
    errorMsg: saveError,
    requiresInsecureHttpConfirm,
    isDirty,
    canSave,
    setServerInputValue,
    setInsecureHttpConfirmedValue,
    syncExternalServerUrl,
    runPassiveConnectionTest,
    handleTestConnection: handleInteractiveTest,
    handleSaveServer,
    handleResetDefault,
  } = useOptionsServerForm({
    initialServerUrl: DEFAULT_OFFICIAL_SERVER_URL,
    locale,
    getCurrentAuthToken: () => authTokenRef.current,
    onBeforeTest: () => clearCachedPopupServerHealth(),
    onAfterTest: () => {
      void refreshGrantedPermissions();
    },
    onSwitched: (switched) => {
      void clearCachedPopupServerHealth();
      if (switched.originChanged) {
        setMeta(switched.clearedMeta);
        setAuthToken(null);
      }
      void passiveTestRef.current(switched.persistedUrl);
      void refreshGrantedPermissions();
    },
  });

  passiveTestRef.current = runPassiveConnectionTest;

  useEffect(() => {
    return () => {
      if (copiedExtIdTimerRef.current !== null) {
        clearTimeout(copiedExtIdTimerRef.current);
        copiedExtIdTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const api = getChromeSafe();

    const load = async () => {
      let currentUrl: string = DEFAULT_OFFICIAL_SERVER_URL;

      if (api?.storage?.local) {
        try {
          const [data, authSnapshot] = await Promise.all([
            chromeStorageLocalGet([
              EXTENSION_STORAGE_KEYS.SERVER_URL,
              EXTENSION_STORAGE_KEYS.META,
              EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED,
            ]),
            readExtensionAuthTokenAndMode(),
          ]);
          if (!mounted) return;

          const rawUrl = data[EXTENSION_STORAGE_KEYS.SERVER_URL];
          if (typeof rawUrl === 'string' && rawUrl.trim()) {
            currentUrl = normalizeServerBaseUrl(rawUrl) || DEFAULT_OFFICIAL_SERVER_URL;
          }

          authStorageModeRef.current = authSnapshot.mode;
          setAuthStorageModeState(authSnapshot.mode);
          setAuthToken(authSnapshot.token);
          setContextMenuEnabledState(
            normalizeExtensionContextMenuEnabled(data[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]),
          );

          const rawMeta = data[EXTENSION_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
          if (rawMeta) {
            setMeta(rawMeta);
          }
        } catch {
          // Ignore read error
        }
      }

      if (!mounted) return;
      syncExternalServerUrl(currentUrl, { preserveDirtyDraft: false });
      void runPassiveConnectionTest(currentUrl);
    };

    void load();
    void refreshGrantedPermissions();

    const handlePermissionsChanged = () => {
      void refreshGrantedPermissions();
    };
    api?.permissions?.onAdded?.addListener(handlePermissionsChanged);
    api?.permissions?.onRemoved?.addListener(handlePermissionsChanged);

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' && areaName !== 'session') return;

      if (areaName === 'local' && EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE in changes) {
        const nextMode = normalizeExtensionAuthStorageMode(
          changes[EXTENSION_STORAGE_KEYS.AUTH_STORAGE_MODE]?.newValue,
        );
        authStorageModeRef.current = nextMode;
        setAuthStorageModeState(nextMode);
        void readExtensionAuthTokenAndMode().then((snapshot) => {
          if (!mounted) return;
          authStorageModeRef.current = snapshot.mode;
          setAuthStorageModeState(snapshot.mode);
          setAuthToken(snapshot.token);
        });
      }

      if (areaName === 'local' && EXTENSION_STORAGE_KEYS.SERVER_URL in changes) {
        const nextRaw = changes[EXTENSION_STORAGE_KEYS.SERVER_URL]?.newValue;
        const nextUrl =
          typeof nextRaw === 'string' && nextRaw.trim()
            ? normalizeServerBaseUrl(nextRaw) || DEFAULT_OFFICIAL_SERVER_URL
            : DEFAULT_OFFICIAL_SERVER_URL;
        syncExternalServerUrl(nextUrl, { preserveDirtyDraft: true });
        void runPassiveConnectionTest(nextUrl);
      }

      if (EXTENSION_STORAGE_KEYS.AUTH_TOKEN in changes) {
        const ownsTokenArea =
          (authStorageModeRef.current === 'session' && areaName === 'session') ||
          (authStorageModeRef.current === 'local' && areaName === 'local');
        if (ownsTokenArea) {
          const next = changes[EXTENSION_STORAGE_KEYS.AUTH_TOKEN]?.newValue;
          setAuthToken(typeof next === 'string' && next.trim() ? next.trim() : null);
        }
      }

      if (areaName === 'local' && EXTENSION_STORAGE_KEYS.META in changes) {
        const next = changes[EXTENSION_STORAGE_KEYS.META]?.newValue as
          | ExtensionMetadata
          | undefined;
        setMeta(next ?? null);
      }

      if (areaName === 'local' && EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED in changes) {
        const nextEnabled = normalizeExtensionContextMenuEnabled(
          changes[EXTENSION_STORAGE_KEYS.CONTEXT_MENU_ENABLED]?.newValue,
        );
        setContextMenuEnabledState(nextEnabled);
      }
    };

    api?.storage?.onChanged?.addListener(handleStorageChange);
    return () => {
      mounted = false;
      api?.storage?.onChanged?.removeListener(handleStorageChange);
      api?.permissions?.onAdded?.removeListener(handlePermissionsChanged);
      api?.permissions?.onRemoved?.removeListener(handlePermissionsChanged);
    };
  }, [refreshGrantedPermissions, runPassiveConnectionTest, syncExternalServerUrl]);

  const handleClearAuth = async () => {
    if (clearingAuth) return;
    setClearingAuth(true);
    setConfirmingClearAuth(false);
    setAuthClearNotice(null);
    setAuthClearWarning(null);
    const targetServerUrl = normalizeServerBaseUrl(savedServerUrl) || DEFAULT_OFFICIAL_SERVER_URL;

    let oldToken = authToken;
    if (!oldToken) {
      try {
        const authSnapshot = await readExtensionAuthTokenAndMode();
        if (authSnapshot.token) {
          oldToken = authSnapshot.token;
        }
      } catch {
        // Ignore storage read error
      }
    }

    let remoteRevoked = true;
    try {
      if (oldToken) {
        remoteRevoked = await revokeRemoteSessionBestEffort(targetServerUrl, oldToken, {
          timeoutMs: 3000,
        });
      }
    } finally {
      await clearExtensionAuthTokenEverywhere();
      clearLocalAccountPrivacyCaches({
        clearUserScopedCaches: authStorageModeRef.current === 'session',
      });
      const clearedMeta = await clearExtensionStoredMetadataUser(meta);
      setMeta(clearedMeta);
      setAuthToken(null);
      if (oldToken && !remoteRevoked) {
        setAuthClearWarning(
          isEn
            ? 'Local credentials were cleared, but remote session revocation failed (server may be offline). The previous token may remain valid until it expires.'
            : '已清除本地登录凭证，但远端会话撤销请求未成功（后端可能离线或网络受限），原令牌在自然过期前仍可能有效。',
        );
      } else {
        setAuthClearNotice(
          isEn
            ? 'Remote session revoked and local credentials cleared.'
            : '已安全退出远端会话并清除本地登录凭证。',
        );
      }
      setClearingAuth(false);
    }
  };

  const handleToggleAuthStorageMode = async (enableSessionOnly: boolean) => {
    if (switchingAuthMode) return;
    const targetMode: ExtensionAuthStorageMode = enableSessionOnly ? 'session' : 'local';
    setSwitchingAuthMode(true);
    setAuthModeNotice(null);
    setAuthModeError(null);
    try {
      const migrated = await setAuthStorageMode(targetMode, locale);
      authStorageModeRef.current = migrated.mode;
      setAuthStorageModeState(migrated.mode);
      setAuthToken(migrated.token);
      setAuthModeNotice(
        migrated.mode === 'session'
          ? isEn
            ? 'Auto-logout on browser close enabled: credentials moved to in-memory session storage and local caches cleaned.'
            : '已开启「关闭浏览器后自动退出」：登录凭证已迁移至内存会话存储，旧本地凭证已清理。'
          : isEn
            ? 'Persistent login enabled: credentials moved to extension local storage so sync stays active across restarts.'
            : '已切换为「保持登录」：登录凭证已迁移至扩展本地存储，重启浏览器后仍可自动同步。',
      );
    } catch (err) {
      setAuthModeError(
        err instanceof Error && err.message
          ? err.message
          : isEn
            ? 'Failed to switch session storage mode. Please try again.'
            : '切换会话存储模式失败，请稍后重试',
      );
    } finally {
      setSwitchingAuthMode(false);
    }
  };

  const handleToggleContextMenuEnabled = async (nextEnabled: boolean) => {
    if (savingContextMenu) return;
    const prevEnabled = contextMenuEnabled;
    setSavingContextMenu(true);
    setContextMenuNotice(null);
    setContextMenuError(null);
    setContextMenuEnabledState(nextEnabled);
    try {
      const persisted = await setExtensionContextMenuEnabled(nextEnabled);
      setContextMenuEnabledState(persisted);
      setContextMenuNotice(
        persisted
          ? isEn
            ? 'Browser right-click context menu enabled. Page, link, and text clipping actions are active immediately.'
            : '已开启浏览器右键菜单显示：网页收藏、链接收藏与选中文字剪藏入口已立即恢复。'
          : isEn
            ? 'Browser right-click context menu hidden. Toolbar popup and shortcut (Alt + Shift + W) remain available.'
            : '已隐藏浏览器右键菜单中的所有 WebDesk 入口（工具栏弹窗与 Alt + Shift + W 快捷键不受影响）。',
      );
    } catch (err) {
      setContextMenuEnabledState(prevEnabled);
      setContextMenuError(
        err instanceof Error && err.message
          ? err.message
          : isEn
            ? 'Failed to update context menu preference. Please try again.'
            : '更新浏览器右键菜单设置失败，请稍后重试。',
      );
    } finally {
      setSavingContextMenu(false);
    }
  };

  const handleOpenNewTab = () => {
    void openOrFocusWebDeskTab().then((res) => {
      if (res.action === 'fallback') {
        window.open('./newtab.html', '_blank', 'noopener,noreferrer');
      }
    });
  };

  const handleCopyExtensionId = async () => {
    if (!extensionOriginId) return;
    setCopyExtIdError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(extensionOriginId);
      setCopiedExtId(true);
      if (copiedExtIdTimerRef.current !== null) {
        clearTimeout(copiedExtIdTimerRef.current);
      }
      copiedExtIdTimerRef.current = setTimeout(() => {
        copiedExtIdTimerRef.current = null;
        setCopiedExtId(false);
      }, 1800);
    } catch {
      setCopiedExtId(false);
      setCopyExtIdError(
        originInfo.isFirefox
          ? isEn
            ? 'Clipboard copy failed. Please select and copy the Origin UUID above manually.'
            : '复制到剪贴板失败，请手动选中上方 Origin UUID 后复制。'
          : isEn
            ? 'Clipboard copy failed. Please select and copy the Extension ID above manually.'
            : '复制到剪贴板失败，请手动选中上方扩展 ID 后复制。',
      );
    }
  };

  const handleRevokeApiPermission = async (perm: OptionalExtensionApiPermission, label: string) => {
    if (revokingPermissionKey) return;
    setPermissionNotice(null);
    setPermissionError(null);
    setRevokingPermissionKey(`perm:${perm}`);
    try {
      const removed = await revokeOptionalExtensionPermission(perm);
      if (removed) {
        setPermissionNotice(
          isEn
            ? `Revoked "${label}" (${perm}) permission. It can be re-authorized on demand next time.`
            : `已撤销「${label}」(${perm}) 授权；下次使用相关功能时可重新按需申请。`,
        );
      } else {
        setPermissionError(
          isEn
            ? `Could not revoke "${label}" (${perm}) permission (it may already be ungranted).`
            : `未能撤销「${label}」(${perm}) 授权，可能已处于未授权状态。`,
        );
      }
      await refreshGrantedPermissions();
    } finally {
      setRevokingPermissionKey(null);
    }
  };

  const handleRevokeHostOrigin = async (originPattern: string) => {
    if (revokingPermissionKey) return;
    setPermissionNotice(null);
    setPermissionError(null);
    setRevokingPermissionKey(`origin:${originPattern}`);
    try {
      const removed = await revokeOptionalHostOriginPattern(originPattern);
      if (removed) {
        await clearCachedPopupServerHealth();
        setPermissionNotice(
          isEn
            ? `Revoked custom host permission: ${originPattern}`
            : `已撤销自定义域名权限：${originPattern}`,
        );
      } else {
        setPermissionError(
          isEn
            ? `Could not revoke host permission: ${originPattern}`
            : `未能撤销域名权限：${originPattern}`,
        );
      }
      await refreshGrantedPermissions();
    } finally {
      setRevokingPermissionKey(null);
    }
  };

  const totalPages = meta?.pages?.length ?? 0;
  const totalFolders = meta?.pages?.reduce((sum, p) => sum + (p.folders?.length ?? 0), 0) ?? 0;
  const authState = inspectAuthTokenState(authToken);
  const sessionStorageSupported = isSessionAuthStorageSupported();

  return (
    <div className="min-h-screen py-10 px-4 sm:px-6 ext-text-primary">
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Top macOS Window Header */}
        <header className="ext-glass-panel rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src="./icons/icon-128.png"
              alt={isEn ? 'WebDesk Cloud Desktop' : 'WebDesk 云桌面'}
              className="w-12 h-12 rounded-2xl shadow-lg"
            />
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-semibold ext-text-primary tracking-tight">
                  {isEn ? 'WebDesk Cloud Desktop · Extension Options' : 'WebDesk 云桌面 · 扩展设置'}
                </h1>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium ext-badge-blue">
                  MV3 v{manifestVersion}
                </span>
              </div>
              <p className="mt-0.5 text-xs ext-text-secondary">
                {isEn
                  ? 'Configure Rust cloud sync backend, manage granted permissions, and inspect session status'
                  : '配置 Rust 云同步后端地址、管理已授权扩展权限及查看登录同步状态'}
              </p>
            </div>
          </div>

          <div className="shrink-0 flex items-center gap-2">
            <button
              type="button"
              onClick={toggleLocale}
              aria-label={isEn ? '切换为简体中文' : 'Switch to English'}
              title={isEn ? '切换为简体中文' : 'Switch to English'}
              className="h-9 px-3 rounded-xl ext-btn-subtle text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5 ext-text-sky" />
              <span>{isEn ? '中文' : 'EN'}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenNewTab}
              className="h-9 px-4 rounded-xl bg-gradient-to-r from-blue-500 to-violet-500 hover:from-blue-400 hover:to-violet-400 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isEn ? 'Open WebDesk New Tab' : '打开 WebDesk 新标签页'}</span>
            </button>
          </div>
        </header>

        {/* Section 1: Rust Backend Server Config */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl ext-badge-blue flex items-center justify-center">
                <Server className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">
                  {isEn ? 'WebDesk Rust Backend URL' : 'WebDesk Rust 后端地址'}
                </h2>
                <p className="text-xs ext-text-muted">
                  {isEn
                    ? 'Cloud sync, weather, hotlists, translation, and wallpaper uploads connect to this server'
                    : '云同步、天气、热榜、翻译与壁纸上传接口均连接至此服务器'}
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSaveServer} className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                aria-label={
                  isEn ? 'WebDesk Rust Backend Server URL' : 'WebDesk Rust 后端服务器地址'
                }
                value={serverInput}
                onChange={(e) => setServerInputValue(e.target.value)}
                placeholder={DEFAULT_OFFICIAL_SERVER_URL}
                className="ext-input flex-1 h-10 px-3.5 rounded-xl text-sm font-mono"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleInteractiveTest()}
                  disabled={testing}
                  className="h-10 px-3.5 rounded-xl ext-btn-subtle text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wifi className="w-3.5 h-3.5 ext-text-sky" />
                  )}
                  <span>{isEn ? 'Test Connection' : '测试连接'}</span>
                </button>
                <button
                  type="submit"
                  disabled={!canSave}
                  className="h-10 px-4 rounded-xl bg-blue-500 hover:bg-blue-400 text-xs font-semibold text-white flex items-center gap-1.5 shadow-md shadow-blue-500/25 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isDirty ? (isEn ? 'Save Changes' : '保存修改') : isEn ? 'Save' : '保存'}
                  </span>
                </button>
              </div>
            </div>

            {requiresInsecureHttpConfirm && (
              <div className="rounded-xl p-3.5 ext-badge-amber space-y-2 text-xs">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1 leading-relaxed">
                    <div className="font-semibold">
                      {isEn
                        ? 'Security Warning: Plaintext HTTP on a non-loopback server'
                        : '安全风险警告：检测到非本机回环的明文 HTTP 服务器地址'}
                    </div>
                    <p className="text-[11px] opacity-90">
                      {isEn ? (
                        <>
                          Using unencrypted <code className="font-mono">http://</code> over LAN or
                          public networks can expose your JWT credentials and synced configuration
                          to interception. Configuring an HTTPS (TLS) reverse proxy is strongly
                          recommended.
                        </>
                      ) : (
                        <>
                          在局域网或公网使用未加密的 <code className="font-mono">http://</code>{' '}
                          传输时，您的账号登录凭证（JWT）与同步配置可能被中间人嗅探或劫持。强烈建议配置
                          HTTPS（TLS）反向代理。
                        </>
                      )}
                    </p>
                  </div>
                </div>
                <label className="pt-1 flex items-center gap-2 cursor-pointer select-none text-[11px] font-medium ext-text-primary">
                  <input
                    type="checkbox"
                    checked={insecureHttpConfirmed}
                    onChange={(e) => setInsecureHttpConfirmedValue(e.target.checked)}
                    className="rounded accent-amber-500 cursor-pointer"
                  />
                  <span>
                    {isEn
                      ? 'I understand the credential exposure risk of plaintext HTTP'
                      : '我知晓明文 HTTP 会暴露登录凭证风险'}
                  </span>
                </label>
              </div>
            )}

            {/* Quick Presets & Restore Default */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="ext-text-muted">{isEn ? 'Presets:' : '快速填入：'}</span>
                {presetServers.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setServerInputValue(preset.url)}
                    className="px-2.5 py-1 rounded-lg ext-btn-subtle transition-colors cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResetDefault()}
                className="inline-flex items-center gap-1 ext-text-muted hover:opacity-100 opacity-85 transition-opacity cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3 h-3" />
                <span>
                  {isEn
                    ? `Restore Default (${DEFAULT_OFFICIAL_SERVER_URL})`
                    : `恢复默认 (${DEFAULT_OFFICIAL_SERVER_URL})`}
                </span>
              </button>
            </div>
          </form>

          {/* Health Test Result Banner */}
          {testResult && (
            <div
              className={`rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs ${
                testResult.ok ? 'ext-badge-emerald' : 'ext-badge-rose'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">
                  {testResult.ok
                    ? isEn
                      ? `Connected! Rust backend healthy${testResult.version ? ` (v${testResult.version})` : ''}`
                      : `连接正常！Rust 后端运行中${testResult.version ? `（版本 v${testResult.version}）` : ''}`
                    : testResult.error ||
                      (isEn ? 'Unable to reach backend server' : '无法连接到后端服务器')}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] px-2 py-0.5 rounded-md ext-latency-pill">
                {testResult.latencyMs} ms
              </span>
            </div>
          )}

          {saveError && (
            <div className="rounded-xl px-3.5 py-2.5 ext-badge-rose text-xs flex items-center gap-2">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {saveNotice && (
            <div className="rounded-xl px-3.5 py-2 ext-badge-sky text-xs flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{saveNotice}</span>
            </div>
          )}

          {/* Extension Runtime Origin ID & Self-Hosted CORS Whitelist Guide */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-medium ext-text-secondary shrink-0">
                  {originInfo.isFirefox
                    ? isEn
                      ? 'Current Firefox Origin UUID:'
                      : '当前 Firefox Origin UUID：'
                    : isEn
                      ? 'Current Extension ID:'
                      : '当前扩展 ID：'}
                </span>
                <code className="px-2 py-0.5 rounded-md ext-code-pill font-mono text-xs select-all break-all">
                  {extensionOriginId ||
                    (isEn ? 'Non-extension runtime environment' : '非扩展运行时环境')}
                </code>
              </div>

              {extensionOriginId && (
                <button
                  type="button"
                  onClick={() => void handleCopyExtensionId()}
                  className="shrink-0 h-7.5 px-3 rounded-lg ext-btn-subtle text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copiedExtId ? (
                    <>
                      <Check className="w-3.5 h-3.5 ext-text-emerald" />
                      <span>
                        {originInfo.isFirefox
                          ? isEn
                            ? 'Copied Origin UUID'
                            : '已复制 Origin UUID'
                          : isEn
                            ? 'Copied Extension ID'
                            : '已复制扩展 ID'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 ext-text-sky" />
                      <span>
                        {originInfo.isFirefox
                          ? isEn
                            ? 'Copy Origin UUID'
                            : '一键复制 Origin UUID'
                          : isEn
                            ? 'Copy Extension ID'
                            : '一键复制扩展 ID'}
                      </span>
                    </>
                  )}
                </button>
              )}
            </div>
            {copyExtIdError && (
              <p className="text-[11px] ext-text-rose leading-relaxed">{copyExtIdError}</p>
            )}
            <p className="text-[11px] ext-text-muted leading-relaxed">
              {isEn ? (
                <>
                  For self-hosted production backends, add this{' '}
                  {originInfo.isFirefox ? 'Origin UUID' : 'Extension ID'} to{' '}
                  <code className="px-1.5 py-0.5 rounded ext-code-inline font-mono text-[10px]">
                    ALLOWED_EXTENSION_IDS
                  </code>{' '}
                  to allow CORS.
                  {originInfo.isFirefox
                    ? ` Firefox generates a unique per-profile moz-extension:// Origin UUID (distinct from fixed add-on ID${
                        originInfo.usesPerProfileUuid ? ` ${originInfo.runtimeId}` : ''
                      }); update the allowlist after reinstalling or switching profiles.`
                    : ' Chromium browsers use a fixed 32-char Extension ID; Firefox generates a per-profile moz-extension:// Origin UUID shown on its Options page.'}
                </>
              ) : (
                <>
                  自建生产环境后端请将此{originInfo.isFirefox ? ' Origin UUID ' : ' ID '}加入{' '}
                  <code className="px-1.5 py-0.5 rounded ext-code-inline font-mono text-[10px]">
                    ALLOWED_EXTENSION_IDS
                  </code>{' '}
                  环境变量以放行 CORS。
                  {originInfo.isFirefox
                    ? ` Firefox 每次安装/不同配置文件都会为扩展分配独立的 moz-extension:// Origin UUID（与固定附加组件 ID${
                        originInfo.usesPerProfileUuid ? ` ${originInfo.runtimeId}` : ''
                      } 不同），跨设备或重装后需同步更新白名单；Chromium 浏览器则使用固定的 32 位扩展 ID。`
                    : ' Chromium 浏览器使用固定 32 位扩展 ID；若使用 Firefox，每个浏览器配置会生成独立的 moz-extension:// Origin UUID，请以 Firefox 扩展设置页显示的 UUID 为准。'}
                </>
              )}
            </p>
          </div>
        </section>

        {/* Section 2: Auth & Sync Metadata */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl ext-badge-violet flex items-center justify-center">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">
                  {isEn ? 'Account & Cloud Sync Status' : '账号与云同步状态'}
                </h2>
                <p className="text-xs ext-text-muted">
                  {isEn
                    ? 'After signing in on WebDesk New Tab, JWT credentials and desktop pages mirror to extension storage automatically'
                    : '在 WebDesk 新标签页登录后，JWT 凭证与桌面结构会自动镜像至扩展本地存储'}
                </p>
              </div>
            </div>

            {authToken &&
              (confirmingClearAuth ? (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={clearingAuth}
                    onClick={() => void handleClearAuth()}
                    className="h-8 px-3 rounded-lg ext-btn-danger text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {clearingAuth ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <LogOut className="w-3.5 h-3.5" />
                    )}
                    <span>{isEn ? 'Confirm Clear' : '确认清除'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={clearingAuth}
                    onClick={() => setConfirmingClearAuth(false)}
                    className="h-8 px-2.5 rounded-lg ext-btn-subtle text-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isEn ? 'Cancel' : '取消'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={clearingAuth}
                  onClick={() => {
                    setAuthClearNotice(null);
                    setAuthClearWarning(null);
                    setConfirmingClearAuth(true);
                  }}
                  className="h-8 px-3 rounded-lg ext-btn-danger text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {clearingAuth ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogOut className="w-3.5 h-3.5" />
                  )}
                  <span>{isEn ? 'Clear Credentials' : '清除登录凭证'}</span>
                </button>
              ))}
          </div>

          {authClearWarning && (
            <div className="rounded-xl px-3.5 py-2.5 ext-badge-amber text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authClearWarning}</span>
            </div>
          )}

          {authClearNotice && (
            <div className="rounded-xl px-3.5 py-2 ext-badge-sky text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{authClearNotice}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] ext-text-muted">
                  {isEn ? 'Sign-In Status' : '登录状态'}
                </div>
                <div className="mt-1 text-sm font-semibold ext-text-primary">
                  {authState === 'valid'
                    ? isEn
                      ? `Signed in: ${meta?.user?.nickname || meta?.user?.username || 'WebDesk User'}`
                      : `已登录：${meta?.user?.nickname || meta?.user?.username || 'WebDesk 用户'}`
                    : authState === 'expired'
                      ? isEn
                        ? `Session Expired: ${meta?.user?.nickname || meta?.user?.username || 'WebDesk User'}`
                        : `登录已过期：${meta?.user?.nickname || meta?.user?.username || 'WebDesk 用户'}`
                      : authState === 'invalid'
                        ? isEn
                          ? 'Invalid Credential'
                          : '登录凭证无效'
                        : isEn
                          ? 'Not Signed In'
                          : '未登录'}
                </div>
                <div className="mt-0.5 text-[11px] ext-text-muted">
                  {authState === 'valid'
                    ? meta?.user?.username
                      ? `@${meta.user.username} · ${isEn ? 'Bearer Token Active' : 'Bearer Token 已启用'}`
                      : isEn
                        ? 'Bearer Token Ready'
                        : 'Bearer Token 已就绪'
                    : authState === 'expired'
                      ? isEn
                        ? 'Local credential expired. Sign in again on WebDesk New Tab to resume cloud sync.'
                        : '本地登录凭证已过期，请打开 WebDesk 新标签页重新登录以恢复云同步'
                      : authState === 'invalid'
                        ? isEn
                          ? 'Malformed token detected. Clear credentials above and sign in again.'
                          : '检测到畸形或缺少过期时间的凭证，请点击右上角清除凭证后重新登录'
                        : isEn
                          ? 'Sign in from the top-right corner of WebDesk New Tab'
                          : '请在 WebDesk 新标签页右上角登录账号'}
                </div>
              </div>
              <span
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium ${
                  authState === 'valid'
                    ? 'ext-badge-emerald'
                    : authState === 'expired'
                      ? 'ext-badge-amber'
                      : authState === 'invalid'
                        ? 'ext-badge-rose'
                        : 'ext-badge-neutral'
                }`}
              >
                {authState === 'valid'
                  ? isEn
                    ? 'Cloud Sync On'
                    : '云同步已开启'
                  : authState === 'expired'
                    ? isEn
                      ? 'Expired'
                      : '登录已过期（待重登）'
                    : authState === 'invalid'
                      ? isEn
                        ? 'Invalid'
                        : '凭证无效（待重登）'
                      : isEn
                        ? 'Local Mode'
                        : '本地模式'}
              </span>
            </div>

            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] ext-text-muted">
                  {isEn ? 'Mirrored Desktop Structure' : '已镜像桌面结构'}
                </div>
                <div className="mt-1 text-sm font-semibold ext-text-primary">
                  {isEn
                    ? `${totalPages} pages · ${totalFolders} folders`
                    : `${totalPages} 个页面 · ${totalFolders} 个文件夹`}
                </div>
                <div className="mt-0.5 text-[11px] ext-text-muted">
                  {meta?.updatedAt
                    ? isEn
                      ? `Last synced: ${new Date(meta.updatedAt).toLocaleString('en-US')}`
                      : `最近同步：${new Date(meta.updatedAt).toLocaleString('zh-CN')}`
                    : isEn
                      ? 'Syncs automatically after opening a New Tab'
                      : '打开一次新标签页后将自动同步'}
                </div>
              </div>
              <Cloud className="w-6 h-6 ext-text-sky opacity-80 shrink-0" />
            </div>
          </div>

          {/* Session Security Option: Auto-logout on browser close */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg ext-badge-sky flex items-center justify-center shrink-0 mt-0.5">
                  <Lock className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold ext-text-primary flex items-center gap-2 flex-wrap">
                    <span>{isEn ? 'Auto-logout on browser close' : '关闭浏览器后自动退出'}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        authStorageMode === 'session' ? 'ext-badge-sky' : 'ext-badge-neutral'
                      }`}
                    >
                      {authStorageMode === 'session'
                        ? isEn
                          ? 'Session mode (session)'
                          : '会话模式 (session)'
                        : isEn
                          ? 'Persistent mode (local)'
                          : '持久模式 (local)'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] ext-text-muted leading-relaxed">
                    {authStorageMode === 'session'
                      ? isEn
                        ? 'Enabled: JWT credentials are stored only in in-memory chrome.storage.session and wiped automatically when the browser closes (ideal for shared devices).'
                        : '已开启：JWT 登录凭证仅存放在内存级会话存储（chrome.storage.session），浏览器完全关闭后自动清除，适合共享或公用电脑。'
                      : isEn
                        ? 'Off by default: JWT credentials persist in extension local storage so you stay signed in across browser restarts.'
                        : '默认关闭：JWT 登录凭证保存在扩展本地存储（chrome.storage.local），重启浏览器后保持已登录状态。'}
                  </p>
                </div>
              </div>

              <label className="relative inline-flex items-center shrink-0 cursor-pointer select-none mt-0.5">
                <input
                  type="checkbox"
                  checked={authStorageMode === 'session'}
                  disabled={
                    switchingAuthMode || (!sessionStorageSupported && authStorageMode !== 'session')
                  }
                  onChange={(e) => void handleToggleAuthStorageMode(e.target.checked)}
                  aria-label={isEn ? 'Auto-logout on browser close' : '关闭浏览器后自动退出'}
                  className="sr-only peer"
                />
                <div className="w-10 h-5.5 rounded-full ext-toggle-track peer-checked:bg-sky-500 peer-checked:border-sky-500 peer-disabled:opacity-50 transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4.5 after:h-4.5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4.5" />
              </label>
            </div>

            {!sessionStorageSupported && chromeApi && (
              <p className="text-[11px] ext-text-amber">
                {isEn ? (
                  <>
                    This browser runtime does not expose{' '}
                    <code className="font-mono">chrome.storage.session</code>; only persistent local
                    storage is supported.
                  </>
                ) : (
                  <>
                    当前浏览器运行时未提供 <code className="font-mono">chrome.storage.session</code>
                    ，仅支持扩展本地持久存储。
                  </>
                )}
              </p>
            )}

            {authModeError && (
              <div className="rounded-lg px-3 py-2 ext-badge-rose text-[11px] flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{authModeError}</span>
              </div>
            )}

            {authModeNotice && (
              <div className="rounded-lg px-3 py-2 ext-badge-sky text-[11px] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{authModeNotice}</span>
              </div>
            )}
          </div>
        </section>

        {/* Browser Context Menu Preference */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl ext-badge-sky flex items-center justify-center shrink-0 mt-0.5">
                <MousePointerClick className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold ext-text-primary flex items-center gap-2 flex-wrap">
                  <h2>
                    {isEn
                      ? 'Show WebDesk in browser context menu'
                      : '在浏览器右键菜单中显示 WebDesk'}
                  </h2>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                      contextMenuEnabled ? 'ext-badge-emerald' : 'ext-badge-neutral'
                    }`}
                  >
                    {contextMenuEnabled
                      ? isEn
                        ? 'Visible'
                        : '已显示'
                      : isEn
                        ? 'Hidden'
                        : '已隐藏'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs ext-text-muted leading-relaxed">
                  {isEn
                    ? 'Controls whether WebDesk appears in Chrome / Edge / Firefox right-click menus (bookmark page, bookmark link, and clip selected text to Note or To-Do). Syncs in real time with WebDesk Settings.'
                    : '控制是否在 Chrome / Edge / Firefox 鼠标右键菜单中显示「添加到云桌面」「收藏此链接」及「剪藏选中文字到便签/待办」入口，并与云桌面内设置实时同步。'}
                </p>
              </div>
            </div>

            <label className="relative inline-flex items-center shrink-0 cursor-pointer select-none mt-1">
              <input
                type="checkbox"
                checked={contextMenuEnabled}
                disabled={savingContextMenu}
                onChange={(e) => void handleToggleContextMenuEnabled(e.target.checked)}
                aria-label={
                  isEn ? 'Show WebDesk in browser context menu' : '在浏览器右键菜单中显示 WebDesk'
                }
                className="sr-only peer"
              />
              <div className="w-10 h-5.5 rounded-full ext-toggle-track peer-checked:bg-sky-500 peer-checked:border-sky-500 peer-disabled:opacity-50 transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4.5 after:h-4.5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4.5" />
            </label>
          </div>

          {contextMenuError && (
            <div className="rounded-lg px-3 py-2 ext-badge-rose text-[11px] flex items-center gap-1.5">
              <XCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{contextMenuError}</span>
            </div>
          )}

          {contextMenuNotice && (
            <div className="rounded-lg px-3 py-2 ext-badge-sky text-[11px] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{contextMenuNotice}</span>
            </div>
          )}
        </section>

        {/* Section 3: Authorized Optional Permissions Management */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl ext-badge-amber flex items-center justify-center">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">
                  {isEn ? 'Granted Permissions' : '已授权权限管理'}
                </h2>
                <p className="text-xs ext-text-muted">
                  {isEn
                    ? 'Following least-privilege principles, review or revoke on-demand browser APIs and custom host permissions anytime'
                    : '遵循最小权限原则，可随时查看并一键撤销按需授予的浏览器接口与自定义域名权限'}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={loadingPermissions}
              onClick={() => void refreshGrantedPermissions()}
              className="h-8 px-3 rounded-lg ext-btn-subtle text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingPermissions ? 'animate-spin' : ''}`} />
              <span>{isEn ? 'Refresh' : '刷新'}</span>
            </button>
          </div>

          {/* Optional API permissions: bookmarks, management & tabs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              [
                {
                  key: 'bookmarks' as const,
                  title: isEn ? 'Browser Bookmarks Import' : '浏览器书签直读',
                  desc: isEn
                    ? 'Allows reading your native browser bookmark tree inside the Bookmark Import modal'
                    : '允许在「书签导入」窗口读取浏览器原生书签树',
                  icon: Bookmark,
                },
                {
                  key: 'management' as const,
                  title: isEn ? 'Browser Extensions Manager' : '浏览器扩展管理',
                  desc: isEn
                    ? 'Allows viewing, toggling, or uninstalling other installed browser extensions from the desktop'
                    : '允许在云桌面内查看、启停或卸载已安装的其他浏览器扩展',
                  icon: Puzzle,
                },
                {
                  key: 'tabs' as const,
                  title: isEn ? 'Save Current Window Tabs' : '本窗标签页一键收纳',
                  desc: isEn
                    ? 'Allows reading open http(s) tabs in the current window when using Save Window Tabs in the popup'
                    : '仅在弹窗使用「收纳本窗标签页」时读取当前窗口的网页标签以批量存为桌面文件夹',
                  icon: Layers,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isGranted = grantedPermissions.permissions.includes(item.key);
              const isRevoking = revokingPermissionKey === `perm:${item.key}`;
              return (
                <div
                  key={item.key}
                  className="ext-glass-card rounded-xl p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs font-semibold ext-text-primary">
                      <Icon className="w-3.5 h-3.5 ext-text-sky shrink-0" />
                      <span>{item.title}</span>
                      <code className="text-[10px] font-mono ext-text-muted">{item.key}</code>
                    </div>
                    <p className="text-[11px] ext-text-muted leading-relaxed">{item.desc}</p>
                  </div>
                  <div className="shrink-0 flex flex-col items-end gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                        isGranted ? 'ext-badge-emerald' : 'ext-badge-neutral'
                      }`}
                    >
                      {isGranted ? (isEn ? 'Granted' : '已授权') : isEn ? 'Not Granted' : '未授权'}
                    </span>
                    {isGranted && (
                      <button
                        type="button"
                        disabled={Boolean(revokingPermissionKey)}
                        onClick={() => void handleRevokeApiPermission(item.key, item.title)}
                        className="h-6.5 px-2 rounded-md ext-btn-danger text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>{isEn ? 'Revoke' : '撤销'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Custom host permissions */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-semibold ext-text-primary">
                <Globe className="w-3.5 h-3.5 ext-text-violet shrink-0" />
                <span>{isEn ? 'Custom Server Host Permissions' : '自定义服务器域名权限'}</span>
              </div>
              <span className="text-[11px] ext-text-muted">
                {isEn
                  ? `Default official origin (${DEFAULT_OFFICIAL_SERVER_URL}) is built in`
                  : `官方默认域名 (${DEFAULT_OFFICIAL_SERVER_URL}) 为内置常驻权限`}
              </span>
            </div>

            {grantedPermissions.customOrigins.length === 0 ? (
              <p className="text-[11px] ext-text-muted">
                {isEn
                  ? 'No extra custom or local server host permissions granted (temporary permissions granted for Test Connection are revoked automatically).'
                  : '当前未授予任何额外的自定义或本机服务器域名权限（测试连接临时授予的权限会在测试完成后自动回收）。'}
              </p>
            ) : (
              <ul className="space-y-2">
                {grantedPermissions.customOrigins.map((originPattern) => {
                  const isRevoking = revokingPermissionKey === `origin:${originPattern}`;
                  return (
                    <li
                      key={originPattern}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg ext-surface-inset"
                    >
                      <code className="text-xs font-mono ext-text-primary break-all">
                        {originPattern}
                      </code>
                      <button
                        type="button"
                        disabled={Boolean(revokingPermissionKey)}
                        onClick={() => void handleRevokeHostOrigin(originPattern)}
                        className="shrink-0 h-7 px-2.5 rounded-md ext-btn-danger text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>{isEn ? 'Revoke Host' : '撤销域名'}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {permissionError && (
              <div className="rounded-lg px-3 py-2 ext-badge-rose text-[11px] flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{permissionError}</span>
              </div>
            )}

            {permissionNotice && (
              <div className="rounded-lg px-3 py-2 ext-badge-sky text-[11px] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{permissionNotice}</span>
              </div>
            )}
          </div>
        </section>

        {/* Section 4: Companion Extension Usage Guide */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl ext-badge-sky flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold ext-text-primary">
                {isEn ? 'Companion Extension Guide' : '配套扩展使用指南'}
              </h2>
              <p className="text-xs ext-text-muted">
                {isEn
                  ? 'Unlock native browser capabilities for effortless bookmarking and desktop organization'
                  : '全面解锁浏览器级原生能力，提升日常上网与书签整理效率'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                icon: Cloud,
                title: isEn ? 'New Tab Takeover' : '接管新标签页',
                desc: isEn
                  ? 'Every new tab opens WebDesk frosted-glass cloud desktop with multi-page drag-and-drop, widgets, and optional Rust cloud sync.'
                  : '每次新建标签页自动打开 WebDesk 毛玻璃云桌面，支持多屏拖拽、小组件与 Rust 云同步。',
              },
              {
                icon: MousePointerClick,
                title: isEn ? 'Popup & Context Menu Bookmarking' : '弹窗 & 右键一键收藏',
                desc: isEn
                  ? 'Click the toolbar icon to pick a page, folder, Dock, and tile size—or right-click any page/link to save directly.'
                  : '点击右上角插件图标可选择目标页面、文件夹、Dock 与尺寸；网页或链接右键亦可直达指定分页或 Dock。',
              },
              {
                icon: Bookmark,
                title: isEn ? 'Browser Bookmarks Import (On-Demand)' : '浏览器书签直读（按需授权）',
                desc: isEn
                  ? 'Requests bookmarks permission only when you click import, letting you browse and import native browser bookmarks without exporting HTML.'
                  : '在云桌面的「书签导入」窗口点击读取时按需申请浏览器书签权限，无需导出 HTML 文件即可导入本地书签树。',
              },
              {
                icon: Puzzle,
                title: isEn
                  ? 'Built-In Browser Extensions Manager (On-Demand)'
                  : '浏览器扩展管理（按需授权）',
                desc: isEn
                  ? 'Requests management permission only when you open the panel, allowing one-click enable/disable, options launch, or uninstall.'
                  : '首次打开云桌面「浏览器扩展管理」面板时按需申请管理权限，支持一键启停、打开选项页及卸载其他扩展。',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="ext-glass-card rounded-xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold ext-text-primary">
                    <Icon className="w-4 h-4 ext-text-sky shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed ext-text-secondary">{item.desc}</p>
                </div>
              );
            })}
          </div>

          <div className="ext-glass-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ext-text-secondary">
            <div className="flex items-center gap-2">
              <Keyboard className="w-4 h-4 ext-text-violet shrink-0" />
              <span>
                {isEn ? 'Global shortcut to open/focus WebDesk:' : '全局快捷打开/聚焦云桌面：'}
              </span>
              <kbd className="px-2 py-0.5 rounded-md ext-btn-subtle font-mono text-[11px]">
                Alt + Shift + W
              </kbd>
            </div>
            <span className="text-[11px] ext-text-muted">{originInfo.shortcutGuideText}</span>
          </div>
        </section>
      </div>
    </div>
  );
}
