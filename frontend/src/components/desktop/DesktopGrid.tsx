import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type ClientRect,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem } from '@/types';
import { getEffectiveRowGap, parseItemSize } from '@/utils/layout';
import { DesktopTile } from './DesktopTile';
import { toast } from './ToastContainer';

interface SortableTileWrapperProps {
  item: DesktopItem;
  pageIndex: number;
  isMergeTarget: boolean;
  suppressSortTransform: boolean;
}

const SortableTileWrapper: React.FC<SortableTileWrapperProps> = React.memo(
  ({ item, pageIndex, isMergeTarget, suppressSortTransform }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: item.id,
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
        />
      </div>
    );
  },
);

SortableTileWrapper.displayName = 'SortableTileWrapper';

/** Prefer exact pointer hit on mixed multi-size grid tiles, falling back to closestCenter */
const multiSizeCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  if (pointerHits.length > 0) {
    return pointerHits;
  }
  return closestCenter(args);
};

function getActivatorCoords(ev: Event | null | undefined): { x: number; y: number } | null {
  if (!ev) return null;
  if ('clientX' in ev && typeof (ev as MouseEvent).clientX === 'number') {
    const m = ev as MouseEvent;
    return { x: m.clientX, y: m.clientY };
  }
  if ('touches' in ev && (ev as TouchEvent).touches?.length > 0) {
    const t = (ev as TouchEvent).touches[0];
    return { x: t.clientX, y: t.clientY };
  }
  return null;
}

/**
 * Determine whether the pointer (or dragged tile center) is hovering inside
 * the inner core of `overRect` (intent to merge into folder) rather than
 * sweeping across outer edges (intent to reorder grid tiles).
 */
function isInMergeCenterCore(
  point: { x: number; y: number } | null,
  activeRect: ClientRect | null,
  overRect: ClientRect,
  isTargetFolder: boolean,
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

  // Existing folders accept a slightly wider drop core; two icons require deliberate center dwell
  const threshold = isTargetFolder ? 0.68 : 0.54;
  return relX <= threshold && relY <= threshold;
}

function isMergeableItemType(type: DesktopItem['type']): boolean {
  return type === 'link' || type === 'system' || type === 'tool';
}

export const DesktopGrid: React.FC = () => {
  const pages = useDesktopStore((s) => s.pages);
  const currentPage = useDesktopStore((s) => s.currentPage);
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const layoutSettings = useDesktopStore((s) => s.settings.layout);

  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const reorderItems = useDesktopStore((s) => s.reorderItems);
  const mergeItemsIntoFolder = useDesktopStore((s) => s.mergeItemsIntoFolder);

  const openContextMenu = useModalStore((s) => s.openContextMenu);
  const closeContextMenu = useModalStore((s) => s.closeContextMenu);
  const openModal = useModalStore((s) => s.openModal);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);

  const dragOriginPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverCandidateRef = useRef<string | null>(null);
  const mergeTimerRef = useRef<number | null>(null);
  const wheelLockRef = useRef<number>(0);
  const touchStartXRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const safePageIndex = Math.max(0, Math.min(currentPage, Math.max(0, pages.length - 1)));
  const page = pages[safePageIndex];
  const items = page?.items ?? [];

  const itemIds = useMemo(() => items.map((it) => it.id), [items]);
  const itemsById = useMemo(() => {
    const map = new Map<string, DesktopItem>();
    for (const it of items) {
      map.set(it.id, it);
    }
    return map;
  }, [items]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
  );

  const clearMergeTimer = useCallback(() => {
    if (mergeTimerRef.current !== null) {
      window.clearTimeout(mergeTimerRef.current);
      mergeTimerRef.current = null;
    }
    hoverCandidateRef.current = null;
  }, []);

  useEffect(() => {
    return () => clearMergeTimer();
  }, [clearMergeTimer]);

  const activeItem = useMemo(
    () => (activeId ? itemsById.get(activeId) ?? null : null),
    [activeId, itemsById],
  );

  const canMerge = useCallback(
    (source: DesktopItem | undefined, target: DesktopItem | undefined): boolean => {
      if (!source || !target) return false;
      if (source.id === target.id) return false;
      // Only link / system / tool can be placed into folders; folders & widgets cannot
      if (!isMergeableItemType(source.type)) return false;
      if (target.type === 'widget') return false;
      if (target.type === 'folder') return true;
      return isMergeableItemType(target.type);
    },
    [],
  );

  const evaluateMergeIntent = useCallback(
    (event: DragOverEvent | DragMoveEvent) => {
      const over = event.over;
      const overId = over ? String(over.id) : null;
      const srcId = String(event.active.id);

      if (!over || !overId || overId === srcId) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const source = itemsById.get(srcId);
      const target = itemsById.get(overId);

      if (!canMerge(source, target)) {
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      const currentPointer = dragOriginPointerRef.current
        ? {
            x: dragOriginPointerRef.current.x + event.delta.x,
            y: dragOriginPointerRef.current.y + event.delta.y,
          }
        : null;

      const inCenterCore = isInMergeCenterCore(
        currentPointer,
        event.active.rect.current.translated,
        over.rect,
        target?.type === 'folder',
      );

      if (!inCenterCore) {
        // Pointer is in outer edge zone -> user is reordering, not merging
        clearMergeTimer();
        setMergeTargetId((prev) => (prev !== null ? null : prev));
        return;
      }

      if (hoverCandidateRef.current === overId) {
        return;
      }

      clearMergeTimer();
      hoverCandidateRef.current = overId;
      setMergeTargetId((prev) => (prev !== null ? null : prev));

      // Faster dwell when dropping onto an existing folder; deliberate center dwell to merge two icons
      const dwellMs = target?.type === 'folder' ? 200 : 480;
      mergeTimerRef.current = window.setTimeout(() => {
        if (hoverCandidateRef.current === overId) {
          setMergeTargetId(overId);
        }
      }, dwellMs);
    },
    [canMerge, clearMergeTimer, itemsById],
  );

  const handleDragStart = (event: DragStartEvent) => {
    closeContextMenu();
    dragOriginPointerRef.current = getActivatorCoords(event.activatorEvent);
    setActiveId(String(event.active.id));
    setMergeTargetId(null);
    clearMergeTimer();
  };

  const handleDragMove = (event: DragMoveEvent) => {
    evaluateMergeIntent(event);
  };

  const handleDragOver = (event: DragOverEvent) => {
    evaluateMergeIntent(event);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const srcId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    const confirmedMergeTarget = mergeTargetId;

    clearMergeTimer();
    dragOriginPointerRef.current = null;
    setActiveId(null);
    setMergeTargetId(null);

    if (!overId || srcId === overId) return;

    const source = itemsById.get(srcId);
    const target = itemsById.get(overId);

    // If dwell-merge was armed on this target, merge into folder!
    if (confirmedMergeTarget && confirmedMergeTarget === overId && canMerge(source, target)) {
      mergeItemsIntoFolder(safePageIndex, srcId, overId, '新建文件夹');
      toast.success(
        target?.type === 'folder'
          ? `已移入「${target.name}」`
          : '已合并为「新建文件夹」',
      );
      return;
    }

    const fromIndex = items.findIndex((i) => i.id === srcId);
    const toIndex = items.findIndex((i) => i.id === overId);
    if (fromIndex !== -1 && toIndex !== -1 && fromIndex !== toIndex) {
      reorderItems(safePageIndex, fromIndex, toIndex);
    }
  };

  const handleDragCancel = () => {
    clearMergeTimer();
    dragOriginPointerRef.current = null;
    setActiveId(null);
    setMergeTargetId(null);
  };

  // Optional mouse-wheel page switching (respects vertical scroll inside overflowed grid)
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!layoutSettings.scrollSwitchPage || pages.length <= 1) return;
    const el = scrollContainerRef.current;
    const isHorizontalGesture = Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 24;
    const canScrollVertically = el ? el.scrollHeight > el.clientHeight + 6 : false;

    if (!isHorizontalGesture && canScrollVertically) {
      // Only switch pages at scroll edges or on deliberate horizontal wheel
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

  const handleEmptyContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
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

  const hasActiveMergeTarget = mergeTargetId !== null;

  return (
    <section
      ref={scrollContainerRef}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onContextMenu={handleEmptyContextMenu}
      className="desktop-scrollbar relative z-10 mt-6 w-full flex-1 overflow-y-auto px-[5%] pt-3 pb-32 transition-opacity duration-300"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={multiSizeCollisionDetection}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={itemIds} strategy={rectSortingStrategy}>
          {items.length === 0 ? (
            <div className="mx-auto mt-16 flex max-w-sm flex-col items-center justify-center rounded-2xl border border-white/20 bg-white/15 px-6 py-10 text-center text-white backdrop-blur-md">
              <p className="text-sm font-medium">这一页还没有图标</p>
              <p className="mt-1 text-xs text-white/75">右键空白处或点击下方按钮添加常用网站与小组件</p>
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
              {items.map((item) => (
                <SortableTileWrapper
                  key={item.id}
                  item={item}
                  pageIndex={safePageIndex}
                  isMergeTarget={mergeTargetId === item.id}
                  suppressSortTransform={hasActiveMergeTarget}
                />
              ))}
            </div>
          )}
        </SortableContext>

        <DragOverlay dropAnimation={{ duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}>
          {activeItem ? (
            <div className="pointer-events-none scale-105 opacity-95 drop-shadow-2xl">
              <DesktopTile item={activeItem} pageIndex={safePageIndex} isOverlay />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </section>
  );
};
