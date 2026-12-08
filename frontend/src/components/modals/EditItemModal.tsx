import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pencil,
  Wand2,
  Loader2,
  Trash2,
  Folder,
  Blocks,
  Upload,
  X,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { directoryApi, uploadApi } from '@/api/endpoints';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/defaultPresets';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import {
  SHELL_CONFIG_SCHEMA,
  getWidgetRegistryEntry,
} from '@/registry/widgetRegistry';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, ItemSize, TileShellStyle } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import {
  ITEM_SIZES,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';
import { saveLocalIconToIdb } from '@/utils/wallpaperCache';
import { IconifyPicker } from './IconifyPicker';
import { MacCloseButton, MacColorPicker, ModalShell } from './ModalShell';
import { SchemaConfigForm } from './SchemaConfigForm';

export interface EditItemModalProps {
  open: boolean;
  onClose: () => void;
}

const DEFAULT_SHELL_VALUES: Record<string, unknown> = {
  glass: true,
  frameless: false,
  opacity: 0.9,
  borderRadius: 18,
  bgTint: '',
};

function shellToFormValues(shell?: TileShellStyle): Record<string, unknown> {
  return {
    glass: shell?.glass ?? DEFAULT_SHELL_VALUES.glass,
    frameless: shell?.frameless ?? DEFAULT_SHELL_VALUES.frameless,
    opacity: shell?.opacity ?? DEFAULT_SHELL_VALUES.opacity,
    borderRadius: shell?.borderRadius ?? DEFAULT_SHELL_VALUES.borderRadius,
    bgTint: shell?.bgTint ?? DEFAULT_SHELL_VALUES.bgTint,
  };
}

function buildTileShellPatch(
  enabled: boolean,
  values: Record<string, unknown>,
): TileShellStyle | undefined {
  if (!enabled) return undefined;
  const opacity =
    typeof values.opacity === 'number' && Number.isFinite(values.opacity)
      ? Math.max(0.05, Math.min(1, Number(values.opacity.toFixed(2))))
      : 0.9;
  const borderRadius =
    typeof values.borderRadius === 'number' && Number.isFinite(values.borderRadius)
      ? Math.max(0, Math.min(64, Math.round(values.borderRadius)))
      : 18;
  const glass = Boolean(values.glass);
  const frameless = Boolean(values.frameless);
  const bgTint =
    typeof values.bgTint === 'string' && values.bgTint.trim() ? values.bgTint.trim() : undefined;

  return {
    opacity,
    borderRadius,
    glass,
    frameless,
    ...(bgTint ? { bgTint } : {}),
  };
}

function findLatestItem(
  pages: ReadonlyArray<{ items: DesktopItem[] }>,
  targetId: string,
  fallback: DesktopItem,
): DesktopItem {
  for (const page of pages) {
    for (const item of page.items) {
      if (item.id === targetId) return item;
      if (item.type === 'folder' && item.children) {
        const child = item.children.find((c) => c.id === targetId);
        if (child) return child;
      }
    }
  }
  return fallback;
}

export const EditItemModal: React.FC<EditItemModalProps> = ({ open, onClose }) => {
  const editingItem = useModalStore((s) => s.editingItem);
  const pages = useDesktopStore((s) => s.pages);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const liveItem = useMemo(() => {
    if (!editingItem) return null;
    return findLatestItem(pages, editingItem.item.id, editingItem.item);
  }, [editingItem, pages]);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [icon, setIcon] = useState('');
  const [iconText, setIconText] = useState('');
  const [bgColor, setBgColor] = useState('#1890ff');
  const [size, setSize] = useState<ItemSize>('1x1');
  const [configState, setConfigState] = useState<Record<string, unknown>>({});
  const [shellEnabled, setShellEnabled] = useState(false);
  const [shellValues, setShellValues] = useState<Record<string, unknown>>(DEFAULT_SHELL_VALUES);

  const [fetching, setFetching] = useState(false);
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const targetItemId = editingItem?.item.id ?? '';

  useEffect(() => {
    if (!open || !liveItem) return;
    const widgetEntry =
      liveItem.type === 'widget' ? getWidgetRegistryEntry(liveItem.widgetType) : undefined;

    setName(liveItem.name || '');
    setUrl(liveItem.url || '');
    setIcon(liveItem.icon || '');
    setIconText(liveItem.iconText || '');
    setBgColor(liveItem.bgColor || getFallbackColor(liveItem.name + (liveItem.url ?? '')));
    setSize(liveItem.size || widgetEntry?.defaultSize || '1x1');
    setConfigState({
      ...(widgetEntry?.defaultConfig ?? {}),
      ...(liveItem.config ?? {}),
    });
    const hasCustomShell = Boolean(liveItem.shell && Object.keys(liveItem.shell).length > 0);
    setShellEnabled(hasCustomShell);
    setShellValues(
      shellToFormValues(
        liveItem.shell ?? {
          opacity: 0.9,
          borderRadius: iconBorderRadius,
          glass: true,
          frameless: false,
        },
      ),
    );
    setNotice(null);
  }, [open, targetItemId]); // eslint-disable-line react-hooks/exhaustive-deps

  const rawResolvedIcon = resolveAssetUrl(icon.trim());
  const idbResolvedIcon = useIdbAssetUrl(rawResolvedIcon);
  const safePreviewIconSrc = sanitizeHttpUrl(idbResolvedIcon, true);

  if (!editingItem || !liveItem) return null;

  const item = liveItem;
  const isFolder = item.type === 'folder';
  const isWidget = item.type === 'widget';
  const isLink = item.type === 'link';
  const isSystemOrTool = item.type === 'system' || item.type === 'tool';
  const widgetEntry = isWidget ? getWidgetRegistryEntry(item.widgetType) : undefined;
  const supportedSizes: readonly ItemSize[] = isWidget
    ? (widgetEntry?.supportedSizes ?? ITEM_SIZES)
    : ITEM_SIZES;

  const currentIconifyId =
    typeof configState.iconifyId === 'string' ? configState.iconifyId : undefined;
  const currentIconifyColor =
    typeof configState.iconifyColor === 'string' ? configState.iconifyColor : undefined;

  const stripIconifyMeta = (prev: Record<string, unknown>): Record<string, unknown> => {
    const next = { ...prev };
    delete next.iconifyId;
    delete next.iconifyColor;
    return next;
  };

  const handleFetchIcon = async () => {
    const normalized = normalizeUrl(url);
    if (!normalized) {
      setNotice({ type: 'err', text: '请先输入有效的网站地址' });
      return;
    }
    setFetching(true);
    setNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.icon) {
        setIcon(info.icon);
        setConfigState(stripIconifyMeta);
      }
      if (info.title && !name.trim()) setName(info.title.slice(0, 20));
      if (info.fallbackColor) setBgColor(info.fallbackColor);
      if (info.iconText && !iconText.trim()) setIconText(info.iconText);
      setNotice({ type: 'ok', text: '已自动抓取站点图标与信息' });
    } catch {
      const fallback = getFaviconUrl(normalized);
      if (fallback) {
        setIcon(fallback);
        setConfigState(stripIconifyMeta);
      }
      setNotice({ type: 'ok', text: '已使用站点默认 Favicon' });
    } finally {
      setFetching(false);
    }
  };

  const handleLocalIconUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'err', text: '请选择有效的图片文件（PNG / WebP / JPG / SVG / ICO）' });
      return;
    }

    setUploadingIcon(true);
    setNotice(null);
    try {
      const isSvg = file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
      if (!isAuthenticated || isSvg || file.size > 6 * 1024) {
        // Guest or SVG or >6KB: rasterize & store safely via saveLocalIconToIdb (<=6KB inline DataURI, >6KB idb://icon-*)
        const localHandleOrDataUri = await saveLocalIconToIdb(file);
        setIcon(localHandleOrDataUri);
        setConfigState(stripIconifyMeta);
        setNotice({
          type: 'ok',
          text: isIdbAssetUrl(localHandleOrDataUri)
            ? '高清图标已离线缓存至本地 IndexedDB'
            : '图标已光栅化优化并内联保存',
        });
      } else {
        try {
          const uploaded = await uploadApi.uploadImage(file, 'icon');
          setIcon(uploaded.url);
          setConfigState(stripIconifyMeta);
          setNotice({ type: 'ok', text: '图标已上传并支持云端多端同步' });
        } catch {
          const fallbackLocal = await saveLocalIconToIdb(file);
          setIcon(fallbackLocal);
          setConfigState(stripIconifyMeta);
          setNotice({ type: 'ok', text: '云端不可达，已自动转为本地离线图标保存' });
        }
      }
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '处理本地图标失败',
      });
    } finally {
      setUploadingIcon(false);
    }
  };

  const handleShellChange = (patch: Record<string, unknown>) => {
    setShellEnabled(true);
    setShellValues((prev) => ({ ...prev, ...patch }));
  };

  const handleResetShell = () => {
    setShellEnabled(false);
    setShellValues(
      shellToFormValues({
        opacity: 0.9,
        borderRadius: iconBorderRadius,
        glass: true,
        frameless: false,
      }),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNotice({ type: 'err', text: '名称不能为空' });
      return;
    }
    if (isLink && !url.trim()) {
      setNotice({ type: 'err', text: '网站链接不能为空' });
      return;
    }

    const cleanedConfig = Object.keys(configState).length > 0 ? configState : undefined;
    const cleanedShell = buildTileShellPatch(shellEnabled, shellValues);

    if (isWidget) {
      updateItem(
        item.id,
        {
          name: trimmedName,
          size,
          config: cleanedConfig,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    } else if (isFolder) {
      updateItem(
        item.id,
        {
          name: trimmedName,
          size,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    } else {
      const normalizedLinkUrl = isLink ? normalizeUrl(url) : item.url;
      updateItem(
        item.id,
        {
          name: trimmedName,
          size: editingItem.folderId ? '1x1' : size,
          ...(isLink ? { url: normalizedLinkUrl } : {}),
          icon: icon.trim() || undefined,
          iconText: iconText.trim() || getFallbackIconText(trimmedName, normalizedLinkUrl),
          bgColor,
          config: cleanedConfig,
          shell: cleanedShell,
        },
        editingItem.pageIndex,
      );
    }

    onClose();
  };

  const handleDelete = () => {
    removeItem(item.id, editingItem.pageIndex);
    onClose();
  };

  const isCompactIconSource =
    icon.startsWith('data:image/') || isIdbAssetUrl(icon.trim());

  const headerTitle = isWidget
    ? `配置小组件 · ${widgetEntry?.name ?? item.name}`
    : isFolder
      ? '编辑文件夹与卡片外观'
      : isSystemOrTool
        ? '编辑系统工具磁贴'
        : '编辑图标与矢量改色';

  const previewShellRadius = shellEnabled
    ? Number(shellValues.borderRadius ?? iconBorderRadius)
    : iconBorderRadius;
  const previewShellOpacity = shellEnabled ? Number(shellValues.opacity ?? 0.9) : 0.9;
  const previewShellFrameless = shellEnabled && Boolean(shellValues.frameless);
  const previewShellGlass = !shellEnabled || Boolean(shellValues.glass);
  const previewShellTint =
    shellEnabled && typeof shellValues.bgTint === 'string' && shellValues.bgTint.trim()
      ? shellValues.bgTint.trim()
      : '';

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={headerTitle}
      className="w-[860px] max-w-[95vw] mac-window-content flex flex-col max-h-[90vh]"
    >
      {/* Header */}
      <header className="h-12 shrink-0 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {isWidget ? (
            <Blocks className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : isFolder ? (
            <Folder className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : isSystemOrTool ? (
            <Wrench className="w-4 h-4 text-[#1890ff] shrink-0" />
          ) : (
            <Pencil className="w-4 h-4 text-[#1890ff] shrink-0" />
          )}
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)] truncate">
            {headerTitle}
          </h2>
          {notice && (
            <span
              className={`text-[11px] px-2.5 py-0.5 rounded-full truncate ${
                notice.type === 'ok'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/15 text-red-600 dark:text-red-300'
              }`}
            >
              {notice.text}
            </span>
          )}
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
        {/* Dual-Column Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-[var(--mac-divider)] overflow-y-auto md:overflow-hidden mac-scrollbar">
          {/* LEFT PANE: Appearance, Size & Shell / Icon Base Props */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar">
            {/* Live Preview Card */}
            {isWidget || isFolder ? (
              <div className="rounded-2xl p-4 bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-900 flex items-center justify-between gap-4">
                <div
                  className={`flex-1 p-3.5 transition-all flex items-center gap-3 ${
                    previewShellFrameless
                      ? ''
                      : 'border border-white/25 shadow-lg'
                  } ${previewShellGlass && !previewShellFrameless ? 'backdrop-blur-md' : ''}`}
                  style={{
                    borderRadius: `${previewShellRadius}px`,
                    backgroundColor: previewShellFrameless
                      ? 'transparent'
                      : previewShellTint
                        ? previewShellTint
                        : `rgba(255, 255, 255, ${Math.max(0.12, previewShellOpacity * 0.22)})`,
                  }}
                >
                  <div
                    className="w-11 h-11 rounded-xl flex items-center justify-center text-white shadow shrink-0"
                    style={{
                      background:
                        widgetEntry?.accentGradient ??
                        'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
                    }}
                  >
                    {isFolder ? (
                      <Folder className="w-5 h-5" />
                    ) : (
                      <Blocks className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 text-white">
                    <div className="text-sm font-semibold truncate">
                      {name.trim() || item.name}
                    </div>
                    <div className="text-[11px] text-white/75 truncate mt-0.5">
                      {isFolder
                        ? `包含 ${item.children?.length ?? 0} 个项目 · 尺寸 ${size}`
                        : `${widgetEntry?.description ?? '桌面组件'} · 尺寸 ${size}`}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-mac p-3.5 flex items-center gap-4">
                <div
                  className="w-14 h-14 shrink-0 overflow-hidden flex items-center justify-center shadow-md transition-all"
                  style={{
                    borderRadius: `${iconBorderRadius}px`,
                    backgroundColor: bgColor === 'transparent' ? 'transparent' : bgColor,
                  }}
                >
                  {safePreviewIconSrc ? (
                    <img
                      src={safePreviewIconSrc}
                      alt={name}
                      className="w-[72%] h-[72%] object-contain"
                      onError={() => {
                        if (!isIdbAssetUrl(icon.trim())) {
                          setIcon('');
                        }
                      }}
                    />
                  ) : (
                    <span className="text-base font-bold text-white select-none">
                      {iconText.trim() || getFallbackIconText(name, url)}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
                      {name || '未命名图标'}
                    </span>
                    {currentIconifyId && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#1890ff]/12 text-[#1890ff] shrink-0">
                        {currentIconifyId}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--mac-text-secondary)] truncate mt-0.5">
                    {isLink ? url || 'https://...' : item.description || '内置系统工具磁贴'}
                  </div>
                </div>
                {icon.trim() && (
                  <button
                    type="button"
                    title="清除图标图片，改用纯文字徽标"
                    onClick={() => {
                      setIcon('');
                      setConfigState(stripIconifyMeta);
                    }}
                    className="p-1.5 rounded-lg text-[var(--mac-text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}

            {/* Name Field */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">名称 *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入磁贴显示名称"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
            </div>

            {/* Link / Tool Specific Fields */}
            {!isWidget && !isFolder && (
              <>
                {isLink && (
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      网站链接（URL）*
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="https://example.com"
                        className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                      />
                      <button
                        type="button"
                        disabled={fetching}
                        onClick={() => void handleFetchIcon()}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                      >
                        {fetching ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wand2 className="w-3.5 h-3.5" />
                        )}
                        抓取图标
                      </button>
                    </div>
                  </div>
                )}

                {/* Icon Image URL + Guest-Ready Local Upload */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      图标来源（外链或本地上传，免登录可用）
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={
                        isCompactIconSource
                          ? isIdbAssetUrl(icon.trim())
                            ? `[本地高清缓存] ${icon.trim()}`
                            : currentIconifyId
                              ? `[Iconify 2x 位图] ${currentIconifyId}`
                              : '[内联优化位图 DataURI]'
                          : icon
                      }
                      readOnly={isCompactIconSource}
                      onChange={(e) => {
                        setIcon(e.target.value);
                        setConfigState(stripIconifyMeta);
                      }}
                      placeholder="粘贴 https:// 图标地址，或点击右侧本地上传"
                      className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                    <button
                      type="button"
                      disabled={uploadingIcon}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
                    >
                      {uploadingIcon ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      本地上传
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={(e) => void handleLocalIconUpload(e)}
                      className="hidden"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                      文字徽标（无图标时显示）
                    </label>
                    <input
                      type="text"
                      maxLength={4}
                      value={iconText}
                      onChange={(e) => setIconText(e.target.value)}
                      placeholder="如 GH"
                      className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                    />
                  </div>
                  <div className="space-y-1 flex flex-col justify-end">
                    <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-[#1890ff] shrink-0" />
                      右侧可搜索 20万+ 矢量图标并自由着色
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    图标背景底色
                  </label>
                  <MacColorPicker
                    value={bgColor}
                    swatches={CUSTOM_ICON_BG_SWATCHES}
                    onChange={setBgColor}
                  />
                </div>
              </>
            )}

            {/* Layout Size (all 5 sizes incl '1x2') */}
            {!editingItem.folderId && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  磁贴布局尺寸（5 档自由比例）
                </label>
                <div className="flex flex-wrap gap-2">
                  {supportedSizes.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setSize(sz)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                        size === sz
                          ? 'bg-[#1890ff] text-white border-[#1890ff] shadow-sm'
                          : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[#1890ff]/50'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Widget Shell Style Config in Left Pane */}
            {isWidget && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
                    卡片外壳材质 (Shell)
                  </span>
                  {shellEnabled ? (
                    <button
                      type="button"
                      onClick={handleResetShell}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1890ff] hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复跟随全局设置
                    </button>
                  ) : (
                    <span className="text-[11px] text-[var(--mac-text-secondary)]">
                      当前跟随全局设置
                    </span>
                  )}
                </div>
                <SchemaConfigForm
                  schema={SHELL_CONFIG_SCHEMA}
                  values={shellValues}
                  onChange={handleShellChange}
                  onResetDefaults={handleResetShell}
                />
              </div>
            )}
          </div>

          {/* RIGHT PANE: Widget Schema Config OR Iconify Picker OR Folder Shell */}
          <div className="md:col-span-6 p-5 space-y-4 overflow-y-auto mac-scrollbar bg-black/[0.015] dark:bg-white/[0.015]">
            {isWidget ? (
              <SchemaConfigForm
                title={`${widgetEntry?.name ?? '组件'}实例专属配置`}
                schema={widgetEntry?.configSchema ?? []}
                values={configState}
                onChange={(patch) => setConfigState((prev) => ({ ...prev, ...patch }))}
                onResetDefaults={() =>
                  setConfigState({ ...(widgetEntry?.defaultConfig ?? {}) })
                }
                emptyText="该小组件开箱即用，无需额外实例参数配置"
              />
            ) : isFolder ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
                    文件夹外壳样式覆盖
                  </span>
                  {shellEnabled ? (
                    <button
                      type="button"
                      onClick={handleResetShell}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1890ff] hover:underline cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复跟随全局
                    </button>
                  ) : (
                    <span className="text-[11px] text-[var(--mac-text-secondary)]">
                      跟随全局图标圆角与透明度
                    </span>
                  )}
                </div>
                <SchemaConfigForm
                  schema={SHELL_CONFIG_SCHEMA}
                  values={shellValues}
                  onChange={handleShellChange}
                  onResetDefaults={handleResetShell}
                />
              </div>
            ) : (
              <IconifyPicker
                initialIconifyId={currentIconifyId}
                initialColor={currentIconifyColor}
                previewBgColor={bgColor}
                onPreviewBgColorChange={setBgColor}
                onSelect={({ dataUri, iconifyId, iconifyColor }) => {
                  setIcon(dataUri);
                  setConfigState((prev) => ({
                    ...prev,
                    iconifyId,
                    iconifyColor,
                  }));
                  setNotice({
                    type: 'ok',
                    text: `已应用矢量图标 ${iconifyId} 并安全光栅化为 2x 高清位图`,
                  });
                }}
              />
            )}
          </div>
        </div>

        {/* Footer */}
        <footer className="shrink-0 px-5 py-3.5 border-t border-[var(--mac-divider)] flex items-center justify-between gap-3 mac-window-content">
          <button
            type="button"
            onClick={handleDelete}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除此项
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm cursor-pointer"
            >
              保存修改
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};
