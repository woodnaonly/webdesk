import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Plus,
  FolderPlus,
  Image as ImageIcon,
  Minimize2,
  LayoutGrid,
  Bookmark,
  Settings,
  ExternalLink,
  Pencil,
  Pin,
  ArrowRight,
  Trash2,
  FolderOpen,
  Ungroup,
  FilePlus2,
  CornerUpLeft,
  Check,
  Puzzle,
  Eye,
  EyeOff,
} from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DockItem, ItemSize } from '@/types';
import { ITEM_SIZES, normalizeUrl, openUrl } from '@/utils/layout';
import { triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

interface MenuButtonProps {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

const MenuButton: React.FC<MenuButtonProps> = ({ icon, label, danger = false, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors ${
      danger
        ? 'text-rose-600 hover:bg-rose-500/15 dark:text-rose-400'
        : 'text-slate-800 hover:bg-black/8 dark:text-zinc-100 dark:hover:bg-white/12'
    }`}
  >
    <span className="flex h-4 w-4 shrink-0 items-center justify-center opacity-80">{icon}</span>
    <span className="truncate">{label}</span>
  </button>
);

const MenuDivider: React.FC = () => (
  <div className="my-1.5 h-px w-full bg-black/10 dark:bg-white/12" />
);

export const ContextMenu: React.FC = () => {
  const contextMenu = useModalStore((s) => s.contextMenu);
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);
  const openFolder = useModalStore((s) => s.openFolder);
  const openEditItem = useModalStore((s) => s.openEditItem);

  const pages = useDesktopStore((s) => s.pages);
  const dock = useDesktopStore((s) => s.dock);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const showIconName = useDesktopStore((s) => s.settings.icon.showName);
  const createEmptyFolder = useDesktopStore((s) => s.createEmptyFolder);
  const addPage = useDesktopStore((s) => s.addPage);
  const toggleLayoutMode = useDesktopStore((s) => s.toggleLayoutMode);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const resizeItem = useDesktopStore((s) => s.resizeItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const removeItemFromFolder = useDesktopStore((s) => s.removeItemFromFolder);
  const dissolveFolder = useDesktopStore((s) => s.dissolveFolder);
  const moveItemToPage = useDesktopStore((s) => s.moveItemToPage);
  const addDockItem = useDesktopStore((s) => s.addDockItem);
  const removeDockItem = useDesktopStore((s) => s.removeDockItem);
  const reorderDockItems = useDesktopStore((s) => s.reorderDockItems);

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [editingDock, setEditingDock] = useState<DockItem | null>(null);
  const [dockName, setDockName] = useState('');
  const [dockUrl, setDockUrl] = useState('');

  useEffect(() => {
    setEditingDock(null);
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const margin = 12;
    const width = menuRef.current?.offsetWidth ?? 196;
    const height = menuRef.current?.offsetHeight ?? 260;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    setPos({
      left: Math.max(margin, Math.min(contextMenu.x, maxLeft)),
      top: Math.max(margin, Math.min(contextMenu.y, maxTop)),
    });
  }, [contextMenu, editingDock]);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };
    const onScroll = () => closeContextMenu();
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScroll);
    };
  }, [contextMenu, closeContextMenu]);

  if (!contextMenu) return null;

  const { target } = contextMenu;

  const renderSizeSelector = (
    currentSize: ItemSize,
    onSelect: (size: ItemSize) => void,
    allowedSizes: readonly ItemSize[] = ITEM_SIZES,
  ) => (
    <div className="px-2 py-1.5">
      <div className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">布局</div>
      <div className="grid grid-cols-5 gap-1">
        {allowedSizes.map((sz) => {
          const active = sz === currentSize;
          return (
            <button
              key={sz}
              type="button"
              onClick={() => {
                onSelect(sz);
                closeContextMenu();
              }}
              className={`rounded-md py-1 text-center text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-[#2874f5] text-white shadow-sm'
                  : 'bg-black/6 text-slate-700 hover:bg-black/14 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20'
              }`}
            >
              {sz}
            </button>
          );
        })}
      </div>
    </div>
  );

  const handleSaveDockEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDock) return;
    const trimmedName = dockName.trim();
    if (!trimmedName) {
      toast.error('名称不能为空');
      return;
    }
    const idx = dock.findIndex((d) => d.id === editingDock.id);
    const updated: DockItem = {
      ...editingDock,
      name: trimmedName,
      url: editingDock.type === 'link' ? normalizeUrl(dockUrl) || editingDock.url : editingDock.url,
    };
    removeDockItem(editingDock.id);
    addDockItem(updated);
    if (idx >= 0) {
      const len = useDesktopStore.getState().dock.length;
      reorderDockItems(len - 1, Math.min(idx, len - 1));
    }
    toast.success('已更新 Dock 图标');
    closeContextMenu();
  };

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos.left, top: pos.top }}
      className="glass-context-menu fixed z-[90] w-[212px] rounded-[12px] p-2 select-none"
    >
      {/* 1. Empty Desktop Menu */}
      {target.type === 'desktop' && (
        <>
          <MenuButton
            icon={<Plus className="h-4 w-4" />}
            label="添加新图标"
            onClick={() => openModal('addIcon')}
          />
          <MenuButton
            icon={<FolderPlus className="h-4 w-4" />}
            label="新建文件夹"
            onClick={() => {
              createEmptyFolder('新建文件夹', target.pageIndex);
              toast.success('已新建文件夹');
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<FilePlus2 className="h-4 w-4" />}
            label="新建分页"
            onClick={() => {
              const idx = addPage();
              toast.success(`已新建「第 ${idx + 1} 页」`);
              closeContextMenu();
            }}
          />
          <MenuDivider />
          <MenuButton
            icon={<ImageIcon className="h-4 w-4" />}
            label="更换壁纸"
            onClick={() => openModal('wallpaper')}
          />
          <MenuButton
            icon={
              layoutMode === 'widget' ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <LayoutGrid className="h-4 w-4" />
              )
            }
            label={layoutMode === 'widget' ? '切换极简模式' : '切换组件模式'}
            onClick={() => {
              toggleLayoutMode();
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={
              showIconName ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )
            }
            label={showIconName ? '隐藏图标名称' : '显示图标名称'}
            onClick={() => {
              const next = !showIconName;
              updateSettings({ icon: { showName: next } });
              toast.info(next ? '已显示桌面图标名称' : '已隐藏桌面图标名称');
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Bookmark className="h-4 w-4" />}
            label="书签管理"
            onClick={() => openModal('bookmarks')}
          />
          <MenuButton
            icon={<Puzzle className="h-4 w-4" />}
            label="扩展管理"
            onClick={() => openModal('extensions')}
          />
          <MenuDivider />
          <MenuButton
            icon={<Settings className="h-4 w-4" />}
            label="设置"
            onClick={() => openModal('settings')}
          />
        </>
      )}

      {/* 2. Child Item inside Folder */}
      {target.type === 'item' && target.folderId && (
        <>
          {(target.item.type === 'link' ||
            target.item.type === 'system' ||
            target.item.type === 'tool') && (
            <MenuButton
              icon={<ExternalLink className="h-4 w-4" />}
              label={target.item.type === 'link' ? '在新标签页打开' : '打开'}
              onClick={() => {
                if (target.item.type === 'link' && target.item.url) {
                  openUrl(target.item.url, true);
                } else {
                  triggerSystemAction(target.item.action);
                }
                closeContextMenu();
              }}
            />
          )}
          <MenuButton
            icon={<Pencil className="h-4 w-4" />}
            label="编辑"
            onClick={() =>
              openEditItem({
                item: target.item,
                pageIndex: target.pageIndex,
                folderId: target.folderId,
              })
            }
          />
          <MenuButton
            icon={<CornerUpLeft className="h-4 w-4" />}
            label="移出到桌面"
            onClick={() => {
              removeItemFromFolder(target.folderId!, target.item.id, true, target.pageIndex);
              toast.success(`已将「${target.item.name}」移出到桌面`);
              closeContextMenu();
            }}
          />
          <MenuDivider />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="删除"
            danger
            onClick={() => {
              removeItemFromFolder(target.folderId!, target.item.id, false, target.pageIndex);
              toast.info(`已删除「${target.item.name}」`);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 3. Desktop Folder Item */}
      {target.type === 'item' && !target.folderId && target.item.type === 'folder' && (
        <>
          <MenuButton
            icon={<FolderOpen className="h-4 w-4" />}
            label="打开"
            onClick={() => openFolder(target.item.id)}
          />
          <MenuButton
            icon={<Pencil className="h-4 w-4" />}
            label="重命名"
            onClick={() =>
              openEditItem({
                item: target.item,
                pageIndex: target.pageIndex,
              })
            }
          />
          <MenuDivider />
          {renderSizeSelector(target.item.size, (sz) => {
            resizeItem(target.item.id, sz, target.pageIndex);
          })}
          <MenuDivider />
          <MenuButton
            icon={<ArrowRight className="h-4 w-4" />}
            label="移到下一页"
            onClick={() => {
              let nextIdx = target.pageIndex + 1;
              if (nextIdx >= pages.length) {
                nextIdx = addPage();
              }
              moveItemToPage(target.item.id, target.pageIndex, nextIdx);
              toast.success(`已移动到第 ${nextIdx + 1} 页`);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Ungroup className="h-4 w-4" />}
            label="释放文件夹"
            onClick={() => {
              dissolveFolder(target.item.id, target.pageIndex);
              toast.info(`已释放「${target.item.name}」`);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="删除"
            danger
            onClick={() => {
              removeItem(target.item.id, target.pageIndex);
              toast.info(`已删除「${target.item.name}」`);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 4. Desktop Link / Tool / System / Widget Item */}
      {target.type === 'item' && !target.folderId && target.item.type !== 'folder' && (
        <>
          {target.item.type === 'link' && target.item.url && (
            <MenuButton
              icon={<ExternalLink className="h-4 w-4" />}
              label="在新标签页打开"
              onClick={() => {
                openUrl(target.item.url!, true);
                closeContextMenu();
              }}
            />
          )}
          {(target.item.type === 'system' || target.item.type === 'tool') && (
            <MenuButton
              icon={<ExternalLink className="h-4 w-4" />}
              label="打开"
              onClick={() => {
                triggerSystemAction(target.item.action);
                closeContextMenu();
              }}
            />
          )}
          {target.item.type !== 'widget' && (
            <MenuButton
              icon={<Pencil className="h-4 w-4" />}
              label="编辑"
              onClick={() =>
                openEditItem({
                  item: target.item,
                  pageIndex: target.pageIndex,
                })
              }
            />
          )}
          <MenuDivider />
          {renderSizeSelector(target.item.size, (sz) => {
            resizeItem(target.item.id, sz, target.pageIndex);
          })}
          <MenuDivider />
          {(target.item.type === 'link' ||
            target.item.type === 'system' ||
            target.item.type === 'tool') && (
            <MenuButton
              icon={<Pin className="h-4 w-4" />}
              label="固定到 Dock"
              onClick={() => {
                addDockItem({
                  type: target.item.type as 'link' | 'system' | 'tool',
                  name: target.item.name,
                  url: target.item.url,
                  icon: target.item.icon,
                  iconText: target.item.iconText,
                  bgColor: target.item.bgColor,
                  action: target.item.action,
                });
                toast.success(`已将「${target.item.name}」固定到 Dock`);
                closeContextMenu();
              }}
            />
          )}
          <MenuButton
            icon={<ArrowRight className="h-4 w-4" />}
            label="移到下一页"
            onClick={() => {
              let nextIdx = target.pageIndex + 1;
              if (nextIdx >= pages.length) {
                nextIdx = addPage();
              }
              moveItemToPage(target.item.id, target.pageIndex, nextIdx);
              toast.success(`已移动到第 ${nextIdx + 1} 页`);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="删除"
            danger
            onClick={() => {
              removeItem(target.item.id, target.pageIndex);
              toast.info(`已删除「${target.item.name}」`);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 5. Dock Item Menu */}
      {target.type === 'dock' && !editingDock && (
        <>
          <MenuButton
            icon={<ExternalLink className="h-4 w-4" />}
            label={target.item.type === 'link' ? '在新标签页打开' : '打开'}
            onClick={() => {
              if (target.item.type === 'link' && target.item.url) {
                openUrl(target.item.url, true);
              } else {
                triggerSystemAction(target.item.action);
              }
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Pencil className="h-4 w-4" />}
            label="编辑"
            onClick={() => {
              setEditingDock(target.item);
              setDockName(target.item.name);
              setDockUrl(target.item.url ?? '');
            }}
          />
          <MenuDivider />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="从 Dock 移除"
            danger
            onClick={() => {
              removeDockItem(target.item.id);
              toast.info(`已从 Dock 移除「${target.item.name}」`);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 5b. Inline Dock Quick Edit Form */}
      {target.type === 'dock' && editingDock && (
        <form onSubmit={handleSaveDockEdit} className="space-y-2 p-1">
          <div className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
            编辑 Dock 图标
          </div>
          <input
            type="text"
            value={dockName}
            onChange={(e) => setDockName(e.target.value)}
            placeholder="名称"
            autoFocus
            className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1890ff] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
          />
          {editingDock.type === 'link' && (
            <input
              type="text"
              value={dockUrl}
              onChange={(e) => setDockUrl(e.target.value)}
              placeholder="网址"
              className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1890ff] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
            />
          )}
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setEditingDock(null)}
              className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-black/8 dark:text-zinc-400 dark:hover:bg-white/10"
            >
              取消
            </button>
            <button
              type="submit"
              className="flex items-center gap-1 rounded-md bg-[#1890ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1677ff]"
            >
              <Check className="h-3 w-3" />
              <span>保存</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
