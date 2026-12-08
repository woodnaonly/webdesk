import React, { useRef, useState } from 'react';
import { Loader2, Sparkles, Upload, Wand2, X } from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import { IconifyPicker } from '@/components/modals/IconifyPicker';
import { MacColorPicker } from '@/components/modals/ModalShell';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/defaultPresets';
import { useIconFileUpload } from '@/hooks/useIconFileUpload';
import { useIdbAssetUrl } from '@/hooks/useIdbAssetUrl';
import type { DesktopItem, DockItem, ItemSize } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import {
  ITEM_SIZES,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { isIdbAssetUrl, sanitizeHttpUrl } from '@/utils/urlSafety';

export interface CustomIconFormPanelProps {
  isAuthenticated: boolean;
  iconBorderRadius: number;
  currentPage: number;
  onAddDesktopItem: (
    item: Omit<DesktopItem, 'id'> & { id?: string },
    pageIndex?: number,
  ) => void;
  onAddDockItem: (item: Omit<DockItem, 'id'> & { id?: string }) => void;
}

export const CustomIconFormPanel: React.FC<CustomIconFormPanelProps> = ({
  isAuthenticated,
  iconBorderRadius,
  currentPage,
  onAddDesktopItem,
  onAddDockItem,
}) => {
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [customIconUrl, setCustomIconUrl] = useState('');
  const [customIconText, setCustomIconText] = useState('');
  const [customBgColor, setCustomBgColor] = useState<string>(CUSTOM_ICON_BG_SWATCHES[1]);
  const [customSize, setCustomSize] = useState<ItemSize>('1x1');
  const [customIconifyMeta, setCustomIconifyMeta] = useState<{
    iconifyId: string;
    iconifyColor: string;
  } | null>(null);
  const [fetchingIcon, setFetchingIcon] = useState(false);
  const [customNotice, setCustomNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const iconUploadRef = useRef<HTMLInputElement | null>(null);

  const { uploadingIcon, handleIconInputChange: handleUploadIconFile } = useIconFileUpload({
    isAuthenticated,
    onSuccess: (nextIcon) => {
      setCustomIconUrl(nextIcon);
      setCustomIconifyMeta(null);
    },
    onNotice: setCustomNotice,
    messages: {
      idbCached: '本地图标已存入 IndexedDB 高清离线缓存',
      inlineRasterized: '本地图标已安全光栅化为轻量高清位图',
      cloudUploaded: '本地图标已上传并支持云端同步',
      cloudFallbackIdb: '已离线固化保存本地图标',
      processFailed: '处理图标失败',
    },
  });

  const rawCustomIconResolved = resolveAssetUrl(customIconUrl.trim());
  const idbCustomIconResolved = useIdbAssetUrl(rawCustomIconResolved);
  const safeCustomPreviewSrc = sanitizeHttpUrl(idbCustomIconResolved, true);

  const isCompactCustomIcon =
    customIconUrl.startsWith('data:image/') || isIdbAssetUrl(customIconUrl.trim());

  const handleFetchIcon = async () => {
    const normalized = normalizeUrl(customUrl);
    if (!normalized) {
      setCustomNotice({ type: 'err', text: '请先输入有效的网站地址' });
      return;
    }
    setFetchingIcon(true);
    setCustomNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.title && !customName.trim()) {
        setCustomName(info.title.slice(0, 20));
      }
      if (info.icon) {
        setCustomIconUrl(info.icon);
        setCustomIconifyMeta(null);
      }
      if (info.iconText && !customIconText.trim()) {
        setCustomIconText(info.iconText);
      }
      if (info.fallbackColor) {
        setCustomBgColor(info.fallbackColor);
      }
      setCustomNotice({ type: 'ok', text: '已自动获取网站标题与图标' });
    } catch {
      const fallbackIcon = getFaviconUrl(normalized);
      setCustomIconUrl(fallbackIcon);
      setCustomIconifyMeta(null);
      if (!customName.trim()) {
        try {
          setCustomName(new URL(normalized).hostname.replace(/^www\./, ''));
        } catch {
          // ignore
        }
      }
      setCustomNotice({ type: 'ok', text: '已生成网站默认 Favicon，可直接预览保存' });
    } finally {
      setFetchingIcon(false);
    }
  };

  const handleSaveCustomIcon = (target: 'desktop' | 'dock') => {
    const normalized = normalizeUrl(customUrl);
    const name = customName.trim();
    if (!normalized) {
      setCustomNotice({ type: 'err', text: '请输入网站地址（URL）' });
      return;
    }
    if (!name) {
      setCustomNotice({ type: 'err', text: '请输入图标名称' });
      return;
    }

    const iconText = customIconText.trim() || getFallbackIconText(name, normalized);
    const bgColor = customBgColor || getFallbackColor(name + normalized);
    const icon = customIconUrl.trim() || undefined;

    if (target === 'desktop') {
      onAddDesktopItem(
        {
          type: 'link',
          name,
          url: normalized,
          size: customSize,
          icon,
          iconText,
          bgColor,
          config: customIconifyMeta
            ? {
                iconifyId: customIconifyMeta.iconifyId,
                iconifyColor: customIconifyMeta.iconifyColor,
              }
            : undefined,
        },
        currentPage,
      );
      setCustomNotice({ type: 'ok', text: `已将「${name}」添加到当前桌面页` });
    } else {
      onAddDockItem({
        type: 'link',
        name,
        url: normalized,
        icon,
        iconText,
        bgColor,
      });
      setCustomNotice({ type: 'ok', text: `已将「${name}」固定到底部 Dock 栏` });
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Form + Iconify Vector Picker */}
      <div className="lg:col-span-8 space-y-4">
        {customNotice && (
          <div
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between ${
              customNotice.type === 'ok'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
            }`}
          >
            <span>{customNotice.text}</span>
            <button
              type="button"
              onClick={() => setCustomNotice(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="bg-mac p-4 space-y-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--mac-text-primary)]">
              网站地址（URL）
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://example.com"
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
              <button
                type="button"
                disabled={fetchingIcon}
                onClick={() => void handleFetchIcon()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#1890ff] hover:bg-[#1677ff] text-white transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                {fetchingIcon ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                获取图标
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                图标名称
              </label>
              <input
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="例如：GitHub"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                纯文字徽标（无图片时显示）
              </label>
              <input
                type="text"
                maxLength={4}
                value={customIconText}
                onChange={(e) => setCustomIconText(e.target.value)}
                placeholder="自动取前 2 字"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--mac-text-primary)]">
              图标图片链接（或本地上传，游客免登录可用）
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={
                  isCompactCustomIcon
                    ? isIdbAssetUrl(customIconUrl.trim())
                      ? `[本地高清缓存] ${customIconUrl.trim()}`
                      : customIconifyMeta
                        ? `[Iconify 2x 位图] ${customIconifyMeta.iconifyId}`
                        : '[内联优化位图 DataURI]'
                    : customIconUrl
                }
                readOnly={isCompactCustomIcon}
                onChange={(e) => {
                  setCustomIconUrl(e.target.value);
                  setCustomIconifyMeta(null);
                }}
                placeholder="可选，留空则显示纯文字背景图标"
                className="flex-1 px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
              />
              {customIconUrl.trim() && (
                <button
                  type="button"
                  title="清除已选图标图片"
                  onClick={() => {
                    setCustomIconUrl('');
                    setCustomIconifyMeta(null);
                  }}
                  className="px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:text-red-500 text-[var(--mac-text-secondary)] cursor-pointer shrink-0"
                >
                  清除
                </button>
              )}
              <button
                type="button"
                disabled={uploadingIcon}
                onClick={() => iconUploadRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] cursor-pointer shrink-0"
              >
                {uploadingIcon ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                本地上传
              </button>
              <input
                ref={iconUploadRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleUploadIconFile(e)}
                className="hidden"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                背景底色
              </label>
              <MacColorPicker
                value={customBgColor}
                swatches={CUSTOM_ICON_BG_SWATCHES}
                onChange={setCustomBgColor}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                图标尺寸（5 档比例）
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ITEM_SIZES.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setCustomSize(sz)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      customSize === sz
                        ? 'bg-[#1890ff] text-white border-[#1890ff]'
                        : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)]'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Embedded Iconify 200k+ Vector Search & Recolor */}
        <IconifyPicker
          initialIconifyId={customIconifyMeta?.iconifyId}
          initialColor={customIconifyMeta?.iconifyColor}
          previewBgColor={customBgColor}
          onPreviewBgColorChange={setCustomBgColor}
          onSelect={({ dataUri, iconifyId, iconifyColor }) => {
            setCustomIconUrl(dataUri);
            setCustomIconifyMeta({ iconifyId, iconifyColor });
            setCustomNotice({
              type: 'ok',
              text: `已选用矢量图标 ${iconifyId} 并安全光栅化`,
            });
          }}
        />
      </div>

      {/* Right Live Preview & Actions */}
      <div className="lg:col-span-4 flex flex-col gap-4">
        <div className="bg-mac p-5 flex flex-col items-center justify-center gap-3 text-center">
          <div className="text-xs font-medium text-[var(--mac-text-secondary)]">
            桌面图标实时预览
          </div>
          <div className="p-6 rounded-2xl bg-gradient-to-br from-slate-700 via-indigo-900 to-slate-800 flex flex-col items-center justify-center gap-2 w-full">
            <div
              className="w-16 h-16 overflow-hidden flex items-center justify-center shadow-lg transition-all"
              style={{
                borderRadius: `${iconBorderRadius}px`,
                backgroundColor:
                  customBgColor === 'transparent' ? 'transparent' : customBgColor,
              }}
            >
              {safeCustomPreviewSrc ? (
                <img
                  src={safeCustomPreviewSrc}
                  alt={customName || '预览'}
                  className="w-[72%] h-[72%] object-contain"
                  onError={() => {
                    if (!isIdbAssetUrl(customIconUrl.trim())) {
                      setCustomIconUrl('');
                    }
                  }}
                />
              ) : (
                <span className="text-lg font-bold text-white select-none">
                  {customIconText.trim() ||
                    getFallbackIconText(customName || 'WD', customUrl)}
                </span>
              )}
            </div>
            <span className="text-xs text-white tile-label-shadow truncate max-w-[150px]">
              {customName.trim() || '图标名称'}
            </span>
          </div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[#1890ff]" />
            尺寸 {customSize} · 圆角 {iconBorderRadius}px
          </div>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => handleSaveCustomIcon('desktop')}
            className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[#1890ff] hover:bg-[#1677ff] text-white shadow-sm transition-colors cursor-pointer"
          >
            保存到当前桌面页
          </button>
          <button
            type="button"
            onClick={() => handleSaveCustomIcon('dock')}
            className="w-full py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[#1890ff] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
          >
            固定到底部 Dock 栏
          </button>
        </div>
      </div>
    </div>
  );
};
