import React, { useEffect, useState } from 'react';
import { Pencil, Wand2, Loader2, Trash2, Folder } from 'lucide-react';
import { directoryApi } from '@/api/endpoints';
import { CUSTOM_ICON_BG_SWATCHES } from '@/data/defaultPresets';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { ItemSize } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import {
  ITEM_SIZES,
  getFallbackColor,
  getFallbackIconText,
  getFaviconUrl,
  normalizeUrl,
} from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { MacCloseButton, MacColorPicker, ModalShell } from './ModalShell';

export interface EditItemModalProps {
  open: boolean;
  onClose: () => void;
}

export const EditItemModal: React.FC<EditItemModalProps> = ({ open, onClose }) => {
  const editingItem = useModalStore((s) => s.editingItem);
  const updateItem = useDesktopStore((s) => s.updateItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);

  const [name, setName] = useState(() => editingItem?.item.name || '');
  const [url, setUrl] = useState(() => editingItem?.item.url || '');
  const [icon, setIcon] = useState(() => editingItem?.item.icon || '');
  const [iconText, setIconText] = useState(() => editingItem?.item.iconText || '');
  const [bgColor, setBgColor] = useState(
    () =>
      editingItem?.item.bgColor ||
      getFallbackColor((editingItem?.item.name || '') + (editingItem?.item.url ?? '')),
  );
  const [size, setSize] = useState<ItemSize>(() => editingItem?.item.size || '1x1');
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && editingItem) {
      const it = editingItem.item;
      setName(it.name || '');
      setUrl(it.url || '');
      setIcon(it.icon || '');
      setIconText(it.iconText || '');
      setBgColor(it.bgColor || getFallbackColor(it.name + (it.url ?? '')));
      setSize(it.size || '1x1');
      setError(null);
    }
  }, [open, editingItem]);

  if (!editingItem) return null;

  const item = editingItem.item;
  const isFolder = item.type === 'folder';
  const isLink = item.type === 'link';

  const handleFetchIcon = async () => {
    const normalized = normalizeUrl(url);
    if (!normalized) {
      setError('请先输入有效的网站地址');
      return;
    }
    setFetching(true);
    setError(null);
    try {
      const info = await directoryApi.fetchIcon(normalized);
      if (info.icon) setIcon(info.icon);
      if (info.title && !name.trim()) setName(info.title.slice(0, 20));
      if (info.fallbackColor) setBgColor(info.fallbackColor);
      if (info.iconText && !iconText.trim()) setIconText(info.iconText);
    } catch {
      const fallback = getFaviconUrl(normalized);
      if (fallback) setIcon(fallback);
    } finally {
      setFetching(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('名称不能为空');
      return;
    }
    if (isLink && !url.trim()) {
      setError('网站链接不能为空');
      return;
    }

    updateItem(
      item.id,
      {
        name: trimmedName,
        size,
        ...(isLink
          ? {
              url: normalizeUrl(url),
              icon: icon.trim() || undefined,
              iconText: iconText.trim() || getFallbackIconText(trimmedName, url),
              bgColor,
            }
          : {}),
      },
      editingItem.pageIndex,
    );
    onClose();
  };

  const handleDelete = () => {
    removeItem(item.id, editingItem.pageIndex);
    onClose();
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabel={isFolder ? '编辑文件夹' : '编辑图标'}
      className="w-[500px] max-w-[94vw] mac-window-content"
    >
      <header className="h-12 px-5 border-b border-[var(--mac-divider)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          {isFolder ? (
            <Folder className="w-4 h-4 text-[#1890ff]" />
          ) : (
            <Pencil className="w-4 h-4 text-[#1890ff]" />
          )}
          <h2 className="text-[15px] font-semibold text-[var(--mac-text-primary)]">
            {isFolder ? '编辑文件夹' : '编辑图标'}
          </h2>
        </div>
        <MacCloseButton onClick={onClose} />
      </header>

      <form
        onSubmit={handleSubmit}
        className="p-5 space-y-4 max-h-[80vh] overflow-y-auto mac-scrollbar"
      >
        {error && (
          <div className="px-3 py-2 rounded-xl bg-red-500/12 border border-red-500/30 text-xs text-red-600 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Live Preview Row for link */}
        {isLink && (
          <div className="bg-mac p-3.5 flex items-center gap-4">
            <div
              className="w-14 h-14 shrink-0 overflow-hidden flex items-center justify-center shadow-md"
              style={{
                borderRadius: `${iconBorderRadius}px`,
                backgroundColor: bgColor === 'transparent' ? 'transparent' : bgColor,
              }}
            >
              {sanitizeHttpUrl(resolveAssetUrl(icon.trim()), true) ? (
                <img
                  src={sanitizeHttpUrl(resolveAssetUrl(icon.trim()), true)}
                  alt={name}
                  className="w-[72%] h-[72%] object-contain"
                  onError={() => setIcon('')}
                />
              ) : (
                <span className="text-base font-bold text-white select-none">
                  {iconText.trim() || getFallbackIconText(name, url)}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[var(--mac-text-primary)] truncate">
                {name || '未命名图标'}
              </div>
              <div className="text-xs text-[var(--mac-text-secondary)] truncate mt-0.5">
                {url || 'https://...'}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--mac-text-primary)]">名称 *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
            />
          </div>

          {isLink && (
            <>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  网站链接（URL）*
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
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
                    获取图标
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    图标图片 URL
                  </label>
                  <input
                    type="url"
                    value={icon}
                    onChange={(e) => setIcon(e.target.value)}
                    placeholder="留空则显示文字徽标"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/50"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                    文字徽标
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
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                  图标背景色
                </label>
                <MacColorPicker
                  value={bgColor}
                  swatches={CUSTOM_ICON_BG_SWATCHES}
                  onChange={setBgColor}
                />
              </div>
            </>
          )}

          {!editingItem.folderId && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--mac-text-primary)]">
                磁贴布局尺寸
              </label>
              <div className="flex flex-wrap gap-2">
                {ITEM_SIZES.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setSize(sz)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      size === sz
                        ? 'bg-[#1890ff] text-white border-[#1890ff]'
                        : 'bg-white/70 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)]'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <footer className="pt-3 border-t border-[var(--mac-divider)] flex items-center justify-between gap-3">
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
