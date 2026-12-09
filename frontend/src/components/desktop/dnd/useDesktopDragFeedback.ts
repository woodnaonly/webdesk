import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEndEvent, DragMoveEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { toast } from '../ToastContainer';
import { getActivatorCoords } from '../WidgetDragPreview';
import { FOLDER_PANEL_OUTSIDE_MARGIN_PX, isPointOutsideBounds } from './collisionDetection';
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

  const activeDragRef = useRef<ActiveDragMeta | null>(null);
  const mergeTargetIdRef = useRef<string | null>(null);
  mergeTargetIdRef.current = mergeTargetId;

  const cachedFolderPanelRectRef = useRef<DOMRect | null>(null);
  const lastFeedbackSigRef = useRef<string>('');
  const pendingFeedbackEventRef = useRef<DragMoveEvent | DragOverEvent | null>(null);
  const feedbackRafRef = useRef<number | null>(null);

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
  const currentItemsByIdRef = useRef(currentItemsById);
  currentItemsByIdRef.current = currentItemsById;

  const refreshCachedFolderPanelRect = useCallback(() => {
    cachedFolderPanelRectRef.current = folderPanelElRef.current?.getBoundingClientRect() ?? null;
  }, [folderPanelElRef]);

  const getCachedFolderPanelRect = useCallback(() => {
    if (cachedFolderPanelRectRef.current) {
      return cachedFolderPanelRectRef.current;
    }
    return folderPanelElRef.current?.getBoundingClientRect() ?? null;
  }, [folderPanelElRef]);

  // Keep cached folder panel bounds fresh on viewport resize during an active drag
  useEffect(() => {
    if (!activeDrag || typeof window === 'undefined') return;
    window.addEventListener('resize', refreshCachedFolderPanelRect, { passive: true });
    return () => {
      window.removeEventListener('resize', refreshCachedFolderPanelRect);
    };
  }, [activeDrag, refreshCachedFolderPanelRect]);

  const cancelPendingFeedbackFrame = useCallback(() => {
    if (feedbackRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(feedbackRafRef.current);
      feedbackRafRef.current = null;
    }
    pendingFeedbackEventRef.current = null;
    lastFeedbackSigRef.current = '';
  }, []);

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
    cancelPendingFeedbackFrame();
    clearMergeTimer();
    clearPageDotTimer();
    activeDragRef.current = null;
    cachedFolderPanelRectRef.current = null;
    dragOriginPointerRef.current = null;
    deliveredToPageRef.current = null;
    setActiveDrag(null);
    setMergeTargetId(null);
    setCenterHoverTargetId(null);
    setIsDockDropActive(false);
    setIsDraggingOutOfFolder(false);
  }, [cancelPendingFeedbackFrame, clearMergeTimer, clearPageDotTimer]);

  useEffect(() => {
    return () => {
      cancelPendingFeedbackFrame();
      clearMergeTimer();
      clearPageDotTimer();
    };
  }, [cancelPendingFeedbackFrame, clearMergeTimer, clearPageDotTimer]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      onDragStartCleanups();
      cancelPendingFeedbackFrame();
      refreshCachedFolderPanelRect();
      dragOriginPointerRef.current = getActivatorCoords(event.activatorEvent);
      deliveredToPageRef.current = null;

      const data = parseActiveDragData(event.active.data.current);
      const zone = data.zone ?? 'grid';
      const itemId =
        data.itemId ?? String(event.active.id).replace(/^(grid|dock|folder-item):/, '');

      const nextDrag: ActiveDragMeta = {
        dndId: String(event.active.id),
        zone,
        itemId,
        item: data.item,
        dockItem: data.dockItem,
        folderId: data.folderId,
        pageIndex: data.pageIndex,
        canMoveToDock: zone === 'dock' || isDockCompatibleDesktopItem(data.item),
      };
      activeDragRef.current = nextDrag;
      setActiveDrag(nextDrag);
      setMergeTargetId(null);
      setCenterHoverTargetId(null);
      setIsDockDropActive(false);
      setIsDraggingOutOfFolder(false);
      clearMergeTimer();
      clearPageDotTimer();
    },
    [
      cancelPendingFeedbackFrame,
      clearMergeTimer,
      clearPageDotTimer,
      onDragStartCleanups,
      refreshCachedFolderPanelRect,
    ],
  );

  const runDragFeedbackEvaluation = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      const drag = activeDragRef.current;
      if (!drag) return;

      const currentPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);
      const over = event.over;
      const overRawId = over ? String(over.id) : null;

      // Frame-level dedup: skip identical (over, pointer) evaluation when onDragMove + onDragOver fire back-to-back
      const feedbackSig = `${overRawId ?? ''}|${Math.round(currentPointer?.x ?? -9999)}|${Math.round(currentPointer?.y ?? -9999)}`;
      if (feedbackSig === lastFeedbackSigRef.current) {
        return;
      }
      lastFeedbackSigRef.current = feedbackSig;

      // 1. Folder panel boundary check using cached DOMRect (zero per-move forced reflow)
      if (drag.zone === 'folder-item') {
        const panelRect = cachedFolderPanelRectRef.current ?? getCachedFolderPanelRect();
        const outside = isPointOutsideBounds(
          currentPointer,
          panelRect,
          FOLDER_PANEL_OUTSIDE_MARGIN_PX,
        );
        setIsDraggingOutOfFolder((prev) => (prev !== outside ? outside : prev));
      }

      // 2. Dock drop highlight
      const overIsDock = isDockDropHighlighted(overRawId, drag.canMoveToDock, drag.zone);
      setIsDockDropActive((prev) => (prev !== overIsDock ? overIsDock : prev));

      // 3. PageDots 380ms hover cross-page auto-delivery
      const latestDesktop = useDesktopStore.getState();
      const targetPageIdx = parseHoveredPageDotIndex(
        overRawId,
        drag.zone,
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

            if (drag.zone === 'folder-item') {
              useModalStore.getState().closeFolder();
            }
            stateNow.moveItemToPage(drag.itemId, targetPageIdx);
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
        activeDrag: drag,
        overRawId,
        overRect: over?.rect ?? null,
        activeTranslatedRect: event.active.rect.current.translated,
        currentPointer,
        currentItemsById: currentItemsByIdRef.current,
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
    [clearMergeTimer, clearPageDotTimer, getCachedFolderPanelRect],
  );

  const evaluateDragFeedback = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      if (!activeDragRef.current) return;
      pendingFeedbackEventRef.current = event;
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        runDragFeedbackEvaluation(event);
        return;
      }
      if (feedbackRafRef.current !== null) return;
      feedbackRafRef.current = window.requestAnimationFrame(() => {
        feedbackRafRef.current = null;
        const latestEvent = pendingFeedbackEventRef.current;
        pendingFeedbackEventRef.current = null;
        if (latestEvent) {
          runDragFeedbackEvaluation(latestEvent);
        }
      });
    },
    [runDragFeedbackEvaluation],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const drag = activeDragRef.current;
      const confirmedMergeTarget = mergeTargetIdRef.current;
      const finalPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);
      const panelRect = cachedFolderPanelRectRef.current ?? getCachedFolderPanelRect();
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
      getCachedFolderPanelRect,
      mergeItemsIntoFolder,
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
    getCachedFolderPanelRect,
    handleDragStart,
    evaluateDragFeedback,
    handleDragEnd,
    resetAllDragTransient,
  };
}
