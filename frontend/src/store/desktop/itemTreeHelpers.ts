import type {
  DesktopItem,
  DesktopPage,
  DockItem,
  ItemSize,
  WidgetData,
} from '../../types/index.ts';
import { createId } from '../../utils/layout.ts';

export const UNDO_DELETE_DURATION_MS = 6000;

export interface DeletedDesktopSnapshot {
  itemName: string;
  isFolder: boolean;
  pages: DesktopPage[];
  dock: DockItem[];
  currentPage: number;
  createdAt: number;
}

export function cloneItemTreeSnapshot(item: DesktopItem): DesktopItem {
  return {
    ...item,
    config: item.config ? { ...item.config } : undefined,
    shell: item.shell ? { ...item.shell } : undefined,
    freePos: item.freePos ? { ...item.freePos } : undefined,
    children: item.children ? item.children.map(cloneItemTreeSnapshot) : undefined,
  };
}

export function clonePagesSnapshot(pages: DesktopPage[]): DesktopPage[] {
  return pages.map((page) => ({
    ...page,
    items: page.items.map(cloneItemTreeSnapshot),
  }));
}

export function cloneDockSnapshot(dock: DockItem[]): DockItem[] {
  return dock.map((d) => ({ ...d }));
}

export function cloneWidgetDataSnapshot(widgetData: WidgetData): WidgetData {
  return {
    ...widgetData,
    todos: widgetData.todos.map((t) => ({ ...t })),
    notes: widgetData.notes.map((n) => ({ ...n })),
    weatherCoords: widgetData.weatherCoords ? { ...widgetData.weatherCoords } : undefined,
    pomodoro: {
      ...widgetData.pomodoro,
      dailyHistory: widgetData.pomodoro.dailyHistory
        ? { ...widgetData.pomodoro.dailyHistory }
        : undefined,
    },
    extensionProfiles: widgetData.extensionProfiles
      ? widgetData.extensionProfiles.map((p) => ({
          ...p,
          enabledIds: [...p.enabledIds],
          disabledIds: [...p.disabledIds],
        }))
      : undefined,
  };
}

export function cloneItemTreeWithFreshIds(item: DesktopItem): DesktopItem {
  return {
    ...item,
    id: createId(item.type),
    config: item.config ? { ...item.config } : undefined,
    shell: item.shell ? { ...item.shell } : undefined,
    freePos: item.freePos ? { ...item.freePos } : undefined,
    children: item.children ? item.children.map(cloneItemTreeWithFreshIds) : undefined,
  };
}

export function findItemByIdInPages(
  pages: DesktopPage[],
  itemId: string,
  pageIndex?: number,
): DesktopItem | null {
  for (let idx = 0; idx < pages.length; idx += 1) {
    if (pageIndex !== undefined && idx !== pageIndex) continue;
    for (const item of pages[idx].items) {
      if (item.id === itemId) return item;
      if (item.type === 'folder' && item.children) {
        const child = item.children.find((c) => c.id === itemId);
        if (child) return child;
      }
    }
  }
  return null;
}

export function formatLocalTodayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeMergedFolderPageItems(
  pageItems: DesktopItem[],
  sourceId: string,
  targetId: string,
  folderName = '新建文件夹',
): DesktopItem[] | null {
  if (sourceId === targetId) return null;
  const source = pageItems.find((i) => i.id === sourceId);
  const target = pageItems.find((i) => i.id === targetId);
  if (!source || !target) return null;

  // Widgets cannot be placed inside folders
  if (source.type === 'widget' || target.type === 'widget') {
    return null;
  }

  if (source.type === 'folder' && target.type === 'folder') {
    // Dual-folder merge (folder -> folder): append all source children into target folder
    const mergedChildren = [
      ...(target.children ?? []),
      ...(source.children ?? []).map((c) => ({
        ...c,
        size: '1x1' as ItemSize,
        freePos: undefined,
      })),
    ];
    const updatedTarget: DesktopItem = {
      ...target,
      children: mergedChildren,
    };
    return pageItems
      .filter((i) => i.id !== sourceId)
      .map((i) => (i.id === targetId ? updatedTarget : i));
  }

  if (source.type === 'folder' && target.type !== 'folder') {
    // Folder dragged onto a single item: fold target into source folder at target's slot
    const updatedFolder: DesktopItem = {
      ...source,
      freePos: target.freePos ?? source.freePos,
      children: [{ ...target, size: '1x1', freePos: undefined }, ...(source.children ?? [])],
    };
    return pageItems
      .filter((i) => i.id !== sourceId)
      .map((i) => (i.id === targetId ? updatedFolder : i));
  }

  if (target.type === 'folder') {
    // Item dragged onto folder
    const updatedFolder: DesktopItem = {
      ...target,
      children: [...(target.children ?? []), { ...source, size: '1x1', freePos: undefined }],
    };
    return pageItems
      .filter((i) => i.id !== sourceId)
      .map((i) => (i.id === targetId ? updatedFolder : i));
  }

  // Two regular items -> create new folder
  const newFolder: DesktopItem = {
    id: createId('folder'),
    type: 'folder',
    name: folderName,
    size: '1x1',
    freePos: target.freePos ? { ...target.freePos } : undefined,
    children: [
      { ...target, size: '1x1', freePos: undefined },
      { ...source, size: '1x1', freePos: undefined },
    ],
  };
  return pageItems.filter((i) => i.id !== sourceId).map((i) => (i.id === targetId ? newFolder : i));
}
