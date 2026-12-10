import type { DesktopItem, DockItem } from '../../../types/index.ts';
import {
  FOLDER_PANEL_OUTSIDE_MARGIN_PX,
  isDockContainerId,
  isPointOutsideBounds,
} from './collisionDetection.ts';
import type {
  ActiveDragMeta,
  DragZone,
  GridInsertionIndicator,
  RectBounds,
  SizeRect,
} from './types.ts';

export const PAGE_DOT_HOVER_DELIVER_MS = 380;

/**
 * Static-grid zero-dwell merge geometry:
 * - Existing folder targets get a generous 82% core (capped at 18px outer rim per side)
 *   so dropping an icon onto a folder is effortless and never runs away.
 * - Regular icon targets get a 68% core (capped at 20px outer rim per side) so dragging
 *   onto the center creates a folder immediately while edges and gaps cleanly show the
 *   vertical reorder insertion bar.
 */
export const FOLDER_MERGE_CORE_RATIO = 0.82;
export const TILE_MERGE_CORE_RATIO = 0.68;
const FOLDER_EDGE_RIM_CAP_PX = 18;
const TILE_EDGE_RIM_CAP_PX = 20;

export function isDockCompatibleDesktopItem(item: DesktopItem | undefined): boolean {
  if (!item) return false;
  return (
    item.size === '1x1' && (item.type === 'link' || item.type === 'system' || item.type === 'tool')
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

export function resolveReferencePoint(
  point: { x: number; y: number } | null,
  activeRect: SizeRect | null,
  overRect: SizeRect,
): { x: number; y: number } {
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
  return { x: cx, y: cy };
}

/**
 * Check whether the pointer (or fallback active rect center for keyboard drags) lies
 * inside the target tile's merge core. Outside the core (outer edge rim or inter-tile
 * gap) resolves to a left/right reorder insertion slot instead.
 */
export function isInCenterMergeCore(
  point: { x: number; y: number } | null,
  activeRect: SizeRect | null,
  overRect: SizeRect,
  targetType: DesktopItem['type'] = 'link',
): boolean {
  const { x: cx, y: cy } = resolveReferencePoint(point, activeRect, overRect);

  const ratio = targetType === 'folder' ? FOLDER_MERGE_CORE_RATIO : TILE_MERGE_CORE_RATIO;
  const maxRim = targetType === 'folder' ? FOLDER_EDGE_RIM_CAP_PX : TILE_EDGE_RIM_CAP_PX;

  const rimX = Math.min(overRect.width * ((1 - ratio) / 2), maxRim);
  const rimY = Math.min(overRect.height * ((1 - ratio) / 2), maxRim);

  const minX = overRect.left + rimX;
  const maxX = overRect.left + overRect.width - rimX;
  const minY = overRect.top + rimY;
  const maxY = overRect.top + overRect.height - rimY;

  return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
}

export function computeReorderTargetIndex(
  fromIdx: number,
  overIdx: number,
  placement: 'before' | 'after',
): number | null {
  if (fromIdx < 0 || overIdx < 0 || fromIdx === overIdx) return null;
  const rawInsertSlot = placement === 'before' ? overIdx : overIdx + 1;
  if (rawInsertSlot === fromIdx || rawInsertSlot === fromIdx + 1) {
    return null;
  }
  return fromIdx < rawInsertSlot ? rawInsertSlot - 1 : rawInsertSlot;
}

export function buildMergeActionLabel(
  sourceType: DesktopItem['type'] | 'dock',
  target: Pick<DesktopItem, 'type' | 'name'>,
  sourceName?: string,
): string {
  if (sourceType === 'dock') {
    return `松手移入「${target.name}」`;
  }
  if (sourceType === 'folder' && target.type === 'folder') {
    return `松手合并到「${target.name}」`;
  }
  if (target.type === 'folder') {
    return `松手移入「${target.name}」`;
  }
  if (sourceType === 'folder') {
    return sourceName ? `松手收纳进「${sourceName}」` : '松手收纳进文件夹';
  }
  return '松手新建文件夹';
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
  return Boolean(overRawId && isDockContainerId(overRawId)) && canMoveToDock && zone !== 'dock';
}

export function parseHoveredPageDotIndex(
  overRawId: string | null,
  zone: DragZone,
  pageCount: number,
  currentPage: number,
): number | null {
  if (!overRawId?.startsWith('pagedot:')) return null;
  if (zone !== 'grid' && zone !== 'free' && zone !== 'folder-item') return null;

  const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
  if (!Number.isInteger(targetPageIdx) || targetPageIdx < 0 || targetPageIdx >= pageCount) {
    return null;
  }
  if (targetPageIdx === currentPage && zone !== 'folder-item') {
    return null;
  }
  return targetPageIdx;
}

export type GridDropIntent =
  | { kind: 'none' }
  | { kind: 'merge'; targetId: string; label: string }
  | {
      kind: 'reorder';
      targetId: string;
      placement: 'before' | 'after';
      toIdx: number;
    }
  | {
      kind: 'dock-to-folder';
      targetId: string;
      label: string;
    }
  | {
      kind: 'dock-to-grid';
      targetId: string;
      placement: 'before' | 'after';
      insertIdx: number;
    };

export function evaluateGridDropIntent(params: {
  activeDrag: Pick<ActiveDragMeta, 'zone' | 'itemId' | 'item' | 'dockItem' | 'selectedIds'>;
  overRawId: string | null;
  overRect: SizeRect | null;
  activeTranslatedRect: SizeRect | null;
  currentPointer: { x: number; y: number } | null;
  pageItems: readonly DesktopItem[];
}): GridDropIntent {
  const { activeDrag, overRawId, overRect, activeTranslatedRect, currentPointer, pageItems } =
    params;

  const isGridOver = Boolean(overRawId?.startsWith('grid:'));
  const isFreeOver = Boolean(overRawId?.startsWith('free:'));
  if ((!isGridOver && !isFreeOver) || !overRawId || !overRect) {
    return { kind: 'none' };
  }

  const overItemId = isGridOver ? overRawId.slice('grid:'.length) : overRawId.slice('free:'.length);
  const overIdx = pageItems.findIndex((it) => it.id === overItemId);
  if (overIdx === -1) {
    return { kind: 'none' };
  }
  const target = pageItems[overIdx];

  const { x: cx } = resolveReferencePoint(currentPointer, activeTranslatedRect, overRect);
  const placement: 'before' | 'after' =
    cx < overRect.left + overRect.width / 2 ? 'before' : 'after';

  // Dock item dragged over desktop grid or free tile: drop directly into folder core or insert beside tile
  if (activeDrag.zone === 'dock') {
    if (
      target.type === 'folder' &&
      isInCenterMergeCore(currentPointer, activeTranslatedRect, overRect, 'folder')
    ) {
      return {
        kind: 'dock-to-folder',
        targetId: target.id,
        label: buildMergeActionLabel('dock', target),
      };
    }
    if (isFreeOver) {
      return { kind: 'none' };
    }
    return {
      kind: 'dock-to-grid',
      targetId: target.id,
      placement,
      insertIdx: placement === 'before' ? overIdx : overIdx + 1,
    };
  }

  if (activeDrag.zone === 'free') {
    if (activeDrag.selectedIds && activeDrag.selectedIds.length > 1) {
      return { kind: 'none' };
    }
    if (overItemId === activeDrag.itemId) {
      return { kind: 'none' };
    }
    const fromIdx = pageItems.findIndex((it) => it.id === activeDrag.itemId);
    const source = fromIdx >= 0 ? pageItems[fromIdx] : activeDrag.item;
    if (
      canDesktopItemsMerge(source, target) &&
      isInCenterMergeCore(currentPointer, activeTranslatedRect, overRect, target.type)
    ) {
      return {
        kind: 'merge',
        targetId: target.id,
        label: buildMergeActionLabel(source?.type ?? 'link', target, source?.name),
      };
    }
    return { kind: 'none' };
  }

  if (activeDrag.zone !== 'grid' || !isGridOver) {
    return { kind: 'none' };
  }

  if (overItemId === activeDrag.itemId) {
    return { kind: 'none' };
  }

  const fromIdx = pageItems.findIndex((it) => it.id === activeDrag.itemId);
  const source = fromIdx >= 0 ? pageItems[fromIdx] : activeDrag.item;

  if (
    canDesktopItemsMerge(source, target) &&
    isInCenterMergeCore(currentPointer, activeTranslatedRect, overRect, target.type)
  ) {
    return {
      kind: 'merge',
      targetId: target.id,
      label: buildMergeActionLabel(source?.type ?? 'link', target, source?.name),
    };
  }

  if (fromIdx === -1) {
    return { kind: 'none' };
  }

  const toIdx = computeReorderTargetIndex(fromIdx, overIdx, placement);
  if (toIdx === null) {
    return { kind: 'none' };
  }

  return {
    kind: 'reorder',
    targetId: target.id,
    placement,
    toIdx,
  };
}

export function extractGridVisualFeedback(intent: GridDropIntent): {
  mergeTargetId: string | null;
  mergeTargetLabel: string | null;
  insertionIndicator: GridInsertionIndicator | null;
} {
  if (intent.kind === 'merge' || intent.kind === 'dock-to-folder') {
    return {
      mergeTargetId: intent.targetId,
      mergeTargetLabel: intent.label,
      insertionIndicator: null,
    };
  }
  if (intent.kind === 'reorder' || intent.kind === 'dock-to-grid') {
    return {
      mergeTargetId: null,
      mergeTargetLabel: null,
      insertionIndicator: {
        targetId: intent.targetId,
        placement: intent.placement,
      },
    };
  }
  return {
    mergeTargetId: null,
    mergeTargetLabel: null,
    insertionIndicator: null,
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
  | { type: 'move-dock-to-folder'; itemId: string; targetFolderId: string }
  | { type: 'move-dock-to-grid'; itemId: string; gridIndex?: number; toastMessage: string }
  | { type: 'move-dock-to-free'; itemId: string; toastMessage: string }
  | {
      type: 'merge-grid-items';
      pageIndex: number;
      activeId: string;
      overId: string;
    }
  | { type: 'reorder-grid'; pageIndex: number; fromIdx: number; toIdx: number }
  | { type: 'free-drop'; pageIndex: number };

export function resolveDragEndDecision(params: {
  drag: ActiveDragMeta;
  overRawId: string | null;
  overRect?: SizeRect | null;
  activeTranslatedRect?: SizeRect | null;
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
    overRect = null,
    activeTranslatedRect = null,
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

    if (overRawId.startsWith('grid:')) {
      if (overRect) {
        const intent = evaluateGridDropIntent({
          activeDrag: drag,
          overRawId,
          overRect,
          activeTranslatedRect,
          currentPointer: finalPointer,
          pageItems,
        });
        if (intent.kind === 'dock-to-folder') {
          return {
            type: 'move-dock-to-folder',
            itemId: drag.itemId,
            targetFolderId: intent.targetId,
          };
        }
        if (intent.kind === 'dock-to-grid') {
          return {
            type: 'move-dock-to-grid',
            itemId: drag.itemId,
            gridIndex: intent.insertIdx,
            toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
          };
        }
      }
      const overGridId = overRawId.slice('grid:'.length);
      const gridIdx = pageItems.findIndex((it) => it.id === overGridId);
      const overTarget = gridIdx >= 0 ? pageItems[gridIdx] : undefined;
      if (overTarget?.type === 'folder' && !overRect) {
        return {
          type: 'move-dock-to-folder',
          itemId: drag.itemId,
          targetFolderId: overTarget.id,
        };
      }
      return {
        type: 'move-dock-to-grid',
        itemId: drag.itemId,
        gridIndex: gridIdx >= 0 ? gridIdx : undefined,
        toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
      };
    }

    if (overRawId.startsWith('free:')) {
      if (overRect) {
        const intent = evaluateGridDropIntent({
          activeDrag: drag,
          overRawId,
          overRect,
          activeTranslatedRect,
          currentPointer: finalPointer,
          pageItems,
        });
        if (intent.kind === 'dock-to-folder') {
          return {
            type: 'move-dock-to-folder',
            itemId: drag.itemId,
            targetFolderId: intent.targetId,
          };
        }
      }
      return {
        type: 'move-dock-to-free',
        itemId: drag.itemId,
        toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
      };
    }

    if (overRawId === 'zone:free-canvas') {
      return {
        type: 'move-dock-to-free',
        itemId: drag.itemId,
        toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
      };
    }

    if (overRawId === 'zone:grid-stage') {
      return {
        type: 'move-dock-to-grid',
        itemId: drag.itemId,
        gridIndex: undefined,
        toastMessage: `已将「${drag.dockItem?.name ?? '图标'}」移回桌面`,
      };
    }

    return { type: 'noop' };
  }

  // Case 3: Dragging card(s) on a Free Layout canvas
  if (drag.zone === 'free') {
    const isGroupDrag = Boolean(drag.selectedIds && drag.selectedIds.length > 1);

    if (!isGroupDrag) {
      if (drag.canMoveToDock && overRawId && isDockContainerId(overRawId)) {
        const overDockId = overRawId.startsWith('dock:') ? overRawId.slice('dock:'.length) : null;
        const dockIdx = overDockId ? dock.findIndex((d) => d.id === overDockId) : -1;
        return {
          type: 'move-to-dock',
          itemId: drag.itemId,
          dockIndex: dockIdx >= 0 ? dockIdx : undefined,
          toastMessage: `已将「${drag.item?.name ?? '图标'}」固定到 Dock`,
        };
      }

      if (overRawId?.startsWith('pagedot:')) {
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

      if (overRawId?.startsWith('free:') && overRect) {
        const intent = evaluateGridDropIntent({
          activeDrag: drag,
          overRawId,
          overRect,
          activeTranslatedRect,
          currentPointer: finalPointer,
          pageItems,
        });
        if (intent.kind === 'merge') {
          return {
            type: 'merge-grid-items',
            pageIndex: activePageIdx,
            activeId: drag.itemId,
            overId: intent.targetId,
          };
        }
      }
    }

    return { type: 'free-drop', pageIndex: activePageIdx };
  }

  // Case 4: Dragging an item from DesktopGrid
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

  // 3c. Grid -> Grid (Instant Center Merge or Edge/Gap Reorder)
  if (overRawId.startsWith('grid:')) {
    const overItemId = overRawId.slice('grid:'.length);
    if (overItemId === drag.itemId) return { type: 'noop' };

    const fromIdx = pageItems.findIndex((i) => i.id === drag.itemId);
    if (fromIdx === -1) return { type: 'noop' };

    if (overRect) {
      const intent = evaluateGridDropIntent({
        activeDrag: drag,
        overRawId,
        overRect,
        activeTranslatedRect,
        currentPointer: finalPointer,
        pageItems,
      });
      if (intent.kind === 'merge') {
        return {
          type: 'merge-grid-items',
          pageIndex: activePageIdx,
          activeId: drag.itemId,
          overId: intent.targetId,
        };
      }
      if (intent.kind === 'reorder') {
        return {
          type: 'reorder-grid',
          pageIndex: activePageIdx,
          fromIdx,
          toIdx: intent.toIdx,
        };
      }
      return { type: 'noop' };
    }

    // Fallback when overRect is unavailable (e.g. synthetic drag events without rects)
    const toIdx = pageItems.findIndex((i) => i.id === overItemId);
    if (toIdx !== -1 && fromIdx !== toIdx) {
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
