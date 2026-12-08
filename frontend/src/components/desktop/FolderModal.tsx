import React, { useEffect, useMemo, useState } from 'react';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus, X, ArrowUpRight, ExternalLink } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { normalizeUrl, openUrl } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { useDesktopDnd } from './DesktopDndCoordinator';
import { TileIconVisual, triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

interface SortableFolderChildProps {
  child: DesktopItem;
  folderId: string;
  pageIndex: number;
  tileSize: number;
  borderRadius: number;
  shortcutBadge?: number;
  onClick: (child: DesktopItem) => void;
  onContextMenu: (e: React.MouseEvent, child: DesktopItem) => void;
}

const SortableFolderChild: React.FC<SortableFolderChildProps> = React.memo(
  ({
    child,
    folderId,
    pageIndex,
    tileSize,
    borderRadius,
    shortcutBadge,
    onClick,
    onContextMenu,
  }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: `folder-item:${child.id}`,
      data: {
        zone: 'folder-item',
        folderId,
        itemId: child.id,
        item: child,
        pageIndex,
      },
    });

    const isHighlighted = useModalStore((s) => s.highlightedItemId === child.id);

    const style: React.CSSProperties = {
      transform: CSS.Translate.toString(transform),
      transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: isDragging ? 60 : undefined,
    };

    const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;

    return (
      <div
        ref={setNodeRef}
        style={style}
        {...attributes}
        {...listeners}
        className={`relative flex flex-col items-center outline-none select-none ${
          isDragging ? 'opacity-30' : 'opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={() => onClick(child)}
          onContextMenu={(e) => onContextMenu(e, child)}
          title={child.description ? `${child.name} — ${child.description}` : child.name}
          className="group relative flex cursor-pointer flex-col items-center outline-none"
        >
          <div
            className={`relative rounded-[inherit] transition-transform duration-150 group-hover:scale-[1.07] group-active:scale-95 ${
              isHighlighted ? 'tile-highlight-pulse' : ''
            }`}
            style={{
              borderRadius: Math.min(borderRadius, Math.round(tileSize / 2)),
            }}
          >
            <TileIconVisual
              id={child.id}
              type={child.type}
              name={child.name}
              url={child.url}
              icon={child.icon}
              iconText={child.iconText}
              bgColor={child.bgColor}
              action={child.action}
              toolId={toolId}
              size={tileSize}
              borderRadius={borderRadius}
            />

            {shortcutBadge !== undefined && (
              <span
                aria-hidden="true"
                className="animate-modal-in pointer-events-none absolute -top-2 -right-2 z-20 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/65 bg-[#1890ff] px-1 text-[11px] font-bold text-white shadow-md"
              >
                {shortcutBadge}
              </span>
            )}
          </div>
          <span className="tile-label-shadow mt-1.5 w-[84px] truncate text-center text-[12px] text-white">
            {child.name}
          </span>
        </button>
      </div>
    );
  },
);

SortableFolderChild.displayName = 'SortableFolderChild';

export const FolderModal: React.FC = () => {
  const openFolderId = useModalStore((s) => s.openFolderId);
  const closeFolder = useModalStore((s) => s.closeFolder);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const pages = useDesktopStore((s) => s.pages);
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const renameFolder = useDesktopStore((s) => s.renameFolder);
  const addItemToFolder = useDesktopStore((s) => s.addItemToFolder);

  const {
    altBadgesVisible,
    isDraggingOutOfFolder,
    activeDrag,
    registerFolderPanelElement,
  } = useDesktopDnd();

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

  useEffect(() => {
    return () => {
      registerFolderPanelElement(null);
    };
  }, [registerFolderPanelElement]);

  const children = found?.folder.children ?? [];
  const childSortableIds = useMemo(
    () => children.map((c) => `folder-item:${c.id}`),
    [children],
  );

  if (!openFolderId || !found) return null;

  const { folder, pageIndex } = found;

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
      const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;
      triggerSystemAction(child.action, toolId);
      return;
    }
    if (child.url) {
      openUrl(child.url, openInNewTab);
    }
  };

  const handleChildContextMenu = (e: React.MouseEvent, child: DesktopItem) => {
    if (e.altKey || e.ctrlKey) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, {
      type: 'item',
      item: child,
      pageIndex,
      folderId: folder.id,
    });
  };

  const handleOpenAllInFolder = () => {
    const urls = children
      .filter((c) => c.type === 'link' && Boolean(c.url))
      .map((c) => sanitizeHttpUrl(normalizeUrl(c.url!)))
      .filter((u): u is string => Boolean(u));

    if (urls.length === 0) {
      toast.info('文件夹内暂无可打开的网址');
      return;
    }
    if (
      urls.length > 10 &&
      !window.confirm(`确定要在后台一次性打开「${folder.name}」中的全部 ${urls.length} 个网页吗？`)
    ) {
      return;
    }

    const chromeTabsCreate = (
      globalThis as {
        chrome?: {
          tabs?: {
            create?: (createProperties: { url: string; active?: boolean }) => void;
          };
        };
      }
    ).chrome?.tabs?.create;

    if (typeof chromeTabsCreate === 'function') {
      for (const url of urls) {
        chromeTabsCreate({ url, active: false });
      }
    } else {
      for (const url of urls) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    }
    toast.success(`已在后台打开 ${urls.length} 个网页`);
  };

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(newUrl);
    if (!url || !sanitizeHttpUrl(url)) {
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
  const linkCount = children.filter((c) => c.type === 'link' && Boolean(c.url)).length;
  const isDraggingFolderChild = activeDrag?.zone === 'folder-item';

  return (
    <div
      onClick={() => {
        if (!isDraggingFolderChild) {
          closeFolder();
        }
      }}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center px-4 transition-colors duration-200 ${
        isDraggingOutOfFolder
          ? 'bg-sky-950/35 backdrop-blur-[3px]'
          : 'bg-black/35 backdrop-blur-[6px]'
      }`}
    >
      {/* Floating Editable Folder Title */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-in mb-4 flex w-full max-w-[820px] items-center justify-center gap-2"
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
          className="tile-label-shadow w-full max-w-[340px] rounded-xl bg-transparent px-3 py-1 text-center text-[24px] font-medium text-white outline-none transition-colors hover:bg-white/10 focus:bg-white/18"
        />
      </div>

      {/* Frosted Folder Container */}
      <div
        ref={registerFolderPanelElement}
        onClick={(e) => e.stopPropagation()}
        className={`glass-folder-modal animate-modal-in mac-scrollbar relative max-h-[72vh] min-h-[280px] w-[92vw] max-w-[820px] overflow-y-auto rounded-[20px] p-6 transition-all duration-150 sm:p-8 ${
          isDraggingOutOfFolder
            ? 'scale-[0.985] ring-2 ring-sky-400/75'
            : ''
        }`}
      >
        {/* Top-Right Action Controls (Open All Links & Close) */}
        <div className="absolute top-3.5 right-3.5 flex items-center gap-1.5">
          {linkCount > 1 && (
            <button
              type="button"
              onClick={handleOpenAllInFolder}
              title="在后台打开此文件夹内的全部网址（桌面中键点击文件夹同样有效）"
              className="flex h-7 items-center gap-1 rounded-full bg-black/18 px-2.5 text-[11px] font-medium text-white/85 transition-colors hover:bg-black/32 hover:text-white"
            >
              <ExternalLink className="h-3 w-3" />
              <span>全部打开 ({linkCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={closeFolder}
            aria-label="关闭文件夹"
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/15 text-white/85 transition-colors hover:bg-black/30 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Child Items Sortable Grid */}
        <SortableContext items={childSortableIds} strategy={rectSortingStrategy}>
          <div
            className="mt-2 grid justify-items-center gap-x-6 gap-y-6"
            style={{
              gridTemplateColumns: `repeat(auto-fill, minmax(${tileSize + 24}px, 1fr))`,
            }}
          >
            {children.map((child, idx) => (
              <SortableFolderChild
                key={child.id}
                child={child}
                folderId={folder.id}
                pageIndex={pageIndex}
                tileSize={tileSize}
                borderRadius={iconSettings.borderRadius}
                shortcutBadge={altBadgesVisible && idx < 9 ? idx + 1 : undefined}
                onClick={handleChildClick}
                onContextMenu={handleChildContextMenu}
              />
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
        </SortableContext>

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
          {isDraggingOutOfFolder
            ? '松开鼠标即可将图标移出文件夹回到桌面'
            : '提示：支持夹内拖拽排序、将图标拖出面板落回桌面，或按 Alt+1~9 快捷键直达'}
        </p>
      </div>
    </div>
  );
};
