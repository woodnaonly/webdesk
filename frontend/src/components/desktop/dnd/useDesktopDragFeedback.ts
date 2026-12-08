import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEndEvent,
  DragMoveEvent,
  DragOverEvent,
  DragStartEvent,
} from '@dnd-kit/core';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { toast } from '../ToastContainer';
import { getActivatorCoords } from '../WidgetDragPreview';
import {
  FOLDER_PANEL_OUTSIDE_MARGIN_PX,
  isPointOutsideBounds,
} from './collisionDetection';
import {
  PAGE_DOT_HOVER_DELIVER_MS,
  computePointerWithDelta,
  evaluateGridMergeFeedback,
  isDockCompatibleDesktopItem,
  isDockDropHighlighted,
  parseHoveredPageDotIndex,
  resolveDragEndDecision,
} from './dragFeedbackLogic';
import { parseActiveDragData, type ActiveDragMeta } from './types';

export interface UseDesktopDragFeedbackOptions {
  currentItems: DesktopItem[] | undefined;
  folderPanelElRef: React.RefObject<HTMLElement | null>;
  onDragStartCleanups: () => void;
}

export function useDesktopDragFeedback({
  currentItems,
  folderPanelElRef,
  onDragStartCleanups,
}: UseDesktopDragFeedbackOptions) {
  const reorderItems = useDesktopStore((s) => s.reorderItems);
  const mergeItemsIntoFolder = useDesktopStore((s) => s.mergeItemsIntoFolder);
  const moveItemToPage = useDesktopStore((s) => s.moveItemToPage);
  const reorderFolderChildren = useDesktopStore((s) => s.reorderFolderChildren);
  const moveItemOutOfFolder = useDesktopStore((s) => s.moveItemOutOfFolder);
  const moveItemBetweenGridAndDock = useDesktopStore((s) => s.moveItemBetweenGridAndDock);
  const reorderDockItems = useDesktopStore((s) => s.reorderDockItems);

  const [activeDrag, setActiveDrag] = useState<ActiveDragMeta | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  const [centerHoverTargetId, setCenterHoverTargetId] = useState<string | null>(null);
  const [hoveredPageDotIndex, setHoveredPageDotIndex] = useState<number | null>(null);
  const [isDockDropActive, setIsDockDropActive] = useState(false);
  const [isDraggingOutOfFolder, setIsDraggingOutOfFolder] = useState(false);

  const dragOriginPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverMergeCandidateRef = useRef<string | null>(null);
  const mergeTimerRef = useRef<number | null>(null);
  const hoverPageDotCandidateRef = useRef<number | null>(null);
  const pageDotTimerRef = useRef<number | null>(null);
  const deliveredToPageRef = useRef<number | null>(null);

  const currentItemsById = useMemo(() => {
    const map = new Map<string, DesktopItem>();
    for (const it of currentItems ?? []) {
      map.set(it.id, it);
    }
    return map;
  }, [currentItems]);

  const clearMergeTimer = useCallback(() => {
    if (mergeTimerRef.current !== null) {
      window.clearTimeout(mergeTimerRef.current);
      mergeTimerRef.current = null;
    }
    hoverMergeCandidateRef.current = null;
  }, []);

  const clearPageDotTimer = useCallback(() => {
    if (pageDotTimerRef.current !== null) {
      window.clearTimeout(pageDotTimerRef.current);
      pageDotTimerRef.current = null;
    }
    hoverPageDotCandidateRef.current = null;
    setHoveredPageDotIndex((prev) => (prev !== null ? null : prev));
  }, []);

  const resetAllDragTransient = useCallback(() => {
    clearMergeTimer();
    clearPageDotTimer();
    dragOriginPointerRef.current = null;
    deliveredToPageRef.current = null;
    setActiveDrag(null);
    setMergeTargetId(null);
    setCenterHoverTargetId(null);
    setIsDockDropActive(false);
    setIsDraggingOutOfFolder(false);
  }, [clearMergeTimer, clearPageDotTimer]);

  useEffect(() => {
    return () => {
      clearMergeTimer();
      clearPageDotTimer();
    };
  }, [clearMergeTimer, clearPageDotTimer]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      onDragStartCleanups();
      dragOriginPointerRef.current = getActivatorCoords(event.activatorEvent);
      deliveredToPageRef.current = null;

      const data = parseActiveDragData(event.active.data.current);
      const zone = data.zone ?? 'grid';
      const itemId =
        data.itemId ?? String(event.active.id).replace(/^(grid|dock|folder-item):/, '');

      setActiveDrag({
        dndId: String(event.active.id),
        zone,
        itemId,
        item: data.item,
        dockItem: data.dockItem,
        folderId: data.folderId,
        pageIndex: data.pageIndex,
        canMoveToDock: zone === 'dock' || isDockCompatibleDesktopItem(data.item),
      });
      setMergeTargetId(null);
      setCenterHoverTargetId(null);
      setIsDockDropActive(false);
      setIsDraggingOutOfFolder(false);
      clearMergeTimer();
      clearPageDotTimer();
    },
    [clearMergeTimer, clearPageDotTimer, onDragStartCleanups],
  );

  const evaluateDragFeedback = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      if (!activeDrag) return;

      const currentPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);

      // 1. Folder panel boundary check when dragging a folder child
      if (activeDrag.zone === 'folder-item') {
        const panelRect = folderPanelElRef.current?.getBoundingClientRect() ?? null;
        const outside = isPointOutsideBounds(
          currentPointer,
          panelRect,
          FOLDER_PANEL_OUTSIDE_MARGIN_PX,
        );
        setIsDraggingOutOfFolder((prev) => (prev !== outside ? outside : prev));
      }

      const over = event.over;
      const overRawId = over ? String(over.id) : null;

      // 2. Dock drop highlight
      const overIsDock = isDockDropHighlighted(
        overRawId,
        activeDrag.canMoveToDock,
        activeDrag.zone,
      );
      setIsDockDropActive((prev) => (prev !== overIsDock ? overIsDock : prev));

      // 3. PageDots 380ms hover cross-page auto-delivery
      const latestDesktop = useDesktopStore.getState();
      const targetPageIdx = parseHoveredPageDotIndex(
        overRawId,
        activeDrag.zone,
        latestDesktop.pages.length,
        latestDesktop.currentPage,
      );

      if (targetPageIdx !== null) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));

        if (hoverPageDotCandidateRef.current !== targetPageIdx) {
          clearPageDotTimer();
          hoverPageDotCandidateRef.current = targetPageIdx;
          setHoveredPageDotIndex(targetPageIdx);

          pageDotTimerRef.current = window.setTimeout(() => {
            if (hoverPageDotCandidateRef.current !== targetPageIdx) return;
            const stateNow = useDesktopStore.getState();
            const destPage = stateNow.pages[targetPageIdx];
            if (!destPage) return;

            if (activeDrag.zone === 'folder-item') {
              useModalStore.getState().closeFolder();
            }
            stateNow.moveItemToPage(activeDrag.itemId, targetPageIdx);
            deliveredToPageRef.current = targetPageIdx;
            setHoveredPageDotIndex(null);
            hoverPageDotCandidateRef.current = null;
            toast.success(`已跨页投递到「${destPage.name || `第 ${targetPageIdx + 1} 页`}」`);
          }, PAGE_DOT_HOVER_DELIVER_MS);
        }
        return;
      }

      if (overRawId?.startsWith('pagedot:')) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
      } else {
        clearPageDotTimer();
      }

      // 4. Main grid 20% / 60% / 20% edge reorder vs center dwell merge (including folder -> folder)
      const mergeFeedback = evaluateGridMergeFeedback({
        activeDrag,
        overRawId,
        overRect: over?.rect ?? null,
        activeTranslatedRect: event.active.rect.current.translated,
        currentPointer,
        currentItemsById,
      });

      if (mergeFeedback.kind === 'clear') {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const { targetId, dwellMs } = mergeFeedback;
      setCenterHoverTargetId((prev) => (prev !== targetId ? targetId : prev));

      if (hoverMergeCandidateRef.current === targetId) {
        return;
      }

      clearMergeTimer();
      hoverMergeCandidateRef.current = targetId;
      setMergeTargetId((prev) => (prev !== null ? null : prev));

      mergeTimerRef.current = window.setTimeout(() => {
        if (hoverMergeCandidateRef.current === targetId) {
          setMergeTargetId(targetId);
        }
      }, dwellMs);
    },
    [activeDrag, clearMergeTimer, clearPageDotTimer, currentItemsById, folderPanelElRef],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const drag = activeDrag;
      const confirmedMergeTarget = mergeTargetId;
      const finalPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);
      const panelRect = folderPanelElRef.current?.getBoundingClientRect() ?? null;
      const alreadyDeliveredPage = deliveredToPageRef.current;

      resetAllDragTransient();

      if (!drag) return;

      const overRawId = event.over ? String(event.over.id) : null;
      const stateNow = useDesktopStore.getState();
      const activePageIdx = Math.max(
        0,
        Math.min(stateNow.currentPage, Math.max(0, stateNow.pages.length - 1)),
      );

      const decision = resolveDragEndDecision({
        drag,
        overRawId,
        confirmedMergeTarget,
        finalPointer,
        panelRect,
        alreadyDeliveredPage,
        activePageIdx,
        pages: stateNow.pages,
        dock: stateNow.dock,
      });

      switch (decision.type) {
        case 'noop':
          return;
        case 'move-to-dock':
          moveItemBetweenGridAndDock(decision.itemId, 'toDock', decision.dockIndex);
          toast.success(decision.toastMessage);
          return;
        case 'move-to-page':
          if (decision.closeFolder) {
            useModalStore.getState().closeFolder();
          }
          moveItemToPage(decision.itemId, decision.targetPageIdx);
          toast.success(decision.toastMessage);
          return;
        case 'move-out-of-folder':
          moveItemOutOfFolder(decision.folderId, decision.itemId, decision.pageIndex);
          toast.success(decision.toastMessage);
          return;
        case 'reorder-folder-children':
          reorderFolderChildren(decision.folderId, decision.activeId, decision.overId);
          return;
        case 'reorder-dock':
          reorderDockItems(decision.fromIdx, decision.toIdx);
          return;
        case 'move-dock-to-grid':
          moveItemBetweenGridAndDock(decision.itemId, 'toGrid', decision.gridIndex);
          toast.success(decision.toastMessage);
          return;
        case 'merge-grid-items':
          mergeItemsIntoFolder(
            decision.pageIndex,
            decision.activeId,
            decision.overId,
            '新建文件夹',
          );
          toast.success(decision.toastMessage);
          return;
        case 'reorder-grid':
          reorderItems(decision.pageIndex, decision.fromIdx, decision.toIdx);
          return;
      }
    },
    [
      activeDrag,
      folderPanelElRef,
      mergeItemsIntoFolder,
      mergeTargetId,
      moveItemBetweenGridAndDock,
      moveItemOutOfFolder,
      moveItemToPage,
      reorderDockItems,
      reorderFolderChildren,
      reorderItems,
      resetAllDragTransient,
    ],
  );

  return {
    activeDrag,
    mergeTargetId,
    centerHoverTargetId,
    hoveredPageDotIndex,
    isDockDropActive,
    isDraggingOutOfFolder,
    handleDragStart,
    evaluateDragFeedback,
    handleDragEnd,
    resetAllDragTransient,
  };
}
