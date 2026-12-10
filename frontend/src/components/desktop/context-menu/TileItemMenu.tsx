import type React from 'react';
import {
  AppWindow,
  Copy,
  CopyPlus,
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
import { useI18n } from '@/i18n';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { ITEM_SIZES, openUrl } from '@/utils/layout';
import {
  MenuButton,
  MenuDivider,
  MoveToFolderSubmenu,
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
  const { t } = useI18n();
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
  const moveItemToFolder = useDesktopStore((s) => s.moveItemToFolder);
  const moveItemToNewFolder = useDesktopStore((s) => s.moveItemToNewFolder);
  const duplicateItem = useDesktopStore((s) => s.duplicateItem);
  const addDockItem = useDesktopStore((s) => s.addDockItem);

  const handleCopyLink = (url: string) => {
    void navigator.clipboard
      ?.writeText(url)
      .then(() => toast.success('已复制链接'))
      .catch(() => toast.error('复制链接失败'));
    closeContextMenu();
  };

  const handleDuplicate = () => {
    const cloned = duplicateItem(item.id, pageIndex);
    if (cloned) {
      toast.success(`已创建副本「${cloned.name}」`);
    }
    closeContextMenu();
  };

  // 1. Child Item inside Folder
  if (folderId) {
    return (
      <>
        {(item.type === 'link' || item.type === 'system' || item.type === 'tool') && (
          <MenuButton
            icon={<ExternalLink className="h-4 w-4" />}
            label={item.type === 'link' ? t('common.openInNewTab') : t('contextMenu.open')}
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
          <>
            <MenuButton
              icon={<AppWindow className="h-4 w-4 text-[var(--p-c)]" />}
              label={t('contextMenu.iframePreview')}
              onClick={() => {
                if (item.url) openIframePreview(item.url, item.name);
              }}
            />
            <MenuButton
              icon={<Copy className="h-4 w-4" />}
              label="复制链接"
              onClick={() => {
                if (item.url) handleCopyLink(item.url);
              }}
            />
          </>
        )}
        <MenuButton
          icon={<Pencil className="h-4 w-4" />}
          label={t('contextMenu.editIcon')}
          onClick={() =>
            openEditItem({
              item,
              pageIndex,
              folderId,
            })
          }
        />
        <MenuButton
          icon={<CopyPlus className="h-4 w-4" />}
          label="创建副本"
          onClick={handleDuplicate}
        />
        <MenuButton
          icon={<CornerUpLeft className="h-4 w-4" />}
          label={t('contextMenu.moveOutOfFolder')}
          onClick={() => {
            removeItemFromFolder(folderId, item.id, true, pageIndex);
            toast.success(t('contextMenu.toastMovedOut', { name: item.name }));
            closeContextMenu();
          }}
        />
        <MoveToFolderSubmenu
          itemId={item.id}
          currentPageIndex={pageIndex}
          currentFolderId={folderId}
          pages={pages}
          onMoveItemToFolder={moveItemToFolder}
          onMoveItemToNewFolder={moveItemToNewFolder}
          onCloseMenu={closeContextMenu}
          onLayoutChange={onLayoutChange}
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
          label={t('contextMenu.delete')}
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
          label={t('contextMenu.openFolder')}
          onClick={() => openFolder(item.id)}
        />
        <MenuButton
          icon={<Pencil className="h-4 w-4" />}
          label={t('contextMenu.renameFolder')}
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
        <MoveToFolderSubmenu
          itemId={item.id}
          currentPageIndex={pageIndex}
          allowCreateNew={false}
          pages={pages}
          onMoveItemToFolder={moveItemToFolder}
          onCloseMenu={closeContextMenu}
          onLayoutChange={onLayoutChange}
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
          icon={<CopyPlus className="h-4 w-4" />}
          label="创建副本"
          onClick={handleDuplicate}
        />
        <MenuButton
          icon={<Ungroup className="h-4 w-4" />}
          label={t('folder.dissolve')}
          onClick={() => {
            dissolveFolder(item.id, pageIndex);
            closeContextMenu();
          }}
        />
        <MenuButton
          icon={<Trash2 className="h-4 w-4" />}
          label={t('contextMenu.deleteFolder')}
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
          icon={<SlidersHorizontal className="h-4 w-4 text-[var(--p-c)]" />}
          label={t('contextMenu.configureWidget')}
          onClick={() =>
            openEditItem({
              item,
              pageIndex,
            })
          }
        />
        <MenuButton
          icon={<RefreshCw className="h-4 w-4" />}
          label={t('contextMenu.refreshWidget')}
          onClick={() => {
            window.dispatchEvent(
              new CustomEvent('webdesk:refresh-widget', {
                detail: { id: item.id, widgetType: item.widgetType },
              }),
            );
            toast.success(t('contextMenu.toastRefreshed', { name: item.name }));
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
          icon={<CopyPlus className="h-4 w-4" />}
          label="创建副本"
          onClick={handleDuplicate}
        />
        <MenuButton
          icon={<Trash2 className="h-4 w-4" />}
          label={t('contextMenu.removeWidget')}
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
            label={t('common.openInNewTab')}
            onClick={() => {
              if (item.url) openUrl(item.url, true);
              closeContextMenu();
            }}
          />
          <MenuButton
            icon={<AppWindow className="h-4 w-4 text-[var(--p-c)]" />}
            label={t('contextMenu.iframePreview')}
            onClick={() => {
              if (item.url) openIframePreview(item.url, item.name);
            }}
          />
          <MenuButton
            icon={<Copy className="h-4 w-4" />}
            label="复制链接"
            onClick={() => {
              if (item.url) handleCopyLink(item.url);
            }}
          />
        </>
      )}
      {(item.type === 'system' || item.type === 'tool') && (
        <MenuButton
          icon={<ExternalLink className="h-4 w-4" />}
          label={t('contextMenu.openTool')}
          onClick={() => {
            const toolId = typeof item.config?.toolId === 'string' ? item.config.toolId : undefined;
            triggerSystemAction(item.action, toolId);
            closeContextMenu();
          }}
        />
      )}
      <MenuButton
        icon={<Pencil className="h-4 w-4" />}
        label={t('contextMenu.editAppearance')}
        onClick={() =>
          openEditItem({
            item,
            pageIndex,
          })
        }
      />
      <MenuButton
        icon={<CopyPlus className="h-4 w-4" />}
        label="创建副本"
        onClick={handleDuplicate}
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
        label={t('contextMenu.pinToDock')}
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
          toast.success(t('contextMenu.toastPinnedDock', { name: item.name }));
          closeContextMenu();
        }}
      />
      <MoveToFolderSubmenu
        itemId={item.id}
        currentPageIndex={pageIndex}
        pages={pages}
        onMoveItemToFolder={moveItemToFolder}
        onMoveItemToNewFolder={moveItemToNewFolder}
        onCloseMenu={closeContextMenu}
        onLayoutChange={onLayoutChange}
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
        label={t('contextMenu.delete')}
        danger
        onClick={() => {
          removeItem(item.id, pageIndex);
          closeContextMenu();
        }}
      />
    </>
  );
};
