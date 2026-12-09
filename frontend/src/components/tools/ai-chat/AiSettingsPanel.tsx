import type React from 'react';
import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  X,
} from 'lucide-react';
import type { AiCloudSettings, LocalAiConfig, UserProfile } from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  models: string[];
  hint: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    hint: '官方接口或任意 OpenAI 兼容中转站',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    hint: '高性价比中文推理与对话模型',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    models: ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    hint: '国内高速聚合 Qwen / DeepSeek 等开源模型',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
    models: ['llama3.2', 'qwen2.5:7b', 'deepseek-r1:8b'],
    hint: '本地部署模型（API Key 可填 ollama）',
  },
];

const QUICK_MODELS = [
  'gpt-4o-mini',
  'gpt-4o',
  'deepseek-chat',
  'deepseek-reasoner',
  'Qwen/Qwen2.5-7B-Instruct',
] as const;

type CompatibleLocalAiConfig = LocalAiConfig & {
  persistKeyLocally?: boolean;
};

function readOptionalPersistKeyFlag(config: LocalAiConfig): boolean {
  const candidate = (config as CompatibleLocalAiConfig).persistKeyLocally;
  return typeof candidate === 'boolean' ? candidate : true;
}

export interface AiSettingsPanelProps {
  config: LocalAiConfig;
  cloudSettings: AiCloudSettings | null;
  isAuthenticated: boolean;
  user: UserProfile | null;
  isSavingSettings: boolean;
  error: string | null;
  onUpdateConfig: (patch: Partial<LocalAiConfig>) => void;
  onSyncCloudSettings: (override?: Partial<LocalAiConfig>) => Promise<AiCloudSettings>;
  onClearCloudSettings: () => Promise<void>;
  onClearError: () => void;
  onOpenAuthModal: () => void;
  onBackToChat: () => void;
}

export const AiSettingsPanel: React.FC<AiSettingsPanelProps> = ({
  config,
  cloudSettings,
  isAuthenticated,
  user,
  isSavingSettings,
  error,
  onUpdateConfig,
  onSyncCloudSettings,
  onClearCloudSettings,
  onClearError,
  onOpenAuthModal,
  onBackToChat,
}) => {
  const [showApiKey, setShowApiKey] = useState(false);
  const [guestLoginNotice, setGuestLoginNotice] = useState(false);
  const [saveSuccessTip, setSaveSuccessTip] = useState<string | null>(null);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);

  const [draftBaseUrl, setDraftBaseUrl] = useState(config.baseUrl);
  const [draftApiKey, setDraftApiKey] = useState(config.apiKey);
  const [draftModel, setDraftModel] = useState(config.model);
  const [draftSystemPrompt, setDraftSystemPrompt] = useState(config.systemPrompt ?? '');
  const [draftSyncEnabled, setDraftSyncEnabled] = useState(config.syncEnabled);
  const [draftPersistKeyLocally, setDraftPersistKeyLocally] = useState(() =>
    readOptionalPersistKeyFlag(config),
  );

  useEffect(() => {
    setDraftBaseUrl(config.baseUrl);
    setDraftApiKey(config.apiKey);
    setDraftModel(config.model);
    setDraftSystemPrompt(config.systemPrompt ?? '');
    setDraftSyncEnabled(config.syncEnabled);
    setDraftPersistKeyLocally(readOptionalPersistKeyFlag(config));
  }, [config]);

  const handleApplyPreset = (preset: ProviderPreset) => {
    setDraftBaseUrl(preset.baseUrl);
    setBaseUrlError(null);
    setDraftModel(preset.model);
    if (preset.id === 'ollama' && !draftApiKey.trim()) {
      setDraftApiKey('ollama');
    }
  };

  const handleToggleCloudSync = () => {
    if (!draftSyncEnabled) {
      if (!isAuthenticated) {
        setGuestLoginNotice(true);
        return;
      }
      setGuestLoginNotice(false);
      setDraftSyncEnabled(true);
    } else {
      setDraftSyncEnabled(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveSuccessTip(null);
    const candidateBaseUrl = draftBaseUrl.trim() || 'https://api.openai.com/v1';
    const validatedBaseUrl = sanitizeHttpUrl(candidateBaseUrl);
    if (!validatedBaseUrl) {
      setBaseUrlError('API Base URL 地址无效，请输入以 http:// 或 https:// 开头的合法接口地址');
      return;
    }
    setBaseUrlError(null);

    const nextConfig: CompatibleLocalAiConfig = {
      baseUrl: validatedBaseUrl,
      apiKey: draftApiKey.trim(),
      model: draftModel.trim() || 'gpt-4o-mini',
      systemPrompt: draftSystemPrompt.trim(),
      syncEnabled: isAuthenticated ? draftSyncEnabled : false,
      persistKeyLocally: draftPersistKeyLocally,
    };

    if (nextConfig.syncEnabled && isAuthenticated) {
      try {
        await onSyncCloudSettings(nextConfig);
        setSaveSuccessTip('已使用 AES-256-GCM 加密同步至云端');
      } catch {
        // Error is surfaced by store
      }
    } else {
      onUpdateConfig(nextConfig);
      if (isAuthenticated && cloudSettings?.syncEnabled && !nextConfig.syncEnabled) {
        try {
          await onSyncCloudSettings(nextConfig);
        } catch {
          // Local config already updated
        }
      }
      setSaveSuccessTip(
        draftPersistKeyLocally
          ? '已保存至本地浏览器（不上传服务器）'
          : '已仅在当前会话保存 API Key（不明文落盘 localStorage）',
      );
    }

    window.setTimeout(() => setSaveSuccessTip(null), 3000);
  };

  const handleClearCloudKey = async () => {
    try {
      await onClearCloudSettings();
      setDraftSyncEnabled(false);
      setSaveSuccessTip('已清除云端加密密钥，切换为仅本地存储');
      window.setTimeout(() => setSaveSuccessTip(null), 3000);
    } catch {
      // Handled by store error
    }
  };

  return (
    <div className="flex-1 overflow-y-auto mac-scrollbar p-5">
      <form
        onSubmit={(e) => void handleSaveSettings(e)}
        className="max-w-[640px] mx-auto space-y-4"
      >
        {/* Quick Provider Presets */}
        <div className="bg-mac p-4 space-y-2.5">
          <div className="text-xs font-semibold">快捷服务商预设（OpenAI 兼容接口）</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {PROVIDER_PRESETS.map((preset) => {
              const active = draftBaseUrl.trim() === preset.baseUrl;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleApplyPreset(preset)}
                  className={`px-3 py-2 rounded-xl text-left border transition cursor-pointer ${
                    active
                      ? 'bg-[#1890ff] text-white border-[#1890ff]'
                      : 'bg-black/4 dark:bg-white/6 border-transparent hover:border-[#1890ff]/50'
                  }`}
                >
                  <div className="text-xs font-semibold">{preset.name}</div>
                  <div
                    className={`text-[10px] truncate mt-0.5 ${
                      active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                    }`}
                  >
                    {preset.model}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Endpoint, Key & Model */}
        <div className="bg-mac p-4 space-y-3.5">
          <div className="space-y-1">
            <label className="block text-xs font-medium">API Base URL</label>
            <input
              type="text"
              value={draftBaseUrl}
              onChange={(e) => {
                setDraftBaseUrl(e.target.value);
                if (baseUrlError) setBaseUrlError(null);
              }}
              placeholder="https://api.openai.com/v1"
              aria-invalid={Boolean(baseUrlError)}
              className={`w-full rounded-lg bg-[var(--mac-form-bg)] border px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 font-mono ${
                baseUrlError
                  ? 'border-rose-500 focus:ring-rose-500/40'
                  : 'border-[var(--mac-card-border)] focus:ring-[#1890ff]/40'
              }`}
            />
            {baseUrlError && (
              <p
                role="alert"
                className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-1 pt-0.5"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{baseUrlError}</span>
              </p>
            )}
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium flex items-center gap-1">
                <KeyRound className="w-3.5 h-3.5 text-[#1890ff]" />
                API Key
              </label>
              {cloudSettings?.hasCloudKey && cloudSettings.maskedApiKey && (
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                  云端已存：{cloudSettings.maskedApiKey}
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showApiKey ? 'text' : 'password'}
                value={draftApiKey}
                onChange={(e) => setDraftApiKey(e.target.value)}
                placeholder={
                  cloudSettings?.hasCloudKey
                    ? '留空则继续使用云端加密密钥，或输入新 Key 覆盖'
                    : 'sk-...'
                }
                autoComplete="off"
                className="w-full rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] pl-3 pr-9 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] cursor-pointer"
                aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
              >
                {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {!draftSyncEnabled && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-black/4 dark:bg-white/6 px-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--mac-text-primary)]">
                  <HardDrive className="w-3.5 h-3.5 text-[#1890ff] shrink-0" />
                  <span>在本机持久保存 API Key</span>
                </div>
                <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                  关闭后仅在当前标签页会话保存，关闭浏览器后自动销毁，不明文落盘 localStorage
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draftPersistKeyLocally}
                onClick={() => setDraftPersistKeyLocally((v) => !v)}
                className={`relative shrink-0 w-10 h-5.5 rounded-full transition-colors cursor-pointer ${
                  draftPersistKeyLocally ? 'bg-[#1890ff]' : 'bg-black/20 dark:bg-white/20'
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    draftPersistKeyLocally ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          )}

          <div className="space-y-1">
            <label className="block text-xs font-medium">模型名称 (Model)</label>
            <input
              type="text"
              value={draftModel}
              onChange={(e) => setDraftModel(e.target.value)}
              placeholder="gpt-4o-mini / deepseek-chat"
              className="w-full rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 font-mono"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {QUICK_MODELS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDraftModel(m)}
                  className="px-2 py-0.5 rounded-md bg-black/6 dark:bg-white/8 hover:bg-[#1890ff]/15 hover:text-[#1890ff] text-[10px] font-mono transition cursor-pointer"
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-medium">系统提示词（可选）</label>
            <textarea
              value={draftSystemPrompt}
              onChange={(e) => setDraftSystemPrompt(e.target.value)}
              rows={2}
              placeholder="例如：你是我的高效工作助手，回答尽量简洁分点..."
              className="w-full resize-none rounded-lg bg-[var(--mac-form-bg)] border border-[var(--mac-card-border)] px-3 py-2 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40"
            />
          </div>
        </div>

        {/* Encrypted Cloud Sync Toggle (AES-256-GCM) */}
        <div className="bg-mac p-4 space-y-2.5 border border-emerald-500/20">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Lock className="w-3.5 h-3.5 text-emerald-500" />
                <span>加密同步到云端 (AES-256-GCM)</span>
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--mac-text-secondary)]">
                默认关闭（API Key 仅保存在本机浏览器）。开启后，后端将使用{' '}
                <code className="font-mono">AES-256-GCM</code> 加密存储您的 API
                Key，便于多设备安全漫游。
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={draftSyncEnabled}
              onClick={handleToggleCloudSync}
              className={`relative shrink-0 w-11 h-6 rounded-full transition-colors cursor-pointer ${
                draftSyncEnabled ? 'bg-emerald-500' : 'bg-black/20 dark:bg-white/20'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  draftSyncEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {guestLoginNotice && !isAuthenticated && (
            <div className="rounded-xl bg-amber-500/12 border border-amber-500/30 p-3 flex items-center justify-between gap-3">
              <span className="text-xs text-amber-700 dark:text-amber-300">
                当前为访客模式，登录后即可开启云端 AES-256-GCM 加密同步。
              </span>
              <button
                type="button"
                onClick={onOpenAuthModal}
                className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1890ff] hover:bg-[#1677ff] text-white text-xs font-medium transition cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                立即登录
              </button>
            </div>
          )}

          {isAuthenticated && user && (
            <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)] pt-1">
              <span>
                已登录账号：{user.nickname || user.username}
                {cloudSettings?.updatedAt
                  ? ` · 上次同步 ${cloudSettings.updatedAt.slice(0, 16).replace('T', ' ')}`
                  : ''}
              </span>
              {cloudSettings?.hasCloudKey && (
                <button
                  type="button"
                  onClick={() => void handleClearCloudKey()}
                  disabled={isSavingSettings}
                  className="text-rose-500 hover:underline cursor-pointer"
                >
                  清除云端加密密钥
                </button>
              )}
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {error}
            </span>
            <button type="button" onClick={onClearError} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {saveSuccessTip && (
          <div className="rounded-xl bg-emerald-500/12 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
            <Check className="w-4 h-4 shrink-0" />
            {saveSuccessTip}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onBackToChat}
            className="px-4 py-2 rounded-xl bg-mac text-xs font-medium hover:brightness-95 dark:hover:brightness-110 transition cursor-pointer"
          >
            返回对话
          </button>
          <button
            type="submit"
            disabled={isSavingSettings}
            className="px-4 py-2 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs"
          >
            {isSavingSettings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {draftSyncEnabled && isAuthenticated ? '保存并加密同步至云端' : '保存本地设置'}
          </button>
        </div>
      </form>
    </div>
  );
};
