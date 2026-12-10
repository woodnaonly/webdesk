import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  LayoutGrid,
  Lock,
  Merge,
  Move,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Unlock,
} from 'lucide-react';
import { switchPageLayoutMode } from '@/components/desktop/freeLayoutActions';
import { triggerSystemAction } from '@/components/desktop/TileVisual';
import { toast } from '@/components/desktop/ToastContainer';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DockItem } from '@/types';
import { isImeComposing } from '@/utils/keyboard';
import { normalizeUrl, openUrl } from '@/utils/layout';
import { MenuButton, MenuDivider, MenuSectionTitle, MoveToFolderSubmenu } from './MenuPrimitives';

export interface DockContextMenuProps {
  item: DockItem;
  onEditingChange?: (editing: boolean) => void;
  onLayoutChange?: () => void;
}

export const DockContextMenu: React.FC<DockContextMenuProps> = ({
  item,
  onEditingChange,
  onLayoutChange,
}) => {
  const { t } = useI18n();
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openEditItem = useModalStore((s) => s.openEditItem);
  const openIframePreview = useModalStore((s) => s.openIframePreview);

  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const updateDockItem = useDesktopStore((s) => s.updateDockItem);
  const removeDockItem = useDesktopStore((s) => s.removeDockItem);
  const moveItemToFolder = useDesktopStore((s) => s.moveItemToFolder);
  const moveItemToNewFolder = useDesktopStore((s) => s.moveItemToNewFolder);

  const [isEditing, setIsEditing] = useState(false);
  const [dockName, setDockName] = useState(item.name);
  const [dockUrl, setDockUrl] = useState(item.url ?? '');
  const dockNameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isEditing) {
      dockNameInputRef.current?.focus();
    }
  }, [isEditing]);

  const cancelEditing = () => {
    setIsEditing(false);
    onEditingChange?.(false);
  };

  const handleSaveDockEdit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = dockName.trim();
    if (!trimmedName) {
      toast.error('名称不能为空');
      return;
    }
    updateDockItem(item.id, {
      name: trimmedName,
      url: item.type === 'link' ? normalizeUrl(dockUrl) || item.url : item.url,
    });
    toast.success('已更新 Dock 图标');
    closeContextMenu();
  };

  const handleOpenFullEditor = () => {
    openEditItem({
      item: {
        id: item.id,
        type: item.type,
        name: item.name,
        size: '1x1',
        url: item.url,
        icon: item.icon,
        iconText: item.iconText,
        bgColor: item.bgColor,
        action: item.action,
      },
      pageIndex: -1,
      folderId: '__dock__',
    });
  };

  if (isEditing) {
    return (
      <form
        onSubmit={handleSaveDockEdit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
        }}
        className="space-y-2 p-1"
      >
        <div className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
          编辑 Dock 图标
        </div>
        <input
          ref={dockNameInputRef}
          type="text"
          value={dockName}
          onChange={(e) => setDockName(e.target.value)}
          placeholder="名称"
          className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[var(--p-c)] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
        />
        {item.type === 'link' && (
          <input
            type="text"
            value={dockUrl}
            onChange={(e) => setDockUrl(e.target.value)}
            placeholder="网址"
            className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[var(--p-c)] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
          />
        )}
        <div className="flex items-center justify-end gap-1.5 pt-1">
          <button
            type="button"
            onClick={cancelEditing}
            className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-black/8 dark:text-zinc-400 dark:hover:bg-white/10"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="flex items-center gap-1 rounded-md bg-[var(--p-c)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-95"
          >
            <Check className="h-3 w-3" />
            <span>{t('common.save')}</span>
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      <MenuButton
        icon={<ExternalLink className="h-4 w-4" />}
        label={item.type === 'link' ? t('common.openInNewTab') : '打开'}
        onClick={() => {
          if (item.type === 'link' && item.url) {
            openUrl(item.url, true);
          } else {
            triggerSystemAction(item.action);
          }
          closeContextMenu();
        }}
      />
      {item.type === 'link' && item.url && (
        <>
          <MenuButton
            icon={<AppWindow className="h-4 w-4 text-sky-500" />}
            label="🪟 页内小窗速览"
            onClick={() => {
              if (item.url) openIframePreview(item.url, item.name);
            }}
          />
          <MenuButton
            icon={<Copy className="h-4 w-4" />}
            label="复制链接"
            onClick={() => {
              if (item.url) {
                void navigator.clipboard
                  ?.writeText(item.url)
                  .then(() => toast.success('已复制链接'))
                  .catch(() => toast.error('复制链接失败'));
              }
              closeContextMenu();
            }}
          />
        </>
      )}
      <MenuButton
        icon={<Pencil className="h-4 w-4" />}
        label={t('contextMenu.edit')}
        onClick={handleOpenFullEditor}
      />
      <MoveToFolderSubmenu
        itemId={item.id}
        currentPageIndex={currentPage}
        fromDock
        pages={pages}
        onMoveItemToFolder={moveItemToFolder}
        onMoveItemToNewFolder={moveItemToNewFolder}
        onCloseMenu={closeContextMenu}
        onLayoutChange={onLayoutChange}
      />
      <MenuDivider />
      <MenuButton
        icon={<Trash2 className="h-4 w-4" />}
        label="从 Dock 移除"
        danger
        onClick={() => {
          removeDockItem(item.id);
          closeContextMenu();
        }}
      />
    </>
  );
};

export interface PageDotContextMenuProps {
  pageIndex: number;
  onEditingChange?: (editing: boolean) => void;
}

export const PageDotContextMenu: React.FC<PageDotContextMenuProps> = ({
  pageIndex,
  onEditingChange,
}) => {
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);

  const pages = useDesktopStore((s) => s.pages);
  const renamePage = useDesktopStore((s) => s.renamePage);
  const togglePinPage = useDesktopStore((s) => s.togglePinPage);
  const reorderPages = useDesktopStore((s) => s.reorderPages);
  const clonePage = useDesktopStore((s) => s.clonePage);
  const deletePage = useDesktopStore((s) => s.deletePage);
  const setPageLayoutLocked = useDesktopStore((s) => s.setPageLayoutLocked);

  const page = pages[pageIndex];
  const [isRenaming, setIsRenaming] = useState(false);
  const [pageNameInput, setPageNameInput] = useState(page?.name || `第 ${pageIndex + 1} 页`);
  const pageNameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming) {
      pageNameInputRef.current?.focus();
    }
  }, [isRenaming]);

  if (!page) return null;

  const startRenaming = () => {
    setPageNameInput(page.name || `第 ${pageIndex + 1} 页`);
    setIsRenaming(true);
    onEditingChange?.(true);
  };

  const cancelRenaming = () => {
    setIsRenaming(false);
    onEditingChange?.(false);
  };

  const handleSavePageRename = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pageNameInput.trim();
    if (!trimmed) {
      toast.error('分页名称不能为空');
      return;
    }
    renamePage(pageIndex, trimmed);
    toast.success(`分页已重命名为「${trimmed}」`);
    closeContextMenu();
  };

  if (isRenaming) {
    return (
      <form
        onSubmit={handleSavePageRename}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
        }}
        className="space-y-2 p-1"
      >
        <div className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
          重命名桌面分页
        </div>
        <input
          ref={pageNameInputRef}
          type="text"
          value={pageNameInput}
          onChange={(e) => setPageNameInput(e.target.value)}
          placeholder="输入分页名称"
          maxLength={24}
          className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[var(--p-c)] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
        />
        <div className="flex items-center justify-end gap-1.5 pt-1">
          <button
            type="button"
            onClick={cancelRenaming}
            className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-black/8 dark:text-zinc-400 dark:hover:bg-white/10"
          >
            取消
          </button>
          <button
            type="submit"
            className="flex items-center gap-1 rounded-md bg-[var(--p-c)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-95"
          >
            <Check className="h-3 w-3" />
            <span>保存</span>
          </button>
        </div>
      </form>
    );
  }

  const isPinned = page.pinned === true;
  const isPageFree = page.layoutMode === 'free';
  const isPageLocked = Boolean(page.layoutLocked);
  const hasPinnedAtZero = pages[0]?.pinned === true;
  const minMovableIdx = hasPinnedAtZero ? 1 : 0;
  const canMoveLeft = !isPinned && pageIndex > minMovableIdx;
  const canMoveRight = !isPinned && pageIndex < pages.length - 1;
  const canDeleteOrMerge = !isPinned && pages.length > 1;

  return (
    <>
      <MenuSectionTitle>
        {isPinned ? '📌 ' : ''}
        {page.name || `第 ${pageIndex + 1} 页`}（{page.items.length} 项）
      </MenuSectionTitle>

      <MenuButton
        icon={<Pencil className="h-4 w-4" />}
        label="重命名此分页"
        onClick={startRenaming}
      />
      <MenuButton
        icon={
          isPinned ? (
            <PinOff className="h-4 w-4 text-amber-500" />
          ) : (
            <Pin className="h-4 w-4 text-sky-500" />
          )
        }
        label={isPinned ? '取消首屏锁定主页' : '📌 设为首屏锁定主页'}
        onClick={() => {
          togglePinPage(page.id);
          toast.success(
            isPinned ? `已取消「${page.name}」首屏锁定` : `已将「${page.name}」锁定为首屏主页`,
          );
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={<Copy className="h-4 w-4" />}
        label="克隆本页"
        onClick={() => {
          const clonedIdx = clonePage(pageIndex);
          toast.success(`已克隆至「第 ${clonedIdx + 1} 页」`);
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={
          isPageFree ? (
            <LayoutGrid className="h-4 w-4 text-sky-500" />
          ) : (
            <Move className="h-4 w-4 text-sky-500" />
          )
        }
        label={isPageFree ? '切换为网格布局' : '切换为自由布局'}
        onClick={() => {
          const nextMode = isPageFree ? 'grid' : 'free';
          switchPageLayoutMode(pageIndex, nextMode);
          toast.info(
            nextMode === 'free'
              ? `「${page.name}」已切换为自由布局`
              : `「${page.name}」已切换为网格布局（自由坐标已保留）`,
          );
          closeContextMenu();
        }}
      />
      {isPageFree && (
        <MenuButton
          icon={
            isPageLocked ? (
              <Lock className="h-4 w-4 text-amber-500" />
            ) : (
              <Unlock className="h-4 w-4" />
            )
          }
          label={isPageLocked ? '解锁自由布局' : '锁定自由布局'}
          checked={isPageLocked}
          onClick={() => {
            const nextLocked = !isPageLocked;
            setPageLayoutLocked(pageIndex, nextLocked);
            toast.info(nextLocked ? '已锁定此页自由布局' : '已解锁此页自由布局');
            closeContextMenu();
          }}
        />
      )}

      <MenuDivider />

      <MenuButton
        icon={<ArrowLeft className="h-4 w-4" />}
        label="左移顺序"
        disabled={!canMoveLeft}
        onClick={() => {
          reorderPages(pageIndex, pageIndex - 1);
          closeContextMenu();
        }}
      />
      <MenuButton
        icon={<ArrowRight className="h-4 w-4" />}
        label="右移顺序"
        disabled={!canMoveRight}
        onClick={() => {
          reorderPages(pageIndex, pageIndex + 1);
          closeContextMenu();
        }}
      />

      <MenuDivider />

      {page.items.length > 0 && pageIndex > 0 && (
        <MenuButton
          icon={<Merge className="h-4 w-4" />}
          label="合并图标到上一页"
          disabled={!canDeleteOrMerge}
          onClick={() => {
            deletePage(pageIndex, 'merge');
            closeContextMenu();
          }}
        />
      )}

      <MenuButton
        icon={<Trash2 className="h-4 w-4" />}
        label={isPinned ? '删除分页（需先解锁）' : '删除此分页'}
        danger={!isPinned}
        disabled={!canDeleteOrMerge}
        onClick={() => {
          deletePage(pageIndex, 'delete');
          closeContextMenu();
        }}
      />
    </>
  );
};
