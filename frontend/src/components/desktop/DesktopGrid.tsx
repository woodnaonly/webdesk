import React, { useMemo, useRef } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { getEffectiveRowGap, parseItemSize } from '@/utils/layout';
import { useDesktopDnd } from './DesktopDndCoordinator';
import { DesktopTile } from './DesktopTile';

interface SortableTileWrapperProps {
  item: DesktopItem;
  pageIndex: number;
  isMergeTarget: boolean;
  suppressSortTransform: boolean;
  shortcutBadge?: number;
}

const SortableTileWrapper: React.FC<SortableTileWrapperProps> = React.memo(
  ({ item, pageIndex, isMergeTarget, suppressSortTransform, shortcutBadge }) => {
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
    const effectiveTransform = suppressSortTransform ? null : transform;

    const style: React.CSSProperties = {
      gridColumn: `span ${cols}`,
      gridRow: `span ${rows}`,
      transform: CSS.Translate.toString(effectiveTransform),
      transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: isDragging ? 40 : isMergeTarget ? 25 : undefined,
    };

    return (
      <div
        ref={setNodeRef}
        style={style}
        {...attributes}
        {...listeners}
        className="relative flex items-start justify-center outline-none hover:z-30"
      >
        <DesktopTile
          item={item}
          pageIndex={pageIndex}
          isDragging={isDragging}
          isMergeTarget={isMergeTarget}
          shortcutBadge={shortcutBadge}
        />
      </div>
    );
  },
);

SortableTileWrapper.displayName = 'SortableTileWrapper';

export const DesktopGrid: React.FC = () => {
  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const layoutSettings = useDesktopStore((s) => s.settings.layout);
  const isEditMode = useDesktopStore((s) => s.isEditMode);
  const setEditMode = useDesktopStore((s) => s.setEditMode);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);

  const openFolderId = useModalStore((s) => s.openFolderId);
  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const { mergeTargetId, centerHoverTargetId, altBadgesVisible, activeDrag } = useDesktopDnd();

  const wheelLockRef = useRef<number>(0);
  const touchStartXRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const safePageIndex = Math.max(0, Math.min(currentPage, Math.max(0, pages.length - 1)));
  const page = pages[safePageIndex];
  const items = page?.items ?? [];

  const sortableIds = useMemo(() => items.map((it) => `grid:${it.id}`), [items]);

  const { setNodeRef: setGridStageDropRef } = useDroppable({
    id: 'zone:grid-stage',
    data: {
      zone: 'grid-stage',
      pageIndex: safePageIndex,
    },
  });

  const setCombinedSectionRef = (node: HTMLDivElement | null) => {
    scrollContainerRef.current = node;
    setGridStageDropRef(node);
  };

  // Optional mouse-wheel page switching (respects vertical scroll inside overflowed grid)
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!layoutSettings.scrollSwitchPage || pages.length <= 1) return;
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

    if (delta > 0 && safePageIndex < pages.length - 1) {
      setCurrentPage(safePageIndex + 1);
    } else if (delta < 0 && safePageIndex > 0) {
      setCurrentPage(safePageIndex - 1);
    }
  };

  // Touch swipe pagination
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartXRef.current === null || pages.length <= 1) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
    const diff = touchStartXRef.current - endX;
    touchStartXRef.current = null;
    if (Math.abs(diff) < 60) return;
    if (diff > 0 && safePageIndex < pages.length - 1) {
      setCurrentPage(safePageIndex + 1);
    } else if (diff < 0 && safePageIndex > 0) {
      setCurrentPage(safePageIndex - 1);
    }
  };

  const handleEmptyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isEditMode) return;
    // Exit edit mode when clicking empty desktop canvas (outside tiles)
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

  const effectiveGapY = getEffectiveRowGap(
    iconSettings.gapY,
    iconSettings.showName,
    iconSettings.nameFontSize,
  );

  // Hidden gracefully in minimal mode
  if (layoutSettings.mode === 'minimal') {
    return null;
  }

  const suppressSortTransform = mergeTargetId !== null || centerHoverTargetId !== null;
  const showDockToGridHint = activeDrag?.zone === 'dock' && items.length === 0;

  return (
    <section
      ref={setCombinedSectionRef}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={handleEmptyClick}
      onContextMenu={handleEmptyContextMenu}
      className="desktop-scrollbar relative z-10 mt-6 w-full flex-1 overflow-y-auto px-[5%] pt-3 pb-32 transition-opacity duration-300"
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
            className="mx-auto grid justify-center transition-all duration-300 ease-out"
            style={{
              maxWidth: `${iconSettings.maxWidth}px`,
              gridAutoFlow: 'dense',
              gridTemplateColumns: `repeat(auto-fill, ${iconSettings.size}px)`,
              gridAutoRows: `${iconSettings.size}px`,
              columnGap: `${iconSettings.gapX}px`,
              rowGap: `${effectiveGapY}px`,
            }}
          >
            {items.map((item, idx) => (
              <SortableTileWrapper
                key={item.id}
                item={item}
                pageIndex={safePageIndex}
                isMergeTarget={mergeTargetId === item.id}
                suppressSortTransform={suppressSortTransform}
                shortcutBadge={
                  altBadgesVisible && !openFolderId && idx < 9 ? idx + 1 : undefined
                }
              />
            ))}
          </div>
        )}
      </SortableContext>
    </section>
  );
};
