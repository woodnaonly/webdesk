import React, { useEffect, useMemo, useState } from 'react';
import { Plus, X, ArrowUpRight } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { normalizeUrl, openUrl } from '@/utils/layout';
import { TileIconVisual, triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

export const FolderModal: React.FC = () => {
  const openFolderId = useModalStore((s) => s.openFolderId);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const pages = useDesktopStore((s) => s.pages);
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const renameFolder = useDesktopStore((s) => s.renameFolder);
  const addItemToFolder = useDesktopStore((s) => s.addItemToFolder);

  const found = useMemo(() => {
    if (!openFolderId) return null;
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      const folder = pages[pageIndex].items.find(
        (it) => it.id === openFolderId && it.type === 'folder',
      );
      if (folder) {
        return { folder, pageIndex };
      }
    }
    return null;
  }, [openFolderId, pages]);

  const [title, setTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');

  useEffect(() => {
    if (found?.folder) {
      setTitle(found.folder.name);
    }
    setAdding(false);
    setNewName('');
    setNewUrl('');
  }, [found?.folder?.id, found?.folder?.name]);

  if (!openFolderId || !found) return null;

  const { folder, pageIndex } = found;
  const children = folder.children ?? [];

  const commitTitle = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== folder.name) {
      renameFolder(folder.id, trimmed, pageIndex);
    } else {
      setTitle(folder.name);
    }
  };

  const handleChildClick = (child: DesktopItem) => {
    if (child.type === 'system' || child.type === 'tool') {
      closeFolder();
      triggerSystemAction(child.action);
      return;
    }
    if (child.url) {
      openUrl(child.url, openInNewTab);
    }
  };

  const handleChildContextMenu = (e: React.MouseEvent, child: DesktopItem) => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, {
      type: 'item',
      item: child,
      pageIndex,
      folderId: folder.id,
    });
  };

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(newUrl);
    if (!url) {
      toast.error('请输入有效网址');
      return;
    }
    const name = newName.trim() || url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0];
    addItemToFolder(
      folder.id,
      {
        type: 'link',
        name,
        size: '1x1',
        url,
      },
      pageIndex,
    );
    toast.success(`已添加「${name}」到文件夹`);
    setNewName('');
    setNewUrl('');
    setAdding(false);
  };

  const tileSize = Math.max(56, Math.min(72, iconSettings.size));

  return (
    <div
      onClick={closeFolder}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/35 px-4 backdrop-blur-[6px]"
    >
      {/* Floating Editable Folder Title */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-in mb-4 flex w-full max-w-[820px] items-center justify-center"
      >
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setTitle(folder.name);
              e.currentTarget.blur();
            }
          }}
          aria-label="文件夹名称"
          className="tile-label-shadow w-full max-w-[360px] rounded-xl bg-transparent px-3 py-1 text-center text-[24px] font-medium text-white outline-none transition-colors hover:bg-white/10 focus:bg-white/18"
        />
      </div>

      {/* Frosted Folder Container */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-folder-modal animate-modal-in mac-scrollbar relative max-h-[72vh] w-[92vw] max-w-[820px] min-h-[280px] overflow-y-auto rounded-[20px] p-6 sm:p-8"
      >
        <button
          type="button"
          onClick={closeFolder}
          aria-label="关闭文件夹"
          className="absolute top-3.5 right-3.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/15 text-white/85 transition-colors hover:bg-black/30 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Child Items Grid */}
        <div
          className="grid justify-items-center gap-x-6 gap-y-6"
          style={{
            gridTemplateColumns: `repeat(auto-fill, minmax(${tileSize + 24}px, 1fr))`,
          }}
        >
          {children.map((child) => (
            <button
              key={child.id}
              type="button"
              onClick={() => handleChildClick(child)}
              onContextMenu={(e) => handleChildContextMenu(e, child)}
              title={child.description ? `${child.name} — ${child.description}` : child.name}
              className="group flex flex-col items-center outline-none select-none"
            >
              <div className="transition-transform duration-150 group-hover:scale-[1.07] group-active:scale-95">
                <TileIconVisual
                  id={child.id}
                  type={child.type}
                  name={child.name}
                  url={child.url}
                  icon={child.icon}
                  iconText={child.iconText}
                  bgColor={child.bgColor}
                  action={child.action}
                  size={tileSize}
                  borderRadius={iconSettings.borderRadius}
                />
              </div>
              <span
                className="tile-label-shadow mt-1.5 w-[84px] truncate text-center text-[12px] text-white"
              >
                {child.name}
              </span>
            </button>
          ))}

          {/* Quick "+ 添加" tile inside folder */}
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="group flex flex-col items-center outline-none select-none"
          >
            <div
              className="flex items-center justify-center border border-dashed border-white/45 bg-white/15 text-white/90 transition-all duration-150 group-hover:scale-[1.06] group-hover:border-white/80 group-hover:bg-white/25"
              style={{
                width: tileSize,
                height: tileSize,
                borderRadius: Math.min(iconSettings.borderRadius, Math.round(tileSize / 2)),
              }}
            >
              <Plus className="h-6 w-6" />
            </div>
            <span className="tile-label-shadow mt-1.5 text-[12px] text-white/90">添加</span>
          </button>
        </div>

        {/* Inline Quick-Add Form */}
        {adding && (
          <form
            onSubmit={handleQuickAdd}
            className="mt-6 flex flex-wrap items-center gap-2.5 rounded-2xl border border-white/25 bg-black/25 p-3.5 backdrop-blur-md"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="网站名称（可选）"
              className="min-w-[140px] flex-1 rounded-lg border border-white/20 bg-white/15 px-3 py-1.5 text-sm text-white placeholder:text-white/60 outline-none focus:border-white/60"
            />
            <input
              type="text"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="网址，如 https://github.com"
              autoFocus
              className="min-w-[200px] flex-[1.6] rounded-lg border border-white/20 bg-white/15 px-3 py-1.5 text-sm text-white placeholder:text-white/60 outline-none focus:border-white/60"
            />
            <button
              type="submit"
              className="flex items-center gap-1 rounded-lg bg-[#1890ff] px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1677ff]"
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
              <span>添加到此文件夹</span>
            </button>
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="rounded-lg bg-white/15 px-3 py-1.5 text-xs text-white/85 transition-colors hover:bg-white/25"
            >
              取消
            </button>
          </form>
        )}

        <p className="mt-5 text-center text-[11px] text-white/65">
          提示：右键文件夹内图标可编辑、移出到桌面或删除
        </p>
      </div>
    </div>
  );
};
