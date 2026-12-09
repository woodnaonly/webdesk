import type React from 'react';
import { useCallback, useId, useMemo, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import {
  IconAppearanceEditor,
  IconifyPickerPanel,
} from '@/components/modals/shared/IconAppearanceEditor';
import { useIconAppearanceForm } from '@/components/modals/shared/useIconAppearanceForm';
import type { DesktopItem, DesktopPage, DockItem } from '@/types';
import { getFallbackColor, getFallbackIconText, getFaviconUrl, normalizeUrl } from '@/utils/layout';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';

export interface CustomIconFormPanelProps {
  isAuthenticated: boolean;
  iconBorderRadius: number;
  pages: DesktopPage[];
  currentPage: number;
  onAddDesktopItem: (item: Omit<DesktopItem, 'id'> & { id?: string }, pageIndex?: number) => void;
  onAddItemToFolder?: (
    folderId: string,
    item: Omit<DesktopItem, 'id'> & { id?: string },
    pageIndex?: number,
  ) => void;
  onAddDockItem: (item: Omit<DockItem, 'id'> & { id?: string }) => void;
}

const CUSTOM_UPLOAD_MESSAGES = {
  idbCached: '本地图标已存入 IndexedDB 高清离线缓存',
  inlineRasterized: '本地图标已安全光栅化为轻量高清位图',
  cloudUploaded: '本地图标已上传并支持云端同步',
  cloudFallbackIdb: '已离线固化保存本地图标',
  processFailed: '处理图标失败',
};

const CUSTOM_FETCH_MESSAGES = {
  invalidUrl: '请先输入有效的网站地址',
  fetched: '已自动获取网站标题与图标',
  faviconFallback: '已生成网站默认 Favicon，可直接预览保存',
  iconifyApplied: (iconifyId: string) => `已选用矢量图标 ${iconifyId} 并安全光栅化`,
};

export const CustomIconFormPanel: React.FC<CustomIconFormPanelProps> = ({
  isAuthenticated,
  iconBorderRadius,
  pages,
  currentPage,
  onAddDesktopItem,
  onAddItemToFolder,
  onAddDockItem,
}) => {
  const appearance = useIconAppearanceForm({
    isAuthenticated,
    fillHostnameOnFetchFallback: true,
    uploadMessages: CUSTOM_UPLOAD_MESSAGES,
    fetchMessages: CUSTOM_FETCH_MESSAGES,
  });

  const [description, setDescription] = useState('');
  const [destination, setDestination] = useState<string>('current');
  const [fetchingMeta, setFetchingMeta] = useState(false);
  const descInputId = useId();
  const destSelectId = useId();

  const folderOptions = useMemo(() => {
    const out: Array<{
      folderId: string;
      folderName: string;
      pageIndex: number;
      pageName: string;
    }> = [];
    pages.forEach((p, pageIndex) => {
      for (const it of p.items) {
        if (it.type === 'folder') {
          out.push({
            folderId: it.id,
            folderName: it.name,
            pageIndex,
            pageName: p.name || `第 ${pageIndex + 1} 页`,
          });
        }
      }
    });
    return out;
  }, [pages]);

  const handleFetchIconWithMetadata = useCallback(async () => {
    const normalized = normalizeUrl(appearance.url);
    if (!normalized) {
      appearance.setNotice({ type: 'err', text: CUSTOM_FETCH_MESSAGES.invalidUrl });
      return;
    }

    setFetchingMeta(true);
    appearance.setNotice(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.icon) {
        appearance.handleIconUrlChange(info.icon);
      }
      if (info.title && !appearance.name.trim()) {
        appearance.setName(info.title.slice(0, 20));
      }
      const preferredColor =
        typeof info.themeColor === 'string' && isSafeColorOrGradient(info.themeColor)
          ? info.themeColor.trim()
          : info.fallbackColor;
      if (preferredColor) {
        appearance.setBgColor(preferredColor);
      }
      if (info.iconText && !appearance.iconText.trim()) {
        appearance.setIconText(info.iconText);
      }
      if (typeof info.description === 'string' && info.description.trim() && !description.trim()) {
        setDescription(info.description.trim().slice(0, 160));
      }
      appearance.setNotice({
        type: 'ok',
        text: info.themeColor ? '已自动获取图标、主题色与网站简介' : CUSTOM_FETCH_MESSAGES.fetched,
      });
    } catch {
      const fallback = getFaviconUrl(normalized);
      if (fallback) {
        appearance.handleIconUrlChange(fallback);
      }
      appearance.setNotice({ type: 'ok', text: CUSTOM_FETCH_MESSAGES.faviconFallback });
    } finally {
      setFetchingMeta(false);
    }
  }, [appearance, description]);

  const handleSaveCustomIcon = (targetOverride?: 'dock') => {
    const normalized = normalizeUrl(appearance.url);
    const name = appearance.name.trim();
    if (!normalized) {
      appearance.setNotice({ type: 'err', text: '请输入网站地址（URL）' });
      return;
    }
    if (!name) {
      appearance.setNotice({ type: 'err', text: '请输入图标名称' });
      return;
    }

    const iconText = appearance.iconText.trim() || getFallbackIconText(name, normalized);
    const bgColor = appearance.bgColor || getFallbackColor(name + normalized);
    const icon = appearance.icon.trim() || undefined;
    const safeDesc = description.trim().slice(0, 160) || undefined;

    if (targetOverride === 'dock' || destination === 'dock') {
      onAddDockItem({
        type: 'link',
        name,
        url: normalized,
        icon,
        iconText,
        bgColor,
      });
      appearance.setNotice({ type: 'ok', text: `已将「${name}」固定到底部 Dock 栏` });
      return;
    }

    const baseItem = {
      type: 'link' as const,
      name,
      url: normalized,
      size: appearance.size,
      icon,
      iconText,
      bgColor,
      description: safeDesc,
      config: appearance.iconifyMeta
        ? {
            iconifyId: appearance.iconifyMeta.iconifyId,
            iconifyColor: appearance.iconifyMeta.iconifyColor,
          }
        : undefined,
    };

    if (destination.startsWith('folder:') && onAddItemToFolder) {
      const folderId = destination.slice('folder:'.length);
      const hit = folderOptions.find((f) => f.folderId === folderId);
      if (hit) {
        onAddItemToFolder(folderId, { ...baseItem, size: '1x1' }, hit.pageIndex);
        appearance.setNotice({
          type: 'ok',
          text: `已将「${name}」添加到文件夹「${hit.folderName}」`,
        });
        return;
      }
    }

    const targetPageIdx = destination.startsWith('page:')
      ? Number.parseInt(destination.slice('page:'.length), 10)
      : currentPage;
    const resolvedPageIdx =
      Number.isInteger(targetPageIdx) && targetPageIdx >= 0 && targetPageIdx < pages.length
        ? targetPageIdx
        : currentPage;
    const targetPageName = pages[resolvedPageIdx]?.name || `第 ${resolvedPageIdx + 1} 页`;

    onAddDesktopItem(baseItem, resolvedPageIdx);
    appearance.setNotice({ type: 'ok', text: `已将「${name}」添加到「${targetPageName}」` });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Form + Iconify Vector Picker */}
      <div className="lg:col-span-8 space-y-4">
        {appearance.notice && (
          <div
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center justify-between ${
              appearance.notice.type === 'ok'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/25'
            }`}
          >
            <span>{appearance.notice.text}</span>
            <button
              type="button"
              onClick={() => appearance.setNotice(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <IconAppearanceEditor
          layout="custom"
          name={appearance.name}
          onNameChange={appearance.setName}
          nameLabel="图标名称"
          namePlaceholder="例如：GitHub"
          showUrlField
          url={appearance.url}
          onUrlChange={appearance.setUrl}
          urlLabel="网站地址（URL）"
          fetchButtonLabel="获取图标"
          fetchingIcon={appearance.fetchingIcon || fetchingMeta}
          onFetchIcon={() => void handleFetchIconWithMetadata()}
          icon={appearance.icon}
          iconSourceDisplay={appearance.iconSourceDisplay}
          isCompactIcon={appearance.isCompactIcon}
          onIconUrlChange={appearance.handleIconUrlChange}
          onClearIcon={appearance.handleClearIcon}
          showClearIconButton
          iconSourceLabel="图标图片链接（或本地上传，游客免登录可用）"
          iconSourcePlaceholder="可选，留空则显示纯文字背景图标"
          uploadingIcon={appearance.uploadingIcon}
          onLocalIconUpload={(e) => void appearance.handleLocalIconUpload(e)}
          iconText={appearance.iconText}
          onIconTextChange={appearance.setIconText}
          iconTextLabel="纯文字徽标（无图片时显示）"
          iconTextPlaceholder="自动取前 2 字"
          bgColor={appearance.bgColor}
          onBgColorChange={appearance.setBgColor}
          bgColorLabel="背景底色"
          showSizeSelector
          size={appearance.size}
          onSizeChange={appearance.setSize}
          sizeLabel="图标尺寸（5 档比例）"
        />

        {/* Optional Website Description (auto-populated from /directory/fetch-icon) */}
        <div className="bg-mac p-3.5 space-y-1.5">
          <label
            htmlFor={descInputId}
            className="text-xs font-medium text-[var(--mac-text-primary)]"
          >
            网站简介（可选，悬停提示并参与搜索）
          </label>
          <input
            id={descInputId}
            type="text"
            maxLength={160}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="点击上方「获取图标」可自动抓取站点描述与品牌主题色"
            className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </div>

        {/* Embedded Iconify 200k+ Vector Search & Recolor */}
        <IconifyPickerPanel
          initialIconifyId={appearance.iconifyMeta?.iconifyId}
          initialColor={appearance.iconifyMeta?.iconifyColor}
          previewBgColor={appearance.bgColor}
          onPreviewBgColorChange={appearance.setBgColor}
          onSelect={appearance.handleSelectIconify}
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
                  appearance.bgColor === 'transparent' ? 'transparent' : appearance.bgColor,
              }}
            >
              {appearance.safePreviewIconSrc ? (
                <img
                  src={appearance.safePreviewIconSrc}
                  alt={appearance.name || '预览'}
                  className="w-[72%] h-[72%] object-contain"
                  onError={appearance.handlePreviewImageError}
                />
              ) : (
                <span className="text-lg font-bold text-white select-none">
                  {appearance.iconText.trim() ||
                    getFallbackIconText(appearance.name || 'WD', appearance.url)}
                </span>
              )}
            </div>
            <span className="text-xs text-white tile-label-shadow truncate max-w-[150px]">
              {appearance.name.trim() || '图标名称'}
            </span>
          </div>
          <div className="text-[11px] text-[var(--mac-text-secondary)] flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[var(--p-c)]" />
            尺寸 {appearance.size} · 圆角 {iconBorderRadius}px
          </div>
        </div>

        <div className="bg-mac p-3.5 space-y-2">
          <label
            htmlFor={destSelectId}
            className="text-xs font-medium text-[var(--mac-text-primary)] block"
          >
            目标添加位置
          </label>
          <select
            id={destSelectId}
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            className="w-full px-2.5 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          >
            <option value="current">
              当前桌面页（{pages[currentPage]?.name || `第 ${currentPage + 1} 页`}）
            </option>
            {pages.length > 1 && (
              <optgroup label="指定桌面分页">
                {pages.map((p, idx) => (
                  <option key={p.id} value={`page:${idx}`}>
                    {p.name || `第 ${idx + 1} 页`}
                  </option>
                ))}
              </optgroup>
            )}
            {folderOptions.length > 0 && (
              <optgroup label="指定文件夹">
                {folderOptions.map((f) => (
                  <option key={f.folderId} value={`folder:${f.folderId}`}>
                    📁 {f.folderName}（{f.pageName}）
                  </option>
                ))}
              </optgroup>
            )}
            <option value="dock">底部 Dock 栏</option>
          </select>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => handleSaveCustomIcon()}
            className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--p-c)] hover:brightness-95 text-white shadow-sm transition-colors cursor-pointer"
          >
            {destination === 'dock'
              ? '固定到底部 Dock 栏'
              : destination.startsWith('folder:')
                ? '添加到所选文件夹'
                : '添加到所选桌面页'}
          </button>
          {destination !== 'dock' && (
            <button
              type="button"
              onClick={() => handleSaveCustomIcon('dock')}
              className="w-full py-2 rounded-xl text-xs font-medium bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] hover:border-[var(--p-c)] text-[var(--mac-text-primary)] transition-colors cursor-pointer"
            >
              直接固定到底部 Dock 栏
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
