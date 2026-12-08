import type React from 'react';
import {
  AppWindow,
  CornerUpLeft,
  ExternalLink,
  FolderOpen,
  Pencil,
  Pin,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Ungroup,
} from 'lucide-react';
import { triggerSystemAction } from '@/components/desktop/TileVisual';
import { toast } from '@/components/desktop/ToastContainer';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { ITEM_SIZES, openUrl } from '@/utils/layout';
import {
  MenuButton,
  MenuDivider,
  MoveToPageSubmenu,
  SizeSelectorSection,
} from './MenuPrimitives';

export interface TileItemContextMenuProps {
  item: DesktopItem;
  pageIndex: number;
  folderId?: string;
  onLayoutChange?: () => void;
}

export const TileItemContextMenu: React.FC<TileItemContextMenuProps> = ({
  item,
  pageIndex,
  folderId,
  onLayoutChange,
}) => {
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openFolder = useModalStore((s) => s.openFolder);
  const openEditItem = useModalStore((s) => s.openEditItem);
  const openIframePreview = useModalStore((s) => s.openIframePreview);

  const pages = useDesktopStore((s) => s.pages);
  const addPage = useDesktopStore((s) => s.addPage);
  const resizeItem = useDesktopStore((s) => s.resizeItem);
  const removeItem = useDesktopStore((s) => s.removeItem);
  const removeItemFromFolder = useDesktopStore((s) => s.removeItemFromFolder);
  const dissolveFolder = useDesktopStore((s) => s.dissolveFolder);
  const moveItemToPage = useDesktopStore((s) => s.moveItemToPage);
  const addDockItem = useDesktopStore((s) => s.addDockItem);

  // 1. Child Item inside Folder
  if (folderId) {
    return (
      <>
        {(item.type === 'link' || item.type === 'system' || item.type === 'tool') && (
          <MenuButton
            icon={<ExternalLink className="h-4 w-4" />}
            label={item.type === 'link' ? '在新标签页打开' : '打开'}
            onClick={() => {
              if (item.type === 'link' && item.url) {
                openUrl(item.url, true);
              } else {
                const toolId =
                  typeof item.config?.toolId === 'string' ? item.config.toolId : undefined;
                triggerSystemAction(item.action, toolId);
              }
              closeContextMenu();
            }}
          />
        )}
        {item.type === 'link' && item.url && (
          <MenuButton
            icon={<AppWindow className="h-4 w-4 text-sky-500" />}
            label="🪟 页内小窗速览"
            onClick={() => {
              if (item.url) openIframePreview(item.url, item.name);
            }}
          />
        )}
        <MenuButton
          icon={<Pencil className="h-4 w-4" />}
          label="编辑图标"
          onClick={() =>
            openEditItem({
              item,
              pageIndex,
              folderId,
            })
          }
        />
        <MenuButton
          icon={<CornerUpLeft className="h-4 w-4" />}
          label="移出到当前桌面"
          onClick={() => {
            removeItemFromFolder(folderId, item.id, true, pageIndex);
            toast.success(`已将「${item.name}」移出到桌面`);
            closeContextMenu();
          }}
        />
        <MoveToPageSubmenu
          itemId={item.id}
          currentPageIndex={pageIndex}
          inFolder
          pages={pages}
          onMoveItemToPage={moveItemToPage}
          onAddPage={addPage}
          onCloseMenu={closeContextMenu}
          onLayoutChange={onLayoutChange}
        />
        <MenuDivider />
        <MenuButton
          icon={<Trash2 className="h-4 w-4" />}
          label="删除"
          danger
          onClick={() => {
            removeItemFromFolder(folderId, item.id, false, pageIndex);
            closeContextMenu();
          }}
        />
      </>
    );
  }

  // 2. Desktop Folder Item
  if (item.type === 'folder') {
    return (
      <>
        <MenuButton
          icon={<FolderOpen className="h-4 w-4" />}
          label="打开文件夹"
          onClick={() => openFolder(item.id)}
        />
        <MenuButton
          icon={<Pencil className="h-4 w-4" />}
          label="重命名与外观"
          onClick={() =>
            openEditItem({
              item,
              pageIndex,
            })
          }
        />
        <MenuDivider />
        <SizeSelectorSection
          currentSize={item.size}
          onSelect={(sz) => resizeItem(item.id, sz, pageIndex)}
          onCloseMenu={closeContextMenu}
        />
        <MenuDivider />
        <MoveToPageSubmenu
          itemId={item.id}
          currentPageIndex={pageIndex}
          pages={pages}
          onMoveItemToPage={moveItemToPage}
          onAddPage={addPage}
          onCloseMenu={closeContextMenu}
          onLayoutChange={onLayoutChange}
        />
        <MenuButton
          icon={<Ungroup className="h-4 w-4" />}
          label="解散释放文件夹"
          onClick={() => {
            dissolveFolder(item.id, pageIndex);
            toast.info(`已释放「${item.name}」`);
            closeContextMenu();
          }}
        />
        <MenuButton
          icon={<Trash2 className="h-4 w-4" />}
          label="删除文件夹"
          danger
          onClick={() => {
            removeItem(item.id, pageIndex);
            closeContextMenu();
          }}
        />
      </>
    );
  }

  // 3. Desktop Widget Item
  if (item.type === 'widget') {
    return (
      <>
        <MenuButton
          icon={<SlidersHorizontal className="h-4 w-4 text-sky-500" />}
          label="⚙️ 配置组件与外观"
          onClick={() =>
            openEditItem({
              item,
              pageIndex,
            })
          }
        />
        <MenuButton
          icon={<RefreshCw className="h-4 w-4" />}
          label="刷新组件数据"
          onClick={() => {
            window.dispatchEvent(
              new CustomEvent('webdesk:refresh-widget', {
                detail: { id: item.id, widgetType: item.widgetType },
              }),
            );
            toast.success(`已刷新「${item.name}」`);
            closeContextMenu();
          }}
        />
        <MenuDivider />
        <SizeSelectorSection
          currentSize={item.size}
          allowedSizes={getWidgetRegistryEntry(item.widgetType)?.supportedSizes ?? ITEM_SIZES}
          onSelect={(sz) => resizeItem(item.id, sz, pageIndex)}
          onCloseMenu={closeContextMenu}
        />
        <MenuDivider />
        <MoveToPageSubmenu
          itemId={item.id}
          currentPageIndex={pageIndex}
          pages={pages}
          onMoveItemToPage={moveItemToPage}
          onAddPage={addPage}
          onCloseMenu={closeContextMenu}
          onLayoutChange={onLayoutChange}
        />
        <MenuButton
          icon={<Trash2 className="h-4 w-4" />}
          label="移除组件"
          danger
          onClick={() => {
            removeItem(item.id, pageIndex);
            closeContextMenu();
          }}
        />
      </>
    );
  }

  // 4. Desktop Link / Tool / System Item
  return (
    <>
      {item.type === 'link' && item.url && (
        <>
          <MenuButton
            icon={<ExternalLink className="h-4 w-4" />}
            label="在新标签页打开"
            onClick={() => {
              if (item.url) openUrl(item.url, true);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<AppWindow className="h-4 w-4 text-sky-500" />}
            label="🪟 页内小窗速览"
            onClick={() => {
              if (item.url) openIframePreview(item.url, item.name);
            }}
          />
        </>
      )}
      {(item.type === 'system' || item.type === 'tool') && (
        <MenuButton
          icon={<ExternalLink className="h-4 w-4" />}
          label="打开工具"
          onClick={() => {
            const toolId =
              typeof item.config?.toolId === 'string' ? item.config.toolId : undefined;
            triggerSystemAction(item.action, toolId);
            closeContextMenu();
          }}
        />
      )}
      <MenuButton
        icon={<Pencil className="h-4 w-4" />}
        label="编辑图标与外观"
        onClick={() =>
          openEditItem({
            item,
            pageIndex,
          })
        }
      />
      <MenuDivider />
      <SizeSelectorSection
        currentSize={item.size}
        onSelect={(sz) => resizeItem(item.id, sz, pageIndex)}
        onCloseMenu={closeContextMenu}
      />
      <MenuDivider />
      <MenuButton
        icon={<Pin className="h-4 w-4" />}
        label="固定到 Dock"
        onClick={() => {
          addDockItem({
            type: item.type as 'link' | 'system' | 'tool',
            name: item.name,
            url: item.url,
            icon: item.icon,
            iconText: item.iconText,
            bgColor: item.bgColor,
            action: item.action,
          });
          toast.success(`已将「${item.name}」固定到 Dock`);
          closeContextMenu();
        }}
      />
      <MoveToPageSubmenu
        itemId={item.id}
        currentPageIndex={pageIndex}
        pages={pages}
        onMoveItemToPage={moveItemToPage}
        onAddPage={addPage}
        onCloseMenu={closeContextMenu}
        onLayoutChange={onLayoutChange}
      />
      <MenuButton
        icon={<Trash2 className="h-4 w-4" />}
        label="删除"
        danger
        onClick={() => {
          removeItem(item.id, pageIndex);
          closeContextMenu();
        }}
      />
    </>
  );
};
