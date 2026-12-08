import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { Check, CornerUpLeft, Plus, Sparkles } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, DockItem } from '@/types';
import { openUrl } from '@/utils/layout';
import { isEditableElement } from './desktopHelpers';
import { DesktopTile } from './DesktopTile';
import { TileIconVisual, triggerSystemAction } from './TileVisual';
import { toast } from './ToastContainer';
import {
  WidgetDragPreview,
  canItemsMerge,
  getActivatorCoords,
  isDockCompatibleItem,
  isInSixtyPercentCenterCore,
  isPointOutsideRect,
} from './WidgetDragPreview';

export type DragZone = 'grid' | 'dock' | 'folder-item';

export interface ActiveDragMeta {
  dndId: string;
  zone: DragZone;
  itemId: string;
  item?: DesktopItem;
  dockItem?: DockItem;
  folderId?: string;
  pageIndex?: number;
  canMoveToDock: boolean;
}

export interface DesktopDndContextValue {
  activeDrag: ActiveDragMeta | null;
  mergeTargetId: string | null;
  centerHoverTargetId: string | null;
  hoveredPageDotIndex: number | null;
  isDockDropActive: boolean;
  isDraggingOutOfFolder: boolean;
  altBadgesVisible: boolean;
  registerFolderPanelElement: (el: HTMLElement | null) => void;
}

export interface DesktopDndGridFeedbackValue {
  mergeTargetId: string | null;
  centerHoverTargetId: string | null;
  altBadgesVisible: boolean;
}

export interface DesktopDndOverlayTargetsValue {
  hoveredPageDotIndex: number | null;
  isDockDropActive: boolean;
  isDraggingOutOfFolder: boolean;
}

const DesktopDndActiveContext = createContext<ActiveDragMeta | null>(null);

const DesktopDndGridFeedbackContext = createContext<DesktopDndGridFeedbackValue>({
  mergeTargetId: null,
  centerHoverTargetId: null,
  altBadgesVisible: false,
});

const DesktopDndOverlayTargetsContext = createContext<DesktopDndOverlayTargetsValue>({
  hoveredPageDotIndex: null,
  isDockDropActive: false,
  isDraggingOutOfFolder: false,
});

const DesktopDndActionsContext = createContext<(el: HTMLElement | null) => void>(() => {});

const DesktopDndReactContext = createContext<DesktopDndContextValue>({
  activeDrag: null,
  mergeTargetId: null,
  centerHoverTargetId: null,
  hoveredPageDotIndex: null,
  isDockDropActive: false,
  isDraggingOutOfFolder: false,
  altBadgesVisible: false,
  registerFolderPanelElement: () => {},
});

export function useDesktopDnd(): DesktopDndContextValue {
  return useContext(DesktopDndReactContext);
}

export function useActiveDrag(): ActiveDragMeta | null {
  return useContext(DesktopDndActiveContext);
}

export function useDesktopGridDnd(): DesktopDndGridFeedbackValue {
  return useContext(DesktopDndGridFeedbackContext);
}

export function useDesktopOverlayDnd(): DesktopDndOverlayTargetsValue {
  return useContext(DesktopDndOverlayTargetsContext);
}

export function useRegisterFolderPanel(): (el: HTMLElement | null) => void {
  return useContext(DesktopDndActionsContext);
}

const PAGE_DOT_HOVER_DELIVER_MS = 380;
const ALT_BADGE_HOLD_MS = 120;

export const DesktopDndCoordinator: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const safePageIndex = useDesktopStore((s) =>
    Math.max(0, Math.min(s.currentPage, Math.max(0, s.pages.length - 1))),
  );
  const currentItems = useDesktopStore(
    (s) => s.pages[Math.max(0, Math.min(s.currentPage, Math.max(0, s.pages.length - 1)))]?.items,
  );
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const iconRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const dockIconSize = useDesktopStore((s) => s.settings.dock.iconSize);
  const folderTileSize = useDesktopStore((s) => Math.max(56, Math.min(72, s.settings.icon.size)));

  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const reorderItems = useDesktopStore((s) => s.reorderItems);
  const mergeItemsIntoFolder = useDesktopStore((s) => s.mergeItemsIntoFolder);
  const moveItemToPage = useDesktopStore((s) => s.moveItemToPage);
  const reorderFolderChildren = useDesktopStore((s) => s.reorderFolderChildren);
  const moveItemOutOfFolder = useDesktopStore((s) => s.moveItemOutOfFolder);
  const moveItemBetweenGridAndDock = useDesktopStore((s) => s.moveItemBetweenGridAndDock);
  const reorderDockItems = useDesktopStore((s) => s.reorderDockItems);

  const openModal = useModalStore((s) => s.openModal);
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);

  const [activeDrag, setActiveDrag] = useState<ActiveDragMeta | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  const [centerHoverTargetId, setCenterHoverTargetId] = useState<string | null>(null);
  const [hoveredPageDotIndex, setHoveredPageDotIndex] = useState<number | null>(null);
  const [isDockDropActive, setIsDockDropActive] = useState(false);
  const [isDraggingOutOfFolder, setIsDraggingOutOfFolder] = useState(false);
  const [altBadgesVisible, setAltBadgesVisible] = useState(false);

  const folderPanelElRef = useRef<HTMLElement | null>(null);
  const dragOriginPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverMergeCandidateRef = useRef<string | null>(null);
  const mergeTimerRef = useRef<number | null>(null);
  const hoverPageDotCandidateRef = useRef<number | null>(null);
  const pageDotTimerRef = useRef<number | null>(null);
  const deliveredToPageRef = useRef<number | null>(null);
  const altHoldTimerRef = useRef<number | null>(null);

  const currentItemsById = useMemo(() => {
    const map = new Map<string, DesktopItem>();
    for (const it of currentItems ?? []) {
      map.set(it.id, it);
    }
    return map;
  }, [currentItems]);

  const registerFolderPanelElement = useCallback((el: HTMLElement | null) => {
    folderPanelElRef.current = el;
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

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
      if (altHoldTimerRef.current !== null) {
        window.clearTimeout(altHoldTimerRef.current);
      }
    };
  }, [clearMergeTimer, clearPageDotTimer]);

  // Global Alt hold (120ms) numeric badges + Alt + 1~9 instant trigger
  useEffect(() => {
    const clearAltHold = () => {
      if (altHoldTimerRef.current !== null) {
        window.clearTimeout(altHoldTimerRef.current);
        altHoldTimerRef.current = null;
      }
      setAltBadgesVisible((prev) => (prev ? false : prev));
    };

    const parseAltDigit = (e: KeyboardEvent): number | null => {
      if (e.code && /^Digit([1-9])$/.test(e.code)) {
        return Number(e.code.slice(5));
      }
      if (e.code && /^Numpad([1-9])$/.test(e.code)) {
        return Number(e.code.slice(6));
      }
      if (/^[1-9]$/.test(e.key)) {
        return Number(e.key);
      }
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const modalState = useModalStore.getState();
      if (
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement) ||
        modalState.activeModal !== null ||
        modalState.rescueModalOpen ||
        modalState.iframePreview !== null
      ) {
        clearAltHold();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        clearAltHold();
        return;
      }

      if (e.key === 'Alt') {
        if (!e.repeat && altHoldTimerRef.current === null) {
          altHoldTimerRef.current = window.setTimeout(() => {
            altHoldTimerRef.current = null;
            setAltBadgesVisible(true);
          }, ALT_BADGE_HOLD_MS);
        }
        return;
      }

      if (e.altKey) {
        const digit = parseAltDigit(e);
        if (digit !== null) {
          const desktopState = useDesktopStore.getState();
          let targetList: DesktopItem[] = [];

          if (modalState.openFolderId) {
            for (const p of desktopState.pages) {
              const foundFolder = p.items.find(
                (it) => it.id === modalState.openFolderId && it.type === 'folder',
              );
              if (foundFolder) {
                targetList = foundFolder.children ?? [];
                break;
              }
            }
          } else if (desktopState.settings.layout.mode !== 'minimal') {
            const pIdx = Math.max(
              0,
              Math.min(desktopState.currentPage, Math.max(0, desktopState.pages.length - 1)),
            );
            targetList = desktopState.pages[pIdx]?.items ?? [];
          }

          const picked = targetList[digit - 1];
          if (picked) {
            e.preventDefault();
            clearAltHold();

            if (picked.type === 'folder') {
              modalState.openFolder(picked.id);
            } else if (picked.type === 'system' || picked.type === 'tool') {
              if (modalState.openFolderId) {
                modalState.closeFolder();
              }
              const toolId =
                typeof picked.config?.toolId === 'string' ? picked.config.toolId : undefined;
              triggerSystemAction(picked.action, toolId);
            } else if (picked.type === 'link' && picked.url) {
              openUrl(picked.url, desktopState.settings.openMode.iconOpenInNewTab);
            } else if (picked.type === 'widget') {
              modalState.flashHighlightItem(picked.id, 1800);
            }
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' || !e.altKey) {
        clearAltHold();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearAltHold);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearAltHold);
    };
  }, []);

  /**
   * Zone-aware collision detection preventing backdrop z-index bleed across FolderModal / DockBar / PageDots / DesktopGrid.
   */
  const collisionDetection: CollisionDetection = useCallback(
    (args) => {
      const zone = (args.active.data.current?.zone as DragZone | undefined) ?? 'grid';
      const containers = args.droppableContainers;

      if (zone === 'folder-item') {
        const panelRect = folderPanelElRef.current?.getBoundingClientRect() ?? null;
        const pointer = args.pointerCoordinates;

        if (isPointOutsideRect(pointer, panelRect, 22)) {
          // Outside folder panel: allow dropping onto PageDots or DockBar, otherwise drop to desktop
          const externalTargets = containers.filter((c) => {
            const id = String(c.id);
            return id.startsWith('pagedot:') || id.startsWith('dock:') || id === 'zone:dock-bar';
          });
          return pointerWithin({ ...args, droppableContainers: externalTargets });
        }

        const folderTargets = containers.filter((c) => String(c.id).startsWith('folder-item:'));
        const hits = pointerWithin({ ...args, droppableContainers: folderTargets });
        if (hits.length > 0) return hits;
        return closestCenter({ ...args, droppableContainers: folderTargets });
      }

      if (zone === 'dock') {
        const dockTargets = containers.filter((c) => {
          const id = String(c.id);
          return id.startsWith('dock:') || id === 'zone:dock-bar';
        });
        const dockHits = pointerWithin({ ...args, droppableContainers: dockTargets });
        if (dockHits.length > 0) {
          // Prefer specific dock item over dock container
          const specific = dockHits.filter((h) => String(h.id).startsWith('dock:'));
          return specific.length > 0 ? specific : dockHits;
        }

        const gridTargets = containers.filter((c) => {
          const id = String(c.id);
          return id.startsWith('grid:') || id === 'zone:grid-stage';
        });
        const gridHits = pointerWithin({ ...args, droppableContainers: gridTargets });
        if (gridHits.length > 0) {
          const specific = gridHits.filter((h) => String(h.id).startsWith('grid:'));
          return specific.length > 0 ? specific : gridHits;
        }
        return [];
      }

      // zone === 'grid'
      // 1. Floating overlays (PageDots & DockBar) take pointer priority over grid tiles behind them
      const floatingTargets = containers.filter((c) => {
        const id = String(c.id);
        return id.startsWith('pagedot:') || id.startsWith('dock:') || id === 'zone:dock-bar';
      });
      const floatingHits = pointerWithin({ ...args, droppableContainers: floatingTargets });
      if (floatingHits.length > 0) {
        const specific = floatingHits.filter((h) => String(h.id) !== 'zone:dock-bar');
        return specific.length > 0 ? specific : floatingHits;
      }

      // 2. Main Desktop Grid tiles
      const gridTileTargets = containers.filter((c) => String(c.id).startsWith('grid:'));
      const gridHits = pointerWithin({ ...args, droppableContainers: gridTileTargets });
      if (gridHits.length > 0) return gridHits;
      return closestCenter({ ...args, droppableContainers: gridTileTargets });
    },
    [],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      closeContextMenu();
      setAltBadgesVisible(false);
      dragOriginPointerRef.current = getActivatorCoords(event.activatorEvent);
      deliveredToPageRef.current = null;

      const data = event.active.data.current as
        | {
            zone?: DragZone;
            itemId?: string;
            item?: DesktopItem;
            dockItem?: DockItem;
            folderId?: string;
            pageIndex?: number;
          }
        | undefined;

      const zone: DragZone = data?.zone ?? 'grid';
      const itemId = data?.itemId ?? String(event.active.id).replace(/^(grid|dock|folder-item):/, '');
      const item = data?.item;
      const dockItem = data?.dockItem;

      setActiveDrag({
        dndId: String(event.active.id),
        zone,
        itemId,
        item,
        dockItem,
        folderId: data?.folderId,
        pageIndex: data?.pageIndex,
        canMoveToDock: zone === 'dock' || isDockCompatibleItem(item),
      });
      setMergeTargetId(null);
      setCenterHoverTargetId(null);
      setIsDockDropActive(false);
      setIsDraggingOutOfFolder(false);
      clearMergeTimer();
      clearPageDotTimer();
    },
    [clearMergeTimer, clearPageDotTimer, closeContextMenu],
  );

  const evaluateDragFeedback = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      if (!activeDrag) return;

      const currentPointer = dragOriginPointerRef.current
        ? {
            x: dragOriginPointerRef.current.x + event.delta.x,
            y: dragOriginPointerRef.current.y + event.delta.y,
          }
        : null;

      // 1. Folder panel boundary check when dragging a folder child
      if (activeDrag.zone === 'folder-item') {
        const panelRect = folderPanelElRef.current?.getBoundingClientRect() ?? null;
        const outside = isPointOutsideRect(currentPointer, panelRect, 22);
        setIsDraggingOutOfFolder((prev) => (prev !== outside ? outside : prev));
      }

      const over = event.over;
      const overRawId = over ? String(over.id) : null;

      // 2. Dock drop highlight
      const overIsDock =
        Boolean(overRawId) &&
        (overRawId!.startsWith('dock:') || overRawId === 'zone:dock-bar') &&
        activeDrag.canMoveToDock &&
        activeDrag.zone !== 'dock';
      setIsDockDropActive((prev) => (prev !== overIsDock ? overIsDock : prev));

      // 3. PageDots 380ms hover cross-page auto-delivery
      if (
        overRawId?.startsWith('pagedot:') &&
        (activeDrag.zone === 'grid' || activeDrag.zone === 'folder-item')
      ) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));

        const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
        const latestDesktop = useDesktopStore.getState();
        if (
          Number.isInteger(targetPageIdx) &&
          targetPageIdx >= 0 &&
          targetPageIdx < latestDesktop.pages.length &&
          (targetPageIdx !== latestDesktop.currentPage || activeDrag.zone === 'folder-item')
        ) {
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
      } else {
        clearPageDotTimer();
      }

      // 4. Main grid 20% / 60% / 20% edge reorder vs center dwell merge (including folder -> folder)
      if (activeDrag.zone !== 'grid' || !over || !overRawId?.startsWith('grid:')) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const overItemId = overRawId.slice('grid:'.length);
      if (overItemId === activeDrag.itemId) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const source = currentItemsById.get(activeDrag.itemId) ?? activeDrag.item;
      const target = currentItemsById.get(overItemId);

      if (!canItemsMerge(source, target)) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const inCenter = isInSixtyPercentCenterCore(
        currentPointer,
        event.active.rect.current.translated,
        over.rect,
      );

      if (!inCenter) {
        // Outer 20% edge -> immediate reorder!
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        setCenterHoverTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      // Inner 60% center -> freeze sort shift & start dwell timer
      setCenterHoverTargetId((prev) => (prev !== overItemId ? overItemId : prev));

      if (hoverMergeCandidateRef.current === overItemId) {
        return;
      }

      clearMergeTimer();
      hoverMergeCandidateRef.current = overItemId;
      setMergeTargetId((prev) => (prev !== null ? null : prev));

      const dwellMs = target?.type === 'folder' ? 210 : 420;
      mergeTimerRef.current = window.setTimeout(() => {
        if (hoverMergeCandidateRef.current === overItemId) {
          setMergeTargetId(overItemId);
        }
      }, dwellMs);
    },
    [activeDrag, clearMergeTimer, clearPageDotTimer, currentItemsById],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const drag = activeDrag;
      const confirmedMergeTarget = mergeTargetId;
      const finalPointer = dragOriginPointerRef.current
        ? {
            x: dragOriginPointerRef.current.x + event.delta.x,
            y: dragOriginPointerRef.current.y + event.delta.y,
          }
        : null;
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
      const pageItems = stateNow.pages[activePageIdx]?.items ?? [];

      // Case 1: Dragging an item from inside FolderModal
      if (drag.zone === 'folder-item' && drag.folderId) {
        // 1a. Dropped onto DockBar directly
        if (
          drag.canMoveToDock &&
          overRawId &&
          (overRawId.startsWith('dock:') || overRawId === 'zone:dock-bar')
        ) {
          const overDockId = overRawId.startsWith('dock:')
            ? overRawId.slice('dock:'.length)
            : null;
          const dockIdx = overDockId
            ? stateNow.dock.findIndex((d) => d.id === overDockId)
            : undefined;
          moveItemBetweenGridAndDock(
            drag.itemId,
            'toDock',
            dockIdx !== undefined && dockIdx >= 0 ? dockIdx : undefined,
          );
          toast.success(`已将「${drag.item?.name ?? '图标'}」移入 Dock`);
          return;
        }

        // 1b. Dropped directly onto a PageDot before 380ms hover timer fired
        if (overRawId?.startsWith('pagedot:') && alreadyDeliveredPage === null) {
          const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
          if (
            Number.isInteger(targetPageIdx) &&
            targetPageIdx >= 0 &&
            targetPageIdx < stateNow.pages.length
          ) {
            useModalStore.getState().closeFolder();
            moveItemToPage(drag.itemId, targetPageIdx);
            const destName =
              stateNow.pages[targetPageIdx]?.name || `第 ${targetPageIdx + 1} 页`;
            toast.success(`已移出并投递到「${destName}」`);
            return;
          }
        }

        // 1c. Dragged outside folder panel boundary -> move out to current desktop page
        if (alreadyDeliveredPage === null && isPointOutsideRect(finalPointer, panelRect, 22)) {
          moveItemOutOfFolder(drag.folderId, drag.itemId, activePageIdx);
          toast.success(`已将「${drag.item?.name ?? '图标'}」移出到桌面`);
          return;
        }

        // 1d. Reordered inside folder panel
        if (overRawId?.startsWith('folder-item:')) {
          const overChildId = overRawId.slice('folder-item:'.length);
          if (overChildId && overChildId !== drag.itemId) {
            reorderFolderChildren(drag.folderId, drag.itemId, overChildId);
          }
        }
        return;
      }

      // Case 2: Dragging an item from DockBar
      if (drag.zone === 'dock') {
        if (!overRawId) return;

        if (overRawId.startsWith('dock:')) {
          const overDockId = overRawId.slice('dock:'.length);
          if (overDockId === drag.itemId) return;
          const fromIdx = stateNow.dock.findIndex((d) => d.id === drag.itemId);
          const toIdx = stateNow.dock.findIndex((d) => d.id === overDockId);
          if (fromIdx !== -1 && toIdx !== -1) {
            reorderDockItems(fromIdx, toIdx);
          }
          return;
        }

        if (overRawId.startsWith('grid:') || overRawId === 'zone:grid-stage') {
          const overGridId = overRawId.startsWith('grid:')
            ? overRawId.slice('grid:'.length)
            : null;
          const gridIdx = overGridId
            ? pageItems.findIndex((it) => it.id === overGridId)
            : undefined;
          moveItemBetweenGridAndDock(
            drag.itemId,
            'toGrid',
            gridIdx !== undefined && gridIdx >= 0 ? gridIdx : undefined,
          );
          toast.success(`已将「${drag.dockItem?.name ?? '图标'}」移回桌面`);
        }
        return;
      }

      // Case 3: Dragging an item from DesktopGrid
      if (!overRawId) return;

      // 3a. Grid 1x1 icon -> DockBar
      if (
        drag.canMoveToDock &&
        (overRawId.startsWith('dock:') || overRawId === 'zone:dock-bar')
      ) {
        const overDockId = overRawId.startsWith('dock:')
          ? overRawId.slice('dock:'.length)
          : null;
        const dockIdx = overDockId
          ? stateNow.dock.findIndex((d) => d.id === overDockId)
          : undefined;
        moveItemBetweenGridAndDock(
          drag.itemId,
          'toDock',
          dockIdx !== undefined && dockIdx >= 0 ? dockIdx : undefined,
        );
        toast.success(`已将「${drag.item?.name ?? '图标'}」固定到 Dock`);
        return;
      }

      // 3b. Quick drop onto PageDot (< 380ms)
      if (overRawId.startsWith('pagedot:')) {
        const targetPageIdx = Number(overRawId.slice('pagedot:'.length));
        if (
          alreadyDeliveredPage !== targetPageIdx &&
          Number.isInteger(targetPageIdx) &&
          targetPageIdx >= 0 &&
          targetPageIdx < stateNow.pages.length &&
          targetPageIdx !== activePageIdx
        ) {
          moveItemToPage(drag.itemId, targetPageIdx);
          const destName =
            stateNow.pages[targetPageIdx]?.name || `第 ${targetPageIdx + 1} 页`;
          toast.success(`已移动到「${destName}」`);
        }
        return;
      }

      // 3c. Grid -> Grid (Merge or Reorder)
      if (overRawId.startsWith('grid:')) {
        const overItemId = overRawId.slice('grid:'.length);
        if (overItemId === drag.itemId) return;

        const source = pageItems.find((i) => i.id === drag.itemId);
        const target = pageItems.find((i) => i.id === overItemId);

        if (
          confirmedMergeTarget &&
          confirmedMergeTarget === overItemId &&
          canItemsMerge(source, target)
        ) {
          mergeItemsIntoFolder(activePageIdx, drag.itemId, overItemId, '新建文件夹');
          if (source?.type === 'folder' && target?.type === 'folder') {
            toast.success(`已合并文件夹到「${target.name}」`);
          } else if (target?.type === 'folder') {
            toast.success(`已移入「${target.name}」`);
          } else if (source?.type === 'folder') {
            toast.success(`已收纳进「${source.name}」`);
          } else {
            toast.success('已合并为「新建文件夹」');
          }
          return;
        }

        const fromIndex = pageItems.findIndex((i) => i.id === drag.itemId);
        const toIndex = pageItems.findIndex((i) => i.id === overItemId);
        if (fromIndex !== -1 && toIndex !== -1 && fromIndex !== toIndex) {
          reorderItems(activePageIdx, fromIndex, toIndex);
        }
      }
    },
    [
      activeDrag,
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

  const gridFeedbackValue = useMemo<DesktopDndGridFeedbackValue>(
    () => ({
      mergeTargetId,
      centerHoverTargetId,
      altBadgesVisible,
    }),
    [altBadgesVisible, centerHoverTargetId, mergeTargetId],
  );

  const overlayTargetsValue = useMemo<DesktopDndOverlayTargetsValue>(
    () => ({
      hoveredPageDotIndex,
      isDockDropActive,
      isDraggingOutOfFolder,
    }),
    [hoveredPageDotIndex, isDockDropActive, isDraggingOutOfFolder],
  );

  const contextValue = useMemo<DesktopDndContextValue>(
    () => ({
      activeDrag,
      ...gridFeedbackValue,
      ...overlayTargetsValue,
      registerFolderPanelElement,
    }),
    [activeDrag, gridFeedbackValue, overlayTargetsValue, registerFolderPanelElement],
  );

  const dockIconRadius = Math.max(8, Math.round((iconRadius / 64) * dockIconSize));

  const renderDragOverlayContent = () => {
    if (!activeDrag) return null;

    if (activeDrag.zone === 'grid' && activeDrag.item) {
      if (activeDrag.item.type === 'widget') {
        return (
          <div className="pointer-events-none scale-105 opacity-95 drop-shadow-2xl">
            <WidgetDragPreview item={activeDrag.item} />
          </div>
        );
      }
      return (
        <div className="pointer-events-none scale-105 opacity-95 drop-shadow-2xl">
          <DesktopTile item={activeDrag.item} pageIndex={safePageIndex} isOverlay />
        </div>
      );
    }

    if (activeDrag.zone === 'folder-item' && activeDrag.item) {
      const child = activeDrag.item;
      const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;
      return (
        <div className="pointer-events-none relative flex scale-105 flex-col items-center opacity-95 drop-shadow-2xl">
          {isDraggingOutOfFolder && (
            <div className="mb-1.5 flex items-center gap-1 rounded-full bg-[#1890ff] px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-white shadow-lg">
              <CornerUpLeft className="h-3 w-3" />
              <span>松手移出到桌面</span>
            </div>
          )}
          <TileIconVisual
            id={child.id}
            type={child.type}
            name={child.name}
            url={child.url}
            icon={child.icon}
            iconText={child.iconText}
            bgColor={child.bgColor}
            action={child.action}
            toolId={toolId}
            size={folderTileSize}
            borderRadius={iconRadius}
          />
          <span className="tile-label-shadow mt-1.5 max-w-[84px] truncate text-center text-[12px] text-white">
            {child.name}
          </span>
        </div>
      );
    }

    if (activeDrag.zone === 'dock' && activeDrag.dockItem) {
      const d = activeDrag.dockItem;
      return (
        <div className="pointer-events-none flex scale-110 flex-col items-center opacity-95 drop-shadow-2xl">
          <TileIconVisual
            id={d.id}
            type={d.type}
            name={d.name}
            url={d.url}
            icon={d.icon}
            iconText={d.iconText}
            bgColor={d.bgColor}
            action={d.action}
            size={dockIconSize}
            borderRadius={dockIconRadius}
          />
        </div>
      );
    }

    return null;
  };

  return (
    <DesktopDndActionsContext.Provider value={registerFolderPanelElement}>
      <DesktopDndActiveContext.Provider value={activeDrag}>
        <DesktopDndGridFeedbackContext.Provider value={gridFeedbackValue}>
          <DesktopDndOverlayTargetsContext.Provider value={overlayTargetsValue}>
            <DesktopDndReactContext.Provider value={contextValue}>
              <DndContext
                sensors={sensors}
                collisionDetection={collisionDetection}
                onDragStart={handleDragStart}
                onDragMove={evaluateDragFeedback}
                onDragOver={evaluateDragFeedback}
                onDragEnd={handleDragEnd}
                onDragCancel={resetAllDragTransient}
              >
                {children}

                {/* Unified Bottom Floating Edit Mode Capsule Bar */}
                {isEditMode && layoutMode !== 'minimal' && (
                  <div
                    role="toolbar"
                    aria-label="桌面整理模式操作栏"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    style={{ bottom: 'calc(var(--dots-bottom) + 36px)' }}
                    className="animate-modal-in fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/30 bg-zinc-900/84 px-3.5 py-1.5 text-xs text-white shadow-[0_12px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl select-none"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                    <span className="hidden text-white/90 sm:inline">
                      整理模式 · 拖拽排序 / 右下角缩放 / 右上角删除
                    </span>
                    <span className="text-white/90 sm:hidden">整理桌面中</span>
                    <button
                      type="button"
                      onClick={() => openModal('addIcon')}
                      className="flex cursor-pointer items-center gap-1 rounded-full bg-white/14 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-white/24"
                    >
                      <Plus className="h-3 w-3" />
                      <span>添加</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditMode(false)}
                      className="flex cursor-pointer items-center gap-1 rounded-full bg-[#1890ff] px-3 py-1 text-[11px] font-semibold text-white shadow transition-colors hover:bg-[#1677ff]"
                    >
                      <Check className="h-3 w-3" />
                      <span>完成整理 (Esc)</span>
                    </button>
                  </div>
                )}

                <DragOverlay
                  zIndex={120}
                  dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}
                >
                  {renderDragOverlayContent()}
                </DragOverlay>
              </DndContext>
            </DesktopDndReactContext.Provider>
          </DesktopDndOverlayTargetsContext.Provider>
        </DesktopDndGridFeedbackContext.Provider>
      </DesktopDndActiveContext.Provider>
    </DesktopDndActionsContext.Provider>
  );
};
