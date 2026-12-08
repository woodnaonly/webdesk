import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ExternalLink,
  Search,
  PanelBottom,
  LayoutGrid,
  Clock,
  Image as ImageIcon,
  Layers,
  CloudUpload,
  RotateCcw,
  Info,
  User,
  LogIn,
  RefreshCw,
  Download,
  Upload,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Sun,
  Moon,
  Monitor,
  Sunrise,
  BookOpen,
  Sparkles,
  Check,
  Loader2,
  HardDrive,
  SlidersHorizontal,
  Server,
  Puzzle,
  Wifi,
  Share2,
  Copy,
  Eye,
  QrCode,
  Palette,
  Type,
  Code2,
  Cpu,
  ShieldCheck,
  LifeBuoy,
} from 'lucide-react';
import { type ServerConnectionTestResult, testServerConnection } from '@/api/client';
import { backupApi, shareApi } from '@/api/endpoints';
import { TEXT_COLOR_SWATCHES } from '@/data/defaultPresets';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type {
  BackupRecord,
  CreateShareResponse,
  PotatoModePref,
  SettingsTabId,
  ShareTtl,
  ThemeMode,
  TranslateEngine,
} from '@/types';
import {
  downloadTextFile,
  exportConfigToJson,
  parseConfigFromJson,
} from '@/utils/bookmarks';
import { MAX_CUSTOM_CSS_LENGTH, sanitizeCustomCss } from '@/utils/cssSafety';
import {
  DEFAULT_EXT_SERVER_URL,
  ensureExtensionHostPermission,
  getServerBaseUrl,
  isChromeExtension,
  normalizeServerBaseUrl,
  resolveAssetUrl,
  setServerBaseUrl,
} from '@/utils/extensionBridge';
import {
  detectAvailableLocalFonts,
  type DetectedFontOption,
} from '@/utils/fontLoader';
import { detectSoftwareRenderer } from '@/utils/potatoMode';
import { PREVIEW_PRESETS, type PreviewPresetDefinition } from '@/utils/previewSandbox';
import { escapeCssUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  MacCloseButton,
  MacColorPicker,
  MacSlider,
  MacSwitch,
  ModalShell,
  formatBytes,
  formatDateTime,
} from './ModalShell';

const TRANSLATE_ENGINE_STORAGE_KEY = 'webdesk_translate_engine';

type TranslateEngineOption = {
  id: TranslateEngine;
  label: string;
  tag: string;
};

const TRANSLATE_ENGINES: TranslateEngineOption[] = [
  { id: 'google', label: 'Google 翻译', tag: '内置直译' },
  { id: 'mymemory', label: 'MyMemory', tag: '内置直译' },
  { id: 'baidu', label: '百度翻译', tag: '外部跳转' },
  { id: 'deepl', label: 'DeepL 翻译', tag: '外部跳转' },
];

const SHARE_TTL_OPTIONS: ReadonlyArray<{ id: ShareTtl; label: string; desc: string }> = [
  { id: '15m', label: '15 分钟快传', desc: '临时跨设备投屏' },
  { id: '24h', label: '24 小时', desc: '日常好友分享' },
  { id: '7d', label: '7 天长效', desc: '社区桌面展示' },
];

const POTATO_OPTIONS: ReadonlyArray<{ id: PotatoModePref; label: string; desc: string }> = [
  { id: 'auto', label: '智能检测', desc: '软渲染时自动降级' },
  { id: 'on', label: '强制开启', desc: '省电与极致流畅' },
  { id: 'off', label: '始终关闭', desc: '完整毛玻璃动效' },
];

function readLegacyTranslateEngine(): TranslateEngine {
  if (typeof window === 'undefined') return 'google';
  try {
    const saved = window.localStorage.getItem(TRANSLATE_ENGINE_STORAGE_KEY);
    if (saved === 'google' || saved === 'mymemory' || saved === 'baidu' || saved === 'deepl') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'google';
}

function extractOriginSafe(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return typeof window !== 'undefined' ? window.location.origin : '';
  }
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed;
  }
}

function buildSharePreviewUrl(code: string, inExtension: boolean): string {
  const encoded = encodeURIComponent(code.trim().toUpperCase());
  if (
    !inExtension &&
    typeof window !== 'undefined' &&
    /^https?:$/i.test(window.location.protocol)
  ) {
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}?preview=${encoded}`;
  }
  const serverBase = normalizeServerBaseUrl(getServerBaseUrl()) || DEFAULT_EXT_SERVER_URL;
  return `${serverBase}/?preview=${encoded}`;
}

function formatShareExpiry(expiresAt: number | string): string {
  if (typeof expiresAt === 'number') {
    const ms = expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
    return formatDateTime(new Date(ms).toISOString());
  }
  const numeric = Number(expiresAt);
  if (Number.isFinite(numeric) && numeric > 0) {
    const ms = numeric < 1e12 ? numeric * 1000 : numeric;
    return formatDateTime(new Date(ms).toISOString());
  }
  return formatDateTime(String(expiresAt));
}

interface NavCategory {
  id: SettingsTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeBg: string;
}

const CATEGORIES: NavCategory[] = [
  { id: 'openMode', label: '打开方式', icon: ExternalLink, badgeBg: 'bg-blue-500' },
  { id: 'searchBar', label: '搜索栏', icon: Search, badgeBg: 'bg-sky-500' },
  { id: 'dock', label: 'Dock', icon: PanelBottom, badgeBg: 'bg-indigo-500' },
  { id: 'icon', label: '图标', icon: LayoutGrid, badgeBg: 'bg-violet-500' },
  { id: 'clock', label: '时间日期', icon: Clock, badgeBg: 'bg-rose-500' },
  { id: 'wallpaper', label: '主题壁纸', icon: ImageIcon, badgeBg: 'bg-emerald-500' },
  { id: 'layout', label: '布局与定制', icon: Layers, badgeBg: 'bg-amber-500' },
  { id: 'backup', label: '备份与分享', icon: CloudUpload, badgeBg: 'bg-cyan-600' },
  { id: 'reset', label: '重置', icon: RotateCcw, badgeBg: 'bg-orange-500' },
  { id: 'about', label: '关于', icon: Info, badgeBg: 'bg-slate-500' },
];

const Row: React.FC<{
  label: string;
  desc?: string;
  children: React.ReactNode;
}> = ({ label, desc, children }) => (
  <div className="flex items-center justify-between gap-4 px-4 py-3">
    <div className="min-w-0">
      <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">{label}</div>
      {desc && (
        <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
          {desc}
        </div>
      )}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

const SliderRow: React.FC<{
  label: string;
  desc?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  onChange: (v: number) => void;
}> = ({ label, desc, value, min, max, step, unit, formatValue, onChange }) => (
  <div className="px-4 py-3 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <div>
        <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">{label}</div>
        {desc && <div className="text-[11px] text-[var(--mac-text-secondary)]">{desc}</div>}
      </div>
    </div>
    <MacSlider
      value={value}
      min={min}
      max={max}
      step={step}
      unit={unit}
      formatValue={formatValue}
      onChange={onChange}
    />
  </div>
);

const CardGroup: React.FC<{
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, action, children }) => (
  <div className="space-y-1.5">
    {(title || action) && (
      <div className="px-1 flex items-center justify-between gap-2">
        {title ? (
          <span className="text-[11px] font-semibold tracking-wide text-[var(--mac-text-secondary)] uppercase">
            {title}
          </span>
        ) : (
          <span />
        )}
        {action}
      </div>
    )}
    <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">{children}</div>
  </div>
);

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTabId;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, initialTab }) => {
  const settings = useDesktopStore((s) => s.settings);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const resetSettings = useDesktopStore((s) => s.resetSettings);
  const resetIcons = useDesktopStore((s) => s.resetIcons);
  const syncStatus = useDesktopStore((s) => s.syncStatus);
  const lastSyncedAt = useDesktopStore((s) => s.lastSyncedAt);
  const syncNow = useDesktopStore((s) => s.syncNow);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);
  const importConfig = useDesktopStore((s) => s.importConfig);
  const applyRemoteConfig = useDesktopStore((s) => s.applyRemoteConfig);
  const enterPreviewWithConfig = useDesktopStore((s) => s.enterPreviewWithConfig);

  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const settingsTab = useModalStore((s) => s.settingsTab);
  const setSettingsTab = useModalStore((s) => s.setSettingsTab);
  const openModal = useModalStore((s) => s.openModal);
  const setRescueModalOpen = useModalStore((s) => s.setRescueModalOpen);

  const activeTab: SettingsTabId = settingsTab;
  const showAdvanced = Boolean(settings.layout.showAdvancedSettings);

  // Resolve current wallpaper thumbnail (supports idb://wp-*)
  const resolvedWpThumb = useIdbAssetUrl(
    resolveAssetUrl(settings.wallpaper.thumbnail || settings.wallpaper.value),
    true,
  );

  useEffect(() => {
    if (open && initialTab) {
      setSettingsTab(initialTab);
    }
  }, [open, initialTab, setSettingsTab]);

  // Unified preferredTranslateEngine stored in settings.searchBar.preferredTranslateEngine (with legacy localStorage mirror)
  const activeTranslateEngine: TranslateEngine =
    settings.searchBar.preferredTranslateEngine ?? readLegacyTranslateEngine();

  const handleTranslateEngineChange = (engineId: TranslateEngine) => {
    updateSettings({ searchBar: { preferredTranslateEngine: engineId } });
    try {
      window.localStorage.setItem(TRANSLATE_ENGINE_STORAGE_KEY, engineId);
      window.dispatchEvent(
        new CustomEvent('webdesk:translate-engine-change', { detail: engineId }),
      );
    } catch {
      // ignore storage errors
    }
  };

  // Advanced Settings: Local Font Sniffer & Custom CSS Draft
  const [detectedFonts, setDetectedFonts] = useState<DetectedFontOption[]>([]);
  const [isSoftwareGpu, setIsSoftwareGpu] = useState(false);
  const [cssDraft, setCssDraft] = useState<string>(() => settings.layout.customCss ?? '');
  const [cssSavedHint, setCssSavedHint] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCssDraft(settings.layout.customCss ?? '');
      setCssSavedHint(null);
    }
  }, [open, settings.layout.customCss]);

  useEffect(() => {
    if (!open || !showAdvanced) return;
    setDetectedFonts(detectAvailableLocalFonts(false));
    setIsSoftwareGpu(detectSoftwareRenderer(false));
  }, [open, showAdvanced]);

  const handleApplyCustomCss = (rawInput: string) => {
    const trimmed = rawInput.trim();
    const sanitized = trimmed ? sanitizeCustomCss(trimmed) : '';
    updateSettings({ layout: { customCss: sanitized || undefined } });
    setCssDraft(sanitized);
    setCssSavedHint(
      trimmed
        ? sanitized !== trimmed
          ? '已应用并自动过滤不安全规则（如 @import 或非法外链）'
          : '安全自定义 CSS 已即时生效'
        : '已清空自定义 CSS',
    );
  };

  // Short-Code Quick Share & Pull state
  const inExtension = isChromeExtension();
  const [shareTtl, setShareTtl] = useState<ShareTtl>('24h');
  const [includeNotesTodos, setIncludeNotesTodos] = useState(false);
  const [shareCreating, setShareCreating] = useState(false);
  const [shareResult, setShareResult] = useState<CreateShareResponse | null>(null);
  const [shareQrDataUrl, setShareQrDataUrl] = useState<string>('');
  const [copiedShareField, setCopiedShareField] = useState<'code' | 'link' | null>(null);

  const [pullCodeInput, setPullCodeInput] = useState('');
  const [pullBusyMode, setPullBusyMode] = useState<'preview' | 'apply' | null>(null);
  const [confirmApplyPresetId, setConfirmApplyPresetId] = useState<string | null>(null);

  const sharePreviewUrl = useMemo(
    () => (shareResult ? buildSharePreviewUrl(shareResult.code, inExtension) : ''),
    [shareResult, inExtension],
  );

  useEffect(() => {
    if (!sharePreviewUrl) {
      setShareQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(sharePreviewUrl, {
      width: 184,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setShareQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setShareQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [sharePreviewUrl]);

  // Backup state
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [latestBackupAt, setLatestBackupAt] = useState<string | null>(null);
  const [totalBackups, setTotalBackups] = useState<number>(0);
  const [backupNote, setBackupNote] = useState('');
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupCreating, setBackupCreating] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  // Server Base URL state
  const [serverUrlInput, setServerUrlInput] = useState<string>(() => getServerBaseUrl());
  const [testingServer, setTestingServer] = useState(false);
  const [serverTestResult, setServerTestResult] = useState<ServerConnectionTestResult | null>(null);
  const [serverSavedMsg, setServerSavedMsg] = useState<string | null>(null);
  const [serverErrorMsg, setServerErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setServerUrlInput(getServerBaseUrl());
      setServerTestResult(null);
      setServerSavedMsg(null);
      setServerErrorMsg(null);
    }
  }, [open]);

  const handleGenerateShareCode = async () => {
    setShareCreating(true);
    setBackupMessage(null);
    try {
      const rawConfig = getDesktopConfig();
      const sharePayloadConfig = {
        ...rawConfig,
        searchHistory: [],
        widgetData: includeNotesTodos
          ? rawConfig.widgetData
          : {
              ...rawConfig.widgetData,
              todos: [],
              notes: [],
            },
      };

      const created = await shareApi.create({
        config: sharePayloadConfig,
        ttl: shareTtl,
        includeNotesTodos,
      });
      setShareResult(created);
      setBackupMessage({
        type: 'ok',
        text: `已生成 6 位桌面分享短码 #${created.code}`,
      });
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '生成分享短码失败，请确认后端服务连接正常',
      });
    } finally {
      setShareCreating(false);
    }
  };

  const handleCopyText = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedShareField(field);
      window.setTimeout(() => setCopiedShareField(null), 1800);
    } catch {
      // ignore
    }
  };

  const handlePullSharedDesktop = async (mode: 'preview' | 'apply') => {
    const cleanCode = pullCodeInput.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,12}$/.test(cleanCode)) {
      setBackupMessage({ type: 'err', text: '请输入有效的 6 位桌面分享短码' });
      return;
    }

    setPullBusyMode(mode);
    setBackupMessage(null);
    try {
      const res = await shareApi.get(cleanCode);
      if (mode === 'preview') {
        enterPreviewWithConfig(res.config, {
          kind: 'share',
          id: res.code,
          label: `分享桌面 · #${res.code}`,
        });
        onClose();
      } else {
        importConfig(res.config);
        setPullCodeInput('');
        setBackupMessage({
          type: 'ok',
          text: `已成功将分享短码 #${res.code} 的桌面配置应用到当前桌面`,
        });
      }
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '短码不存在或已过期，请核对后重试',
      });
    } finally {
      setPullBusyMode(null);
    }
  };

  const handlePreviewPreset = (preset: PreviewPresetDefinition) => {
    const config = preset.buildConfig();
    enterPreviewWithConfig(config, {
      kind: 'preset',
      id: preset.id,
      label: `预设主题 · ${preset.name}`,
    });
    onClose();
  };

  const handleApplyPresetDirectly = (preset: PreviewPresetDefinition) => {
    importConfig(preset.buildConfig());
    setConfirmApplyPresetId(null);
    setBackupMessage({
      type: 'ok',
      text: `已成功应用「${preset.name}」预设桌面主题`,
    });
  };

  const handleSaveServerUrl = async () => {
    setServerErrorMsg(null);
    setServerSavedMsg(null);
    const trimmed = serverUrlInput.trim();
    if (trimmed && !sanitizeHttpUrl(trimmed)) {
      setServerErrorMsg('请输入有效的 HTTP / HTTPS 后端服务器地址');
      return;
    }

    const targetUrl = normalizeServerBaseUrl(trimmed) || (inExtension ? DEFAULT_EXT_SERVER_URL : '');
    if (inExtension && targetUrl) {
      const granted = await ensureExtensionHostPermission(targetUrl);
      if (!granted) {
        setServerErrorMsg('未获得该服务器域名的访问权限，请在浏览器授权弹窗中点击「允许」后再保存');
        return;
      }
    }

    const prevUrl = getServerBaseUrl();
    const originChanged = extractOriginSafe(prevUrl) !== extractOriginSafe(targetUrl);
    const wasAuthenticated = isAuthenticated;

    setServerBaseUrl(serverUrlInput);
    const persisted = getServerBaseUrl();
    setServerUrlInput(persisted);

    if (originChanged && wasAuthenticated) {
      void useAuthStore.getState().refreshAuth();
      setServerSavedMsg(
        `已切换后端地址为 ${persisted || '当前站点同源 API'}，原服务器账号登录态已安全清除，请重新登录`,
      );
    } else {
      setServerSavedMsg(
        persisted ? `已保存后端地址：${persisted}` : '已恢复使用当前站点同源 API',
      );
    }
  };

  const handleTestServerUrl = async () => {
    setTestingServer(true);
    setServerTestResult(null);
    setServerSavedMsg(null);
    setServerErrorMsg(null);
    try {
      const trimmed = serverUrlInput.trim();
      if (trimmed && !sanitizeHttpUrl(trimmed)) {
        setServerErrorMsg('请输入有效的 HTTP / HTTPS 后端服务器地址');
        return;
      }
      const target = normalizeServerBaseUrl(trimmed) || (inExtension ? DEFAULT_EXT_SERVER_URL : '');
      if (inExtension && target) {
        const granted = await ensureExtensionHostPermission(target);
        if (!granted) {
          setServerErrorMsg('测试连接前需在浏览器弹窗中允许访问该服务器域名');
          return;
        }
      }
      const res = await testServerConnection(target);
      setServerTestResult(res);
    } finally {
      setTestingServer(false);
    }
  };

  const handleResetServerUrl = () => {
    const prevUrl = getServerBaseUrl();
    const defaultUrl = inExtension ? DEFAULT_EXT_SERVER_URL : '';
    const originChanged = extractOriginSafe(prevUrl) !== extractOriginSafe(defaultUrl);
    const wasAuthenticated = isAuthenticated;

    setServerBaseUrl(defaultUrl);
    setServerUrlInput(getServerBaseUrl());
    setServerTestResult(null);
    setServerErrorMsg(null);

    if (originChanged && wasAuthenticated) {
      void useAuthStore.getState().refreshAuth();
      setServerSavedMsg(
        inExtension
          ? `已恢复默认地址：${DEFAULT_EXT_SERVER_URL}，原服务器账号登录态已安全清除`
          : '已恢复默认同源地址，原自定义服务器账号登录态已安全清除',
      );
    } else {
      setServerSavedMsg(
        inExtension ? `已恢复默认地址：${DEFAULT_EXT_SERVER_URL}` : '已恢复默认同源地址',
      );
    }
  };

  // Reset confirmation state
  const [confirmResetTarget, setConfirmResetTarget] = useState<'settings' | 'icons' | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const loadBackupData = useCallback(async () => {
    if (!isAuthenticated) {
      setBackups([]);
      setLatestBackupAt(null);
      setTotalBackups(0);
      return;
    }
    setBackupLoading(true);
    try {
      const [listRes, timeRes] = await Promise.all([
        backupApi.list(),
        backupApi.latestTime().catch(() => ({ latestBackupAt: null, totalBackups: 0 })),
      ]);
      setBackups(listRes.items ?? []);
      setLatestBackupAt(timeRes.latestBackupAt ?? listRes.items?.[0]?.createdAt ?? null);
      setTotalBackups(timeRes.totalBackups ?? listRes.items?.length ?? 0);
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '加载云端备份列表失败',
      });
    } finally {
      setBackupLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (open && activeTab === 'backup') {
      void loadBackupData();
    }
  }, [open, activeTab, loadBackupData]);

  const handleCreateBackup = async () => {
    if (!isAuthenticated) {
      openModal('auth');
      return;
    }
    setBackupCreating(true);
    setBackupMessage(null);
    try {
      if (useDesktopStore.getState().isDirty) {
        await syncNow();
      }
      const config = getDesktopConfig();
      const created = await backupApi.create({
        note: backupNote.trim() || '手动云端备份',
        source: 'manual',
        config,
      });
      setBackupNote('');
      setBackups((prev) => [created, ...prev]);
      setLatestBackupAt(created.createdAt);
      setTotalBackups((c) => c + 1);
      setBackupMessage({ type: 'ok', text: '云端备份创建成功' });
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '创建云端备份失败',
      });
    } finally {
      setBackupCreating(false);
    }
  };

  const handleRestoreBackup = async (id: string) => {
    setRestoringId(id);
    setBackupMessage(null);
    try {
      const res = await backupApi.restore(id);
      applyRemoteConfig(res.config, res.version, res.updatedAt);
      setConfirmRestoreId(null);
      setBackupMessage({ type: 'ok', text: '已成功恢复所选云端快照' });
      void loadBackupData();
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '恢复备份失败',
      });
    } finally {
      setRestoringId(null);
    }
  };

  const handleDeleteBackup = async (id: string) => {
    setDeletingId(id);
    setBackupMessage(null);
    try {
      await backupApi.remove(id);
      setBackups((prev) => prev.filter((b) => b.id !== id));
      setTotalBackups((c) => Math.max(0, c - 1));
      setBackupMessage({ type: 'ok', text: '已删除该备份记录' });
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '删除备份失败',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportJson = () => {
    const config = getDesktopConfig();
    const content = exportConfigToJson(config);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`webdesk-backup-${stamp}.json`, content, 'application/json;charset=utf-8');
    setBackupMessage({ type: 'ok', text: '已导出本地 JSON 备份文件' });
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseConfigFromJson(text);
      importConfig(parsed);
      setBackupMessage({ type: 'ok', text: `已成功从「${file.name}」恢复桌面配置` });
    } catch (err) {
      setBackupMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'JSON 文件解析失败，请检查文件格式',
      });
    }
  };

  const handleConfirmReset = async () => {
    if (!confirmResetTarget) return;
    setResetBusy(true);
    try {
      if (confirmResetTarget === 'settings') {
        await resetSettings();
        setResetMessage('外观与布局设置已恢复默认值，您的桌面图标已完整保留。');
      } else {
        await resetIcons();
        setResetMessage('桌面分页与 Dock 图标已恢复为预置默认布局。');
      }
      setConfirmResetTarget(null);
    } finally {
      setResetBusy(false);
    }
  };

  const currentCategory = CATEGORIES.find((c) => c.id === activeTab) ?? CATEGORIES[0];

  const themeOptions: Array<{
    id: ThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'auto', label: '跟随系统', icon: Monitor },
    { id: 'sunset', label: '日出日落', icon: Sunrise },
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
  ];

  const renderAdvancedCustomizationCards = () => {
    if (!showAdvanced) {
      return (
        <div className="bg-mac p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#1890ff]/12 text-[#1890ff] flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                极客高级定制已折叠
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                开启后可配置低配流畅模式、本机与 WebFont 自定义字体、以及安全自定义 CSS
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => updateSettings({ layout: { showAdvancedSettings: true } })}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer shrink-0"
          >
            展开高级设置
          </button>
        </div>
      );
    }

    const currentPotato = settings.layout.potatoMode ?? 'auto';
    const currentFontFamily = settings.layout.customFontFamily ?? '';
    const currentFontUrl = settings.layout.customFontUrl ?? '';
    const isHttpsFontUrlValid =
      !currentFontUrl.trim() || /^https:\/\/\S+/i.test(currentFontUrl.trim());

    return (
      <div className="space-y-4">
        {/* 1. Potato Mode / Hardware Performance */}
        <CardGroup title="高级性能 · 低配流畅模式 (Potato Mode)">
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#1890ff]" />
                <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  软渲染与核显流畅降级策略
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                  isSoftwareGpu
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {isSoftwareGpu ? '检测到软渲染环境 · 建议开启' : 'GPU 硬件加速正常'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {POTATO_OPTIONS.map((opt) => {
                const active = currentPotato === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ layout: { potatoMode: opt.id } })}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                        : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                      }`}
                    >
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </CardGroup>

        {/* 2. Custom Font Selector */}
        <CardGroup
          title="高级排版 · 自定义全局字体"
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDetectedFonts(detectAvailableLocalFonts(true))}
                className="inline-flex items-center gap-1 text-[11px] text-[#1890ff] hover:underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                重新嗅探本机字体
              </button>
              {(currentFontFamily || currentFontUrl) && (
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({
                      layout: { customFontFamily: undefined, customFontUrl: undefined },
                    })
                  }
                  className="text-[11px] text-amber-600 dark:text-amber-300 hover:underline cursor-pointer"
                >
                  恢复系统默认
                </button>
              )}
            </div>
          }
        >
          <div className="p-4 space-y-3.5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--mac-text-primary)]">
                <Type className="w-3.5 h-3.5 text-[#1890ff]" />
                <span>一键选用本机已安装的精选字体（零权限离线嗅探）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    updateSettings({
                      layout: { customFontFamily: undefined, customFontUrl: undefined },
                    })
                  }
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    !currentFontFamily && !currentFontUrl
                      ? 'bg-[#1890ff] text-white border-[#1890ff]'
                      : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)]'
                  }`}
                >
                  系统默认字体栈
                </button>
                {detectedFonts.map((font) => {
                  const active =
                    currentFontFamily.toLowerCase() === font.matchedFamily.toLowerCase() ||
                    currentFontFamily.toLowerCase() === font.family.toLowerCase();
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() =>
                        updateSettings({ layout: { customFontFamily: font.matchedFamily } })
                      }
                      style={{ fontFamily: `"${font.matchedFamily}", sans-serif` }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                        active
                          ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                          : font.available
                            ? 'bg-white/80 dark:bg-white/10 text-[var(--mac-text-primary)] border-emerald-500/35 hover:border-[#1890ff]'
                            : 'bg-black/4 dark:bg-white/5 text-[var(--mac-text-secondary)] border-[var(--mac-card-border)] opacity-75'
                      }`}
                    >
                      <span>{font.label}</span>
                      {font.available && (
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-sans ${
                            active
                              ? 'bg-white/25 text-white'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          已安装
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  自定义 Font-Family 名称
                </label>
                <input
                  type="text"
                  value={currentFontFamily}
                  onChange={(e) =>
                    updateSettings({
                      layout: { customFontFamily: e.target.value || undefined },
                    })
                  }
                  placeholder="例如：LXGW WenKai / JetBrains Mono"
                  className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  HTTPS WebFont 样式表或 .woff2 地址（可选）
                </label>
                <input
                  type="url"
                  value={currentFontUrl}
                  onChange={(e) =>
                    updateSettings({
                      layout: { customFontUrl: e.target.value || undefined },
                    })
                  }
                  placeholder="https://.../font.woff2 或 Google Fonts CSS"
                  className={`w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50 ${
                    isHttpsFontUrlValid ? 'border-[var(--mac-card-border)]' : 'border-red-500'
                  }`}
                />
                {!isHttpsFontUrlValid && (
                  <div className="text-[10px] text-red-500">
                    仅允许安全的 https:// 字体资源地址
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardGroup>

        {/* 3. Safe Custom CSS Editor */}
        <CardGroup title="高级样式 · 安全自定义 CSS 注入">
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1 max-w-[520px]">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--mac-text-primary)]">
                  <Code2 className="w-4 h-4 text-[#1890ff]" />
                  <span>自定义桌面 CSS（MV3 CSP 零脚本沙箱保护）</span>
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed flex items-start gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                  <span>
                    已启用自动消毒过滤：严禁并自动剥离 <code>@import</code> 外链样式与危险{' '}
                    <code>url(...)</code> 数据外带，上限 64KB。
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setRescueModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25 hover:bg-amber-500/20 cursor-pointer shrink-0"
              >
                <LifeBuoy className="w-3.5 h-3.5" />
                紧急自救面板 (Ctrl+Shift+?)
              </button>
            </div>

            <textarea
              value={cssDraft}
              onChange={(e) => {
                setCssDraft(e.target.value);
                setCssSavedHint(null);
              }}
              rows={5}
              maxLength={MAX_CUSTOM_CSS_LENGTH}
              placeholder={`/* 示例：自定义时钟阴影或搜索框细节 */\n.clock-tabular {\n  letter-spacing: 0.04em;\n}`}
              className="w-full resize-y rounded-xl p-3 font-mono text-xs leading-relaxed bg-slate-900/90 text-emerald-200 placeholder:text-slate-500 border border-white/15 focus:outline-none focus:ring-2 focus:ring-[#1890ff]/60 mac-scrollbar"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                {cssSavedHint ? (
                  <span className="text-emerald-600 dark:text-emerald-300 font-medium">
                    {cssSavedHint}
                  </span>
                ) : (
                  <span>
                    提示：若自定义 CSS 误遮挡界面，随时按{' '}
                    <kbd className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/10 font-mono text-[10px]">
                      Ctrl + Shift + ?
                    </kbd>{' '}
                    一键禁用自救
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {cssDraft.trim() && (
                  <button
                    type="button"
                    onClick={() => handleApplyCustomCss('')}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:text-red-500 text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    清空样式
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleApplyCustomCss(cssDraft)}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer"
                >
                  应用安全 CSS
                </button>
              </div>
            </div>
          </div>
        </CardGroup>
      </div>
    );
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'openMode':
        return (
          <div className="space-y-4">
            <CardGroup title="链接打开行为">
              <Row
                label="新标签页打开桌面图标"
                desc="点击桌面网站图标或 Dock 快捷方式时在新标签页打开"
              >
                <MacSwitch
                  checked={settings.openMode.iconOpenInNewTab}
                  onChange={(val) => updateSettings({ openMode: { iconOpenInNewTab: val } })}
                  ariaLabel="新标签页打开桌面图标"
                />
              </Row>
              <Row
                label="新标签页打开搜索结果"
                desc="在主搜索框按下回车搜索时在新标签页展示搜索结果"
              >
                <MacSwitch
                  checked={settings.openMode.searchOpenInNewTab}
                  onChange={(val) => updateSettings({ openMode: { searchOpenInNewTab: val } })}
                  ariaLabel="新标签页打开搜索结果"
                />
              </Row>
            </CardGroup>
          </div>
        );

      case 'searchBar':
        return (
          <div className="space-y-4">
            <CardGroup title="外观与显示">
              <Row label="显示搜索栏" desc="在桌面顶部区域展示主搜索引擎输入栏">
                <MacSwitch
                  checked={settings.searchBar.visible}
                  onChange={(val) => updateSettings({ searchBar: { visible: val } })}
                  ariaLabel="显示搜索栏"
                />
              </Row>
              <SliderRow
                label="搜索栏高度"
                value={settings.searchBar.height}
                min={36}
                max={60}
                unit="px"
                onChange={(val) => updateSettings({ searchBar: { height: val } })}
              />
              <SliderRow
                label="搜索栏圆角"
                value={settings.searchBar.borderRadius}
                min={0}
                max={30}
                unit="px"
                onChange={(val) => updateSettings({ searchBar: { borderRadius: val } })}
              />
              <SliderRow
                label="背景透明度"
                value={settings.searchBar.opacity}
                min={0.1}
                max={1}
                step={0.05}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(val) => updateSettings({ searchBar: { opacity: val } })}
              />
              <Row label="搜索框占位提示语">
                <input
                  type="text"
                  value={settings.searchBar.placeholder}
                  onChange={(e) =>
                    updateSettings({ searchBar: { placeholder: e.target.value } })
                  }
                  placeholder="请输入搜索内容"
                  className="w-52 px-2.5 py-1.5 text-xs rounded-lg bg-white/70 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                />
              </Row>
            </CardGroup>

            <CardGroup title="混合检索与快捷翻译">
              <Row
                label="回车优先打开本地命中项"
                desc="输入关键词命中桌面书签、文件夹、便签、工具或设置项时，按回车优先直达首条本地结果"
              >
                <MacSwitch
                  checked={Boolean(settings.searchBar.localSearchFirst)}
                  onChange={(val) => updateSettings({ searchBar: { localSearchFirst: val } })}
                  ariaLabel="回车优先打开本地命中项"
                />
              </Row>
              <Row label="显示搜索历史" desc="聚焦搜索框时自动列出最近搜索词条">
                <MacSwitch
                  checked={settings.searchBar.showHistory}
                  onChange={(val) => updateSettings({ searchBar: { showHistory: val } })}
                />
              </Row>
              <Row label="显示实时搜索联想" desc="输入关键词时实时拉取搜索引擎补全建议">
                <MacSwitch
                  checked={settings.searchBar.showSuggestions}
                  onChange={(val) => updateSettings({ searchBar: { showSuggestions: val } })}
                />
              </Row>
              <Row label="搜索后清空输入" desc="提交搜索后自动清空搜索框中的文字">
                <MacSwitch
                  checked={settings.searchBar.autoClearInput}
                  onChange={(val) => updateSettings({ searchBar: { autoClearInput: val } })}
                />
              </Row>
              <Row label="开启快捷翻译" desc="在搜索联想面板顶部提供一键中英互译入口">
                <MacSwitch
                  checked={settings.searchBar.enableTranslate}
                  onChange={(val) => updateSettings({ searchBar: { enableTranslate: val } })}
                />
              </Row>
              {settings.searchBar.enableTranslate && (
                <div className="px-4 py-3 space-y-2">
                  <div>
                    <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                      默认翻译引擎（已支持多端云同步）
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                      Google 与 MyMemory 支持桌面内直接返回译文；百度与 DeepL 作为首选外部跳转引擎
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {TRANSLATE_ENGINES.map((eng) => {
                      const active = activeTranslateEngine === eng.id;
                      return (
                        <button
                          key={eng.id}
                          type="button"
                          onClick={() => handleTranslateEngineChange(eng.id)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer border flex flex-col items-center gap-0.5 ${
                            active
                              ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                              : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                          }`}
                        >
                          <span>{eng.label}</span>
                          <span
                            className={`text-[10px] ${
                              active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                            }`}
                          >
                            {eng.tag}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <Row label="搜索引擎管理" desc="启用、停用内置 19 款引擎或添加自定义搜索引擎">
                <button
                  type="button"
                  onClick={() => openModal('searchEngines')}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer"
                >
                  管理引擎
                </button>
              </Row>
            </CardGroup>
          </div>
        );

      case 'dock':
        return (
          <div className="space-y-4">
            <CardGroup title="Dock 栏开关">
              <Row label="显示底部 Dock 栏" desc="固定在屏幕底部的常用网站与工具快捷坞">
                <MacSwitch
                  checked={settings.dock.visible}
                  onChange={(val) => updateSettings({ dock: { visible: val } })}
                />
              </Row>
              <Row label="自动隐藏 Dock 栏" desc="平时向下收起，鼠标移至屏幕底边时自动滑出">
                <MacSwitch
                  checked={settings.dock.autoHide}
                  onChange={(val) => updateSettings({ dock: { autoHide: val } })}
                />
              </Row>
              <Row label="显示功能分隔线" desc="在常用网站与系统工具图标之间展示半透明竖线">
                <MacSwitch
                  checked={settings.dock.showDivider}
                  onChange={(val) => updateSettings({ dock: { showDivider: val } })}
                />
              </Row>
              <Row label="常驻显示图标名称" desc="关闭时仅鼠标悬停在 Dock 图标上显示提示">
                <MacSwitch
                  checked={settings.dock.showLabels}
                  onChange={(val) => updateSettings({ dock: { showLabels: val } })}
                />
              </Row>
            </CardGroup>

            <CardGroup title="尺寸与质感">
              <SliderRow
                label="图标大小"
                value={settings.dock.iconSize}
                min={36}
                max={64}
                unit="px"
                onChange={(val) => updateSettings({ dock: { iconSize: val } })}
              />
              <SliderRow
                label="背景毛玻璃透明度"
                value={settings.dock.opacity}
                min={0.1}
                max={1}
                step={0.05}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(val) => updateSettings({ dock: { opacity: val } })}
              />
            </CardGroup>

            {/* Mini visual preview */}
            <div className="bg-mac p-4 flex flex-col items-center justify-center gap-2">
              <div className="text-[11px] text-[var(--mac-text-secondary)]">实时 Dock 效果预览</div>
              <div
                className="flex items-center gap-3 px-3.5 py-2 rounded-2xl border border-white/30 shadow-md transition-all"
                style={{
                  backgroundColor: `rgba(255, 255, 255, ${settings.dock.opacity})`,
                }}
              >
                {['#3b82f6', '#ec4899', '#10b981', '#f59e0b'].map((c, idx) => (
                  <div key={c} className="flex flex-col items-center gap-1">
                    <div
                      className="rounded-xl shadow-sm transition-all"
                      style={{
                        width: Math.round(settings.dock.iconSize * 0.72),
                        height: Math.round(settings.dock.iconSize * 0.72),
                        backgroundColor: c,
                      }}
                    />
                    {settings.dock.showLabels && (
                      <span className="text-[10px] text-slate-700 leading-none">
                        应用{idx + 1}
                      </span>
                    )}
                  </div>
                ))}
                {settings.dock.showDivider && (
                  <div className="w-[1px] h-7 bg-black/20 mx-0.5" />
                )}
                <div
                  className="rounded-xl bg-slate-700 shadow-sm transition-all"
                  style={{
                    width: Math.round(settings.dock.iconSize * 0.72),
                    height: Math.round(settings.dock.iconSize * 0.72),
                  }}
                />
              </div>
            </div>
          </div>
        );

      case 'icon': {
        const shapePresets = [
          { label: '方形', radius: 10 },
          { label: '标准', radius: 16 },
          { label: '圆形', radius: 36 },
        ];
        return (
          <div className="space-y-4">
            <CardGroup title="图标形状与尺寸">
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  快捷圆角形状
                </span>
                <div className="flex items-center gap-2">
                  {shapePresets.map((p) => {
                    const active =
                      p.radius === 36
                        ? settings.icon.borderRadius >= 30
                        : Math.abs(settings.icon.borderRadius - p.radius) <= 2;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => updateSettings({ icon: { borderRadius: p.radius } })}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                          active
                            ? 'bg-[#1890ff] text-white border-[#1890ff]'
                            : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                        }`}
                      >
                        <span
                          className={`inline-block w-3.5 h-3.5 border-2 ${
                            active ? 'border-white' : 'border-current'
                          }`}
                          style={{
                            borderRadius: p.radius >= 30 ? '9999px' : `${Math.round(p.radius / 3)}px`,
                          }}
                        />
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <SliderRow
                label="图标大小"
                value={settings.icon.size}
                min={48}
                max={96}
                unit="px"
                onChange={(val) => updateSettings({ icon: { size: val } })}
              />
              <SliderRow
                label="图标圆角"
                value={settings.icon.borderRadius}
                min={4}
                max={40}
                unit="px"
                onChange={(val) => updateSettings({ icon: { borderRadius: val } })}
              />
              <SliderRow
                label="图标不透明度"
                value={settings.icon.opacity}
                min={0.2}
                max={1}
                step={0.05}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(val) => updateSettings({ icon: { opacity: val } })}
              />
            </CardGroup>

            <CardGroup title="网格间距与宽度">
              <SliderRow
                label="列间距（水平）"
                value={settings.icon.gapX}
                min={12}
                max={48}
                unit="px"
                onChange={(val) => updateSettings({ icon: { gapX: val } })}
              />
              <SliderRow
                label="行间距（垂直）"
                value={settings.icon.gapY}
                min={12}
                max={48}
                unit="px"
                onChange={(val) => updateSettings({ icon: { gapY: val } })}
              />
              {showAdvanced && (
                <SliderRow
                  label="图标区最大宽度"
                  value={settings.icon.maxWidth}
                  min={960}
                  max={1600}
                  step={10}
                  unit="px"
                  onChange={(val) => updateSettings({ icon: { maxWidth: val } })}
                />
              )}
            </CardGroup>

            <CardGroup title="图标名称">
              <Row
                label="显示图标名称"
                desc="在桌面 1×1 图标与文件夹下方显示名称，关闭时悬停显示气泡"
              >
                <MacSwitch
                  checked={settings.icon.showName}
                  onChange={(val) => updateSettings({ icon: { showName: val } })}
                  ariaLabel="显示图标名称"
                />
              </Row>
              {settings.icon.showName && (
                <>
                  <SliderRow
                    label="名称字号"
                    value={settings.icon.nameFontSize}
                    min={11}
                    max={16}
                    unit="px"
                    onChange={(val) => updateSettings({ icon: { nameFontSize: val } })}
                  />
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                      名称颜色
                    </span>
                    <MacColorPicker
                      value={settings.icon.nameColor}
                      swatches={TEXT_COLOR_SWATCHES}
                      onChange={(color) => updateSettings({ icon: { nameColor: color } })}
                    />
                  </div>
                </>
              )}
            </CardGroup>
          </div>
        );
      }

      case 'clock': {
        const pills: Array<{
          label: string;
          active: boolean;
          onClick: () => void;
        }> = [
          {
            label: '月日',
            active: settings.clock.showDate,
            onClick: () => updateSettings({ clock: { showDate: !settings.clock.showDate } }),
          },
          {
            label: '周',
            active: settings.clock.showWeekday,
            onClick: () => updateSettings({ clock: { showWeekday: !settings.clock.showWeekday } }),
          },
          {
            label: '农历',
            active: settings.clock.showLunar,
            onClick: () => updateSettings({ clock: { showLunar: !settings.clock.showLunar } }),
          },
          {
            label: '24小时制',
            active: settings.clock.format24h,
            onClick: () => updateSettings({ clock: { format24h: !settings.clock.format24h } }),
          },
          {
            label: '秒',
            active: settings.clock.showSeconds,
            onClick: () => updateSettings({ clock: { showSeconds: !settings.clock.showSeconds } }),
          },
          {
            label: '粗体',
            active: settings.clock.fontWeight >= 600,
            onClick: () =>
              updateSettings({
                clock: { fontWeight: settings.clock.fontWeight >= 600 ? 400 : 700 },
              }),
          },
        ];

        const weights = [300, 400, 500, 600, 700];

        return (
          <div className="space-y-4">
            <CardGroup title="显示开关">
              <Row
                label="显示桌面时钟与日期"
                desc="提示：单击主时钟可展开月历与待办速览，双击可切换极简模式"
              >
                <MacSwitch
                  checked={settings.clock.visible}
                  onChange={(val) => updateSettings({ clock: { visible: val } })}
                />
              </Row>
              <div className="px-4 py-3 space-y-2.5">
                <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  显示内容快捷切换
                </div>
                <div className="flex flex-wrap gap-2">
                  {pills.map((pill) => (
                    <button
                      key={pill.label}
                      type="button"
                      onClick={pill.onClick}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                        pill.active
                          ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                          : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>
            </CardGroup>

            <CardGroup title="人文问候与自然天气">
              <Row
                label="五时段人文问候语"
                desc="根据清晨、上午、午后、傍晚与深夜自动呈现温润问候与节日彩蛋"
              >
                <MacSwitch
                  checked={Boolean(settings.clock.showGreeting)}
                  onChange={(val) => updateSettings({ clock: { showGreeting: val } })}
                  ariaLabel="显示五时段人文问候语"
                />
              </Row>
              {settings.clock.showGreeting && (
                <Row label="专属问候称呼" desc="留空使用自然问候，填写后如「早安，Alex」">
                  <input
                    type="text"
                    maxLength={24}
                    value={settings.clock.greetingName ?? ''}
                    onChange={(e) =>
                      updateSettings({
                        clock: { greetingName: e.target.value || undefined },
                      })
                    }
                    placeholder="如：Alex / 旅人（可选）"
                    className="w-48 px-2.5 py-1.5 text-xs rounded-lg bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                  />
                </Row>
              )}
              <Row
                label="一句话自然语言跨日天气"
                desc="结合当地日出日落时间，在时钟区展示今日或明日简明天气提示"
              >
                <MacSwitch
                  checked={Boolean(settings.clock.showNaturalWeather)}
                  onChange={(val) => updateSettings({ clock: { showNaturalWeather: val } })}
                  ariaLabel="显示一句话自然语言跨日天气"
                />
              </Row>
            </CardGroup>

            <CardGroup title="字体样式">
              <SliderRow
                label="时钟字号"
                value={settings.clock.fontSize}
                min={36}
                max={96}
                unit="px"
                onChange={(val) => updateSettings({ clock: { fontSize: val } })}
              />
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  字体粗细
                </span>
                <div className="flex items-center gap-1.5">
                  {weights.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => updateSettings({ clock: { fontWeight: w } })}
                      className={`px-2.5 py-1 rounded-md text-xs transition-colors cursor-pointer ${
                        settings.clock.fontWeight === w
                          ? 'bg-[#1890ff] text-white font-semibold'
                          : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                  字体颜色
                </span>
                <MacColorPicker
                  value={settings.clock.color}
                  swatches={TEXT_COLOR_SWATCHES}
                  onChange={(color) => updateSettings({ clock: { color } })}
                />
              </div>
            </CardGroup>
          </div>
        );
      }

      case 'wallpaper': {
        const wp = settings.wallpaper;
        const safeWpThumbCss = escapeCssUrl(resolvedWpThumb);
        const previewBg: React.CSSProperties =
          wp.type === 'solid' || wp.type === 'gradient'
            ? { background: wp.value }
            : {
                backgroundImage: safeWpThumbCss ? `url("${safeWpThumbCss}")` : undefined,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              };

        return (
          <div className="space-y-4">
            <CardGroup title="当前壁纸">
              <div className="p-4 flex items-center gap-4">
                <div
                  className="relative w-40 h-24 rounded-xl overflow-hidden shrink-0 border border-black/15 shadow-sm bg-slate-800"
                  style={previewBg}
                >
                  <div
                    className="absolute inset-0"
                    style={{
                      backgroundColor: `rgba(0, 0, 0, ${wp.maskOpacity})`,
                      backdropFilter: `blur(${Math.min(wp.blur, 12)}px)`,
                    }}
                  />
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                    {wp.type === 'bing'
                      ? '必应每日 4K 壁纸'
                      : wp.type === 'solid'
                        ? '纯色壁纸'
                        : wp.type === 'gradient'
                          ? '渐变壁纸'
                          : '精选 / 本地自定义图片壁纸'}
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] truncate">
                    {wp.value}
                  </div>
                  <button
                    type="button"
                    onClick={() => openModal('wallpaper')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer shadow-sm"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    更换壁纸
                  </button>
                </div>
              </div>
            </CardGroup>

            <CardGroup title="界面主题模式（支持日出日落自动昼夜）">
              <div className="p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {themeOptions.map((t) => {
                  const Icon = t.icon;
                  const active = settings.layout.theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => updateSettings({ layout: { theme: t.id } })}
                      className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs font-medium transition-all cursor-pointer ${
                        active
                          ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                          : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
              {settings.layout.theme === 'sunset' && (
                <div className="px-4 py-2.5 text-[11px] text-[var(--mac-text-secondary)]">
                  日出日落模式已开启：白天自动采用通透浅色外观，日落后自动切换深色护眼主题。
                </div>
              )}
            </CardGroup>

            <CardGroup title="遮罩与景深">
              <SliderRow
                label="壁纸遮罩暗度"
                desc="适当压暗浅色壁纸，提升桌面图标与白色文字的清晰度"
                value={wp.maskOpacity}
                min={0}
                max={0.8}
                step={0.02}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(val) => updateSettings({ wallpaper: { maskOpacity: val } })}
              />
              <SliderRow
                label="背景模糊程度"
                desc="模糊度 >= 15px 时自动切换低分辨率轻量纹理，大幅降低 GPU 功耗"
                value={wp.blur}
                min={0}
                max={50}
                step={1}
                unit="px"
                onChange={(val) => updateSettings({ wallpaper: { blur: val } })}
              />
              <Row label="每日自动更新必应壁纸" desc="每天首次访问时自动拉取当日最新必应高清壁纸">
                <MacSwitch
                  checked={wp.autoRotateBing}
                  onChange={(val) => updateSettings({ wallpaper: { autoRotateBing: val } })}
                />
              </Row>
            </CardGroup>
          </div>
        );
      }

      case 'layout':
        return (
          <div className="space-y-4">
            <CardGroup title="桌面布局模式">
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Widget Mode Card */}
                <button
                  type="button"
                  onClick={() => updateSettings({ layout: { mode: 'widget' } })}
                  className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
                    settings.layout.mode === 'widget'
                      ? 'border-[#1890ff] bg-[#1890ff]/8'
                      : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
                  }`}
                >
                  <div className="h-28 rounded-lg bg-gradient-to-br from-indigo-500/80 via-blue-500/75 to-cyan-400/75 p-3 flex flex-col items-center justify-between mb-2.5 overflow-hidden">
                    <div className="text-white/95 text-xs font-semibold tracking-wider">16:42</div>
                    <div className="w-24 h-3 rounded-full bg-white/75" />
                    <div className="grid grid-cols-5 gap-1.5 w-full max-w-[140px]">
                      <div className="col-span-2 h-6 rounded bg-white/45" />
                      <div className="h-6 rounded bg-white/60" />
                      <div className="h-6 rounded bg-white/60" />
                      <div className="h-6 rounded bg-white/60" />
                    </div>
                    <div className="w-20 h-2.5 rounded-full bg-white/45" />
                  </div>
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                        组件模式
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)]">
                        完整展示多页图标、文件夹与桌面小组件
                      </div>
                    </div>
                    {settings.layout.mode === 'widget' && (
                      <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
                    )}
                  </div>
                </button>

                {/* Minimal Mode Card */}
                <button
                  type="button"
                  onClick={() => updateSettings({ layout: { mode: 'minimal' } })}
                  className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
                    settings.layout.mode === 'minimal'
                      ? 'border-[#1890ff] bg-[#1890ff]/8'
                      : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
                  }`}
                >
                  <div className="h-28 rounded-lg bg-gradient-to-br from-slate-700 via-slate-800 to-indigo-900 p-3 flex flex-col items-center justify-center gap-2 mb-2.5">
                    <div className="text-white text-base font-semibold tracking-wider">16:42</div>
                    <div className="w-28 h-3.5 rounded-full bg-white/80" />
                  </div>
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold text-[var(--mac-text-primary)]">
                        极简模式
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)]">
                        隐藏图标网格，只保留居中的时间与搜索栏
                      </div>
                    </div>
                    {settings.layout.mode === 'minimal' && (
                      <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
                    )}
                  </div>
                </button>
              </div>
            </CardGroup>

            <CardGroup title="分页与渐进式复杂度">
              <Row label="鼠标滚轮切换桌面分页" desc="在桌面空白区域滚动鼠标滚轮快速翻页">
                <MacSwitch
                  checked={settings.layout.scrollSwitchPage}
                  onChange={(val) => updateSettings({ layout: { scrollSwitchPage: val } })}
                />
              </Row>
              <Row label="显示底部分页指示器" desc="在 Dock 上方展示多页切换与管理圆点">
                <MacSwitch
                  checked={settings.layout.showPageIndicator}
                  onChange={(val) => updateSettings({ layout: { showPageIndicator: val } })}
                />
              </Row>
              <Row
                label="显示高级极客设置"
                desc="展开低配流畅降级、本机与 WebFont 字体定制、安全自定义 CSS 编辑器及自托管服务器配置"
              >
                <MacSwitch
                  checked={showAdvanced}
                  onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
                  ariaLabel="显示高级极客设置"
                />
              </Row>
            </CardGroup>

            {renderAdvancedCustomizationCards()}
          </div>
        );

      case 'backup': {
        const syncLabel = !isAuthenticated
          ? '访客本地模式（免登录可使用下方 6 位短码快传与本地 JSON 备份）'
          : syncStatus === 'syncing'
            ? '正在同步至云端...'
            : syncStatus === 'synced'
              ? `已实时云端同步（上次同步：${formatDateTime(lastSyncedAt)}）`
              : syncStatus === 'error'
                ? '云同步暂时失败，已保存在本地'
                : '云端同步已就绪';

        return (
          <div className="space-y-5">
            {backupMessage && (
              <div
                className={`px-3.5 py-2.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
                  backupMessage.type === 'ok'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                    : 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/25'
                }`}
              >
                <span>{backupMessage.text}</span>
                <button
                  type="button"
                  onClick={() => setBackupMessage(null)}
                  className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            )}

            {/* 1. 6-Char Short-Code Quick Share & QR Transfer (Guest & Logged-in) */}
            <CardGroup title="6 位短码免登录快传 & 桌面分享卡">
              <div className="p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] flex items-center gap-1.5">
                      <Share2 className="w-4 h-4 text-[#1890ff]" />
                      <span>生成当前桌面 6 位分享短码（游客与登录用户均可用）</span>
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)]">
                      默认自动剥离便签、待办与搜索历史等私密内容，支持扫码或凭短码在任意设备沙箱试玩
                    </div>
                  </div>
                </div>

                {/* TTL 3-tier selector + Privacy checkbox + Generate button */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                  <div className="md:col-span-7 grid grid-cols-3 gap-1.5">
                    {SHARE_TTL_OPTIONS.map((opt) => {
                      const active = shareTtl === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setShareTtl(opt.id)}
                          className={`px-2.5 py-2 rounded-xl border text-center transition-all cursor-pointer ${
                            active
                              ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                              : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                          }`}
                        >
                          <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                          <div
                            className={`text-[10px] mt-0.5 ${
                              active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                            }`}
                          >
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="md:col-span-5 flex items-center justify-between md:justify-end gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[var(--mac-text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeNotesTodos}
                        onChange={(e) => setIncludeNotesTodos(e.target.checked)}
                        className="rounded accent-[#1890ff] cursor-pointer"
                      />
                      <span>附带便签与待办</span>
                    </label>

                    <button
                      type="button"
                      disabled={shareCreating}
                      onClick={() => void handleGenerateShareCode()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                    >
                      {shareCreating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <QrCode className="w-3.5 h-3.5" />
                      )}
                      生成分享短码
                    </button>
                  </div>
                </div>

                {/* Generated Share Card with Big 6-char Code + Copy Preview URL + QR Code */}
                {shareResult && (
                  <div className="rounded-2xl p-4 bg-gradient-to-br from-[#1890ff]/10 via-indigo-500/8 to-cyan-500/10 border border-[#1890ff]/30 flex flex-col sm:flex-row items-center justify-between gap-4">
                    <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
                      <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">
                        6 位桌面快传短码 · 有效期至 {formatShareExpiry(shareResult.expiresAt)}
                      </div>
                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                        <span className="text-3xl font-extrabold font-mono tracking-[0.22em] text-[#1890ff] select-all">
                          {shareResult.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(shareResult.code, 'code')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] hover:border-[#1890ff] cursor-pointer"
                        >
                          {copiedShareField === 'code' ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                              已复制短码
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              复制短码
                            </>
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyText(sharePreviewUrl, 'link')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer"
                        >
                          {copiedShareField === 'link' ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              已复制试玩链接
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              复制 ?preview={shareResult.code} 在线试玩链接
                            </>
                          )}
                        </button>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--mac-text-secondary)] truncate">
                        {sharePreviewUrl}
                      </div>
                    </div>

                    {shareQrDataUrl && (
                      <div className="shrink-0 flex flex-col items-center gap-1.5">
                        <div className="p-2 rounded-xl bg-white shadow-md border border-black/10">
                          <img
                            src={shareQrDataUrl}
                            alt={`扫码预览桌面 ${shareResult.code}`}
                            className="w-28 h-28 block rounded"
                          />
                        </div>
                        <span className="text-[10px] text-[var(--mac-text-secondary)]">
                          手机或平板扫码即刻预览
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Pull Shared Desktop by 6-char Short Code */}
                <div className="pt-3 border-t border-[var(--mac-divider)] flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="text"
                    maxLength={12}
                    value={pullCodeInput}
                    onChange={(e) => setPullCodeInput(e.target.value.toUpperCase())}
                    placeholder="输入他人分享的 6 位短码（如 A8K2F9）"
                    className="flex-1 px-3 py-2 rounded-lg text-xs font-mono tracking-wider uppercase bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:normal-case placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={pullBusyMode !== null || !pullCodeInput.trim()}
                      onClick={() => void handlePullSharedDesktop('preview')}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer disabled:opacity-50"
                    >
                      {pullBusyMode === 'preview' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                      沙箱预览试玩
                    </button>
                    <button
                      type="button"
                      disabled={pullBusyMode !== null || !pullCodeInput.trim()}
                      onClick={() => void handlePullSharedDesktop('apply')}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                    >
                      {pullBusyMode === 'apply' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      直接应用到桌面
                    </button>
                  </div>
                </div>
              </div>
            </CardGroup>

            {/* 2. Curated Out-of-the-Box Preset Theme Gallery (4 Presets) */}
            <CardGroup title="精选开箱预设主题画廊（零风险沙箱试玩）">
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {PREVIEW_PRESETS.map((preset) => {
                  const confirming = confirmApplyPresetId === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className="rounded-xl p-3.5 bg-white/65 dark:bg-white/6 border border-[var(--mac-card-border)] flex flex-col justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className="w-11 h-11 rounded-xl text-white flex items-center justify-center shadow shrink-0"
                          style={{ background: preset.accentGradient }}
                        >
                          <Palette className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-[var(--mac-text-primary)]">
                            {preset.name}
                          </div>
                          <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5 leading-snug">
                            {preset.tagline}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-1 border-t border-[var(--mac-divider)]">
                        {confirming ? (
                          <>
                            <span className="text-[11px] text-amber-600 dark:text-amber-300 mr-auto">
                              覆盖当前桌面？
                            </span>
                            <button
                              type="button"
                              onClick={() => setConfirmApplyPresetId(null)}
                              className="px-2.5 py-1 rounded-lg text-[11px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyPresetDirectly(preset)}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#1890ff] text-white cursor-pointer"
                            >
                              确认应用
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handlePreviewPreset(preset)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#1890ff]/12 text-[#1890ff] hover:bg-[#1890ff]/20 cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              沙箱预览试玩
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmApplyPresetId(preset.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                            >
                              应用主题
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardGroup>

            {/* 3. Cloud Sync Status & Cloud Snapshots */}
            <CardGroup title="账号云端同步与历史快照">
              <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] flex items-center gap-2">
                    <span
                      className={`inline-block w-2 h-2 rounded-full ${
                        !isAuthenticated
                          ? 'bg-amber-400'
                          : syncStatus === 'error'
                            ? 'bg-red-500'
                            : syncStatus === 'syncing'
                              ? 'bg-blue-500 animate-pulse'
                              : 'bg-emerald-500'
                      }`}
                    />
                    {syncLabel}
                  </div>
                  <div className="text-[11px] text-[var(--mac-text-secondary)]">
                    最近云端快照时间：{formatDateTime(latestBackupAt)}
                    {isAuthenticated ? ` · 共 ${totalBackups} 份历史备份` : ''}
                  </div>
                </div>
                {isAuthenticated ? (
                  <button
                    type="button"
                    onClick={() => void syncNow()}
                    disabled={syncStatus === 'syncing'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                    />
                    立即同步
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openModal('auth')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    登录开启云备份
                  </button>
                )}
              </div>

              {isAuthenticated && (
                <>
                  <div className="p-4 flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="text"
                      value={backupNote}
                      onChange={(e) => setBackupNote(e.target.value)}
                      placeholder="输入备份备注（可选，例如：调整工作台布局前）"
                      className="flex-1 px-3 py-2 text-xs rounded-lg bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateBackup()}
                      disabled={backupCreating}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                    >
                      {backupCreating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5" />
                      )}
                      立即备份
                    </button>
                  </div>

                  <div className="p-3 space-y-2 max-h-[200px] overflow-y-auto mac-scrollbar">
                    {backupLoading ? (
                      <div className="py-5 flex items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        正在加载历史快照...
                      </div>
                    ) : backups.length === 0 ? (
                      <div className="py-5 text-center text-xs text-[var(--mac-text-secondary)]">
                        暂无云端历史快照，点击上方「立即备份」即可保存当前桌面。
                      </div>
                    ) : (
                      backups.map((rec) => (
                        <div
                          key={rec.id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-white/60 dark:bg-white/6 border border-[var(--mac-card-border)]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-[var(--mac-text-primary)] truncate">
                                {rec.note || '未命名备份'}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)] shrink-0">
                                {rec.source === 'manual'
                                  ? '手动'
                                  : rec.source === 'pre-restore'
                                    ? '恢复前自动保护'
                                    : '自动'}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                              {formatDateTime(rec.createdAt)} · {formatBytes(rec.sizeBytes)}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {confirmRestoreId === rec.id ? (
                              <>
                                <button
                                  type="button"
                                  disabled={restoringId === rec.id}
                                  onClick={() => void handleRestoreBackup(rec.id)}
                                  className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#1890ff] text-white hover:bg-[#1677ff] cursor-pointer"
                                >
                                  {restoringId === rec.id ? '恢复中...' : '确认恢复'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(null)}
                                  className="px-2 py-1 rounded-md text-[11px] bg-black/10 dark:bg-white/10 text-[var(--mac-text-primary)] cursor-pointer"
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(rec.id)}
                                  className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                                >
                                  恢复
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === rec.id}
                                  onClick={() => void handleDeleteBackup(rec.id)}
                                  title="删除备份"
                                  className="p-1.5 rounded-md text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </CardGroup>

            {/* 4. Local JSON Export / Import */}
            <CardGroup title="本地 JSON 备份与迁移">
              <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-4 h-4 text-[var(--mac-text-secondary)]" />
                  <div>
                    <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                      本地配置文件导入 / 导出
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)]">
                      包含所有桌面分页、文件夹、Dock、搜索引擎、小组件配置与安全过滤后的外观样式
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => jsonFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    导入 JSON
                  </button>
                  <input
                    ref={jsonFileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleImportJsonFile(e)}
                    className="hidden"
                  />
                </div>
              </div>
            </CardGroup>

            {/* 5. Backend Server URL Configuration (always shown in extension or when advanced settings enabled) */}
            {(inExtension || showAdvanced) && (
              <div className="space-y-1.5">
                <div className="px-1 flex items-center justify-between">
                  <span className="text-[11px] font-semibold tracking-wide text-[var(--mac-text-secondary)] uppercase">
                    后端服务器地址
                  </span>
                  {inExtension && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#1890ff]/15 text-[#1890ff]">
                      Chrome 扩展模式
                    </span>
                  )}
                </div>
                <div
                  className={`bg-mac p-4 space-y-3 ${
                    inExtension ? 'ring-1 ring-[#1890ff]/40' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <Server className="w-4 h-4 text-[#1890ff] shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                        WebDesk Rust 云后端地址
                      </div>
                      <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                        {inExtension
                          ? `扩展模式默认连接 ${DEFAULT_EXT_SERVER_URL}，也可指向任意自托管 HTTPS 域名。`
                          : '默认留空使用当前站点同源接口；若需连接独立的自托管 Rust 服务可在此覆盖。'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="url"
                      value={serverUrlInput}
                      onChange={(e) => {
                        setServerUrlInput(e.target.value);
                        setServerSavedMsg(null);
                        setServerErrorMsg(null);
                      }}
                      placeholder={
                        inExtension
                          ? DEFAULT_EXT_SERVER_URL
                          : '留空使用当前站点（如 http://127.0.0.1:3000）'
                      }
                      className="flex-1 px-3 py-2 text-xs font-mono rounded-lg bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={testingServer}
                        onClick={() => void handleTestServerUrl()}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                      >
                        {testingServer ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wifi className="w-3.5 h-3.5" />
                        )}
                        测试连接
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveServerUrl()}
                        className="px-3 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white cursor-pointer"
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        onClick={handleResetServerUrl}
                        className="px-2.5 py-2 rounded-lg text-xs font-medium bg-black/6 dark:bg-white/10 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
                      >
                        恢复默认
                      </button>
                    </div>
                  </div>

                  {serverTestResult && (
                    <div
                      className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-2 ${
                        serverTestResult.ok
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                          : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          serverTestResult.ok ? 'bg-emerald-500' : 'bg-red-500'
                        }`}
                      />
                      <span>
                        {serverTestResult.ok
                          ? `连接正常 · 延迟 ${serverTestResult.latencyMs}ms${
                              serverTestResult.version ? ` · 服务端 v${serverTestResult.version}` : ''
                            }`
                          : serverTestResult.error || '无法连接到后端服务器'}
                      </span>
                    </div>
                  )}

                  {serverErrorMsg && (
                    <div className="px-3 py-2 rounded-lg text-xs font-medium bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{serverErrorMsg}</span>
                    </div>
                  )}

                  {serverSavedMsg && (
                    <div className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{serverSavedMsg}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      }

      case 'reset':
        return (
          <div className="space-y-4">
            {resetMessage && (
              <div className="px-3.5 py-2.5 rounded-xl text-xs font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0" />
                <span>{resetMessage}</span>
              </div>
            )}

            <CardGroup title="外观与布局重置">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                    重置外观与设置
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] mt-1">
                    仅恢复搜索栏、Dock、图标尺寸、时钟、壁纸与主题等设置项为默认值，
                    <strong className="text-[var(--mac-text-primary)]">
                      保留所有桌面图标与文件夹
                    </strong>
                    。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResetMessage(null);
                    setConfirmResetTarget('settings');
                  }}
                  className="shrink-0 px-3.5 py-1.5 rounded-lg text-xs font-medium border border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer"
                >
                  重置设置
                </button>
              </div>
            </CardGroup>

            <CardGroup title="桌面图标重置">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--mac-text-primary)]">
                    重置桌面与 Dock 图标
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] mt-1">
                    将桌面分页、文件夹与底部 Dock 恢复为出厂预置布局，保留当前外观偏好与搜索引擎。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResetMessage(null);
                    setConfirmResetTarget('icons');
                  }}
                  className="shrink-0 px-3.5 py-1.5 rounded-lg text-xs font-medium border border-red-500/40 bg-red-500/12 text-red-600 dark:text-red-300 hover:bg-red-500/20 transition-colors cursor-pointer"
                >
                  重置图标
                </button>
              </div>
            </CardGroup>

            {confirmResetTarget && (
              <div className="rounded-xl p-4 border border-red-500/35 bg-red-500/10 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-red-600 dark:text-red-300">
                      {confirmResetTarget === 'settings'
                        ? '确认重置所有外观与偏好设置？'
                        : '确认重置所有桌面与 Dock 图标？'}
                    </div>
                    <div className="text-xs text-[var(--mac-text-secondary)]">
                      {confirmResetTarget === 'settings'
                        ? '您的自定义壁纸、图标大小、字体与自定义 CSS 将恢复为默认值（建议先在「备份与分享」中创建快照）。'
                        : '您手动添加的网站图标、文件夹及排序将被默认布局替换，无法直接撤销。'}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => setConfirmResetTarget(null)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => void handleConfirmReset()}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-red-500 hover:bg-red-600 text-white cursor-pointer disabled:opacity-60"
                  >
                    {resetBusy ? '处理中...' : '确认执行重置'}
                  </button>
                </div>
              </div>
            )}
          </div>
        );

      case 'about':
        return (
          <div className="space-y-4">
            <div className="bg-mac p-5 flex items-center gap-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#1890ff] via-indigo-500 to-cyan-400 flex items-center justify-center text-white shadow-md shrink-0">
                <Sparkles className="w-7 h-7" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[var(--mac-text-primary)]">
                    WebDesk Cloud
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#1890ff]/15 text-[#1890ff]">
                    v1.2.0
                  </span>
                </div>
                <p className="text-xs text-[var(--mac-text-secondary)] mt-1 leading-relaxed">
                  高质感 macOS 毛玻璃风格云端桌面起始页，基于 Rust (Axum + SQLite) 与 React 19 +
                  TypeScript 构建，融合多实例小组件生态、同屏混合检索、6 位短码免登录快传与零白屏离线缓存。
                </p>
              </div>
            </div>

            <CardGroup title="核心特性">
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-[var(--mac-text-primary)]">
                {[
                  '5 档尺寸自由跨区拖拽、建夹与 10 款多实例微件',
                  '19 款搜索引擎 + 同屏本地书签/便签/工具混合直达',
                  'Iconify 20万+ 在线矢量图标着色与 2x 安全光栅化',
                  '6 位短码免登录 Gzip 快传、扫码试玩与 4 套预设画廊',
                  '日出日落自动主题 + IndexedDB 0ms 本地高清壁纸缓存',
                  '本机字体零权限嗅探 + MV3 合规安全自定义 CSS',
                ].map((feat) => (
                  <div key={feat} className="flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#1890ff] shrink-0" />
                    <span>{feat}</span>
                  </div>
                ))}
              </div>
            </CardGroup>

            <CardGroup title="常用快捷键与交互">
              <div className="divide-y divide-[var(--mac-divider)] text-xs">
                {[
                  { key: '单击 / 双击时钟', desc: '单击呼出月历待办浮层；双击切换「极简模式」' },
                  { key: '/ · Tab / Shift+Tab', desc: '聚焦主搜索框，正反向循环切换搜索引擎' },
                  { key: 'Alt + 1 ~ 9', desc: '秒开当前桌面页前 9 个常用网站磁贴' },
                  { key: '右键桌面 / 时钟 / 图标', desc: '上下文感知菜单（按住 Alt/Ctrl+右键呼出原生菜单）' },
                  { key: 'Ctrl/Cmd + Shift + ?', desc: '唤起自定义 CSS 紧急自救与原始配置抢救面板' },
                ].map((item) => (
                  <div key={item.key} className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <span className="text-[var(--mac-text-secondary)]">{item.desc}</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] font-mono text-[11px] text-[var(--mac-text-primary)] shrink-0">
                      {item.key}
                    </kbd>
                  </div>
                ))}
              </div>
            </CardGroup>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => openModal('extensions')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
              >
                <Puzzle className="w-3.5 h-3.5 text-emerald-500" />
                {inExtension ? '打开扩展管理' : '配套 Chrome 插件'}
              </button>
              <button
                type="button"
                onClick={() => openModal('guide')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                打开交互式使用指南
              </button>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel="系统设置"
      className="w-[940px] max-w-[95vw] h-[660px] max-h-[89vh] flex"
    >
      {/* Left macOS Sidebar */}
      <aside className="w-[212px] shrink-0 mac-sidebar border-r border-[var(--mac-divider)] flex flex-col">
        {/* User Account Card */}
        <div className="p-3 border-b border-[var(--mac-divider)]">
          <button
            type="button"
            onClick={() => openModal('auth')}
            className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-[var(--mac-sidebar-active)] transition-colors text-left cursor-pointer"
          >
            {isAuthenticated && user?.avatar && sanitizeHttpUrl(resolveAssetUrl(user.avatar), true) ? (
              <img
                src={sanitizeHttpUrl(resolveAssetUrl(user.avatar), true)}
                alt={user.nickname}
                className="w-10 h-10 rounded-full object-cover border border-white/50 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[#1890ff] to-indigo-500 text-white flex items-center justify-center font-semibold text-sm shrink-0 shadow-sm">
                {isAuthenticated && user ? (
                  (user.nickname || user.username).slice(0, 1).toUpperCase()
                ) : (
                  <User className="w-5 h-5" />
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] truncate">
                {isAuthenticated && user ? user.nickname || user.username : '登录 / 注册'}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] truncate">
                {isAuthenticated && user ? `@${user.username} · 云同步中` : '开启多端云端同步'}
              </div>
            </div>
          </button>
        </div>

        {/* 10 Settings Categories */}
        <nav className="flex-1 overflow-y-auto mac-scrollbar p-2 space-y-0.5">
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const selected = activeTab === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSettingsTab(cat.id)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[#1890ff] text-white shadow-sm'
                    : 'text-[var(--mac-text-primary)] hover:bg-[var(--mac-sidebar-active)]'
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                    selected ? 'bg-white/20 text-white' : `${cat.badgeBg} text-white`
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </span>
                <span className="truncate">{cat.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-3 py-2.5 border-t border-[var(--mac-divider)] flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <SlidersHorizontal className="w-3 h-3" />
            WebDesk 设置
          </span>
          <span>Esc 关闭</span>
        </div>
      </aside>

      {/* Right Main Pane */}
      <div className="flex-1 min-w-0 mac-window-content flex flex-col">
        <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {currentCategory.label}
          </h2>

          <div className="flex items-center gap-3.5 shrink-0">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--mac-text-secondary)] cursor-pointer select-none">
              <span className="hidden sm:inline font-medium text-[var(--mac-text-primary)]">
                高级设置
              </span>
              <MacSwitch
                checked={showAdvanced}
                onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
                ariaLabel="显示高级设置"
              />
            </label>
            <MacCloseButton onClick={onClose} />
          </div>
        </header>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-5">{renderContent()}</div>
      </div>
    </ModalShell>
  );
};
