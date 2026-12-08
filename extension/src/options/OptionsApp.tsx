import { useCallback, useEffect, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Cloud,
  ExternalLink,
  Keyboard,
  Loader2,
  LogOut,
  MousePointerClick,
  Puzzle,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_EXT_SERVER_URL,
  EXT_STORAGE_KEYS,
  ensureExtensionHostPermission,
  normalizeServerBaseUrl,
  setServerBaseUrl,
  type ExtensionMetadata,
} from '@/utils/extensionBridge';
import { testServerConnection, type ServerConnectionTestResult } from '@/api/client';

const PRESET_SERVERS = [
  { label: '线上 webdesk.dyos.top', url: 'https://webdesk.dyos.top' },
  { label: '本机 127.0.0.1:3000', url: 'http://127.0.0.1:3000' },
  { label: '本机 localhost:3000', url: 'http://localhost:3000' },
];

function getChromeSafe(): typeof chrome | null {
  if (typeof chrome !== 'undefined' && chrome?.runtime?.id) {
    return chrome;
  }
  return null;
}

function extractServerOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return normalizeServerBaseUrl(rawUrl).toLowerCase();
  }
}

function isDefaultPermittedServer(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' && parsed.hostname === 'webdesk.dyos.top') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export default function OptionsApp() {
  const [serverInput, setServerInput] = useState(DEFAULT_EXT_SERVER_URL);
  const [savedServerUrl, setSavedServerUrl] = useState(DEFAULT_EXT_SERVER_URL);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [meta, setMeta] = useState<ExtensionMetadata | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ServerConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const runConnectionTest = useCallback(async (targetUrl: string, interactive = false) => {
    const clean = normalizeServerBaseUrl(targetUrl) || DEFAULT_EXT_SERVER_URL;
    if (interactive && !isDefaultPermittedServer(clean)) {
      const granted = await ensureExtensionHostPermission(clean);
      if (!granted) {
        setTestResult({
          ok: false,
          latencyMs: 0,
          error: '未授予该服务器域名的访问权限，请在权限弹窗中点击「允许」后再试',
        });
        return;
      }
    }
    setTesting(true);
    const res = await testServerConnection(clean);
    setTestResult(res);
    setTesting(false);
  }, []);

  useEffect(() => {
    let mounted = true;
    const api = getChromeSafe();

    const load = async () => {
      let currentUrl = DEFAULT_EXT_SERVER_URL;

      if (api?.storage?.local) {
        try {
          const data = await api.storage.local.get([
            EXT_STORAGE_KEYS.SERVER_URL,
            EXT_STORAGE_KEYS.AUTH_TOKEN,
            EXT_STORAGE_KEYS.META,
          ]);
          if (!mounted) return;

          const rawUrl = data[EXT_STORAGE_KEYS.SERVER_URL];
          if (typeof rawUrl === 'string' && rawUrl.trim()) {
            currentUrl = normalizeServerBaseUrl(rawUrl);
          }

          const rawToken = data[EXT_STORAGE_KEYS.AUTH_TOKEN];
          setAuthToken(typeof rawToken === 'string' && rawToken.trim() ? rawToken.trim() : null);

          const rawMeta = data[EXT_STORAGE_KEYS.META] as ExtensionMetadata | undefined;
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
      void runConnectionTest(currentUrl);
    };

    void load();

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (EXT_STORAGE_KEYS.AUTH_TOKEN in changes) {
        const next = changes[EXT_STORAGE_KEYS.AUTH_TOKEN]?.newValue;
        setAuthToken(typeof next === 'string' && next.trim() ? next.trim() : null);
      }
      if (EXT_STORAGE_KEYS.META in changes) {
        const next = changes[EXT_STORAGE_KEYS.META]?.newValue as ExtensionMetadata | undefined;
        setMeta(next ?? null);
      }
    };

    api?.storage?.onChanged?.addListener(handleStorageChange);
    return () => {
      mounted = false;
      api?.storage?.onChanged?.removeListener(handleStorageChange);
    };
  }, [runConnectionTest]);

  const handleSaveServer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const normalized = normalizeServerBaseUrl(serverInput) || DEFAULT_EXT_SERVER_URL;
    setSaveNotice(null);
    setSaveError(null);

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalized);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        setSaveError('服务器地址仅支持 http:// 或 https:// 协议');
        return;
      }
    } catch {
      setSaveError('请输入有效的服务器地址（例如 https://webdesk.dyos.top）');
      return;
    }

    setSaving(true);
    try {
      if (!isDefaultPermittedServer(normalized)) {
        const granted = await ensureExtensionHostPermission(normalized);
        if (!granted) {
          setSaveError('未授予该服务器域名的访问权限，需允许访问该服务器域名后才能保存。');
          return;
        }
      }

      const domainChanged =
        extractServerOrigin(normalized) !== extractServerOrigin(savedServerUrl);

      setServerBaseUrl(normalized);

      const api = getChromeSafe();
      if (api?.storage?.local) {
        await api.storage.local.set({ [EXT_STORAGE_KEYS.SERVER_URL]: normalized });
        if (domainChanged) {
          await api.storage.local.remove(EXT_STORAGE_KEYS.AUTH_TOKEN);
        }
      }

      if (domainChanged) {
        setAuthToken(null);
      }

      setServerInput(normalized);
      setSavedServerUrl(normalized);
      setSaveNotice(
        domainChanged
          ? '后端服务器地址已切换并同步至所有 WebDesk 标签页；原账号会话已安全退出，请在新服务器重新登录。'
          : '后端服务器地址已保存，已自动同步至所有 WebDesk 标签页',
      );
      void runConnectionTest(normalized);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefault = () => {
    setServerInput(DEFAULT_EXT_SERVER_URL);
    setSaveNotice(null);
    setSaveError(null);
  };

  const handleClearAuth = async () => {
    const api = getChromeSafe();
    if (api?.storage?.local) {
      await api.storage.local.remove(EXT_STORAGE_KEYS.AUTH_TOKEN);
    }
    try {
      window.localStorage.removeItem(EXT_STORAGE_KEYS.AUTH_TOKEN);
    } catch {
      // ignore
    }
    setAuthToken(null);
  };

  const handleOpenNewTab = () => {
    const api = getChromeSafe();
    if (api?.tabs?.create) {
      void api.tabs.create({ url: 'chrome://newtab' });
    } else {
      window.open('./newtab.html', '_blank', 'noopener,noreferrer');
    }
  };

  const totalPages = meta?.pages?.length ?? 0;
  const totalFolders =
    meta?.pages?.reduce((sum, p) => sum + (p.folders?.length ?? 0), 0) ?? 0;
  const isDirty = normalizeServerBaseUrl(serverInput) !== normalizeServerBaseUrl(savedServerUrl);

  return (
    <div className="min-h-screen py-10 px-4 sm:px-6 text-slate-100">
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
                <h1 className="text-lg font-semibold text-white tracking-tight">
                  WebDesk 云桌面 · 扩展设置
                </h1>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/20 text-blue-200 border border-blue-400/30">
                  MV3 v1.0.0
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-300">
                配置 Rust 云同步后端地址、查看登录同步状态及浏览器扩展快捷用法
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
                <h2 className="text-sm font-semibold text-white">WebDesk Rust 后端地址</h2>
                <p className="text-xs text-slate-400">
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
                  setServerInput(e.target.value);
                  setSaveNotice(null);
                  setSaveError(null);
                }}
                placeholder={DEFAULT_EXT_SERVER_URL}
                className="ext-input flex-1 h-10 px-3.5 rounded-xl text-sm font-mono"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runConnectionTest(serverInput, true)}
                  disabled={testing}
                  className="h-10 px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/14 text-xs font-medium text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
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
                  disabled={saving}
                  className="h-10 px-4 rounded-xl bg-blue-500 hover:bg-blue-400 text-xs font-semibold text-white flex items-center gap-1.5 shadow-md shadow-blue-500/25 transition-colors cursor-pointer disabled:opacity-50"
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

            {/* Quick Presets & Restore Default */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">快速填入：</span>
                {PRESET_SERVERS.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => {
                      setServerInput(preset.url);
                      setSaveNotice(null);
                      setSaveError(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition-colors cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handleResetDefault}
                className="inline-flex items-center gap-1 text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>恢复默认 ({DEFAULT_EXT_SERVER_URL})</span>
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
        </section>

        {/* Section 2: Auth & Sync Metadata */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-violet-500/20 border border-violet-400/30 flex items-center justify-center text-violet-300">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-white">账号与云同步状态</h2>
                <p className="text-xs text-slate-400">
                  在 WebDesk 新标签页登录后，JWT 凭证与桌面结构会自动镜像至扩展本地存储
                </p>
              </div>
            </div>

            {authToken && (
              <button
                type="button"
                onClick={() => void handleClearAuth()}
                className="h-8 px-3 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-xs text-rose-200 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>清除登录凭证</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] text-slate-400">登录状态</div>
                <div className="mt-1 text-sm font-semibold text-white">
                  {authToken
                    ? `已登录：${meta?.user?.nickname || meta?.user?.username || 'WebDesk 用户'}`
                    : '未登录'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {authToken
                    ? meta?.user?.username
                      ? `@${meta.user.username} · Bearer Token 已启用`
                      : 'Bearer Token 已就绪'
                    : '请在 WebDesk 新标签页右上角登录账号'}
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                  authToken
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                    : 'bg-white/5 border-white/10 text-slate-300'
                }`}
              >
                {authToken ? '云同步已开启' : '本地模式'}
              </span>
            </div>

            <div className="ext-glass-card rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] text-slate-400">已镜像桌面结构</div>
                <div className="mt-1 text-sm font-semibold text-white">
                  {totalPages} 个页面 · {totalFolders} 个文件夹
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {meta?.updatedAt
                    ? `最近同步：${new Date(meta.updatedAt).toLocaleString('zh-CN')}`
                    : '打开一次新标签页后将自动同步'}
                </div>
              </div>
              <Cloud className="w-6 h-6 text-sky-400/75 shrink-0" />
            </div>
          </div>
        </section>

        {/* Section 3: Companion Extension Usage Guide */}
        <section className="ext-glass-panel rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-300">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">配套扩展使用指南</h2>
              <p className="text-xs text-slate-400">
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
                desc: '点击右上角插件图标可选择目标页面、文件夹、Dock 与尺寸；网页或链接右键亦可一键收藏。',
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
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Icon className="w-4 h-4 text-sky-300 shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-300/90">{item.desc}</p>
                </div>
              );
            })}
          </div>

          <div className="ext-glass-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
            <div className="flex items-center gap-2">
              <Keyboard className="w-4 h-4 text-violet-300 shrink-0" />
              <span>全局快捷打开云桌面：</span>
              <kbd className="px-2 py-0.5 rounded-md bg-white/10 border border-white/20 font-mono text-[11px] text-white">
                Alt + Shift + W
              </kbd>
            </div>
            <span className="text-[11px] text-slate-400">
              可在 chrome://extensions/shortcuts 自定义快捷键
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
