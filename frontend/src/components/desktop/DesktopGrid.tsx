import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import {
  ArrowDownAZ,
  Check,
  CheckSquare,
  FolderInput,
  FolderPlus,
  Layers,
  LayoutGrid,
  Lock,
  Magnet,
  Move,
  MoveRight,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { getTopModalLayerId } from '@/components/modals/modalStack';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { useI18n } from '@/i18n';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { FREE_NARROW_BREAKPOINT_PX } from '@/utils/freeLayout';
import { getEffectiveRowGap, parseItemSize } from '@/utils/layout';
import { resolveTextScaleFactor } from '@/utils/themeTokens';
import { useActiveDrag, useDesktopGridDnd } from './dnd/dndContexts';
import { DesktopTile, isInteractiveKeyboardTarget } from './DesktopTile';
import { FreeDesktopCanvas } from './FreeDesktopCanvas';
import {
  alignPageFreeLayoutToGrid,
  resetPageFreeLayoutToGrid,
  switchPageLayoutMode,
} from './freeLayoutActions';
import { toast } from './ToastContainer';

interface SortableTileWrapperProps {
  item: DesktopItem;
  pageIndex: number;
  isMergeTarget: boolean;
  mergeTargetLabel?: string | null;
  insertSide: 'before' | 'after' | null;
  insertOffsetPx: number;
  isEditMode: boolean;
  isSelected: boolean;
  onToggleSelect?: (itemId: string) => void;
  shortcutBadge?: number;
  maxCols: number;
}

const SortableTileWrapper: React.FC<SortableTileWrapperProps> = memo(
  ({
    item,
    pageIndex,
    isMergeTarget,
    mergeTargetLabel,
    insertSide,
    insertOffsetPx,
    isEditMode,
    isSelected,
    onToggleSelect,
    shortcutBadge,
    maxCols,
  }) => {
    const { attributes, listeners, setNodeRef, isDragging } = useSortable({
      id: `grid:${item.id}`,
      data: {
        zone: 'grid',
        itemId: item.id,
        item,
        pageIndex,
      },
    });

    const { cols, rows } = parseItemSize(item.size);
    const effectiveCols = Math.max(1, Math.min(cols, maxCols));

    // Static-grid layout during drag: tiles never shift out from under the pointer,
    // eliminating folder runaway and mixed-size dense-grid coordinate drift.
    const style: React.CSSProperties = {
      gridColumn: `span ${effectiveCols}`,
      gridRow: `span ${rows}`,
      maxWidth: '100%',
      zIndex: isDragging ? 40 : isMergeTarget || insertSide ? 25 : undefined,
    };

    const handleWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      listeners?.onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;

      // Never intercept Enter/Space inside editable fields or inner buttons (e.g. Note textarea, Todo input, Edit badges)
      if (
        isInteractiveKeyboardTarget(e.target, e.currentTarget) ||
        isInteractiveKeyboardTarget(document.activeElement, e.currentTarget)
      ) {
        return;
      }

      e.preventDefault();
      const tileEl = e.currentTarget.querySelector<HTMLElement>('[data-desktop-tile-root="1"]');
      if (tileEl) {
        tileEl.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
          }),
        );
      }
    };

    const { role: _dndRole, tabIndex: dndTabIndex, ...restSortableAttributes } = attributes;
    const isGroupWrapper = item.type === 'widget' || isEditMode;
    const tileNode = (
      <>
        {insertSide && (
          <div
            aria-hidden="true"
            data-testid={`grid-insert-bar-${insertSide}`}
            className="grid-drop-insert-bar pointer-events-none absolute top-0 bottom-0 z-30 flex w-1 -translate-x-1/2 flex-col items-center justify-between rounded-full"
            style={
              insertSide === 'before'
                ? { left: `-${insertOffsetPx}px` }
                : { left: `calc(100% + ${insertOffsetPx}px)` }
            }
          >
            <span className="h-2 w-2 -translate-y-0.5 rounded-full bg-white shadow-[0_0_8px_rgba(var(--p-c-rgb),0.95)] ring-2 ring-[var(--p-c)]" />
            <span className="h-2 w-2 translate-y-0.5 rounded-full bg-white shadow-[0_0_8px_rgba(var(--p-c-rgb),0.95)] ring-2 ring-[var(--p-c)]" />
          </div>
        )}
        <DesktopTile
          item={item}
          pageIndex={pageIndex}
          isDragging={isDragging}
          isMergeTarget={isMergeTarget}
          mergeTargetLabel={isMergeTarget ? mergeTargetLabel : null}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          shortcutBadge={shortcutBadge}
          maxCols={maxCols}
        />
      </>
    );

    const wrapperClassName = `relative flex items-start justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent hover:z-30${
      isEditMode ? ' touch-none' : ''
    }`;

    if (isGroupWrapper) {
      return (
        <div
          ref={setNodeRef}
          data-sortable-tile="1"
          style={style}
          {...restSortableAttributes}
          role="group"
          tabIndex={dndTabIndex}
          {...listeners}
          aria-label={item.name}
          onKeyDown={handleWrapperKeyDown}
          className={wrapperClassName}
        >
          {tileNode}
        </div>
      );
    }

    return (
      <div
        ref={setNodeRef}
        data-sortable-tile="1"
        style={style}
        {...restSortableAttributes}
        role="button"
        tabIndex={dndTabIndex}
        {...listeners}
        aria-label={item.name}
        onKeyDown={handleWrapperKeyDown}
        className={wrapperClassName}
      >
        {tileNode}
      </div>
    );
  },
);

SortableTileWrapper.displayName = 'SortableTileWrapper';

export interface TouchSwipeInput {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  isDragging: boolean;
  pagesLength: number;
  currentPage: number;
}

/**
 * Determine whether a touch gesture is a deliberate horizontal page swipe.
 * Rejects active drags, short horizontal movements (<= 60px), and vertical/diagonal scrolls.
 */
export function resolveSwipePageDelta(input: TouchSwipeInput): -1 | 0 | 1 {
  if (input.isDragging || input.pagesLength <= 1) return 0;
  const dx = input.startX - input.endX;
  const dy = input.startY - input.endY;
  if (Math.abs(dx) <= 60 || Math.abs(dx) <= Math.abs(dy) * 1.3) {
    return 0;
  }
  if (dx > 0 && input.currentPage < input.pagesLength - 1) {
    return 1;
  }
  if (dx < 0 && input.currentPage > 0) {
    return -1;
  }
  return 0;
}

export const DesktopGrid: React.FC = () => {
  const { t } = useI18n();
  const currentPage = useDesktopStore((s) => s.currentPage);
  const pages = useDesktopStore((s) => s.pages);
  const pagesLength = pages.length;
  const page = pages[Math.max(0, Math.min(currentPage, Math.max(0, pagesLength - 1)))];
  const iconSize = useDesktopStore((s) => s.settings.icon.size);
  const iconGapX = useDesktopStore((s) => s.settings.icon.gapX);
  const iconGapY = useDesktopStore((s) => s.settings.icon.gapY);
  const iconMaxWidth = useDesktopStore((s) => s.settings.icon.maxWidth);
  const iconShowName = useDesktopStore((s) => s.settings.icon.showName);
  const iconNameFontSize = useDesktopStore((s) => s.settings.icon.nameFontSize);
  const textScale = useDesktopStore((s) => s.settings.color?.textScale);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const scrollSwitchPage = useDesktopStore((s) => s.settings.layout.scrollSwitchPage);
  const showPageIndicator = useDesktopStore((s) => s.settings.layout.showPageIndicator);
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const addPage = useDesktopStore((s) => s.addPage);
  const batchMoveItems = useDesktopStore((s) => s.batchMoveItems);
  const batchMoveItemsToFolder = useDesktopStore((s) => s.batchMoveItemsToFolder);
  const batchGroupIntoFolder = useDesktopStore((s) => s.batchGroupIntoFolder);
  const batchRemoveItems = useDesktopStore((s) => s.batchRemoveItems);
  const sortCurrentPageItems = useDesktopStore((s) => s.sortCurrentPageItems);
  const setPageLayoutLocked = useDesktopStore((s) => s.setPageLayoutLocked);

  const [selectionState, setSelectionState] = useState<{ pageIndex: number; ids: string[] }>({
    pageIndex: 0,
    ids: [],
  });
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);

  const openFolderId = useModalStore((s) => s.openFolderId);
  const highlightedItemId = useModalStore((s) => s.highlightedItemId);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const { mergeTargetId, mergeTargetLabel, insertionIndicator, altBadgesVisible } =
    useDesktopGridDnd();
  const activeDrag = useActiveDrag();

  const wheelLockRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [gridAvailableWidth, setGridAvailableWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.floor(window.innerWidth * 0.9) : 1200,
  );
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < FREE_NARROW_BREAKPOINT_PX : false,
  );

  useEffect(() => {
    if (layoutMode === 'minimal') return;
    const updateWidth = () => {
      if (typeof window !== 'undefined') {
        setIsNarrowViewport(window.innerWidth < FREE_NARROW_BREAKPOINT_PX);
      }
      const el = scrollContainerRef.current;
      if (el) {
        const style = window.getComputedStyle(el);
        const padLeft = parseFloat(style.paddingLeft) || 0;
        const padRight = parseFloat(style.paddingRight) || 0;
        const contentWidth = Math.max(0, el.clientWidth - padLeft - padRight);
        if (contentWidth > 0) {
          setGridAvailableWidth(contentWidth);
          return;
        }
      }
      setGridAvailableWidth(Math.floor(window.innerWidth * 0.9));
    };

    updateWidth();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && scrollContainerRef.current) {
      observer = new ResizeObserver(updateWidth);
      observer.observe(scrollContainerRef.current);
    }
    window.addEventListener('resize', updateWidth);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateWidth);
    };
  }, [layoutMode]);

  const safePageIndex = Math.max(0, Math.min(currentPage, Math.max(0, pagesLength - 1)));
  const items = page?.items ?? [];
  const isPageFreeMode = page?.layoutMode === 'free';
  const isFreeLayoutActive = isPageFreeMode && !isNarrowViewport;
  const isPageLayoutLocked = Boolean(page?.layoutLocked);

  useEffect(() => {
    if (!isEditMode) {
      setSelectionState((prev) => (prev.ids.length === 0 ? prev : { pageIndex: 0, ids: [] }));
      setMoveMenuOpen(false);
      setFolderMenuOpen(false);
    }
  }, [isEditMode]);

  const clearSelection = useCallback(() => {
    setSelectionState({ pageIndex: safePageIndex, ids: [] });
    setMoveMenuOpen(false);
    setFolderMenuOpen(false);
  }, [safePageIndex]);

  const selectAllOnCurrentPage = useCallback(() => {
    if (items.length === 0) return;
    setSelectionState({ pageIndex: safePageIndex, ids: items.map((it) => it.id) });
    setMoveMenuOpen(false);
    setFolderMenuOpen(false);
  }, [items, safePageIndex]);

  const selectedIdSet = useMemo(() => {
    if (selectionState.pageIndex !== safePageIndex || selectionState.ids.length === 0) {
      return new Set<string>();
    }
    const validIds = new Set(items.map((it) => it.id));
    return new Set(selectionState.ids.filter((id) => validIds.has(id)));
  }, [items, safePageIndex, selectionState]);

  const activeSelectedIds = useMemo(() => Array.from(selectedIdSet), [selectedIdSet]);
  const selectedGroupableItems = useMemo(
    () => items.filter((it) => selectedIdSet.has(it.id) && it.type !== 'widget'),
    [items, selectedIdSet],
  );
  const selectedGroupableCount = selectedGroupableItems.length;

  const batchTargetFolders = useMemo(() => {
    const onlySelectedId =
      selectedGroupableItems.length === 1 ? selectedGroupableItems[0]?.id : null;
    const list: Array<{
      id: string;
      name: string;
      count: number;
      pageIndex: number;
      pageName: string;
    }> = [];
    pages.forEach((p, pIdx) => {
      const pageName = p.name || `第 ${pIdx + 1} 页`;
      for (const it of p.items) {
        if (it.type !== 'folder') continue;
        if (onlySelectedId && it.id === onlySelectedId) continue;
        list.push({
          id: it.id,
          name: it.name,
          count: it.children?.length ?? 0,
          pageIndex: pIdx,
          pageName,
        });
      }
    });
    list.sort((a, b) => {
      const aCur = a.pageIndex === safePageIndex ? 0 : 1;
      const bCur = b.pageIndex === safePageIndex ? 0 : 1;
      return aCur - bCur;
    });
    return list;
  }, [pages, safePageIndex, selectedGroupableItems]);

  const handleToggleSelect = useCallback(
    (itemId: string) => {
      setSelectionState((prev) => {
        const currentIds = prev.pageIndex === safePageIndex ? prev.ids : [];
        const nextIds = currentIds.includes(itemId)
          ? currentIds.filter((id) => id !== itemId)
          : [...currentIds, itemId];
        return { pageIndex: safePageIndex, ids: nextIds };
      });
    },
    [safePageIndex],
  );

  const progressive = useProgressiveList(items, {
    threshold: 80,
    initialCount: 80,
    batchSize: 60,
    resetKey: String(page?.id ?? safePageIndex),
  });

  const renderedItems = useMemo(() => {
    if (!progressive.isProgressive) {
      return items;
    }
    let endCount = progressive.visibleItems.length;
    if (highlightedItemId) {
      const targetIdx = items.findIndex((it) => it.id === highlightedItemId);
      if (targetIdx >= endCount) {
        endCount = targetIdx + 1;
      }
    }
    if (activeDrag?.zone === 'grid' && activeDrag.itemId) {
      const draggedIdx = items.findIndex((it) => it.id === activeDrag.itemId);
      if (draggedIdx >= endCount) {
        endCount = draggedIdx + 1;
      }
    }
    return endCount === progressive.visibleItems.length
      ? progressive.visibleItems
      : items.slice(0, endCount);
  }, [
    activeDrag?.itemId,
    activeDrag?.zone,
    highlightedItemId,
    items,
    progressive.isProgressive,
    progressive.visibleItems,
  ]);

  const showLoadMoreSentinel = progressive.isProgressive && renderedItems.length < items.length;

  const sortableIds = useMemo(() => renderedItems.map((it) => `grid:${it.id}`), [renderedItems]);

  // Responsive max column span protection so 4x2 tiles never overflow horizontally on < 400px screens
  const availableCols = useMemo(() => {
    const effectiveWidth = Math.min(gridAvailableWidth, iconMaxWidth);
    const trackStep = Math.max(1, iconSize + iconGapX);
    return Math.max(1, Math.floor((effectiveWidth + iconGapX) / trackStep));
  }, [gridAvailableWidth, iconMaxWidth, iconSize, iconGapX]);

  const { setNodeRef: setGridStageDropRef } = useDroppable({
    id: 'zone:grid-stage',
    data: {
      zone: 'grid-stage',
      pageIndex: safePageIndex,
    },
  });

  const setCombinedSectionRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollContainerRef.current = node;
      setGridStageDropRef(node);
    },
    [setGridStageDropRef],
  );

  const isGridInteractionBlockedByOverlay = (target: EventTarget | null): boolean => {
    const gridEl = scrollContainerRef.current;
    // React synthetic events from portaled overlays (ActionPopover, modals) bubble through the
    // React tree even when their DOM node lives outside the desktop grid container.
    if (gridEl && target instanceof Node && !gridEl.contains(target)) {
      return true;
    }
    const modalState = useModalStore.getState();
    return Boolean(
      getTopModalLayerId() !== null ||
        modalState.activeModal ||
        modalState.openFolderId ||
        modalState.contextMenu ||
        modalState.confirmDialog ||
        modalState.iframePreview ||
        modalState.rescueModalOpen ||
        useAuthStore.getState().pendingMerge !== null,
    );
  };

  // Optional mouse-wheel page switching (respects vertical scroll inside overflowed grid)
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!scrollSwitchPage || pagesLength <= 1) return;
    if (isGridInteractionBlockedByOverlay(e.target)) return;
    const el = scrollContainerRef.current;
    const isHorizontalGesture = Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 24;
    const canScrollVertically = el ? el.scrollHeight > el.clientHeight + 6 : false;

    if (!isHorizontalGesture && canScrollVertically) {
      const atTop = el ? el.scrollTop <= 0 : true;
      const atBottom = el ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : true;
      if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atBottom)) {
        return;
      }
    }

    const delta = isHorizontalGesture ? e.deltaX : e.deltaY;
    if (Math.abs(delta) < 28) return;

    const now = Date.now();
    if (now - wheelLockRef.current < 420) return;
    wheelLockRef.current = now;

    if (delta > 0 && safePageIndex < pagesLength - 1) {
      setCurrentPage(safePageIndex + 1);
    } else if (delta < 0 && safePageIndex > 0) {
      setCurrentPage(safePageIndex - 1);
    }
  };

  // Touch swipe pagination (strict horizontal dominance + ignored during drag or edit mode)
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (
      isEditMode ||
      activeDrag !== null ||
      e.touches.length !== 1 ||
      isGridInteractionBlockedByOverlay(e.target)
    ) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (
      !start ||
      isEditMode ||
      pagesLength <= 1 ||
      activeDrag !== null ||
      isGridInteractionBlockedByOverlay(e.target)
    ) {
      return;
    }
    const endTouch = e.changedTouches[0];
    if (!endTouch) return;
    const delta = resolveSwipePageDelta({
      startX: start.x,
      startY: start.y,
      endX: endTouch.clientX,
      endY: endTouch.clientY,
      isDragging: activeDrag !== null,
      pagesLength,
      currentPage: safePageIndex,
    });
    if (delta !== 0) {
      setCurrentPage(safePageIndex + delta);
    }
  };

  const handleEmptyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isEditMode) return;
    if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.gridCanvas === '1') {
      setEditMode(false);
    }
  };

  const handleEmptyContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey) {
      return;
    }
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, {
      type: 'desktop',
      pageIndex: safePageIndex,
    });
  };

  const scaledNameFontSize = Math.max(
    9,
    Math.min(36, Math.round(iconNameFontSize * resolveTextScaleFactor(textScale))),
  );
  const effectiveGapY = getEffectiveRowGap(iconGapY, iconShowName, scaledNameFontSize);

  // Hidden gracefully in minimal mode
  if (layoutMode === 'minimal') {
    return null;
  }

  const showDockToGridHint = activeDrag?.zone === 'dock' && items.length === 0;
  const insertOffsetPx = Math.max(4, Math.min(14, Math.round(iconGapX / 2)));

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Blank canvas click exits edit mode; keyboard Escape is handled globally
    <section
      ref={setCombinedSectionRef}
      data-desktop-grid={isFreeLayoutActive ? undefined : '1'}
      data-desktop-free-stage={isFreeLayoutActive ? '1' : undefined}
      data-progressive-scroll-root="1"
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onClick={handleEmptyClick}
      onContextMenu={handleEmptyContextMenu}
      className={`desktop-scrollbar relative z-10 mt-6 w-full flex-1 overflow-x-hidden px-[5%] pt-3 pb-32 transition-[opacity,filter] duration-200 ${
        isFreeLayoutActive ? 'overflow-y-hidden' : 'overflow-y-auto'
      }`}
    >
      {isFreeLayoutActive ? (
        <>
          {items.length === 0 ? (
            <div
              data-grid-canvas="1"
              data-empty-grid-card={showDockToGridHint ? undefined : '1'}
              className={`mx-auto mt-16 flex max-w-sm flex-col items-center justify-center rounded-2xl border px-6 py-10 text-center backdrop-blur-md transition-colors ${
                showDockToGridHint
                  ? 'border-sky-400/70 bg-sky-500/20 shadow-[0_0_24px_rgba(56,189,248,0.3)]'
                  : 'border-white/20 bg-white/15'
              }`}
              style={{ color: 'var(--desktop-text-color, #ffffff)' }}
            >
              <p className="text-sm font-medium">
                {showDockToGridHint ? '松手即可将 Dock 图标放到此页' : '这一页还没有图标'}
              </p>
              <p
                className="mt-1 text-xs"
                style={{
                  color: 'color-mix(in srgb, var(--desktop-text-color, #ffffff) 78%, transparent)',
                }}
              >
                当前为自由布局模式，添加的图标与小组件可拖放到屏幕任意位置
              </p>
              <button
                type="button"
                onClick={() => openModal('addIcon')}
                className="mt-4 flex items-center gap-1.5 rounded-full bg-[var(--p-c)] px-4 py-1.5 text-xs font-medium text-white shadow transition-colors hover:brightness-95"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加图标</span>
              </button>
            </div>
          ) : null}

          <FreeDesktopCanvas
            items={items}
            pageIndex={safePageIndex}
            isLayoutLocked={isPageLayoutLocked}
            isEditMode={isEditMode}
            selectedIdSet={selectedIdSet}
            activeSelectedIds={activeSelectedIds}
            onToggleSelect={isEditMode ? handleToggleSelect : undefined}
            onClearSelection={clearSelection}
            openFolderId={openFolderId}
            maxCols={availableCols}
          />
        </>
      ) : (
        <>
          {isPageFreeMode && isNarrowViewport && isEditMode && (
            <div className="mx-auto mb-3 flex w-fit items-center gap-1.5 rounded-full border border-white/25 bg-black/35 px-3 py-1 text-[11px] text-white/90 backdrop-blur-md">
              <LayoutGrid className="h-3 w-3 text-sky-300" />
              <span>窄屏下临时按网格排布，宽屏自由坐标已保留</span>
            </div>
          )}

          <SortableContext items={sortableIds} strategy={rectSortingStrategy}>
            {items.length === 0 ? (
              <div
                data-grid-canvas="1"
                data-empty-grid-card={showDockToGridHint ? undefined : '1'}
                className={`mx-auto mt-16 flex max-w-sm flex-col items-center justify-center rounded-2xl border px-6 py-10 text-center backdrop-blur-md transition-colors ${
                  showDockToGridHint
                    ? 'border-sky-400/70 bg-sky-500/20 shadow-[0_0_24px_rgba(56,189,248,0.3)]'
                    : 'border-white/20 bg-white/15'
                }`}
                style={{ color: 'var(--desktop-text-color, #ffffff)' }}
              >
                <p className="text-sm font-medium">
                  {showDockToGridHint ? '松手即可将 Dock 图标放到此页' : '这一页还没有图标'}
                </p>
                <p
                  className="mt-1 text-xs"
                  style={{
                    color:
                      'color-mix(in srgb, var(--desktop-text-color, #ffffff) 78%, transparent)',
                  }}
                >
                  右键空白处或点击下方按钮添加常用网站与小组件
                </p>
                <button
                  type="button"
                  onClick={() => openModal('addIcon')}
                  className="mt-4 flex items-center gap-1.5 rounded-full bg-[var(--p-c)] px-4 py-1.5 text-xs font-medium text-white shadow transition-colors hover:brightness-95"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>添加图标</span>
                </button>
              </div>
            ) : (
              <div
                key={page?.id ?? safePageIndex}
                data-grid-canvas="1"
                className="mx-auto grid max-w-full justify-center transition-opacity duration-300 ease-out"
                style={{
                  maxWidth: `${iconMaxWidth}px`,
                  gridAutoFlow: 'dense',
                  gridTemplateColumns: `repeat(auto-fill, minmax(0, ${iconSize}px))`,
                  gridAutoRows: `${iconSize}px`,
                  columnGap: `${iconGapX}px`,
                  rowGap: `${effectiveGapY}px`,
                }}
              >
                {renderedItems.map((item, idx) => (
                  <SortableTileWrapper
                    key={item.id}
                    item={item}
                    pageIndex={safePageIndex}
                    isMergeTarget={mergeTargetId === item.id}
                    mergeTargetLabel={mergeTargetId === item.id ? mergeTargetLabel : null}
                    insertSide={
                      insertionIndicator?.targetId === item.id ? insertionIndicator.placement : null
                    }
                    insertOffsetPx={insertOffsetPx}
                    isEditMode={isEditMode}
                    isSelected={selectedIdSet.has(item.id)}
                    onToggleSelect={isEditMode ? handleToggleSelect : undefined}
                    shortcutBadge={
                      altBadgesVisible && !openFolderId && idx < 9 ? idx + 1 : undefined
                    }
                    maxCols={availableCols}
                  />
                ))}
              </div>
            )}
          </SortableContext>

          {showLoadMoreSentinel && (
            <div ref={progressive.sentinelRef} className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={progressive.loadMore}
                className="cursor-pointer rounded-full border border-white/25 bg-black/22 px-4 py-1.5 text-xs backdrop-blur-md transition hover:bg-black/35"
                style={{
                  color: 'color-mix(in srgb, var(--desktop-text-color, #ffffff) 90%, transparent)',
                }}
              >
                已展示 {renderedItems.length} / {items.length} 项 · 向下滚动或点击加载更多
              </button>
            </div>
          )}
        </>
      )}

      {/* Unified Floating Edit-Mode & Batch Organization Toolbar */}
      {isEditMode && (
        <div
          data-testid="desktop-batch-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          role="toolbar"
          aria-label={t('topBar.editModeBarAria')}
          style={{
            bottom: showPageIndicator
              ? 'calc(var(--dots-bottom, 86px) + 40px)'
              : 'calc(var(--dots-bottom, 86px) + 4px)',
          }}
          className="animate-modal-in fixed left-1/2 z-40 flex max-w-[94vw] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-white/25 bg-zinc-900/88 px-3 py-1.5 text-xs text-white shadow-[0_12px_36px_rgba(0,0,0,0.42)] backdrop-blur-xl select-none"
        >
          {activeSelectedIds.length === 0 ? (
            <>
              <span
                title={t('topBar.editModeHint')}
                className="inline-flex items-center gap-1.5 px-1.5 font-medium text-white/92"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                <span>整理模式</span>
              </span>

              <span className="mx-0.5 h-4 w-px bg-white/20" />

              <button
                type="button"
                disabled={items.length === 0}
                onClick={selectAllOnCurrentPage}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span>全选本页</span>
              </button>

              {isPageFreeMode ? (
                <>
                  <button
                    type="button"
                    data-testid="toolbar-toggle-free-layout"
                    onClick={() => {
                      switchPageLayoutMode(safePageIndex, 'grid');
                      toast.info('已切换为网格布局（自由坐标已保留）');
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20"
                  >
                    <LayoutGrid className="h-3.5 w-3.5 text-sky-300" />
                    <span>切换网格布局</span>
                  </button>

                  <button
                    type="button"
                    data-testid="toolbar-toggle-free-lock"
                    onClick={() => {
                      const nextLocked = !isPageLayoutLocked;
                      setPageLayoutLocked(safePageIndex, nextLocked);
                      toast.info(nextLocked ? '已锁定本页自由布局' : '已解锁本页自由布局');
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 font-medium transition-colors ${
                      isPageLayoutLocked
                        ? 'bg-amber-500/25 text-amber-200 hover:bg-amber-500/35'
                        : 'bg-white/10 hover:bg-white/20'
                    }`}
                  >
                    {isPageLayoutLocked ? (
                      <Lock className="h-3.5 w-3.5" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5" />
                    )}
                    <span>{isPageLayoutLocked ? '已锁定位置' : '锁定位置'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="toolbar-align-free-grid"
                    disabled={items.length === 0}
                    onClick={() => {
                      const moved = alignPageFreeLayoutToGrid(safePageIndex);
                      if (moved === 0) {
                        toast.info('当前页卡片已全部对齐网格');
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Magnet className="h-3.5 w-3.5" />
                    <span>对齐网格</span>
                  </button>

                  <button
                    type="button"
                    data-testid="toolbar-reset-free-layout"
                    disabled={items.length === 0}
                    onClick={() => {
                      resetPageFreeLayoutToGrid(safePageIndex);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>按网格归位</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="toolbar-toggle-free-layout"
                    onClick={() => {
                      switchPageLayoutMode(safePageIndex, 'free');
                      toast.success('本页已切换为自由布局，任意拖动即可摆放');
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20"
                  >
                    <Move className="h-3.5 w-3.5 text-sky-300" />
                    <span>切换自由布局</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      sortCurrentPageItems('name');
                      toast.success('已按名称对本页排序');
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20"
                  >
                    <ArrowDownAZ className="h-3.5 w-3.5" />
                    <span>按名称排序</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      sortCurrentPageItems('type');
                      toast.success('已按类型对本页排序');
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>按类型排序</span>
                  </button>
                </>
              )}

              <span className="mx-0.5 h-4 w-px bg-white/20" />

              <button
                type="button"
                onClick={() => openModal('addIcon')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/14 px-2.5 py-1.5 font-medium text-white transition-colors hover:bg-white/24"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('common.add')}</span>
              </button>

              <button
                type="button"
                onClick={() => setEditMode(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-[var(--p-c)] px-3 py-1.5 font-semibold text-white shadow transition-all hover:brightness-95"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{t('topBar.editModeDone')} (Esc)</span>
              </button>
            </>
          ) : (
            <>
              <span className="px-1.5 font-semibold text-sky-300">
                已选 {activeSelectedIds.length} 项
                {isFreeLayoutActive && !isPageLayoutLocked && activeSelectedIds.length > 1
                  ? ' · 可整体拖动'
                  : ''}
              </span>

              {activeSelectedIds.length < items.length && (
                <button
                  type="button"
                  onClick={selectAllOnCurrentPage}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2 py-1.5 font-medium transition-colors hover:bg-white/20"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  <span>全选</span>
                </button>
              )}

              <button
                type="button"
                onClick={clearSelection}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/10 px-2 py-1.5 font-medium transition-colors hover:bg-white/20"
              >
                <X className="h-3.5 w-3.5" />
                <span>取消选择</span>
              </button>

              <span className="mx-0.5 h-4 w-px bg-white/20" />

              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setFolderMenuOpen(false);
                    setMoveMenuOpen((v) => !v);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/12 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20"
                >
                  <MoveRight className="h-3.5 w-3.5" />
                  <span>移动分页</span>
                </button>
                {moveMenuOpen && (
                  <div className="absolute bottom-full left-0 mb-2 min-w-[140px] rounded-xl border border-white/20 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur-xl">
                    {pages.map((p, pIdx) =>
                      pIdx === safePageIndex ? null : (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            const moved = batchMoveItems(activeSelectedIds, pIdx);
                            clearSelection();
                            if (moved > 0) toast.success(`已移动 ${moved} 项至「${p.name}」`);
                          }}
                          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-white/90 hover:bg-white/15"
                        >
                          <span className="truncate">{p.name}</span>
                          <span className="text-[10px] text-white/50">第 {pIdx + 1} 页</span>
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const newIdx = addPage();
                        const moved = batchMoveItems(activeSelectedIds, newIdx);
                        clearSelection();
                        if (moved > 0)
                          toast.success(`已移动 ${moved} 项至新建的第 ${newIdx + 1} 页`);
                      }}
                      className="mt-0.5 flex w-full cursor-pointer items-center gap-1 rounded-lg border-t border-white/10 px-2.5 py-1.5 text-left text-xs text-sky-300 hover:bg-white/15"
                    >
                      <Plus className="h-3 w-3" />
                      <span>移动到新分页</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  type="button"
                  disabled={selectedGroupableCount === 0 || batchTargetFolders.length === 0}
                  onClick={() => {
                    setMoveMenuOpen(false);
                    setFolderMenuOpen((v) => !v);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/12 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  <span>移入文件夹</span>
                </button>
                {folderMenuOpen && selectedGroupableCount > 0 && batchTargetFolders.length > 0 && (
                  <div className="mac-scrollbar absolute bottom-full left-0 mb-2 max-h-[220px] min-w-[168px] overflow-y-auto rounded-xl border border-white/20 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur-xl">
                    {batchTargetFolders.map((folder) => (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => {
                          const moved = batchMoveItemsToFolder(activeSelectedIds, folder.id);
                          if (moved > 0) {
                            clearSelection();
                          }
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-white/90 hover:bg-white/15"
                      >
                        <span className="truncate">{folder.name}</span>
                        <span className="shrink-0 text-[10px] text-white/50">
                          {folder.pageIndex === safePageIndex
                            ? `${folder.count} 项`
                            : folder.pageName}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={selectedGroupableCount < 2}
                onClick={() => {
                  const created = batchGroupIntoFolder(activeSelectedIds);
                  if (created) {
                    clearSelection();
                  } else {
                    toast.info('请至少选中 2 个非小组件图标');
                  }
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white/12 px-2.5 py-1.5 font-medium transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>合并文件夹</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  batchRemoveItems(activeSelectedIds);
                  clearSelection();
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-rose-500/80 px-2.5 py-1.5 font-medium text-white transition-colors hover:bg-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>批量删除</span>
              </button>

              <span className="mx-0.5 h-4 w-px bg-white/20" />

              <button
                type="button"
                onClick={() => setEditMode(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-[var(--p-c)] px-3 py-1.5 font-semibold text-white shadow transition-all hover:brightness-95"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{t('topBar.editModeDone')} (Esc)</span>
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
};
