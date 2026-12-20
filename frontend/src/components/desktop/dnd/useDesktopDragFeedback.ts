import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEndEvent, DragMoveEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, FreePosition } from '@/types';
import {
  type ResolvedFreeCardPlacement,
  type SnapObstacle,
  computeFreeGridMetrics,
  computeMagneticSnap,
  computeTileBoxMetrics,
  measureSystemKeepoutObstacles,
  pickSmartAnchor,
  resolveGroupNonOverlappingPositions,
  resolveNonOverlappingPosition,
  viewportToFreePosition,
} from '@/utils/freeLayout';
import { toast } from '../ToastContainer';
import { getActivatorCoords } from '../WidgetDragPreview';
import { FOLDER_PANEL_OUTSIDE_MARGIN_PX, isPointOutsideBounds } from './collisionDetection';
import { EMPTY_FREE_DRAG_PREVIEW } from './dndContexts';
import {
  PAGE_DOT_HOVER_DELIVER_MS,
  computePointerWithDelta,
  evaluateGridDropIntent,
  extractGridVisualFeedback,
  isDockCompatibleDesktopItem,
  isDockDropHighlighted,
  parseHoveredPageDotIndex,
  resolveDragEndDecision,
} from './dragFeedbackLogic';
import {
  parseActiveDragData,
  type ActiveDragMeta,
  type FreeDragPreviewState,
  type FreeStageSnapshotProvider,
  type GridInsertionIndicator,
} from './types';

export interface UseDesktopDragFeedbackOptions {
  currentItems: DesktopItem[] | undefined;
  folderPanelElRef: React.RefObject<HTMLElement | null>;
  freeStageProviderRef: React.RefObject<FreeStageSnapshotProvider | null>;
  onDragStartCleanups: () => void;
}

function getViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: 1440, height: 900 };
  }
  return {
    width: Math.max(320, window.innerWidth),
    height: Math.max(320, window.innerHeight),
  };
}

export function useDesktopDragFeedback({
  currentItems,
  folderPanelElRef,
  freeStageProviderRef,
  onDragStartCleanups,
}: UseDesktopDragFeedbackOptions) {
  const reorderItems = useDesktopStore((s) => s.reorderItems);
  const mergeItemsIntoFolder = useDesktopStore((s) => s.mergeItemsIntoFolder);
  const moveItemToFolder = useDesktopStore((s) => s.moveItemToFolder);
  const moveItemToPage = useDesktopStore((s) => s.moveItemToPage);
  const reorderFolderChildren = useDesktopStore((s) => s.reorderFolderChildren);
  const moveItemOutOfFolder = useDesktopStore((s) => s.moveItemOutOfFolder);
  const moveItemBetweenGridAndDock = useDesktopStore((s) => s.moveItemBetweenGridAndDock);
  const reorderDockItems = useDesktopStore((s) => s.reorderDockItems);
  const updatePageItemsFreePositions = useDesktopStore((s) => s.updatePageItemsFreePositions);

  const [activeDrag, setActiveDrag] = useState<ActiveDragMeta | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  const [mergeTargetLabel, setMergeTargetLabel] = useState<string | null>(null);
  const [insertionIndicator, setInsertionIndicator] = useState<GridInsertionIndicator | null>(null);
  const [hoveredPageDotIndex, setHoveredPageDotIndex] = useState<number | null>(null);
  const [isDockDropActive, setIsDockDropActive] = useState(false);
  const [isDraggingOutOfFolder, setIsDraggingOutOfFolder] = useState(false);
  const [freeDragPreview, setFreeDragPreview] =
    useState<FreeDragPreviewState>(EMPTY_FREE_DRAG_PREVIEW);

  const activeDragRef = useRef<ActiveDragMeta | null>(null);
  const cachedFolderPanelRectRef = useRef<DOMRect | null>(null);
  const cachedSystemObstaclesRef = useRef<SnapObstacle[]>([]);
  const cachedFreePlacementsRef = useRef<readonly ResolvedFreeCardPlacement[]>([]);
  const lastFeedbackSigRef = useRef<string>('');
  const lastMoveEventRef = useRef<DragMoveEvent | DragOverEvent | null>(null);
  const pendingFeedbackEventRef = useRef<DragMoveEvent | DragOverEvent | null>(null);
  const feedbackRafRef = useRef<number | null>(null);
  const altSnapBypassRef = useRef<boolean>(false);

  const dragOriginPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverPageDotCandidateRef = useRef<number | null>(null);
  const pageDotTimerRef = useRef<number | null>(null);
  const deliveredToPageRef = useRef<number | null>(null);

  const currentItemsRef = useRef<DesktopItem[]>(currentItems ?? []);
  currentItemsRef.current = currentItems ?? [];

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

  const clearGridDropFeedback = useCallback(() => {
    setMergeTargetId((prev) => (prev !== null ? null : prev));
    setMergeTargetLabel((prev) => (prev !== null ? null : prev));
    setInsertionIndicator((prev) => (prev !== null ? null : prev));
  }, []);

  const clearFreeDragPreview = useCallback(() => {
    setFreeDragPreview((prev) =>
      prev === EMPTY_FREE_DRAG_PREVIEW ? prev : EMPTY_FREE_DRAG_PREVIEW,
    );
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
    clearPageDotTimer();
    activeDragRef.current = null;
    cachedFolderPanelRectRef.current = null;
    cachedSystemObstaclesRef.current = [];
    cachedFreePlacementsRef.current = [];
    dragOriginPointerRef.current = null;
    lastMoveEventRef.current = null;
    deliveredToPageRef.current = null;
    altSnapBypassRef.current = false;
    setActiveDrag(null);
    setMergeTargetId(null);
    setMergeTargetLabel(null);
    setInsertionIndicator(null);
    setIsDockDropActive(false);
    setIsDraggingOutOfFolder(false);
    setFreeDragPreview(EMPTY_FREE_DRAG_PREVIEW);
  }, [cancelPendingFeedbackFrame, clearPageDotTimer]);

  useEffect(() => {
    return () => {
      cancelPendingFeedbackFrame();
      clearPageDotTimer();
    };
  }, [cancelPendingFeedbackFrame, clearPageDotTimer]);

  const buildFreeObstaclesExcluding = useCallback((excludeIds: ReadonlySet<string>) => {
    const itemsById = new Map(currentItemsRef.current.map((it) => [it.id, it]));
    const obstacles: SnapObstacle[] = [...cachedSystemObstaclesRef.current];
    for (const p of cachedFreePlacementsRef.current) {
      if (excludeIds.has(p.id)) continue;
      obstacles.push({
        id: p.id,
        left: p.left,
        top: p.top,
        width: p.metrics.width,
        height: p.metrics.totalHeight,
        bodyHeight: p.metrics.height,
        hasExternalLabel: p.metrics.hasExternalLabel,
        anchor: itemsById.get(p.id)?.freePos?.anchor,
        kind: 'card',
      });
    }
    return obstacles;
  }, []);

  const computeFreeDragOutcome = useCallback(
    (
      drag: ActiveDragMeta,
      delta: { x: number; y: number },
    ): { preview: FreeDragPreviewState; updates: Record<string, FreePosition> } => {
      const viewport = getViewportSize();
      const desktopState = useDesktopStore.getState();
      const iconSettings = desktopState.settings.icon;
      const textScale = desktopState.settings.color?.textScale;
      const snapEnabled = !altSnapBypassRef.current;
      const freeSnapToGrid = desktopState.settings.layout.freeSnapToGrid !== false;
      const gridMetrics =
        snapEnabled && freeSnapToGrid
          ? computeFreeGridMetrics({
              viewport,
              iconSettings,
              textScale,
              systemObstacles: cachedSystemObstaclesRef.current,
            })
          : undefined;

      const selectedGroupIds =
        drag.selectedIds && drag.selectedIds.length > 1 ? drag.selectedIds : [drag.itemId];
      const movingSet = new Set(selectedGroupIds);
      const staticObstacles = buildFreeObstaclesExcluding(movingSet);

      // Multi-select batch drag on free canvas
      if (selectedGroupIds.length > 1) {
        const placementById = new Map(cachedFreePlacementsRef.current.map((p) => [p.id, p]));
        const movingCards = selectedGroupIds
          .map((id) => placementById.get(id))
          .filter((p): p is ResolvedFreeCardPlacement => p !== undefined)
          .map((p) => ({
            id: p.id,
            startLeft: p.left,
            startTop: p.top,
            width: p.metrics.width,
            bodyHeight: p.metrics.height,
            totalHeight: p.metrics.totalHeight,
            hasExternalLabel: p.metrics.hasExternalLabel,
            effectiveGapY: p.metrics.effectiveGapY,
          }));

        if (movingCards.length > 1) {
          let minLeft = Number.POSITIVE_INFINITY;
          let minTop = Number.POSITIVE_INFINITY;
          let maxRight = Number.NEGATIVE_INFINITY;
          let maxBodyBottom = Number.NEGATIVE_INFINITY;
          let maxTotalBottom = Number.NEGATIVE_INFINITY;
          let anyExternalLabel = false;
          let effectiveGapY = movingCards[0].effectiveGapY;

          for (const c of movingCards) {
            minLeft = Math.min(minLeft, c.startLeft);
            minTop = Math.min(minTop, c.startTop);
            maxRight = Math.max(maxRight, c.startLeft + c.width);
            maxBodyBottom = Math.max(maxBodyBottom, c.startTop + c.bodyHeight);
            maxTotalBottom = Math.max(maxTotalBottom, c.startTop + c.totalHeight);
            if (c.hasExternalLabel) anyExternalLabel = true;
            effectiveGapY = Math.max(effectiveGapY, c.effectiveGapY);
          }

          const groupWidth = maxRight - minLeft;
          const groupBodyHeight = maxBodyBottom - minTop;
          const groupTotalHeight = maxTotalBottom - minTop;

          const snap = computeMagneticSnap({
            left: minLeft + delta.x,
            top: minTop + delta.y,
            width: groupWidth,
            bodyHeight: groupBodyHeight,
            totalHeight: groupTotalHeight,
            hasExternalLabel: anyExternalLabel,
            viewport,
            obstacles: staticObstacles,
            gapX: iconSettings.gapX,
            gapY: iconSettings.gapY,
            effectiveGapY,
            snapEnabled,
            gridMetrics,
          });

          const snappedDeltaX = snap.left - minLeft;
          const snappedDeltaY = snap.top - minTop;

          const resolvedMap = resolveGroupNonOverlappingPositions({
            movingCards,
            deltaX: snappedDeltaX,
            deltaY: snappedDeltaY,
            viewport,
            staticObstacles,
            gridMetrics,
          });

          let resMinLeft = Number.POSITIVE_INFINITY;
          let resMinTop = Number.POSITIVE_INFINITY;
          let resMaxRight = Number.NEGATIVE_INFINITY;
          let resMaxTotalBottom = Number.NEGATIVE_INFINITY;
          let anyNudged = false;

          const groupPreviewRects: Record<
            string,
            { left: number; top: number; width: number; height: number; nudged: boolean }
          > = {};

          for (const card of movingCards) {
            const pos = resolvedMap.get(card.id);
            if (!pos) continue;
            if (pos.nudged) anyNudged = true;
            resMinLeft = Math.min(resMinLeft, pos.left);
            resMinTop = Math.min(resMinTop, pos.top);
            resMaxRight = Math.max(resMaxRight, pos.left + card.width);
            resMaxTotalBottom = Math.max(resMaxTotalBottom, pos.top + card.totalHeight);
            groupPreviewRects[card.id] = {
              left: pos.left,
              top: pos.top,
              width: card.width,
              height: card.bodyHeight,
              nudged: pos.nudged,
            };
          }

          const sharedAnchor = pickSmartAnchor(
            resMinLeft,
            resMinTop,
            {
              width: Math.max(1, resMaxRight - resMinLeft),
              totalHeight: Math.max(1, resMaxTotalBottom - resMinTop),
            },
            viewport,
            { neighborAnchorHint: snap.matchedAnchorHint },
          );

          const updates: Record<string, FreePosition> = {};
          for (const card of movingCards) {
            const pos = resolvedMap.get(card.id);
            if (!pos) continue;
            updates[card.id] = viewportToFreePosition(
              pos.left,
              pos.top,
              { width: card.width, totalHeight: card.totalHeight },
              viewport,
              { preferredAnchor: sharedAnchor },
            );
          }

          return {
            preview: {
              activeItemId: drag.itemId,
              ghostRect: null,
              groupPreviewRects,
              guides: anyNudged ? [] : snap.guides,
              snapBypassed: !snapEnabled,
            },
            updates,
          };
        }
      }

      // Single-card free drag
      const fallbackMetrics = computeTileBoxMetrics(
        drag.item ?? { type: 'link', size: '1x1' },
        iconSettings,
        textScale,
      );
      const width = drag.tileWidth ?? fallbackMetrics.width;
      const bodyHeight = drag.tileBodyHeight ?? fallbackMetrics.height;
      const totalHeight = drag.tileTotalHeight ?? fallbackMetrics.totalHeight;
      const hasExternalLabel = drag.hasExternalLabel ?? fallbackMetrics.hasExternalLabel;
      const startLeft = drag.startLeft ?? 0;
      const startTop = drag.startTop ?? 0;

      const snap = computeMagneticSnap({
        left: startLeft + delta.x,
        top: startTop + delta.y,
        width,
        bodyHeight,
        totalHeight,
        hasExternalLabel,
        viewport,
        obstacles: staticObstacles,
        gapX: iconSettings.gapX,
        gapY: iconSettings.gapY,
        effectiveGapY: fallbackMetrics.effectiveGapY,
        snapEnabled,
        gridMetrics,
      });

      const resolved = resolveNonOverlappingPosition({
        left: snap.left,
        top: snap.top,
        width,
        totalHeight,
        viewport,
        obstacles: staticObstacles,
        gridMetrics,
      });

      const nextPos = viewportToFreePosition(
        resolved.left,
        resolved.top,
        { width, totalHeight },
        viewport,
        { neighborAnchorHint: snap.matchedAnchorHint },
      );

      return {
        preview: {
          activeItemId: drag.itemId,
          ghostRect: {
            left: resolved.left,
            top: resolved.top,
            width,
            height: bodyHeight,
            nudged: resolved.nudged,
          },
          groupPreviewRects: null,
          guides: resolved.nudged ? [] : snap.guides,
          snapBypassed: !snapEnabled,
        },
        updates: { [drag.itemId]: nextPos },
      };
    },
    [buildFreeObstaclesExcluding],
  );

  const computePointerDropFreePos = useCallback(
    (
      pointer: { x: number; y: number } | null,
      itemLike: Pick<DesktopItem, 'type' | 'size'>,
    ): FreePosition | undefined => {
      if (!pointer) return undefined;
      const viewport = getViewportSize();
      const desktopState = useDesktopStore.getState();
      const iconSettings = desktopState.settings.icon;
      const textScale = desktopState.settings.color?.textScale;
      const snapEnabled = !altSnapBypassRef.current;
      const freeSnapToGrid = desktopState.settings.layout.freeSnapToGrid !== false;
      const gridMetrics =
        snapEnabled && freeSnapToGrid
          ? computeFreeGridMetrics({
              viewport,
              iconSettings,
              textScale,
              systemObstacles: cachedSystemObstaclesRef.current,
            })
          : undefined;
      const metrics = computeTileBoxMetrics(itemLike, iconSettings, textScale);
      const obstacles = buildFreeObstaclesExcluding(new Set<string>());

      const snap = computeMagneticSnap({
        left: pointer.x - metrics.width / 2,
        top: pointer.y - metrics.height / 2,
        width: metrics.width,
        bodyHeight: metrics.height,
        totalHeight: metrics.totalHeight,
        hasExternalLabel: metrics.hasExternalLabel,
        viewport,
        obstacles,
        gapX: iconSettings.gapX,
        gapY: iconSettings.gapY,
        effectiveGapY: metrics.effectiveGapY,
        snapEnabled,
        gridMetrics,
      });

      const resolved = resolveNonOverlappingPosition({
        left: snap.left,
        top: snap.top,
        width: metrics.width,
        totalHeight: metrics.totalHeight,
        viewport,
        obstacles,
        gridMetrics,
      });

      return viewportToFreePosition(resolved.left, resolved.top, metrics, viewport, {
        neighborAnchorHint: snap.matchedAnchorHint,
      });
    },
    [buildFreeObstaclesExcluding],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      onDragStartCleanups();
      cancelPendingFeedbackFrame();
      refreshCachedFolderPanelRect();
      dragOriginPointerRef.current = getActivatorCoords(event.activatorEvent);
      lastMoveEventRef.current = null;
      deliveredToPageRef.current = null;
      altSnapBypassRef.current =
        'altKey' in event.activatorEvent ? Boolean(event.activatorEvent.altKey) : false;

      const data = parseActiveDragData(event.active.data.current);
      const zone = data.zone ?? 'grid';
      const itemId =
        data.itemId ?? String(event.active.id).replace(/^(grid|free|dock|folder-item):/, '');

      const freeStage = freeStageProviderRef.current;
      const isFreeActive = Boolean(freeStage?.isFreeLayoutActive());
      if (zone === 'free' || isFreeActive) {
        cachedSystemObstaclesRef.current = measureSystemKeepoutObstacles();
        cachedFreePlacementsRef.current = freeStage?.getPlacements() ?? [];
      } else {
        cachedSystemObstaclesRef.current = [];
        cachedFreePlacementsRef.current = [];
      }

      let selectedIds: string[] | undefined;
      if (zone === 'free' && useDesktopStore.getState().isEditMode && freeStage) {
        const currentSelected = freeStage.getSelectedIds();
        if (currentSelected.length > 1 && currentSelected.includes(itemId)) {
          selectedIds = [...currentSelected];
        }
      }

      const nextDrag: ActiveDragMeta = {
        dndId: String(event.active.id),
        zone,
        itemId,
        item: data.item,
        dockItem: data.dockItem,
        folderId: data.folderId,
        pageIndex: data.pageIndex,
        canMoveToDock:
          zone === 'dock' ||
          (!(selectedIds && selectedIds.length > 1) && isDockCompatibleDesktopItem(data.item)),
        startLeft: data.startLeft,
        startTop: data.startTop,
        tileWidth: data.tileWidth,
        tileBodyHeight: data.tileBodyHeight,
        tileTotalHeight: data.tileTotalHeight,
        hasExternalLabel: data.hasExternalLabel,
        selectedIds,
      };
      activeDragRef.current = nextDrag;
      setActiveDrag(nextDrag);
      setMergeTargetId(null);
      setMergeTargetLabel(null);
      setInsertionIndicator(null);
      setIsDockDropActive(false);
      setIsDraggingOutOfFolder(false);
      setFreeDragPreview(
        (zone === 'free' || isFreeActive) && altSnapBypassRef.current
          ? { ...EMPTY_FREE_DRAG_PREVIEW, activeItemId: itemId, snapBypassed: true }
          : EMPTY_FREE_DRAG_PREVIEW,
      );
      clearPageDotTimer();
    },
    [
      cancelPendingFeedbackFrame,
      clearPageDotTimer,
      freeStageProviderRef,
      onDragStartCleanups,
      refreshCachedFolderPanelRect,
    ],
  );

  const runDragFeedbackEvaluation = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      const drag = activeDragRef.current;
      if (!drag) return;
      lastMoveEventRef.current = event;

      const currentPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);
      const over = event.over;
      const overRawId = over ? String(over.id) : null;

      // Frame-level dedup: skip identical (over, pointer, alt) evaluation when onDragMove + onDragOver fire back-to-back
      const feedbackSig = `${overRawId ?? ''}|${Math.round(event.delta.x)}|${Math.round(event.delta.y)}|${altSnapBypassRef.current ? '1' : '0'}`;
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
      if (overIsDock) {
        clearGridDropFeedback();
        clearFreeDragPreview();
        clearPageDotTimer();
        return;
      }

      // 3. PageDots 380ms hover cross-page auto-delivery (disabled during multi-select group drag)
      const isGroupDrag = Boolean(drag.selectedIds && drag.selectedIds.length > 1);
      const latestDesktop = useDesktopStore.getState();
      const targetPageIdx = isGroupDrag
        ? null
        : parseHoveredPageDotIndex(
            overRawId,
            drag.zone,
            latestDesktop.pages.length,
            latestDesktop.currentPage,
          );

      if (targetPageIdx !== null) {
        clearGridDropFeedback();
        clearFreeDragPreview();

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
        clearGridDropFeedback();
        clearFreeDragPreview();
        return;
      }
      clearPageDotTimer();

      // 4. Static-grid / Free-canvas center merge highlight vs edge/gap vertical insertion bar
      const intent = evaluateGridDropIntent({
        activeDrag: drag,
        overRawId,
        overRect: over?.rect ?? null,
        activeTranslatedRect: event.active.rect.current.translated,
        currentPointer,
        pageItems: currentItemsRef.current,
      });

      const visual = extractGridVisualFeedback(intent);
      setMergeTargetId((prev) => (prev !== visual.mergeTargetId ? visual.mergeTargetId : prev));
      setMergeTargetLabel((prev) =>
        prev !== visual.mergeTargetLabel ? visual.mergeTargetLabel : prev,
      );
      setInsertionIndicator((prev) => {
        if (prev === null && visual.insertionIndicator === null) return prev;
        if (
          prev !== null &&
          visual.insertionIndicator !== null &&
          prev.targetId === visual.insertionIndicator.targetId &&
          prev.placement === visual.insertionIndicator.placement
        ) {
          return prev;
        }
        return visual.insertionIndicator;
      });

      // 5. Free-canvas magnetic snap & anti-overlap ghost preview
      if (drag.zone === 'free') {
        if (intent.kind === 'merge') {
          clearFreeDragPreview();
        } else {
          const { preview } = computeFreeDragOutcome(drag, event.delta);
          setFreeDragPreview(preview);
        }
      } else {
        clearFreeDragPreview();
      }
    },
    [
      clearFreeDragPreview,
      clearGridDropFeedback,
      clearPageDotTimer,
      computeFreeDragOutcome,
      getCachedFolderPanelRect,
    ],
  );

  // Track Alt key during free-canvas drags (and dock/folder drops onto a free canvas)
  // so user can temporarily toggle grid & magnetic snapping live
  useEffect(() => {
    const isFreeStage = Boolean(freeStageProviderRef.current?.isFreeLayoutActive());
    const tracksAlt =
      activeDrag !== null &&
      (activeDrag.zone === 'free' ||
        (isFreeStage && (activeDrag.zone === 'dock' || activeDrag.zone === 'folder-item')));
    if (!tracksAlt || typeof window === 'undefined') return;
    const syncAlt = (pressed: boolean) => {
      if (altSnapBypassRef.current === pressed) return;
      altSnapBypassRef.current = pressed;
      lastFeedbackSigRef.current = '';
      if (activeDrag?.zone !== 'free') {
        setFreeDragPreview((prev) =>
          prev.snapBypassed === pressed ? prev : { ...prev, snapBypassed: pressed },
        );
      }
      if (lastMoveEventRef.current) {
        runDragFeedbackEvaluation(lastMoveEventRef.current);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') syncAlt(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') syncAlt(false);
    };
    const onBlur = () => syncAlt(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [activeDrag, freeStageProviderRef, runDragFeedbackEvaluation]);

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
      const finalPointer = computePointerWithDelta(dragOriginPointerRef.current, event.delta);
      const panelRect = cachedFolderPanelRectRef.current ?? getCachedFolderPanelRect();
      const alreadyDeliveredPage = deliveredToPageRef.current;
      const freeStage = freeStageProviderRef.current;
      const isFreeStageActive = Boolean(freeStage?.isFreeLayoutActive());

      const precomputedFreeOutcome =
        drag?.zone === 'free' ? computeFreeDragOutcome(drag, event.delta) : null;
      const precomputedDockFreePos =
        drag?.zone === 'dock' && isFreeStageActive
          ? computePointerDropFreePos(finalPointer, {
              type: drag.dockItem?.type ?? 'link',
              size: '1x1',
            })
          : undefined;
      const precomputedFolderFreePos =
        drag?.zone === 'folder-item' && isFreeStageActive
          ? computePointerDropFreePos(finalPointer, {
              type: drag.item?.type ?? 'link',
              size: '1x1',
            })
          : undefined;

      resetAllDragTransient();

      if (!drag) return;

      const overRawId = event.over ? String(event.over.id) : null;
      const overRect = event.over?.rect ?? null;
      const activeTranslatedRect = event.active.rect.current.translated;
      const stateNow = useDesktopStore.getState();
      const activePageIdx = Math.max(
        0,
        Math.min(stateNow.currentPage, Math.max(0, stateNow.pages.length - 1)),
      );

      const decision = resolveDragEndDecision({
        drag,
        overRawId,
        overRect,
        activeTranslatedRect,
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
          moveItemOutOfFolder(
            decision.folderId,
            decision.itemId,
            decision.pageIndex,
            precomputedFolderFreePos,
          );
          toast.success(decision.toastMessage);
          return;
        case 'reorder-folder-children':
          reorderFolderChildren(decision.folderId, decision.activeId, decision.overId);
          return;
        case 'reorder-dock':
          reorderDockItems(decision.fromIdx, decision.toIdx);
          return;
        case 'move-dock-to-folder':
          moveItemToFolder(decision.itemId, decision.targetFolderId, { fromDock: true });
          return;
        case 'move-dock-to-grid':
          moveItemBetweenGridAndDock(decision.itemId, 'toGrid', decision.gridIndex);
          toast.success(decision.toastMessage);
          return;
        case 'move-dock-to-free':
          moveItemBetweenGridAndDock(decision.itemId, 'toGrid', undefined, precomputedDockFreePos);
          toast.success(decision.toastMessage);
          return;
        case 'merge-grid-items':
          mergeItemsIntoFolder(
            decision.pageIndex,
            decision.activeId,
            decision.overId,
            '新建文件夹',
          );
          return;
        case 'reorder-grid':
          reorderItems(decision.pageIndex, decision.fromIdx, decision.toIdx);
          return;
        case 'free-drop': {
          if (!precomputedFreeOutcome) return;
          const count = Object.keys(precomputedFreeOutcome.updates).length;
          if (count === 0) return;
          const undoLabel =
            count > 1 ? `批量移动 ${count} 个项目` : `移动「${drag.item?.name ?? '卡片'}」位置`;
          updatePageItemsFreePositions(decision.pageIndex, precomputedFreeOutcome.updates, {
            undoLabel,
          });
          return;
        }
      }
    },
    [
      computeFreeDragOutcome,
      computePointerDropFreePos,
      freeStageProviderRef,
      getCachedFolderPanelRect,
      mergeItemsIntoFolder,
      moveItemBetweenGridAndDock,
      moveItemOutOfFolder,
      moveItemToFolder,
      moveItemToPage,
      reorderDockItems,
      reorderFolderChildren,
      reorderItems,
      resetAllDragTransient,
      updatePageItemsFreePositions,
    ],
  );

  return {
    activeDrag,
    mergeTargetId,
    mergeTargetLabel,
    insertionIndicator,
    hoveredPageDotIndex,
    isDockDropActive,
    isDraggingOutOfFolder,
    freeDragPreview,
    getCachedFolderPanelRect,
    handleDragStart,
    evaluateDragFeedback,
    handleDragEnd,
    resetAllDragTransient,
  };
}
