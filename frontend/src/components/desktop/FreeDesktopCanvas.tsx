import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { useAuthStore } from '@/store/useAuthStore';
import { useDesktopStore } from '@/store/useDesktopStore';
import type { DesktopItem } from '@/types';
import {
  type ResolvedFreeCardPlacement,
  type SnapObstacle,
  computeFreeGridLines,
  computeFreeGridMetrics,
  measureSystemKeepoutObstacles,
  resolvePageFreeDisplayPlacements,
} from '@/utils/freeLayout';
import {
  useActiveDrag,
  useDesktopFreeDnd,
  useDesktopGridDnd,
  useRegisterFreeStage,
} from './dnd/dndContexts';
import { DesktopTile, isInteractiveKeyboardTarget } from './DesktopTile';

interface FreeTileWrapperProps {
  item: DesktopItem;
  pageIndex: number;
  placement: ResolvedFreeCardPlacement;
  isLayoutLocked: boolean;
  isMergeTarget: boolean;
  mergeTargetLabel?: string | null;
  isEditMode: boolean;
  isSelected: boolean;
  isGroupDragged: boolean;
  onToggleSelect?: (itemId: string) => void;
  shortcutBadge?: number;
  maxCols: number;
}

const FreeTileWrapper: React.FC<FreeTileWrapperProps> = memo(
  ({
    item,
    pageIndex,
    placement,
    isLayoutLocked,
    isMergeTarget,
    mergeTargetLabel,
    isEditMode,
    isSelected,
    isGroupDragged,
    onToggleSelect,
    shortcutBadge,
    maxCols,
  }) => {
    const dndId = `free:${item.id}`;
    const {
      attributes,
      listeners,
      setNodeRef: setDragRef,
      isDragging,
    } = useDraggable({
      id: dndId,
      disabled: isLayoutLocked,
      data: {
        zone: 'free',
        itemId: item.id,
        item,
        pageIndex,
        startLeft: placement.left,
        startTop: placement.top,
        tileWidth: placement.metrics.width,
        tileBodyHeight: placement.metrics.height,
        tileTotalHeight: placement.metrics.totalHeight,
        hasExternalLabel: placement.metrics.hasExternalLabel,
      },
    });

    const { setNodeRef: setDropRef } = useDroppable({
      id: dndId,
      data: {
        zone: 'free',
        itemId: item.id,
        item,
        pageIndex,
      },
    });

    const setCombinedRef = useCallback(
      (node: HTMLDivElement | null) => {
        setDragRef(node);
        setDropRef(node);
      },
      [setDragRef, setDropRef],
    );

    const handleWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      listeners?.onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;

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

    const { role: _dndRole, tabIndex: dndTabIndex, ...restDraggableAttributes } = attributes;
    const isGroupWrapper = item.type === 'widget' || isEditMode;
    const effectiveDragging = isDragging || isGroupDragged;

    const style: React.CSSProperties = {
      left: `${placement.left}px`,
      top: `${placement.top}px`,
      zIndex: effectiveDragging ? 35 : isMergeTarget ? 28 : undefined,
    };

    const wrapperClassName = `pointer-events-auto absolute flex items-start justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-c)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent hover:z-20${
      isEditMode && !isLayoutLocked ? ' touch-none' : ''
    }`;

    const tileNode = (
      <DesktopTile
        item={item}
        pageIndex={pageIndex}
        isDragging={effectiveDragging}
        isMergeTarget={isMergeTarget}
        mergeTargetLabel={isMergeTarget ? mergeTargetLabel : null}
        isSelected={isSelected}
        onToggleSelect={onToggleSelect}
        shortcutBadge={shortcutBadge}
        maxCols={maxCols}
      />
    );

    if (isGroupWrapper) {
      return (
        <div
          ref={setCombinedRef}
          data-free-tile="1"
          data-free-tile-id={item.id}
          style={style}
          {...restDraggableAttributes}
          role="group"
          tabIndex={dndTabIndex}
          {...(isLayoutLocked ? {} : listeners)}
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
        ref={setCombinedRef}
        data-free-tile="1"
        data-free-tile-id={item.id}
        style={style}
        {...restDraggableAttributes}
        role="button"
        tabIndex={dndTabIndex}
        {...(isLayoutLocked ? {} : listeners)}
        aria-label={item.name}
        onKeyDown={handleWrapperKeyDown}
        className={wrapperClassName}
      >
        {tileNode}
      </div>
    );
  },
);

FreeTileWrapper.displayName = 'FreeTileWrapper';

export interface FreeDesktopCanvasProps {
  items: readonly DesktopItem[];
  pageIndex: number;
  isLayoutLocked: boolean;
  isEditMode: boolean;
  selectedIdSet: ReadonlySet<string>;
  activeSelectedIds: readonly string[];
  onToggleSelect?: (itemId: string) => void;
  onClearSelection: () => void;
  openFolderId: string | null;
  maxCols: number;
}

export const FreeDesktopCanvas: React.FC<FreeDesktopCanvasProps> = ({
  items,
  pageIndex,
  isLayoutLocked,
  isEditMode,
  selectedIdSet,
  activeSelectedIds,
  onToggleSelect,
  onClearSelection,
  openFolderId,
  maxCols,
}) => {
  const iconSettings = useDesktopStore((s) => s.settings.icon);
  const textScale = useDesktopStore((s) => s.settings.color?.textScale);
  const clockVisible = useDesktopStore((s) => s.settings.clock.visible);
  const clockZoneCount = useDesktopStore((s) => s.settings.clock.zones?.length ?? 0);
  const searchVisible = useDesktopStore((s) => s.settings.searchBar.visible);
  const searchHeight = useDesktopStore((s) => s.settings.searchBar.height);
  const dockVisible = useDesktopStore((s) => s.settings.dock.visible);
  const dockAutoHide = useDesktopStore((s) => s.settings.dock.autoHide);
  const dockCount = useDesktopStore((s) => s.dock.length);
  const showPageIndicator = useDesktopStore((s) => s.settings.layout.showPageIndicator);
  const freeSnapToGrid = useDesktopStore((s) => s.settings.layout.freeSnapToGrid !== false);
  const isPreviewMode = useDesktopStore((s) => s.isPreviewMode);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const iconRadius = iconSettings.borderRadius;

  const activeDrag = useActiveDrag();
  const { mergeTargetId, mergeTargetLabel, altBadgesVisible } = useDesktopGridDnd();
  const freeDragPreview = useDesktopFreeDnd();
  const registerFreeStage = useRegisterFreeStage();

  const [viewport, setViewport] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: Math.max(320, window.innerWidth), height: Math.max(320, window.innerHeight) }
      : { width: 1440, height: 900 },
  );
  const [systemObstacles, setSystemObstacles] = useState<SnapObstacle[]>([]);

  const measureObstacles = useCallback(() => {
    const next = measureSystemKeepoutObstacles();
    setSystemObstacles((prev) => {
      if (
        prev.length === next.length &&
        prev.every(
          (p, i) =>
            p.id === next[i].id &&
            p.left === next[i].left &&
            p.top === next[i].top &&
            p.width === next[i].width &&
            p.height === next[i].height,
        )
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const systemLayoutSig = `${pageIndex}|${clockVisible ? 1 : 0}|${clockZoneCount}|${searchVisible ? 1 : 0}|${searchHeight}|${dockVisible ? 1 : 0}|${dockAutoHide ? 1 : 0}|${dockCount}|${showPageIndicator ? 1 : 0}|${isPreviewMode ? 1 : 0}|${isAuthenticated ? 1 : 0}`;

  useEffect(() => {
    if (typeof window === 'undefined' || !systemLayoutSig) return;
    const syncViewportAndObstacles = () => {
      setViewport({
        width: Math.max(320, window.innerWidth),
        height: Math.max(320, window.innerHeight),
      });
      measureObstacles();
    };
    syncViewportAndObstacles();
    const rafId = window.requestAnimationFrame(measureObstacles);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        measureObstacles();
      });
      for (const el of document.querySelectorAll<HTMLElement>('[data-system-keepout]')) {
        observer.observe(el);
      }
    }

    window.addEventListener('resize', syncViewportAndObstacles, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', syncViewportAndObstacles);
    };
  }, [measureObstacles, systemLayoutSig]);

  const placements = useMemo(
    () =>
      resolvePageFreeDisplayPlacements({
        items,
        viewport,
        iconSettings,
        textScale,
        systemObstacles,
      }),
    [iconSettings, items, systemObstacles, textScale, viewport],
  );

  const placementById = useMemo(() => new Map(placements.map((p) => [p.id, p])), [placements]);

  const placementsRef = useRef(placements);
  placementsRef.current = placements;
  const selectedIdsRef = useRef(activeSelectedIds);
  selectedIdsRef.current = activeSelectedIds;
  const isLockedRef = useRef(isLayoutLocked);
  isLockedRef.current = isLayoutLocked;
  const clearSelectionRef = useRef(onClearSelection);
  clearSelectionRef.current = onClearSelection;

  useEffect(() => {
    registerFreeStage({
      isFreeLayoutActive: () => true,
      isLayoutLocked: () => isLockedRef.current,
      getPlacements: () => placementsRef.current,
      getSelectedIds: () => selectedIdsRef.current,
      clearSelection: () => clearSelectionRef.current(),
    });
    return () => {
      registerFreeStage(null);
    };
  }, [registerFreeStage]);

  const { setNodeRef: setFreeCanvasDropRef } = useDroppable({
    id: 'zone:free-canvas',
    data: {
      zone: 'free-canvas',
      pageIndex,
    },
  });

  const activeGroupDragIds = useMemo(() => {
    if (
      activeDrag?.zone === 'free' &&
      activeDrag.selectedIds &&
      activeDrag.selectedIds.length > 1
    ) {
      return new Set(activeDrag.selectedIds);
    }
    return null;
  }, [activeDrag]);

  const showFreeGridOverlay =
    freeSnapToGrid &&
    !freeDragPreview.snapBypassed &&
    activeDrag !== null &&
    (activeDrag.zone === 'free' || activeDrag.zone === 'dock' || activeDrag.zone === 'folder-item');

  const freeGridLines = useMemo(() => {
    if (!showFreeGridOverlay) return [];
    const metrics = computeFreeGridMetrics({
      viewport,
      iconSettings,
      textScale,
      systemObstacles,
    });
    return computeFreeGridLines(metrics);
  }, [iconSettings, showFreeGridOverlay, systemObstacles, textScale, viewport]);

  const previewRadius = Math.min(iconRadius, 22);

  return (
    <div
      ref={setFreeCanvasDropRef}
      data-desktop-grid="1"
      data-desktop-free-canvas="1"
      className="pointer-events-none fixed inset-0 z-[15] overflow-hidden transition-[opacity,filter] duration-200"
    >
      {/* Subtle full-viewport full/half grid guide overlay during active free drag */}
      {freeGridLines.length > 0 && (
        <div
          aria-hidden="true"
          data-testid="free-snap-grid-overlay"
          className="pointer-events-none absolute inset-0 z-10"
        >
          {freeGridLines.map((line, idx) => {
            const isFull = line.tier === 'full';
            if (line.axis === 'x') {
              return (
                <div
                  key={`grid-x-${line.pos}-${idx}`}
                  data-grid-tier={line.tier}
                  className={
                    isFull
                      ? 'absolute w-px bg-white/24 shadow-[0_0_1px_rgba(0,0,0,0.3)]'
                      : 'absolute w-px border-l border-dashed border-white/12'
                  }
                  style={{
                    left: `${line.pos}px`,
                    top: `${line.start}px`,
                    height: `${Math.max(0, line.end - line.start)}px`,
                  }}
                />
              );
            }
            return (
              <div
                key={`grid-y-${line.band ?? 'all'}-${line.pos}-${idx}`}
                data-grid-tier={line.tier}
                data-grid-band={line.band}
                className={
                  isFull
                    ? 'absolute h-px bg-white/24 shadow-[0_0_1px_rgba(0,0,0,0.3)]'
                    : 'absolute h-px border-t border-dashed border-white/12'
                }
                style={{
                  top: `${line.pos}px`,
                  left: `${line.start}px`,
                  width: `${Math.max(0, line.end - line.start)}px`,
                }}
              />
            );
          })}
        </div>
      )}
      {/* Magnetic alignment guide lines during active free drag */}
      {freeDragPreview.guides.length > 0 && (
        <div
          aria-hidden="true"
          data-testid="free-snap-guides"
          className="pointer-events-none absolute inset-0 z-30"
        >
          {freeDragPreview.guides.map((guide, idx) => {
            const colorClass =
              guide.kind === 'gap'
                ? 'bg-emerald-400/90 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                : guide.kind === 'center'
                  ? 'bg-indigo-400/90 shadow-[0_0_8px_rgba(129,140,248,0.9)]'
                  : 'bg-sky-400/90 shadow-[0_0_8px_rgba(56,189,248,0.9)]';

            if (guide.axis === 'x') {
              return (
                <div
                  key={`gx-${guide.pos}-${idx}`}
                  className={`absolute w-[1.5px] ${colorClass}`}
                  style={{
                    left: `${guide.pos}px`,
                    top: `${guide.start}px`,
                    height: `${Math.max(0, guide.end - guide.start)}px`,
                  }}
                />
              );
            }
            return (
              <div
                key={`gy-${guide.pos}-${idx}`}
                className={`absolute h-[1.5px] ${colorClass}`}
                style={{
                  top: `${guide.pos}px`,
                  left: `${guide.start}px`,
                  width: `${Math.max(0, guide.end - guide.start)}px`,
                }}
              />
            );
          })}
        </div>
      )}

      {/* Single-card drop target preview ghost */}
      {freeDragPreview.ghostRect && (
        <div
          aria-hidden="true"
          data-testid="free-drop-ghost"
          className={`pointer-events-none absolute z-25 border-2 border-dashed transition-[left,top] duration-75 ${
            freeDragPreview.ghostRect.nudged
              ? 'border-amber-300/90 bg-amber-400/15 shadow-[0_0_20px_rgba(251,191,36,0.3)]'
              : 'border-sky-300/85 bg-sky-400/12 shadow-[0_0_18px_rgba(56,189,248,0.28)]'
          }`}
          style={{
            left: `${freeDragPreview.ghostRect.left}px`,
            top: `${freeDragPreview.ghostRect.top}px`,
            width: `${freeDragPreview.ghostRect.width}px`,
            height: `${freeDragPreview.ghostRect.height}px`,
            borderRadius: `${previewRadius}px`,
          }}
        >
          {freeDragPreview.ghostRect.nudged && (
            <span className="absolute -top-6 left-1/2 -translate-x-1/2 rounded-full bg-zinc-900/90 px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-amber-200 shadow-md">
              自动避让防重叠
            </span>
          )}
        </div>
      )}

      {/* Multi-select batch drag drop target preview ghosts */}
      {freeDragPreview.groupPreviewRects &&
        Object.entries(freeDragPreview.groupPreviewRects).map(([id, rect]) => (
          <div
            key={`ghost-${id}`}
            aria-hidden="true"
            data-testid={`free-group-ghost-${id}`}
            className={`pointer-events-none absolute z-25 border-2 border-dashed transition-[left,top] duration-75 ${
              rect.nudged
                ? 'border-amber-300/90 bg-amber-400/15'
                : 'border-sky-300/85 bg-sky-400/12'
            }`}
            style={{
              left: `${rect.left}px`,
              top: `${rect.top}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
              borderRadius: `${previewRadius}px`,
            }}
          />
        ))}

      {/* Alt snap-bypass status badge */}
      {freeDragPreview.snapBypassed && activeDrag?.zone === 'free' && (
        <div
          aria-hidden="true"
          className="animate-modal-in pointer-events-none fixed top-3 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/25 bg-zinc-900/88 px-3 py-1 text-[11px] font-medium text-white/95 shadow-lg backdrop-blur-md"
        >
          {freeSnapToGrid
            ? '已临时关闭网格与磁吸对齐（松开 Alt 恢复）'
            : '已临时关闭磁吸对齐（松开 Alt 恢复）'}
        </div>
      )}

      {/* Freely positioned desktop cards */}
      {items.map((item, idx) => {
        const placement = placementById.get(item.id);
        if (!placement) return null;
        return (
          <FreeTileWrapper
            key={item.id}
            item={item}
            pageIndex={pageIndex}
            placement={placement}
            isLayoutLocked={isLayoutLocked}
            isMergeTarget={mergeTargetId === item.id}
            mergeTargetLabel={mergeTargetId === item.id ? mergeTargetLabel : null}
            isEditMode={isEditMode}
            isSelected={selectedIdSet.has(item.id)}
            isGroupDragged={Boolean(activeGroupDragIds?.has(item.id))}
            onToggleSelect={isEditMode ? onToggleSelect : undefined}
            shortcutBadge={altBadgesVisible && !openFolderId && idx < 9 ? idx + 1 : undefined}
            maxCols={maxCols}
          />
        );
      })}
    </div>
  );
};
