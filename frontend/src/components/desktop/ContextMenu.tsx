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
  PinOff,
  ArrowRight,
  ArrowLeft,
  Trash2,
  FolderOpen,
  Ungroup,
  FilePlus2,
  CornerUpLeft,
  Check,
  Puzzle,
  Eye,
  EyeOff,
  Sparkles,
  AppWindow,
  SlidersHorizontal,
  RefreshCw,
  Clock,
  Calendar,
  MessageSquareHeart,
  CloudSun,
  Search,
  Languages,
  Copy,
  Merge,
  ChevronRight,
} from 'lucide-react';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DockItem, ItemSize } from '@/types';
import { ITEM_SIZES, normalizeUrl, openUrl } from '@/utils/layout';
import { triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';

interface MenuButtonProps {
  icon: React.ReactNode;
  label: string;
  badge?: React.ReactNode;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

const MenuButton: React.FC<MenuButtonProps> = ({
  icon,
  label,
  badge,
  checked,
  disabled = false,
  danger = false,
  onClick,
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
      danger
        ? 'text-rose-600 hover:bg-rose-500/15 dark:text-rose-400'
        : 'text-slate-800 hover:bg-black/8 dark:text-zinc-100 dark:hover:bg-white/12'
    }`}
  >
    <span className="flex min-w-0 items-center gap-2.5">
      <span className="flex h-4 w-4 shrink-0 items-center justify-center opacity-80">{icon}</span>
      <span className="truncate">{label}</span>
    </span>
    {checked !== undefined ? (
      <span
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
          checked ? 'text-[#1890ff] dark:text-sky-400' : 'opacity-0'
        }`}
      >
        <Check className="h-3.5 w-3.5 stroke-[2.5]" />
      </span>
    ) : badge ? (
      <span className="shrink-0 text-[11px] text-slate-500 dark:text-zinc-400">{badge}</span>
    ) : null}
  </button>
);

const MenuDivider: React.FC = () => (
  <div className="my-1.5 h-px w-full bg-black/10 dark:bg-white/12" />
);

const MenuSectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-slate-500 dark:text-zinc-400">
    {children}
  </div>
);

export const ContextMenu: React.FC = () => {
  const contextMenu = useModalStore((s) => s.contextMenu);
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);
  const openFolder = useModalStore((s) => s.openFolder);
  const openEditItem = useModalStore((s) => s.openEditItem);
  const openIframePreview = useModalStore((s) => s.openIframePreview);

  const pages = useDesktopStore((s) => s.pages);
  const dock = useDesktopStore((s) => s.dock);
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const searchEngines = useDesktopStore((s) => s.searchEngines);
  const activeEngineId = useDesktopStore((s) => s.activeEngineId);
  const searchHistory = useDesktopStore((s) => s.searchHistory);
  const settings = useDesktopStore((s) => s.settings);

  const toggleEditMode = useDesktopStore((s) => s.toggleEditMode);
  const createEmptyFolder = useDesktopStore((s) => s.createEmptyFolder);
  const addPage = useDesktopStore((s) => s.addPage);
  const renamePage = useDesktopStore((s) => s.renamePage);
  const togglePinPage = useDesktopStore((s) => s.togglePinPage);
  const reorderPages = useDesktopStore((s) => s.reorderPages);
  const clonePage = useDesktopStore((s) => s.clonePage);
  const deletePage = useDesktopStore((s) => s.deletePage);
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
  const setActiveEngine = useDesktopStore((s) => s.setActiveEngine);
  const clearSearchHistory = useDesktopStore((s) => s.clearSearchHistory);

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [editingDock, setEditingDock] = useState<DockItem | null>(null);
  const [dockName, setDockName] = useState('');
  const [dockUrl, setDockUrl] = useState('');
  const [movePageSubmenuOpen, setMovePageSubmenuOpen] = useState(false);
  const [renamingPageIndex, setRenamingPageIndex] = useState<number | null>(null);
  const [pageNameInput, setPageNameInput] = useState('');

  useEffect(() => {
    setEditingDock(null);
    setMovePageSubmenuOpen(false);
    setRenamingPageIndex(null);
    setPageNameInput('');
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const margin = 12;
    const width = menuRef.current?.offsetWidth ?? 228;
    const height = menuRef.current?.offsetHeight ?? 280;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    setPos({
      left: Math.max(margin, Math.min(contextMenu.x, maxLeft)),
      top: Math.max(margin, Math.min(contextMenu.y, maxTop)),
    });
  }, [contextMenu, editingDock, movePageSubmenuOpen, renamingPageIndex]);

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
  const layoutMode = settings.layout.mode;
  const showIconName = settings.icon.showName;

  const renderSizeSelector = (
    currentSize: ItemSize,
    onSelect: (size: ItemSize) => void,
    allowedSizes: readonly ItemSize[] = ITEM_SIZES,
  ) => (
    <div className="px-2 py-1.5">
      <div className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
        磁贴尺寸
      </div>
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

  const renderMoveToPageSelector = (itemId: string, currentPageIndex: number, inFolder = false) => (
    <div>
      <button
        type="button"
        onClick={() => setMovePageSubmenuOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-slate-800 transition-colors hover:bg-black/8 dark:text-zinc-100 dark:hover:bg-white/12"
      >
        <span className="flex items-center gap-2.5">
          <ArrowRight className="h-4 w-4 shrink-0 opacity-80" />
          <span>移到指定页</span>
        </span>
        <ChevronRight
          className={`h-3.5 w-3.5 opacity-65 transition-transform ${
            movePageSubmenuOpen ? 'rotate-90' : ''
          }`}
        />
      </button>

      {movePageSubmenuOpen && (
        <div className="mt-1 space-y-0.5 rounded-lg bg-black/5 p-1 dark:bg-white/8">
          {pages.map((p, idx) => {
            const isSamePage = !inFolder && idx === currentPageIndex;
            const label = p.name || `第 ${idx + 1} 页`;
            return (
              <button
                key={p.id}
                type="button"
                disabled={isSamePage}
                onClick={() => {
                  moveItemToPage(itemId, idx);
                  toast.success(`已移动到「${label}」`);
                  closeContextMenu();
                }}
                className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-slate-700 transition-colors hover:bg-black/8 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-white/12"
              >
                <span className="truncate">
                  {p.pinned ? '📌 ' : ''}
                  {idx + 1}. {label}
                </span>
                {isSamePage && <span className="text-[10px] opacity-60">当前页</span>}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              const newIdx = addPage();
              moveItemToPage(itemId, newIdx);
              toast.success(`已新建并移入「第 ${newIdx + 1} 页」`);
              closeContextMenu();
            }}
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-[#1890ff] transition-colors hover:bg-[#1890ff]/12 dark:text-sky-300"
          >
            <Plus className="h-3 w-3" />
            <span>新建分页并移入</span>
          </button>
        </div>
      )}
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

  const handleSavePageRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (renamingPageIndex === null) return;
    const trimmed = pageNameInput.trim();
    if (!trimmed) {
      toast.error('分页名称不能为空');
      return;
    }
    renamePage(renamingPageIndex, trimmed);
    toast.success(`分页已重命名为「${trimmed}」`);
    closeContextMenu();
  };

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => {
        if (e.altKey || e.ctrlKey) return;
        e.preventDefault();
      }}
      style={{ left: pos.left, top: pos.top }}
      className="glass-context-menu mac-scrollbar fixed z-[90] max-h-[84vh] w-[232px] overflow-y-auto rounded-[12px] p-2 select-none"
    >
      {/* 1. Empty Desktop Menu */}
      {target.type === 'desktop' && (
        <>
          <MenuButton
            icon={<Plus className="h-4 w-4" />}
            label="添加新图标 / 组件"
            onClick={() => openModal('addIcon')}
          />
          {layoutMode !== 'minimal' && (
            <MenuButton
              icon={<Sparkles className="h-4 w-4 text-sky-500" />}
              label={isEditMode ? '完成整理桌面' : '✨ 整理桌面（编辑模式）'}
              onClick={() => {
                toggleEditMode();
                closeContextMenu();
              }}
            />
          )}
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
            icon={showIconName ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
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
            label="系统设置"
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
                  const toolId =
                    typeof target.item.config?.toolId === 'string'
                      ? target.item.config.toolId
                      : undefined;
                  triggerSystemAction(target.item.action, toolId);
                }
                closeContextMenu();
              }}
            />
          )}
          {target.item.type === 'link' && target.item.url && (
            <MenuButton
              icon={<AppWindow className="h-4 w-4 text-sky-500" />}
              label="🪟 页内小窗速览"
              onClick={() => {
                openIframePreview(target.item.url!, target.item.name);
              }}
            />
          )}
          <MenuButton
            icon={<Pencil className="h-4 w-4" />}
            label="编辑图标"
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
            label="移出到当前桌面"
            onClick={() => {
              removeItemFromFolder(target.folderId!, target.item.id, true, target.pageIndex);
              toast.success(`已将「${target.item.name}」移出到桌面`);
              closeContextMenu();
            }}
          />
          {renderMoveToPageSelector(target.item.id, target.pageIndex, true)}
          <MenuDivider />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="删除"
            danger
            onClick={() => {
              removeItemFromFolder(target.folderId!, target.item.id, false, target.pageIndex);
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
            label="打开文件夹"
            onClick={() => openFolder(target.item.id)}
          />
          <MenuButton
            icon={<Pencil className="h-4 w-4" />}
            label="重命名与外观"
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
          {renderMoveToPageSelector(target.item.id, target.pageIndex)}
          <MenuButton
            icon={<Ungroup className="h-4 w-4" />}
            label="解散释放文件夹"
            onClick={() => {
              dissolveFolder(target.item.id, target.pageIndex);
              toast.info(`已释放「${target.item.name}」`);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="删除文件夹"
            danger
            onClick={() => {
              removeItem(target.item.id, target.pageIndex);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 4. Desktop Widget Item */}
      {target.type === 'item' && !target.folderId && target.item.type === 'widget' && (
        <>
          <MenuButton
            icon={<SlidersHorizontal className="h-4 w-4 text-sky-500" />}
            label="⚙️ 配置组件与外观"
            onClick={() =>
              openEditItem({
                item: target.item,
                pageIndex: target.pageIndex,
              })
            }
          />
          <MenuButton
            icon={<RefreshCw className="h-4 w-4" />}
            label="刷新组件数据"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent('webdesk:refresh-widget', {
                  detail: { id: target.item.id, widgetType: target.item.widgetType },
                }),
              );
              toast.success(`已刷新「${target.item.name}」`);
              closeContextMenu();
            }}
          />
          <MenuDivider />
          {renderSizeSelector(
            target.item.size,
            (sz) => {
              resizeItem(target.item.id, sz, target.pageIndex);
            },
            getWidgetRegistryEntry(target.item.widgetType)?.supportedSizes ?? ITEM_SIZES,
          )}
          <MenuDivider />
          {renderMoveToPageSelector(target.item.id, target.pageIndex)}
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label="移除组件"
            danger
            onClick={() => {
              removeItem(target.item.id, target.pageIndex);
              closeContextMenu();
            }}
          />
        </>
      )}

      {/* 5. Desktop Link / Tool / System Item */}
      {target.type === 'item' &&
        !target.folderId &&
        target.item.type !== 'folder' &&
        target.item.type !== 'widget' && (
          <>
            {target.item.type === 'link' && target.item.url && (
              <>
                <MenuButton
                  icon={<ExternalLink className="h-4 w-4" />}
                  label="在新标签页打开"
                  onClick={() => {
                    openUrl(target.item.url!, true);
                    closeContextMenu();
                  }}
                />
                <MenuButton
                  icon={<AppWindow className="h-4 w-4 text-sky-500" />}
                  label="🪟 页内小窗速览"
                  onClick={() => {
                    openIframePreview(target.item.url!, target.item.name);
                  }}
                />
              </>
            )}
            {(target.item.type === 'system' || target.item.type === 'tool') && (
              <MenuButton
                icon={<ExternalLink className="h-4 w-4" />}
                label="打开工具"
                onClick={() => {
                  const toolId =
                    typeof target.item.config?.toolId === 'string'
                      ? target.item.config.toolId
                      : undefined;
                  triggerSystemAction(target.item.action, toolId);
                  closeContextMenu();
                }}
              />
            )}
            <MenuButton
              icon={<Pencil className="h-4 w-4" />}
              label="编辑图标与外观"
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
            {renderMoveToPageSelector(target.item.id, target.pageIndex)}
            <MenuButton
              icon={<Trash2 className="h-4 w-4" />}
              label="删除"
              danger
              onClick={() => {
                removeItem(target.item.id, target.pageIndex);
                closeContextMenu();
              }}
            />
          </>
        )}

      {/* 6. Dock Item Menu */}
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
          {target.item.type === 'link' && target.item.url && (
            <MenuButton
              icon={<AppWindow className="h-4 w-4 text-sky-500" />}
              label="🪟 页内小窗速览"
              onClick={() => {
                openIframePreview(target.item.url!, target.item.name);
              }}
            />
          )}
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

      {/* 6b. Inline Dock Quick Edit Form */}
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

      {/* 7. Clock Context Menu */}
      {target.type === 'clock' && (
        <>
          <MenuSectionTitle>主时钟快捷控制</MenuSectionTitle>
          <MenuButton
            icon={<Clock className="h-4 w-4" />}
            label="24 小时制"
            checked={settings.clock.format24h}
            onClick={() => {
              updateSettings({ clock: { format24h: !settings.clock.format24h } });
            }}
          />
          <MenuButton
            icon={<Clock className="h-4 w-4" />}
            label="显示秒针跳动"
            checked={settings.clock.showSeconds}
            onClick={() => {
              updateSettings({ clock: { showSeconds: !settings.clock.showSeconds } });
            }}
          />
          <MenuButton
            icon={<Calendar className="h-4 w-4" />}
            label="显示农历日期"
            checked={settings.clock.showLunar}
            onClick={() => {
              updateSettings({ clock: { showLunar: !settings.clock.showLunar } });
            }}
          />
          <MenuButton
            icon={<MessageSquareHeart className="h-4 w-4" />}
            label="人文时段问候语"
            checked={settings.clock.showGreeting !== false}
            onClick={() => {
              updateSettings({
                clock: { showGreeting: settings.clock.showGreeting === false },
              });
            }}
          />
          <MenuButton
            icon={<CloudSun className="h-4 w-4" />}
            label="自然语言天气简报"
            checked={Boolean(settings.clock.showNaturalWeather)}
            onClick={() => {
              updateSettings({
                clock: { showNaturalWeather: !settings.clock.showNaturalWeather },
              });
            }}
          />
          <MenuDivider />
          <MenuButton
            icon={<Settings className="h-4 w-4" />}
            label="时间日期详细设置..."
            onClick={() => openModal('settings', { settingsTab: 'clock' })}
          />
        </>
      )}

      {/* 8. SearchBar Context Menu */}
      {target.type === 'searchBar' && (
        <>
          <MenuSectionTitle>快速切换搜索引擎</MenuSectionTitle>
          {searchEngines
            .filter((e) => e.enabled)
            .slice(0, 6)
            .map((eng) => (
              <MenuButton
                key={eng.id}
                icon={<Search className="h-3.5 w-3.5" />}
                label={eng.name}
                checked={eng.id === activeEngineId}
                onClick={() => {
                  setActiveEngine(eng.id);
                  closeContextMenu();
                }}
              />
            ))}
          <MenuDivider />
          <MenuButton
            icon={<Languages className="h-4 w-4" />}
            label="显示快捷翻译按钮"
            checked={settings.searchBar.enableTranslate}
            onClick={() => {
              updateSettings({
                searchBar: { enableTranslate: !settings.searchBar.enableTranslate },
              });
            }}
          />
          <MenuButton
            icon={<Sparkles className="h-4 w-4" />}
            label="回车优先本地命中"
            checked={Boolean(settings.searchBar.localSearchFirst)}
            onClick={() => {
              updateSettings({
                searchBar: { localSearchFirst: !settings.searchBar.localSearchFirst },
              });
            }}
          />
          <MenuButton
            icon={<Trash2 className="h-4 w-4" />}
            label={`清空搜索历史 (${searchHistory.length})`}
            disabled={searchHistory.length === 0}
            onClick={() => {
              clearSearchHistory();
              toast.info('已清空搜索历史');
              closeContextMenu();
            }}
          />
          <MenuDivider />
          <MenuButton
            icon={<Settings className="h-4 w-4" />}
            label="搜索栏详细设置..."
            onClick={() => openModal('settings', { settingsTab: 'searchBar' })}
          />
        </>
      )}

      {/* 9. PageDot Pagination Context Menu */}
      {target.type === 'pageDot' && (() => {
        const page = pages[target.pageIndex];
        if (!page) return null;

        if (renamingPageIndex === target.pageIndex) {
          return (
            <form onSubmit={handleSavePageRename} className="space-y-2 p-1">
              <div className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                重命名桌面分页
              </div>
              <input
                type="text"
                value={pageNameInput}
                onChange={(e) => setPageNameInput(e.target.value)}
                placeholder="输入分页名称"
                autoFocus
                maxLength={24}
                className="w-full rounded-lg border border-black/15 bg-white/75 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1890ff] dark:border-white/15 dark:bg-white/10 dark:text-zinc-100"
              />
              <div className="flex items-center justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setRenamingPageIndex(null)}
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
          );
        }

        const isPinned = page.pinned === true;
        const hasPinnedAtZero = pages[0]?.pinned === true;
        const minMovableIdx = hasPinnedAtZero ? 1 : 0;
        const canMoveLeft = !isPinned && target.pageIndex > minMovableIdx;
        const canMoveRight = !isPinned && target.pageIndex < pages.length - 1;
        const canDeleteOrMerge = !isPinned && pages.length > 1;

        return (
          <>
            <MenuSectionTitle>
              {isPinned ? '📌 ' : ''}
              {page.name || `第 ${target.pageIndex + 1} 页`}（{page.items.length} 项）
            </MenuSectionTitle>

            <MenuButton
              icon={<Pencil className="h-4 w-4" />}
              label="重命名此分页"
              onClick={() => {
                setRenamingPageIndex(target.pageIndex);
                setPageNameInput(page.name || `第 ${target.pageIndex + 1} 页`);
              }}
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
                const clonedIdx = clonePage(target.pageIndex);
                toast.success(`已克隆至「第 ${clonedIdx + 1} 页」`);
                closeContextMenu();
              }}
            />

            <MenuDivider />

            <MenuButton
              icon={<ArrowLeft className="h-4 w-4" />}
              label="左移顺序"
              disabled={!canMoveLeft}
              onClick={() => {
                reorderPages(target.pageIndex, target.pageIndex - 1);
                closeContextMenu();
              }}
            />
            <MenuButton
              icon={<ArrowRight className="h-4 w-4" />}
              label="右移顺序"
              disabled={!canMoveRight}
              onClick={() => {
                reorderPages(target.pageIndex, target.pageIndex + 1);
                closeContextMenu();
              }}
            />

            <MenuDivider />

            {page.items.length > 0 && target.pageIndex > 0 && (
              <MenuButton
                icon={<Merge className="h-4 w-4" />}
                label="合并图标到上一页"
                disabled={!canDeleteOrMerge}
                onClick={() => {
                  deletePage(target.pageIndex, 'merge');
                  toast.success('已将此页图标合并至上一页');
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
                deletePage(target.pageIndex, 'delete');
                closeContextMenu();
              }}
            />
          </>
        );
      })()}
    </div>
  );
};
