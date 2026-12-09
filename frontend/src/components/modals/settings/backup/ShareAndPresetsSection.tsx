import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Eye, Loader2, Palette, QrCode, Share2, Trash2 } from 'lucide-react';
import { DEFAULT_OFFICIAL_SERVER_URL } from '@webdesk/shared';
import { shareApi } from '@/api/endpoints';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { useAuthStore } from '@/store/useAuthStore';
import { type ConfigImportMode, useDesktopStore } from '@/store/useDesktopStore';
import type { CreateShareResponse, ShareScope, ShareTtl, UserShareSummary } from '@/types';
import { getServerBaseUrl, normalizeServerBaseUrl } from '@/utils/extensionBridge';
import { PREVIEW_PRESETS, type PreviewPresetDefinition } from '@/utils/previewSandbox';
import { formatDateTime } from '../../ModalShell';
import { CardGroup } from '../SettingsShared';

const SHARE_TTL_OPTIONS: ReadonlyArray<{ id: ShareTtl; label: string; desc: string }> = [
  { id: '15m', label: '15 分钟快传', desc: '临时跨设备投屏' },
  { id: '24h', label: '24 小时', desc: '日常好友分享' },
  { id: '7d', label: '7 天长效', desc: '社区桌面展示' },
];

const SHARE_SCOPE_OPTIONS: ReadonlyArray<{ id: ShareScope; label: string }> = [
  { id: 'full', label: '完整桌面' },
  { id: 'page', label: '仅当前分页' },
  { id: 'theme', label: '仅主题外观' },
];

const SHARE_SCOPE_LABELS: Record<ShareScope, string> = {
  full: '整桌',
  page: '单页',
  theme: '仅主题',
};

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
  const serverBase = normalizeServerBaseUrl(getServerBaseUrl()) || DEFAULT_OFFICIAL_SERVER_URL;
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

export interface ShareAndPresetsSectionProps {
  inExtension: boolean;
  onClose: () => void;
  onNotify: (msg: { type: 'ok' | 'err'; text: string } | null) => void;
}

export const ShareAndPresetsSection: React.FC<ShareAndPresetsSectionProps> = ({
  inExtension,
  onClose,
  onNotify,
}) => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const getDesktopConfig = useDesktopStore((s) => s.getDesktopConfig);
  const applyImportedConfig = useDesktopStore((s) => s.applyImportedConfig);
  const enterPreviewWithConfig = useDesktopStore((s) => s.enterPreviewWithConfig);

  const [shareTitle, setShareTitle] = useState('');
  const [shareScope, setShareScope] = useState<ShareScope>('full');
  const [shareTtl, setShareTtl] = useState<ShareTtl>('24h');
  const [includeNotesTodos, setIncludeNotesTodos] = useState(false);
  const [shareCreating, setShareCreating] = useState(false);
  const [shareResult, setShareResult] = useState<CreateShareResponse | null>(null);
  const [shareQrDataUrl, setShareQrDataUrl] = useState<string>('');
  const codeClipboard = useCopyToClipboard(1800);
  const linkClipboard = useCopyToClipboard(1800);

  const [myShares, setMyShares] = useState<UserShareSummary[]>([]);
  const [mySharesLoading, setMySharesLoading] = useState(false);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);

  const [pullCodeInput, setPullCodeInput] = useState('');
  const [pullApplyMode, setPullApplyMode] = useState<ConfigImportMode>('replace');
  const [pullBusyMode, setPullBusyMode] = useState<'preview' | 'apply' | null>(null);
  const [confirmApplyPresetId, setConfirmApplyPresetId] = useState<string | null>(null);

  const loadMyShares = useCallback(async () => {
    if (!isAuthenticated) {
      setMyShares([]);
      return;
    }
    setMySharesLoading(true);
    try {
      const res = await shareApi.listMine();
      setMyShares(res.items ?? []);
    } catch {
      // Silently ignore if backend does not return share list
    } finally {
      setMySharesLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadMyShares();
  }, [loadMyShares]);

  const sharePreviewUrl = useMemo(
    () => (shareResult ? buildSharePreviewUrl(shareResult.code, inExtension) : ''),
    [shareResult, inExtension],
  );

  // Dynamically load `qrcode` only when generating a share QR code
  useEffect(() => {
    if (!sharePreviewUrl) {
      setShareQrDataUrl('');
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { default: QRCode } = await import('qrcode');
        const url = await QRCode.toDataURL(sharePreviewUrl, {
          width: 184,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
        if (!cancelled) {
          setShareQrDataUrl(url);
        }
      } catch {
        if (!cancelled) {
          setShareQrDataUrl('');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sharePreviewUrl]);

  const handleGenerateShareCode = async () => {
    setShareCreating(true);
    onNotify(null);
    try {
      const rawConfig = getDesktopConfig();
      const activePage = rawConfig.pages[currentPage] ?? rawConfig.pages[0];
      const scopedPages =
        shareScope === 'page' && activePage
          ? [activePage]
          : shareScope === 'theme'
            ? [{ id: 'theme-preview-page', name: '主题预览', items: [] }]
            : rawConfig.pages;

      const sharePayloadConfig = {
        ...rawConfig,
        pages: scopedPages,
        dock: shareScope === 'full' ? rawConfig.dock : [],
        searchHistory: [],
        widgetData:
          shareScope === 'full' && includeNotesTodos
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
        includeNotesTodos: shareScope === 'full' && includeNotesTodos,
        title: shareTitle.trim() || undefined,
        scope: shareScope,
      });
      setShareResult(created);
      onNotify({
        type: 'ok',
        text: `已生成 6 位桌面分享短码 #${created.code}`,
      });
      if (isAuthenticated) {
        void loadMyShares();
      }
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '生成分享短码失败，请确认后端服务连接正常',
      });
    } finally {
      setShareCreating(false);
    }
  };

  const handleRevokeShare = async (code: string) => {
    setRevokingCode(code);
    onNotify(null);
    try {
      await shareApi.revoke(code);
      setMyShares((prev) => prev.filter((item) => item.code !== code));
      if (shareResult?.code === code) {
        setShareResult(null);
      }
      onNotify({ type: 'ok', text: `已撤销分享短码 #${code}` });
    } catch (err) {
      onNotify({
        type: 'err',
        text: err instanceof Error ? err.message : '撤销分享失败',
      });
    } finally {
      setRevokingCode(null);
    }
  };

  const handleCopyText = async (text: string, field: 'code' | 'link') => {
    if (field === 'code') {
      linkClipboard.reset();
      await codeClipboard.copy(text);
    } else {
      codeClipboard.reset();
      await linkClipboard.copy(text);
    }
  };

  const handlePullSharedDesktop = async (mode: 'preview' | 'apply') => {
    const cleanCode = pullCodeInput.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,12}$/.test(cleanCode)) {
      onNotify({ type: 'err', text: '请输入有效的 6 位桌面分享短码' });
      return;
    }

    setPullBusyMode(mode);
    onNotify(null);
    try {
      const res = await shareApi.get(cleanCode);
      const label = res.title?.trim() || `分享桌面 · #${res.code}`;
      if (mode === 'preview') {
        enterPreviewWithConfig(res.config, {
          kind: 'share',
          id: res.code,
          label,
        });
        onClose();
      } else {
        applyImportedConfig(res.config, pullApplyMode, res.title?.trim() || `分享 #${res.code}`);
        setPullCodeInput('');
        const modeText =
          pullApplyMode === 'newPage'
            ? '导入为新分页'
            : pullApplyMode === 'themeOnly'
              ? '仅应用主题外观'
              : '全量应用到桌面';
        onNotify({
          type: 'ok',
          text: `已将分享短码 #${res.code} ${modeText}`,
        });
      }
    } catch (err) {
      onNotify({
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

  const handleApplyPresetWithMode = (preset: PreviewPresetDefinition, mode: ConfigImportMode) => {
    applyImportedConfig(preset.buildConfig(), mode, preset.name);
    setConfirmApplyPresetId(null);
    const modeText =
      mode === 'newPage'
        ? '已作为新分页导入'
        : mode === 'themeOnly'
          ? '已仅应用主题外观'
          : '已全量替换当前桌面';
    onNotify({
      type: 'ok',
      text: `${modeText}：「${preset.name}」`,
    });
  };

  return (
    <>
      <CardGroup title="6 位短码免登录快传 & 桌面分享卡">
        <div className="p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-[13px] font-semibold text-[var(--mac-text-primary)] flex items-center gap-1.5">
                <Share2 className="w-4 h-4 text-[var(--p-c)]" />
                <span>生成当前桌面 6 位分享短码（游客与登录用户均可用）</span>
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                默认自动剥离便签、待办与搜索历史等私密内容，支持扫码或凭短码在任意设备沙箱试玩
              </div>
            </div>
          </div>

          {/* Optional Share Title & Scope Selector */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
            <input
              type="text"
              maxLength={60}
              value={shareTitle}
              onChange={(e) => setShareTitle(e.target.value)}
              placeholder="分享标题（可选，如：前端效率工作台）"
              className="md:col-span-6 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
            <div className="md:col-span-6 grid grid-cols-3 gap-1.5">
              {SHARE_SCOPE_OPTIONS.map((opt) => {
                const active = shareScope === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setShareScope(opt.id)}
                    className={`px-2 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--p-c)]/15 text-[var(--p-c)] border-[var(--p-c)] font-semibold'
                        : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-secondary)] border-[var(--mac-card-border)] hover:text-[var(--mac-text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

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
                        ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                        : 'bg-white/70 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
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

            <div className="md:col-span-5 flex flex-wrap items-center justify-between md:justify-end gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--mac-text-primary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeNotesTodos}
                  onChange={(e) => setIncludeNotesTodos(e.target.checked)}
                  className="rounded accent-[var(--p-c)] cursor-pointer"
                />
                <span>附带便签与待办</span>
              </label>

              <button
                type="button"
                disabled={shareCreating}
                onClick={() => void handleGenerateShareCode()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-colors cursor-pointer disabled:opacity-60 shrink-0"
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

          {shareResult && (
            <div className="rounded-2xl p-4 bg-gradient-to-br from-[var(--p-c)]/10 via-indigo-500/8 to-cyan-500/10 border border-[var(--p-c)]/30 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
                <div className="text-[11px] font-medium text-[var(--mac-text-secondary)]">
                  6 位桌面快传短码 · 有效期至 {formatShareExpiry(shareResult.expiresAt)}
                </div>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                  <span className="text-3xl font-extrabold font-mono tracking-[0.22em] text-[var(--p-c)] select-all">
                    {shareResult.code}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(shareResult.code, 'code')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] hover:border-[var(--p-c)] cursor-pointer"
                  >
                    {codeClipboard.copied ? (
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
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm cursor-pointer"
                  >
                    {linkClipboard.copied ? (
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

          <div className="pt-3 border-t border-[var(--mac-divider)] space-y-2.5">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                maxLength={12}
                value={pullCodeInput}
                onChange={(e) => setPullCodeInput(e.target.value.toUpperCase())}
                placeholder="输入他人分享的 6 位短码（如 A8K2F9）"
                className="flex-1 px-3 py-2 rounded-lg text-xs font-mono tracking-wider uppercase bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:normal-case placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              />
              <select
                aria-label="分享应用模式"
                value={pullApplyMode}
                onChange={(e) => setPullApplyMode(e.target.value as ConfigImportMode)}
                className="px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
              >
                <option value="replace">应用方式：全量替换</option>
                <option value="newPage">应用方式：导入为新分页</option>
                <option value="themeOnly">应用方式：仅应用主题外观</option>
              </select>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={pullBusyMode !== null || !pullCodeInput.trim()}
                  onClick={() => void handlePullSharedDesktop('preview')}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm cursor-pointer disabled:opacity-50"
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
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer disabled:opacity-50"
                >
                  {pullBusyMode === 'apply' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  应用到桌面
                </button>
              </div>
            </div>

            {isAuthenticated && (mySharesLoading || myShares.length > 0) && (
              <div className="pt-2 border-t border-[var(--mac-divider)] space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--mac-text-secondary)]">
                  我创建的有效分享（{myShares.length}）
                </div>
                {mySharesLoading && myShares.length === 0 ? (
                  <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1.5 py-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    正在加载有效分享...
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-[150px] overflow-y-auto mac-scrollbar">
                    {myShares.map((item) => (
                      <div
                        key={item.code}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/60 dark:bg-white/6 border border-[var(--mac-card-border)] text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-bold text-[var(--p-c)] shrink-0">
                            #{item.code}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-black/8 dark:bg-white/10 text-[10px] text-[var(--mac-text-secondary)] shrink-0">
                            {SHARE_SCOPE_LABELS[item.scope] ?? '整桌'}
                          </span>
                          <span className="truncate text-[var(--mac-text-primary)]">
                            {item.title || '未命名分享'}
                          </span>
                          <span className="hidden sm:inline text-[10px] text-[var(--mac-text-secondary)] shrink-0">
                            至 {formatShareExpiry(item.expiresAt)}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={revokingCode === item.code}
                          onClick={() => void handleRevokeShare(item.code)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>{revokingCode === item.code ? '撤销中...' : '撤销'}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </CardGroup>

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

                <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-[var(--mac-divider)]">
                  {confirming ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleApplyPresetWithMode(preset, 'replace')}
                        className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-[var(--p-c)] text-white cursor-pointer"
                      >
                        全量替换
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPresetWithMode(preset, 'newPage')}
                        className="px-2 py-1 rounded-lg text-[11px] font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] hover:border-[var(--p-c)] cursor-pointer"
                      >
                        导入为新分页
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPresetWithMode(preset, 'themeOnly')}
                        className="px-2 py-1 rounded-lg text-[11px] font-medium bg-white/85 dark:bg-white/12 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] hover:border-[var(--p-c)] cursor-pointer"
                      >
                        仅应用主题
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmApplyPresetId(null)}
                        className="px-2 py-1 rounded-lg text-[11px] bg-black/8 dark:bg-white/10 text-[var(--mac-text-secondary)] cursor-pointer"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handlePreviewPreset(preset)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--p-c)]/12 text-[var(--p-c)] hover:bg-[var(--p-c)]/20 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        沙箱预览试玩
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmApplyPresetId(preset.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] cursor-pointer"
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
    </>
  );
};
