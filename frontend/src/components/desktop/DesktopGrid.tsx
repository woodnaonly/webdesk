import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus } from 'lucide-react';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { getEffectiveRowGap, parseItemSize } from '@/utils/layout';
import { useActiveDrag, useDesktopGridDnd } from './DesktopDndCoordinator';
import { DesktopTile, isInteractiveKeyboardTarget } from './DesktopTile';

interface SortableTileWrapperProps {
  item: DesktopItem;
  pageIndex: number;
  isMergeTarget: boolean;
  isEditMode: boolean;
  shortcutBadge?: number;
  maxCols: number;
}

const SortableTileWrapper: React.FC<SortableTileWrapperProps> = memo(
  ({ item, pageIndex, isMergeTarget, isEditMode, shortcutBadge, maxCols }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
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

    const style: React.CSSProperties = {
      gridColumn: `span ${effectiveCols}`,
      gridRow: `span ${rows}`,
      maxWidth: '100%',
      transform: CSS.Translate.toString(transform),
      transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: isDragging ? 40 : isMergeTarget ? 25 : undefined,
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
      <DesktopTile
        item={item}
        pageIndex={pageIndex}
        isDragging={isDragging}
        isMergeTarget={isMergeTarget}
        shortcutBadge={shortcutBadge}
        maxCols={maxCols}
      />
    );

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
          className="relative flex items-start justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[#1890ff] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent hover:z-30"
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
        className="relative flex items-start justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[#1890ff] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent hover:z-30"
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
  const currentPage = useDesktopStore((s) => s.currentPage);
  const pagesLength = useDesktopStore((s) => s.pages.length);
  const page = useDesktopStore(
    (s) => s.pages[Math.max(0, Math.min(s.currentPage, Math.max(0, s.pages.length - 1)))],
  );
  const iconSize = useDesktopStore((s) => s.settings.icon.size);
  const iconGapX = useDesktopStore((s) => s.settings.icon.gapX);
  const iconGapY = useDesktopStore((s) => s.settings.icon.gapY);
  const iconMaxWidth = useDesktopStore((s) => s.settings.icon.maxWidth);
  const iconShowName = useDesktopStore((s) => s.settings.icon.showName);
  const iconNameFontSize = useDesktopStore((s) => s.settings.icon.nameFontSize);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const scrollSwitchPage = useDesktopStore((s) => s.settings.layout.scrollSwitchPage);
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);

  const openFolderId = useModalStore((s) => s.openFolderId);
  const highlightedItemId = useModalStore((s) => s.highlightedItemId);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const { mergeTargetId, centerHoverTargetId, altBadgesVisible } = useDesktopGridDnd();
  const activeDrag = useActiveDrag();

  const wheelLockRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [gridAvailableWidth, setGridAvailableWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.floor(window.innerWidth * 0.9) : 1200,
  );

  useEffect(() => {
    if (layoutMode === 'minimal') return;
    const updateWidth = () => {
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

  // Optional mouse-wheel page switching (respects vertical scroll inside overflowed grid)
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!scrollSwitchPage || pagesLength <= 1) return;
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

  // Touch swipe pagination (strict horizontal dominance + ignored during drag)
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (activeDrag !== null || e.touches.length !== 1) {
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
    if (!start || pagesLength <= 1 || activeDrag !== null) return;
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

  const effectiveGapY = getEffectiveRowGap(iconGapY, iconShowName, iconNameFontSize);

  // Hidden gracefully in minimal mode
  if (layoutMode === 'minimal') {
    return null;
  }

  const suppressSortTransform = mergeTargetId !== null || centerHoverTargetId !== null;
  const showDockToGridHint = activeDrag?.zone === 'dock' && items.length === 0;

  return (
    <section
      ref={setCombinedSectionRef}
      data-progressive-scroll-root="1"
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onClick={handleEmptyClick}
      onContextMenu={handleEmptyContextMenu}
      className="desktop-scrollbar relative z-10 mt-6 w-full flex-1 overflow-x-hidden overflow-y-auto px-[5%] pt-3 pb-32 transition-opacity duration-300"
    >
      <SortableContext items={sortableIds} strategy={rectSortingStrategy}>
        {items.length === 0 ? (
          <div
            data-grid-canvas="1"
            className={`mx-auto mt-16 flex max-w-sm flex-col items-center justify-center rounded-2xl border px-6 py-10 text-center text-white backdrop-blur-md transition-colors ${
              showDockToGridHint
                ? 'border-sky-400/70 bg-sky-500/20 shadow-[0_0_24px_rgba(56,189,248,0.3)]'
                : 'border-white/20 bg-white/15'
            }`}
          >
            <p className="text-sm font-medium">
              {showDockToGridHint ? '松手即可将 Dock 图标放到此页' : '这一页还没有图标'}
            </p>
            <p className="mt-1 text-xs text-white/75">
              右键空白处或点击下方按钮添加常用网站与小组件
            </p>
            <button
              type="button"
              onClick={() => openModal('addIcon')}
              className="mt-4 flex items-center gap-1.5 rounded-full bg-[#1890ff] px-4 py-1.5 text-xs font-medium text-white shadow transition-colors hover:bg-[#1677ff]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加图标</span>
            </button>
          </div>
        ) : (
          <div
            key={page?.id ?? safePageIndex}
            data-grid-canvas="1"
            data-suppress-sort={suppressSortTransform ? '1' : undefined}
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
                isEditMode={isEditMode}
                shortcutBadge={altBadgesVisible && !openFolderId && idx < 9 ? idx + 1 : undefined}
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
            className="cursor-pointer rounded-full border border-white/25 bg-black/22 px-4 py-1.5 text-xs text-white/85 backdrop-blur-md transition hover:bg-black/35 hover:text-white"
          >
            已展示 {renderedItems.length} / {items.length} 项 · 向下滚动或点击加载更多
          </button>
        </div>
      )}
    </section>
  );
};
