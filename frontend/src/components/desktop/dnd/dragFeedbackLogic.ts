import type { DesktopItem, DockItem } from '../../../types/index.ts';
import {
  FOLDER_PANEL_OUTSIDE_MARGIN_PX,
  isDockContainerId,
  isPointOutsideBounds,
} from './collisionDetection.ts';
import type { ActiveDragMeta, DragZone, RectBounds, SizeRect } from './types.ts';

export const PAGE_DOT_HOVER_DELIVER_MS = 380;
export const FOLDER_MERGE_DWELL_MS = 210;
export const TILE_MERGE_DWELL_MS = 420;

export function isDockCompatibleDesktopItem(item: DesktopItem | undefined): boolean {
  if (!item) return false;
  return (
    item.size === '1x1' &&
    (item.type === 'link' || item.type === 'system' || item.type === 'tool')
  );
}

export function canDesktopItemsMerge(
  source: DesktopItem | undefined,
  target: DesktopItem | undefined,
): boolean {
  if (!source || !target) return false;
  if (source.id === target.id) return false;
  if (source.type === 'widget' || target.type === 'widget') return false;
  return true;
}

/**
 * 20% / 60% / 20% zone geometry:
 * - Outer 20% left/right/top/bottom edges (`relX > 0.60 || relY > 0.60`): immediate tile reorder
 * - Inner 60% core (`relX <= 0.60 && relY <= 0.60`): hold sort steady & dwell-merge into folder
 */
export function isInCenterMergeCore(
  point: { x: number; y: number } | null,
  activeRect: SizeRect | null,
  overRect: SizeRect,
): boolean {
  const cx = point
    ? point.x
    : activeRect
      ? activeRect.left + activeRect.width / 2
      : overRect.left + overRect.width / 2;
  const cy = point
    ? point.y
    : activeRect
      ? activeRect.top + activeRect.height / 2
      : overRect.top + overRect.height / 2;

  const halfW = Math.max(1, overRect.width / 2);
  const halfH = Math.max(1, overRect.height / 2);
  const relX = Math.abs(cx - (overRect.left + halfW)) / halfW;
  const relY = Math.abs(cy - (overRect.top + halfH)) / halfH;

  return relX <= 0.6 && relY <= 0.6;
}

export function computePointerWithDelta(
  origin: { x: number; y: number } | null,
  delta: { x: number; y: number },
): { x: number; y: number } | null {
  if (!origin) return null;
  return {
    x: origin.x + delta.x,
    y: origin.y + delta.y,
  };
}

export function isDockDropHighlighted(
  overRawId: string | null,
  canMoveToDock: boolean,
  zone: DragZone,
): boolean {
  return Boolean(overRawId) && isDockContainerId(overRawId!) && canMoveToDock && zone !== 'dock';
}

export function parseHoveredPageDotIndex(
  overRawId: string | null,
  zone: DragZone,
  pageCount: number,
  currentPage: number,
): number | null {
  if (!overRawId?.startsWith('pagedot:')) return null;
  if (zone !== 'grid' && zone !== 'folder-item') return null;

  const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
  if (!Number.isInteger(targetPageIdx) || targetPageIdx < 0 || targetPageIdx >= pageCount) {
    return null;
  }
  if (targetPageIdx === currentPage && zone !== 'folder-item') {
    return null;
  }
  return targetPageIdx;
}

export type GridMergeFeedbackResult =
  | { kind: 'clear' }
  | { kind: 'dwell'; targetId: string; dwellMs: number };

export function evaluateGridMergeFeedback(params: {
  activeDrag: Pick<ActiveDragMeta, 'zone' | 'itemId' | 'item'>;
  overRawId: string | null;
  overRect: SizeRect | null;
  activeTranslatedRect: SizeRect | null;
  currentPointer: { x: number; y: number } | null;
  currentItemsById: ReadonlyMap<string, DesktopItem>;
}): GridMergeFeedbackResult {
  const {
    activeDrag,
    overRawId,
    overRect,
    activeTranslatedRect,
    currentPointer,
    currentItemsById,
  } = params;

  if (activeDrag.zone !== 'grid' || !overRawId?.startsWith('grid:') || !overRect) {
    return { kind: 'clear' };
  }

  const overItemId = overRawId.slice('grid:'.length);
  if (overItemId === activeDrag.itemId) {
    return { kind: 'clear' };
  }

  const source = currentItemsById.get(activeDrag.itemId) ?? activeDrag.item;
  const target = currentItemsById.get(overItemId);

  if (!canDesktopItemsMerge(source, target)) {
    return { kind: 'clear' };
  }

  const inCenter = isInCenterMergeCore(currentPointer, activeTranslatedRect, overRect);
  if (!inCenter) {
    return { kind: 'clear' };
  }

  return {
    kind: 'dwell',
    targetId: overItemId,
    dwellMs: target?.type === 'folder' ? FOLDER_MERGE_DWELL_MS : TILE_MERGE_DWELL_MS,
  };
}

export type DragEndDecision =
  | { type: 'noop' }
  | { type: 'move-to-dock'; itemId: string; dockIndex?: number; toastMessage: string }
  | {
      type: 'move-to-page';
      itemId: string;
      targetPageIdx: number;
      closeFolder: boolean;
      toastMessage: string;
    }
  | {
      type: 'move-out-of-folder';
      folderId: string;
      itemId: string;
      pageIndex: number;
      toastMessage: string;
    }
  | { type: 'reorder-folder-children'; folderId: string; activeId: string; overId: string }
  | { type: 'reorder-dock'; fromIdx: number; toIdx: number }
  | { type: 'move-dock-to-grid'; itemId: string; gridIndex?: number; toastMessage: string }
  | {
      type: 'merge-grid-items';
      pageIndex: number;
      activeId: string;
      overId: string;
      toastMessage: string;
    }
  | { type: 'reorder-grid'; pageIndex: number; fromIdx: number; toIdx: number };

export function resolveDragEndDecision(params: {
  drag: ActiveDragMeta;
  overRawId: string | null;
  confirmedMergeTarget: string | null;
  finalPointer: { x: number; y: number } | null;
  panelRect: RectBounds | null;
  alreadyDeliveredPage: number | null;
  activePageIdx: number;
  pages: ReadonlyArray<{ name?: string; items: readonly DesktopItem[] }>;
  dock: readonly DockItem[];
}): DragEndDecision {
  const {
    drag,
    overRawId,
    confirmedMergeTarget,
    finalPointer,
    panelRect,
    alreadyDeliveredPage,
    activePageIdx,
    pages,
    dock,
  } = params;

  const pageItems = pages[activePageIdx]?.items ?? [];

  // Case 1: Dragging an item from inside FolderModal
  if (drag.zone === 'folder-item' && drag.folderId) {
    // 1a. Dropped onto DockBar directly
    if (drag.canMoveToDock && overRawId && isDockContainerId(overRawId)) {
      const overDockId = overRawId.startsWith('dock:') ? overRawId.slice('dock:'.length) : null;
      const dockIdx = overDockId ? dock.findIndex((d) => d.id === overDockId) : -1;
      return {
        type: 'move-to-dock',
        itemId: drag.itemId,
        dockIndex: dockIdx >= 0 ? dockIdx : undefined,
        toastMessage: `已将「${drag.item?.name ?? '图标'}」移入 Dock`,
      };
    }

    // 1b. Dropped directly onto a PageDot before 380ms hover timer fired
    if (overRawId?.startsWith('pagedot:') && alreadyDeliveredPage === null) {
      const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
      if (Number.isInteger(targetPageIdx) && targetPageIdx >= 0 && targetPageIdx < pages.length) {
        const destName = pages[targetPageIdx]?.name || `第 ${targetPageIdx + 1} 页`;
        return {
          type: 'move-to-page',
          itemId: drag.itemId,
          targetPageIdx,
          closeFolder: true,
          toastMessage: `已移出并投递到「${destName}」`,
        };
      }
    }

    // 1c. Dragged outside folder panel boundary -> move out to current desktop page
    if (
      alreadyDeliveredPage === null &&
      isPointOutsideBounds(finalPointer, panelRect, FOLDER_PANEL_OUTSIDE_MARGIN_PX)
    ) {
      return {
        type: 'move-out-of-folder',
        folderId: drag.folderId,
        itemId: drag.itemId,
        pageIndex: activePageIdx,
        toastMessage: `已将「${drag.item?.name ?? '图标'}」移出到桌面`,
      };
    }

    // 1d. Reordered inside folder panel
    if (overRawId?.startsWith('folder-item:')) {
      const overChildId = overRawId.slice('folder-item:'.length);
      if (overChildId && overChildId !== drag.itemId) {
        return {
          type: 'reorder-folder-children',
          folderId: drag.folderId,
          activeId: drag.itemId,
          overId: overChildId,
        };
      }
    }

    return { type: 'noop' };
  }

  // Case 2: Dragging an item from DockBar
  if (drag.zone === 'dock') {
    if (!overRawId) return { type: 'noop' };

    if (overRawId.startsWith('dock:')) {
      const overDockId = overRawId.slice('dock:'.length);
      if (overDockId === drag.itemId) return { type: 'noop' };
      const fromIdx = dock.findIndex((d) => d.id === drag.itemId);
      const toIdx = dock.findIndex((d) => d.id === overDockId);
      if (fromIdx !== -1 && toIdx !== -1) {
        return { type: 'reorder-dock', fromIdx, toIdx };
      }
      return { type: 'noop' };
    }

    if (overRawId.startsWith('grid:') || overRawId === 'zone:grid-stage') {
      const overGridId = overRawId.startsWith('grid:') ? overRawId.slice('grid:'.length) : null;
      const gridIdx = overGridId ? pageItems.findIndex((it) => it.id === overGridId) : -1;
      return {
        type: 'move-dock-to-grid',
        itemId: drag.itemId,
        gridIndex: gridIdx >= 0 ? gridIdx : undefined,
        toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
      };
    }

    return { type: 'noop' };
  }

  // Case 3: Dragging an item from DesktopGrid
  if (!overRawId) return { type: 'noop' };

  // 3a. Grid 1x1 icon -> DockBar
  if (drag.canMoveToDock && isDockContainerId(overRawId)) {
    const overDockId = overRawId.startsWith('dock:') ? overRawId.slice('dock:'.length) : null;
    const dockIdx = overDockId ? dock.findIndex((d) => d.id === overDockId) : -1;
    return {
      type: 'move-to-dock',
      itemId: drag.itemId,
      dockIndex: dockIdx >= 0 ? dockIdx : undefined,
      toastMessage: `已将「${drag.item?.name ?? '图标'}」固定到 Dock`,
    };
  }

  // 3b. Quick drop onto PageDot (< 380ms)
  if (overRawId.startsWith('pagedot:')) {
    const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
    if (
      alreadyDeliveredPage !== targetPageIdx &&
      Number.isInteger(targetPageIdx) &&
      targetPageIdx >= 0 &&
      targetPageIdx < pages.length &&
      targetPageIdx !== activePageIdx
    ) {
      const destName = pages[targetPageIdx]?.name || `第 ${targetPageIdx + 1} 页`;
      return {
        type: 'move-to-page',
        itemId: drag.itemId,
        targetPageIdx,
        closeFolder: false,
        toastMessage: `已移动到「${destName}」`,
      };
    }
    return { type: 'noop' };
  }

  // 3c. Grid -> Grid (Merge or Reorder)
  if (overRawId.startsWith('grid:')) {
    const overItemId = overRawId.slice('grid:'.length);
    if (overItemId === drag.itemId) return { type: 'noop' };

    const source = pageItems.find((i) => i.id === drag.itemId);
    const target = pageItems.find((i) => i.id === overItemId);

    if (
      confirmedMergeTarget &&
      confirmedMergeTarget === overItemId &&
      canDesktopItemsMerge(source, target)
    ) {
      let toastMessage = '已合并为「新建文件夹」';
      if (source?.type === 'folder' && target?.type === 'folder') {
        toastMessage = `已合并文件夹到「${target.name}」`;
      } else if (target?.type === 'folder') {
        toastMessage = `已移入「${target.name}」`;
      } else if (source?.type === 'folder') {
        toastMessage = `已收纳进「${source.name}」`;
      }
      return {
        type: 'merge-grid-items',
        pageIndex: activePageIdx,
        activeId: drag.itemId,
        overId: overItemId,
        toastMessage,
      };
    }

    const fromIdx = pageItems.findIndex((i) => i.id === drag.itemId);
    const toIdx = pageItems.findIndex((i) => i.id === overItemId);
    if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
      return {
        type: 'reorder-grid',
        pageIndex: activePageIdx,
        fromIdx,
        toIdx,
      };
    }
  }

  return { type: 'noop' };
}
