import {
  DEFAULT_OFFICIAL_SERVER_URL,
  EXTENSION_STORAGE_KEYS,
  type ExtensionAuthStorageMode,
  getChromeGlobal,
  normalizeExtensionAuthStorageMode,
} from '@webdesk/shared';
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
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ServerConnectionTestResult, testServerConnection } from '@/api/client';
import {
  clearExtensionAuthTokenEverywhere,
  clearExtensionStoredMetadataUser,
  clearLocalAccountPrivacyCaches,
  type ExtensionMetadata,
  type GrantedExtensionPermissionsSnapshot,
  hasExtensionHostPermission,
  isDefaultPermittedServer,
  isNonLoopbackHttpServerUrl,
  isSessionAuthStorageSupported,
  listGrantedExtensionPermissions,
  normalizeServerBaseUrl,
  type OptionalExtensionApiPermission,
  readExtensionAuthTokenAndMode,
  requestServerHostPermission,
  revokeOptionalExtensionPermission,
  revokeOptionalHostOriginPattern,
  revokeRemoteSessionBestEffort,
  runWithTemporaryHostPermission,
  setAuthStorageMode,
  switchServerEndpointWithCleanup,
} from '@/utils/extensionBridge';
import {
  clearCachedPopupServerHealth,
  inspectAuthTokenState,
  openOrFocusWebDeskTab,
} from '../shared/extensionUx.ts';
import {
  isOptionsServerInputDirty,
  validateOptionsServerUrlInput,
} from '../shared/formValidation.ts';

const PRESET_SERVERS = [
  { label: '线上 webdesk.dyos.top', url: DEFAULT_OFFICIAL_SERVER_URL },
  { label: '本机 127.0.0.1:3000', url: 'http://127.0.0.1:3000' },
  { label: '本机 localhost:3000', url: 'http://localhost:3000' },
];

function getChromeSafe(): typeof chrome | null {
  const api = getChromeGlobal<typeof chrome>();
  return api?.runtime?.id ? api : null;
}

export default function OptionsApp() {
  const [serverInput, setServerInput] = useState<string>(DEFAULT_OFFICIAL_SERVER_URL);
  const [savedServerUrl, setSavedServerUrl] = useState<string>(DEFAULT_OFFICIAL_SERVER_URL);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authStorageMode, setAuthStorageModeState] = useState<ExtensionAuthStorageMode>('local');
  const [switchingAuthMode, setSwitchingAuthMode] = useState(false);
  const [authModeNotice, setAuthModeNotice] = useState<string | null>(null);
  const [authModeError, setAuthModeError] = useState<string | null>(null);
  const authStorageModeRef = useRef<ExtensionAuthStorageMode>('local');
  const [meta, setMeta] = useState<ExtensionMetadata | null>(null);
  const [insecureHttpConfirmed, setInsecureHttpConfirmed] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ServerConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [clearingAuth, setClearingAuth] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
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
  const extensionId = chromeApi?.runtime?.id ?? '';
  const manifestVersion = chromeApi?.runtime?.getManifest?.().version ?? '1.0.0';

  const refreshGrantedPermissions = useCallback(async () => {
    setLoadingPermissions(true);
    try {
      const snapshot = await listGrantedExtensionPermissions();
      setGrantedPermissions(snapshot);
    } finally {
      setLoadingPermissions(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (copiedExtIdTimerRef.current !== null) {
        clearTimeout(copiedExtIdTimerRef.current);
        copiedExtIdTimerRef.current = null;
      }
    };
  }, []);

  const draftValidation = validateOptionsServerUrlInput(serverInput);
  const requiresInsecureHttpConfirm = draftValidation.ok
    ? draftValidation.requiresInsecureHttpConfirm
    : false;

  const runConnectionTest = useCallback(async (targetUrl: string) => {
    const validated = validateOptionsServerUrlInput(targetUrl);
    if (!validated.ok) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: validated.error,
      });
      return;
    }

    const clean = validated.url;
    if (!isDefaultPermittedServer(clean)) {
      const hasPerm = await hasExtensionHostPermission(clean);
      if (!hasPerm) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: '尚未授予该服务器地址访问权限，请点击「测试连接」或「保存」一键完成浏览器授权',
        });
        return;
      }
    }
    setTesting(true);
    const res = await testServerConnection(clean);
    setTestResult(res);
    setTesting(false);
  }, []);

  const handleInteractiveTest = async () => {
    setSaveError(null);
    const validated = validateOptionsServerUrlInput(serverInput);
    if (!validated.ok) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: validated.error,
      });
      return;
    }

    const clean = validated.url;
    setTesting(true);
    try {
      // CRITICAL: Invoke `runWithTemporaryHostPermission` with zero preceding `await` so
      // Chrome Transient User Activation is preserved, and any temporary test-only host
      // permission is automatically revoked in `finally`.
      const outcome = await runWithTemporaryHostPermission(
        clean,
        async () => {
          await clearCachedPopupServerHealth();
          return testServerConnection(clean);
        },
        { savedServerUrl },
      );

      if (!outcome.granted) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: outcome.error || '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
        });
        return;
      }

      if (outcome.result) {
        setTestResult(outcome.result);
      }
    } finally {
      setTesting(false);
      void refreshGrantedPermissions();
    }
  };

  useEffect(() => {
    let mounted = true;
    const api = getChromeSafe();

    const load = async () => {
      let currentUrl: string = DEFAULT_OFFICIAL_SERVER_URL;

      if (api?.storage?.local) {
        try {
          const [data, authSnapshot] = await Promise.all([
            api.storage.local.get([EXTENSION_STORAGE_KEYS.SERVER_URL, EXTENSION_STORAGE_KEYS.META]),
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

          const rawMeta = data[EXTENSION_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
          if (rawMeta) {
            setMeta(rawMeta);
          }
        } catch {
          // Ignore read error
        }
      }

      if (!mounted) return;
      setServerInput(currentUrl);
      setSavedServerUrl(currentUrl);
      setInsecureHttpConfirmed(isNonLoopbackHttpServerUrl(currentUrl));
      void runConnectionTest(currentUrl);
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
        setSavedServerUrl((prevSaved) => {
          setServerInput((prevInput) =>
            normalizeServerBaseUrl(prevInput) === normalizeServerBaseUrl(prevSaved)
              ? nextUrl
              : prevInput,
          );
          return nextUrl;
        });
        setInsecureHttpConfirmed(isNonLoopbackHttpServerUrl(nextUrl));
        void runConnectionTest(nextUrl);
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
    };

    api?.storage?.onChanged?.addListener(handleStorageChange);
    return () => {
      mounted = false;
      api?.storage?.onChanged?.removeListener(handleStorageChange);
      api?.permissions?.onAdded?.removeListener(handlePermissionsChanged);
      api?.permissions?.onRemoved?.removeListener(handlePermissionsChanged);
    };
  }, [refreshGrantedPermissions, runConnectionTest]);

  const handleSaveServer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSaveNotice(null);
    setSaveError(null);

    const validated = validateOptionsServerUrlInput(serverInput);
    if (!validated.ok) {
      setSaveError(validated.error);
      return;
    }

    const normalized = validated.url;

    if (validated.requiresInsecureHttpConfirm && !insecureHttpConfirmed) {
      setSaveError(
        '非本机回环的明文 HTTP 地址存在凭证泄露风险，请先勾选下方安全风险确认项后再保存。',
      );
      return;
    }

    // CRITICAL: Request host permission synchronously on submit stack before any `await`
    const permissionPromise = !isDefaultPermittedServer(normalized)
      ? requestServerHostPermission(normalized)
      : Promise.resolve({ granted: true as const });

    setSaving(true);
    try {
      const permOutcome = await permissionPromise;
      if (!permOutcome.granted) {
        setSaveError(
          permOutcome.error || '未授予该服务器域名的访问权限，需允许访问该服务器域名后才能保存。',
        );
        return;
      }

      const switched = await switchServerEndpointWithCleanup(normalized, {
        previousServerUrl: savedServerUrl,
        currentAuthToken: authToken,
      });
      await clearCachedPopupServerHealth();

      if (switched.originChanged) {
        setMeta(switched.clearedMeta);
        setAuthToken(null);
      }

      setServerInput(switched.persistedUrl);
      setSavedServerUrl(switched.persistedUrl);
      setSaveNotice(
        switched.originChanged
          ? '后端服务器地址已切换并同步至所有 WebDesk 标签页；原账号会话已安全退出并回收旧域名权限，请在新服务器重新登录。'
          : '后端服务器地址已保存，已自动同步至所有 WebDesk 标签页',
      );
      void runConnectionTest(switched.persistedUrl);
      void refreshGrantedPermissions();
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefault = async () => {
    if (saving) return;
    setSaveNotice(null);
    setSaveError(null);
    setInsecureHttpConfirmed(false);
    setSaving(true);

    try {
      const switched = await switchServerEndpointWithCleanup(DEFAULT_OFFICIAL_SERVER_URL, {
        previousServerUrl: savedServerUrl,
        currentAuthToken: authToken,
      });
      await clearCachedPopupServerHealth();

      if (switched.originChanged) {
        setMeta(switched.clearedMeta);
        setAuthToken(null);
      }

      setServerInput(switched.persistedUrl);
      setSavedServerUrl(switched.persistedUrl);
      setSaveNotice(
        switched.originChanged
          ? `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})，原服务器会话已安全退出并回收旧自定义域名权限。`
          : `已恢复默认地址 (${DEFAULT_OFFICIAL_SERVER_URL})`,
      );
      void runConnectionTest(switched.persistedUrl);
      void refreshGrantedPermissions();
    } finally {
      setSaving(false);
    }
  };

  const handleClearAuth = async () => {
    if (clearingAuth) return;
    setClearingAuth(true);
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

    try {
      if (oldToken) {
        await revokeRemoteSessionBestEffort(targetServerUrl, oldToken, { timeoutMs: 3000 });
      }
    } finally {
      await clearExtensionAuthTokenEverywhere();
      clearLocalAccountPrivacyCaches({
        clearUserScopedCaches: authStorageModeRef.current === 'session',
      });
      const clearedMeta = await clearExtensionStoredMetadataUser(meta);
      setMeta(clearedMeta);
      setAuthToken(null);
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
      const migrated = await setAuthStorageMode(targetMode);
      authStorageModeRef.current = migrated.mode;
      setAuthStorageModeState(migrated.mode);
      setAuthToken(migrated.token);
      setAuthModeNotice(
        migrated.mode === 'session'
          ? '已开启「关闭浏览器后自动退出」：登录凭证已迁移至内存会话存储，旧本地凭证已清理。'
          : '已切换为「保持登录」：登录凭证已迁移至扩展本地存储，重启浏览器后仍可自动同步。',
      );
    } catch (err) {
      setAuthModeError(
        err instanceof Error && err.message ? err.message : '切换会话存储模式失败，请稍后重试',
      );
    } finally {
      setSwitchingAuthMode(false);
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
    if (!extensionId) return;
    setCopyExtIdError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(extensionId);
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
      setCopyExtIdError('复制到剪贴板失败，请手动选中上方扩展 ID 后复制。');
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
        setPermissionNotice(`已撤销「${label}」(${perm}) 授权；下次使用相关功能时可重新按需申请。`);
      } else {
        setPermissionError(`未能撤销「${label}」(${perm}) 授权，可能已处于未授权状态。`);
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
        setPermissionNotice(`已撤销自定义域名权限：${originPattern}`);
      } else {
        setPermissionError(`未能撤销域名权限：${originPattern}`);
      }
      await refreshGrantedPermissions();
    } finally {
      setRevokingPermissionKey(null);
    }
  };

  const totalPages = meta?.pages?.length ?? 0;
  const totalFolders = meta?.pages?.reduce((sum, p) => sum + (p.folders?.length ?? 0), 0) ?? 0;
  const isDirty = isOptionsServerInputDirty(serverInput, savedServerUrl);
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
              alt="WebDesk 云桌面"
              className="w-12 h-12 rounded-2xl shadow-lg"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-semibold ext-text-primary tracking-tight">
                  WebDesk 云桌面 · 扩展设置
                </h1>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/20 text-blue-300 border border-blue-400/30">
                  MV3 v{manifestVersion}
                </span>
              </div>
              <p className="mt-0.5 text-xs ext-text-secondary">
                配置 Rust 云同步后端地址、管理已授权扩展权限及查看登录同步状态
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenNewTab}
            className="shrink-0 h-9 px-4 rounded-xl bg-gradient-to-r from-blue-500 to-violet-500 hover:from-blue-400 hover:to-violet-400 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/25 transition-all cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>打开 WebDesk 新标签页</span>
          </button>
        </header>

        {/* Section 1: Rust Backend Server Config */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-blue-500/20 border border-blue-400/30 flex items-center justify-center text-blue-300">
                <Server className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">WebDesk Rust 后端地址</h2>
                <p className="text-xs ext-text-muted">
                  云同步、AI 对话代理、天气与壁纸上传接口均连接至此服务器
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSaveServer} className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={serverInput}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setServerInput(nextVal);
                  setInsecureHttpConfirmed(false);
                  setSaveNotice(null);
                  setSaveError(null);
                }}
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
                    <Wifi className="w-3.5 h-3.5 text-sky-300" />
                  )}
                  <span>测试连接</span>
                </button>
                <button
                  type="submit"
                  disabled={saving || (requiresInsecureHttpConfirm && !insecureHttpConfirmed)}
                  className="h-10 px-4 rounded-xl bg-blue-500 hover:bg-blue-400 text-xs font-semibold text-white flex items-center gap-1.5 shadow-md shadow-blue-500/25 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{isDirty ? '保存修改' : '保存'}</span>
                </button>
              </div>
            </div>

            {requiresInsecureHttpConfirm && (
              <div className="rounded-xl p-3.5 bg-amber-500/15 border border-amber-400/40 space-y-2 text-xs text-amber-100">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 mt-0.5" />
                  <div className="space-y-1 leading-relaxed">
                    <div className="font-semibold text-amber-200">
                      安全风险警告：检测到非本机回环的明文 HTTP 服务器地址
                    </div>
                    <p className="text-[11px] text-amber-100/90">
                      在局域网或公网使用未加密的 <code className="font-mono">http://</code>{' '}
                      传输时，您的账号登录凭证（JWT）与第三方 AI
                      密钥可能被中间人嗅探或劫持。强烈建议配置 HTTPS（TLS）反向代理。
                    </p>
                  </div>
                </div>
                <label className="pt-1 flex items-center gap-2 cursor-pointer select-none text-[11px] font-medium text-white">
                  <input
                    type="checkbox"
                    checked={insecureHttpConfirmed}
                    onChange={(e) => {
                      setInsecureHttpConfirmed(e.target.checked);
                      if (e.target.checked) {
                        setSaveError(null);
                      }
                    }}
                    className="rounded accent-amber-400 cursor-pointer"
                  />
                  <span>我知晓明文 HTTP 会暴露登录凭证与 AI 密钥风险</span>
                </label>
              </div>
            )}

            {/* Quick Presets & Restore Default */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="ext-text-muted">快速填入：</span>
                {PRESET_SERVERS.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => {
                      setServerInput(preset.url);
                      setInsecureHttpConfirmed(false);
                      setSaveNotice(null);
                      setSaveError(null);
                    }}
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
                <span>恢复默认 ({DEFAULT_OFFICIAL_SERVER_URL})</span>
              </button>
            </div>
          </form>

          {/* Health Test Result Banner */}
          {testResult && (
            <div
              className={`rounded-xl px-3.5 py-2.5 border flex items-center justify-between gap-3 text-xs ${
                testResult.ok
                  ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-200'
                  : 'bg-rose-500/12 border-rose-400/30 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                )}
                <span className="truncate">
                  {testResult.ok
                    ? `连接正常！Rust 后端运行中${testResult.version ? `（版本 v${testResult.version}）` : ''}`
                    : testResult.error || '无法连接到后端服务器'}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] px-2 py-0.5 rounded-md bg-black/25">
                {testResult.latencyMs} ms
              </span>
            </div>
          )}

          {saveError && (
            <div className="rounded-xl px-3.5 py-2.5 bg-rose-500/15 border border-rose-400/35 text-xs text-rose-200 flex items-center gap-2">
              <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{saveError}</span>
            </div>
          )}

          {saveNotice && (
            <div className="rounded-xl px-3.5 py-2 bg-sky-500/15 border border-sky-400/30 text-xs text-sky-200 flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{saveNotice}</span>
            </div>
          )}

          {/* Extension Runtime ID & Self-Hosted CORS Whitelist Guide */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-medium text-slate-300 shrink-0">
                  当前扩展 ID：
                </span>
                <code className="px-2 py-0.5 rounded-md bg-black/30 border border-white/10 font-mono text-xs text-sky-200 select-all break-all">
                  {extensionId || '非扩展运行时环境'}
                </code>
              </div>

              {extensionId && (
                <button
                  type="button"
                  onClick={() => void handleCopyExtensionId()}
                  className="shrink-0 h-7.5 px-3 rounded-lg ext-btn-subtle text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copiedExtId ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>已复制扩展 ID</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-sky-400" />
                      <span>一键复制扩展 ID</span>
                    </>
                  )}
                </button>
              )}
            </div>
            {copyExtIdError && (
              <p className="text-[11px] text-rose-400 leading-relaxed">{copyExtIdError}</p>
            )}
            <p className="text-[11px] ext-text-muted leading-relaxed">
              自建生产环境后端请将此 ID 加入{' '}
              <code className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-[10px] text-slate-200">
                ALLOWED_EXTENSION_IDS
              </code>{' '}
              环境变量以放行 CORS。
            </p>
          </div>
        </section>

        {/* Section 2: Auth & Sync Metadata */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-violet-500/20 border border-violet-400/30 flex items-center justify-center text-violet-300">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">账号与云同步状态</h2>
                <p className="text-xs ext-text-muted">
                  在 WebDesk 新标签页登录后，JWT 凭证与桌面结构会自动镜像至扩展本地存储
                </p>
              </div>
            </div>

            {authToken && (
              <button
                type="button"
                disabled={clearingAuth}
                onClick={() => void handleClearAuth()}
                className="h-8 px-3 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-xs text-rose-200 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                {clearingAuth ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" />
                )}
                <span>清除登录凭证</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] ext-text-muted">登录状态</div>
                <div className="mt-1 text-sm font-semibold ext-text-primary">
                  {authState === 'valid'
                    ? `已登录：${meta?.user?.nickname || meta?.user?.username || 'WebDesk 用户'}`
                    : authState === 'expired'
                      ? `登录已过期：${meta?.user?.nickname || meta?.user?.username || 'WebDesk 用户'}`
                      : authState === 'invalid'
                        ? '登录凭证无效'
                        : '未登录'}
                </div>
                <div className="mt-0.5 text-[11px] ext-text-muted">
                  {authState === 'valid'
                    ? meta?.user?.username
                      ? `@${meta.user.username} · Bearer Token 已启用`
                      : 'Bearer Token 已就绪'
                    : authState === 'expired'
                      ? '本地登录凭证已过期，请打开 WebDesk 新标签页重新登录以恢复云同步'
                      : authState === 'invalid'
                        ? '检测到畸形或缺少过期时间的凭证，请点击右上角清除凭证后重新登录'
                        : '请在 WebDesk 新标签页右上角登录账号'}
                </div>
              </div>
              <span
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                  authState === 'valid'
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                    : authState === 'expired'
                      ? 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                      : authState === 'invalid'
                        ? 'bg-rose-500/15 border-rose-400/35 text-rose-200'
                        : 'bg-white/5 border-white/10 text-slate-300'
                }`}
              >
                {authState === 'valid'
                  ? '云同步已开启'
                  : authState === 'expired'
                    ? '登录已过期（待重登）'
                    : authState === 'invalid'
                      ? '凭证无效（待重登）'
                      : '本地模式'}
              </span>
            </div>

            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] ext-text-muted">已镜像桌面结构</div>
                <div className="mt-1 text-sm font-semibold ext-text-primary">
                  {totalPages} 个页面 · {totalFolders} 个文件夹
                </div>
                <div className="mt-0.5 text-[11px] ext-text-muted">
                  {meta?.updatedAt
                    ? `最近同步：${new Date(meta.updatedAt).toLocaleString('zh-CN')}`
                    : '打开一次新标签页后将自动同步'}
                </div>
              </div>
              <Cloud className="w-6 h-6 text-sky-400/75 shrink-0" />
            </div>
          </div>

          {/* Session Security Option: Auto-logout on browser close */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300 shrink-0 mt-0.5">
                  <Lock className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold ext-text-primary flex items-center gap-2 flex-wrap">
                    <span>关闭浏览器后自动退出</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                        authStorageMode === 'session'
                          ? 'bg-sky-500/20 border-sky-400/35 text-sky-300'
                          : 'bg-slate-500/10 ext-border-subtle ext-text-secondary'
                      }`}
                    >
                      {authStorageMode === 'session' ? '会话模式 (session)' : '持久模式 (local)'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] ext-text-muted leading-relaxed">
                    {authStorageMode === 'session'
                      ? '已开启：JWT 登录凭证仅存放在内存级会话存储（chrome.storage.session），浏览器完全关闭后自动清除，适合共享或公用电脑。'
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
                  aria-label="关闭浏览器后自动退出"
                  className="sr-only peer"
                />
                <div className="w-10 h-5.5 rounded-full bg-white/15 border border-white/15 peer-checked:bg-sky-500/80 peer-disabled:opacity-50 transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4.5 after:h-4.5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4.5" />
              </label>
            </div>

            {!sessionStorageSupported && chromeApi && (
              <p className="text-[11px] text-amber-200/90">
                当前浏览器运行时未提供 <code className="font-mono">chrome.storage.session</code>
                ，仅支持扩展本地持久存储。
              </p>
            )}

            {authModeError && (
              <div className="rounded-lg px-3 py-2 bg-rose-500/15 border border-rose-400/35 text-[11px] text-rose-200 flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{authModeError}</span>
              </div>
            )}

            {authModeNotice && (
              <div className="rounded-lg px-3 py-2 bg-sky-500/15 border border-sky-400/30 text-[11px] text-sky-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{authModeNotice}</span>
              </div>
            )}
          </div>
        </section>

        {/* Section 3: Authorized Optional Permissions Management */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-400">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold ext-text-primary">已授权权限管理</h2>
                <p className="text-xs ext-text-muted">
                  遵循最小权限原则，可随时查看并一键撤销按需授予的浏览器接口与自定义域名权限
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
              <span>刷新</span>
            </button>
          </div>

          {/* Optional API permissions: bookmarks & management */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              [
                {
                  key: 'bookmarks' as const,
                  title: 'Chrome 书签直读',
                  desc: '允许在「书签导入」窗口读取浏览器原生书签树',
                  icon: Bookmark,
                },
                {
                  key: 'management' as const,
                  title: '浏览器扩展管理',
                  desc: '允许在云桌面内查看、启停或卸载已安装的其他扩展',
                  icon: Puzzle,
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
                      <Icon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span>{item.title}</span>
                      <code className="text-[10px] font-mono ext-text-muted">{item.key}</code>
                    </div>
                    <p className="text-[11px] ext-text-muted leading-relaxed">{item.desc}</p>
                  </div>
                  <div className="shrink-0 flex flex-col items-end gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                        isGranted
                          ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-400'
                          : 'bg-slate-500/10 ext-border-subtle ext-text-muted'
                      }`}
                    >
                      {isGranted ? '已授权' : '未授权'}
                    </span>
                    {isGranted && (
                      <button
                        type="button"
                        disabled={Boolean(revokingPermissionKey)}
                        onClick={() => void handleRevokeApiPermission(item.key, item.title)}
                        className="h-6.5 px-2 rounded-md bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-[11px] text-rose-300 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>撤销</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Custom host permissions */}
          <div className="ext-glass-card rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold ext-text-primary">
                <Globe className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                <span>自定义服务器域名权限</span>
              </div>
              <span className="text-[11px] ext-text-muted">
                官方默认域名 ({DEFAULT_OFFICIAL_SERVER_URL}) 为内置常驻权限
              </span>
            </div>

            {grantedPermissions.customOrigins.length === 0 ? (
              <p className="text-[11px] ext-text-muted">
                当前未授予任何额外的自定义或本机服务器域名权限（测试连接临时授予的权限会在测试完成后自动回收）。
              </p>
            ) : (
              <ul className="space-y-2">
                {grantedPermissions.customOrigins.map((originPattern) => {
                  const isRevoking = revokingPermissionKey === `origin:${originPattern}`;
                  return (
                    <li
                      key={originPattern}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-black/15 border ext-border-subtle"
                    >
                      <code className="text-xs font-mono ext-text-primary break-all">
                        {originPattern}
                      </code>
                      <button
                        type="button"
                        disabled={Boolean(revokingPermissionKey)}
                        onClick={() => void handleRevokeHostOrigin(originPattern)}
                        className="shrink-0 h-7 px-2.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-[11px] text-rose-300 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>撤销域名</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {permissionError && (
              <div className="rounded-lg px-3 py-2 bg-rose-500/15 border border-rose-400/35 text-[11px] text-rose-300 flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{permissionError}</span>
              </div>
            )}

            {permissionNotice && (
              <div className="rounded-lg px-3 py-2 bg-sky-500/15 border border-sky-400/30 text-[11px] text-sky-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{permissionNotice}</span>
              </div>
            )}
          </div>
        </section>

        {/* Section 4: Companion Extension Usage Guide */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-300">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold ext-text-primary">配套扩展使用指南</h2>
              <p className="text-xs ext-text-muted">
                全面解锁浏览器级原生能力，提升日常上网与书签整理效率
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                icon: Cloud,
                title: '接管新标签页',
                desc: '每次新建标签页自动打开 WebDesk 毛玻璃云桌面，支持多屏拖拽、小组件与 Rust 云同步。',
              },
              {
                icon: MousePointerClick,
                title: '弹窗 & 右键一键收藏',
                desc: '点击右上角插件图标可选择目标页面、文件夹、Dock 与尺寸；网页或链接右键亦可直达指定分页或 Dock。',
              },
              {
                icon: Bookmark,
                title: 'Chrome 书签直读（按需授权）',
                desc: '在云桌面的「书签导入」窗口点击读取时按需申请书签权限，无需导出 HTML 文件即可导入本地书签树。',
              },
              {
                icon: Puzzle,
                title: '内置扩展管理（按需授权）',
                desc: '首次打开云桌面「扩展管理」面板时按需申请管理权限，支持一键启停、打开选项页及卸载其他扩展。',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="ext-glass-card rounded-xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold ext-text-primary">
                    <Icon className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed ext-text-secondary">{item.desc}</p>
                </div>
              );
            })}
          </div>

          <div className="ext-glass-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ext-text-secondary">
            <div className="flex items-center gap-2">
              <Keyboard className="w-4 h-4 text-violet-400 shrink-0" />
              <span>全局快捷打开/聚焦云桌面：</span>
              <kbd className="px-2 py-0.5 rounded-md ext-btn-subtle font-mono text-[11px]">
                Alt + Shift + W
              </kbd>
            </div>
            <span className="text-[11px] ext-text-muted">
              可在 chrome://extensions/shortcuts 自定义快捷键
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
