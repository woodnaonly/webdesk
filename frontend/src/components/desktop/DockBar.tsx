import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DockItem } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { openUrl } from '@/utils/layout';
import { useActiveDrag, useDesktopOverlayDnd } from './dnd/dndContexts';
import { TileIconVisual, triggerSystemAction } from './TileVisual';

interface DockTooltipState {
  label: string;
  x: number;
  y: number;
}

interface SortableDockItemProps {
  item: DockItem;
  index: number;
  iconSize: number;
  iconRadius: number;
  showLabels: boolean;
  openInNewTab: boolean;
  onContextMenu: (e: React.MouseEvent, item: DockItem) => void;
  onTooltipChange: (tooltip: DockTooltipState | null) => void;
}

const SortableDockItem: React.FC<SortableDockItemProps> = React.memo(
  ({
    item,
    index,
    iconSize,
    iconRadius,
    showLabels,
    openInNewTab,
    onContextMenu,
    onTooltipChange,
  }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: `dock:${item.id}`,
      data: {
        zone: 'dock',
        itemId: item.id,
        dockItem: item,
        index,
      },
    });

    const isHighlighted = useModalStore((s) => s.highlightedItemId === item.id);
    const buttonRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
      if (isDragging) {
        onTooltipChange(null);
      }
    }, [isDragging, onTooltipChange]);

    const showTooltipForButton = useCallback(() => {
      if (showLabels || isDragging || !buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      onTooltipChange({
        label: item.name,
        x: rect.left + rect.width / 2,
        y: rect.top - 10,
      });
    }, [isDragging, item.name, onTooltipChange, showLabels]);

    const hideTooltip = useCallback(() => {
      onTooltipChange(null);
    }, [onTooltipChange]);

    const style: React.CSSProperties = {
      transform: CSS.Transform.toString(transform),
      transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
      zIndex: isDragging ? 50 : undefined,
    };

    const handleClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      onTooltipChange(null);
      if (item.type === 'system' || item.type === 'tool') {
        triggerSystemAction(item.action);
        return;
      }
      if (item.url) {
        openUrl(item.url, openInNewTab);
      }
    };

    // Strip role="button" from dnd-kit attributes since we apply them directly to a native <button>
    const { role: _dndRole, ...buttonDndAttributes } = attributes;

    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`group relative flex shrink-0 flex-col items-center select-none ${
          isDragging ? 'opacity-40' : ''
        }`}
      >
        <button
          ref={buttonRef}
          type="button"
          {...buttonDndAttributes}
          {...listeners}
          aria-label={item.name}
          onClick={handleClick}
          onMouseEnter={showTooltipForButton}
          onMouseLeave={hideTooltip}
          onFocus={showTooltipForButton}
          onBlur={hideTooltip}
          onContextMenu={(e) => {
            onTooltipChange(null);
            onContextMenu(e, item);
          }}
          className={`flex cursor-pointer flex-col items-center rounded-[inherit] outline-none transition-transform duration-150 ease-out hover:-translate-y-1.5 hover:scale-110 active:scale-95 focus-visible:ring-2 focus-visible:ring-[var(--p-c)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent ${
            isHighlighted ? 'tile-highlight-pulse' : ''
          }`}
          style={{ borderRadius: iconRadius }}
        >
          <TileIconVisual
            id={item.id}
            type={item.type}
            name={item.name}
            url={item.url}
            icon={resolveAssetUrl(item.icon)}
            iconText={item.iconText}
            bgColor={item.bgColor}
            action={item.action}
            size={iconSize}
            borderRadius={iconRadius}
          />
          {showLabels && (
            <span
              className="tile-label-shadow mt-1 max-w-[64px] truncate text-[10px] leading-tight"
              style={{ color: 'var(--desktop-text-color, #ffffff)' }}
            >
              {item.name}
            </span>
          )}
        </button>
      </div>
    );
  },
);

SortableDockItem.displayName = 'SortableDockItem';

export const DockBar: React.FC = () => {
  const dock = useDesktopStore((s) => s.dock);
  const dockSettings = useDesktopStore((s) => s.settings.dock);
  const iconRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const activeDrag = useActiveDrag();
  const { isDockDropActive } = useDesktopOverlayDnd();
  const [hovered, setHovered] = useState(false);
  const [tooltip, setTooltip] = useState<DockTooltipState | null>(null);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 639px)').matches
      : false,
  );
  const dockContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsNarrowViewport(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // Dismiss touch-revealed autoHide dock when tapping outside
  useEffect(() => {
    if (!dockSettings.autoHide || !hovered) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      if (dockContainerRef.current && !dockContainerRef.current.contains(e.target as Node)) {
        setHovered(false);
        setTooltip(null);
      }
    };
    document.addEventListener('pointerdown', onOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', onOutsidePointerDown);
  }, [dockSettings.autoHide, hovered]);

  const { setNodeRef: setDockDropRef } = useDroppable({
    id: 'zone:dock-bar',
    data: { zone: 'dock-bar' },
  });

  const isDraggingDockCompatible =
    Boolean(activeDrag?.canMoveToDock) && activeDrag?.zone !== 'dock';
  const isDraggingFromDock = activeDrag?.zone === 'dock';

  // Place vertical divider before the first system/tool item when preceded by links
  const dividerIndex = useMemo(() => {
    if (!dockSettings.showDivider) return -1;
    const firstSystemIdx = dock.findIndex((d) => d.type === 'system' || d.type === 'tool');
    if (firstSystemIdx <= 0) return -1;
    const hasLinkBefore = dock.slice(0, firstSystemIdx).some((d) => d.type === 'link');
    return hasLinkBefore ? firstSystemIdx : -1;
  }, [dock, dockSettings.showDivider]);

  const dockSortableIds = useMemo(() => dock.map((d) => `dock:${d.id}`), [dock]);

  const handleDockContextMenu = useCallback(
    (e: React.MouseEvent, item: DockItem) => {
      if (e.altKey || e.ctrlKey) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, {
        type: 'dock',
        item,
      });
    },
    [openContextMenu],
  );

  if (!dockSettings.visible || (dock.length === 0 && !isDraggingDockCompatible)) {
    return null;
  }

  const dockOpacity = Math.max(0, Math.min(1, dockSettings.opacity));
  const dockBg = `rgba(var(--dock-bg-rgb), ${dockOpacity})`;

  const effectiveIconSize = isNarrowViewport
    ? Math.min(dockSettings.iconSize, 42)
    : dockSettings.iconSize;
  const dockIconRadius = Math.max(8, Math.round((iconRadius / 64) * effectiveIconSize));

  const isRevealed =
    !dockSettings.autoHide || hovered || isDraggingDockCompatible || isDraggingFromDock;

  return (
    <>
      {/* Bottom trigger strip & subtle touch handle when autoHide is active */}
      {dockSettings.autoHide && !isRevealed && (
        <div
          onMouseEnter={() => setHovered(true)}
          onPointerDown={() => setHovered(true)}
          onTouchStart={() => setHovered(true)}
          className="fixed right-0 bottom-0 left-0 z-30 flex h-5 items-end justify-center pb-[max(0.25rem,env(safe-area-inset-bottom))]"
        >
          <button
            type="button"
            aria-label="显示 Dock 栏"
            onClick={() => setHovered(true)}
            className="h-1 w-14 rounded-full bg-white/35 transition-colors hover:bg-white/60"
          />
        </div>
      )}

      <div
        ref={dockContainerRef}
        data-system-keepout="dock"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => {
          setHovered(false);
          setTooltip(null);
        }}
        className="fixed bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 z-30 max-w-[calc(100vw-1rem)] transition-transform duration-200 ease-out"
        style={{
          transform: `translate(-50%, ${isRevealed ? '0' : 'calc(100% + 16px)'})`,
        }}
      >
        <SortableContext items={dockSortableIds} strategy={horizontalListSortingStrategy}>
          <div ref={setDockDropRef} className="relative pt-3 -mt-3">
            {/* Visual frosted-glass Dock surface seated beneath the 12px hover headroom */}
            <div
              aria-hidden="true"
              className={`glass-dock pointer-events-none absolute inset-x-0 top-3 bottom-0 rounded-[16px] transition-all duration-150 ${
                isDockDropActive
                  ? 'scale-[1.03] ring-2 ring-sky-400 shadow-[0_0_24px_rgba(56,189,248,0.45)]'
                  : ''
              }`}
              style={{ backgroundColor: dockBg }}
            />

            {/* Scrollable track with transparent top padding so lifted/scaled icons are never clipped */}
            <div
              onScroll={() => setTooltip(null)}
              className="desktop-scrollbar relative flex max-w-[95vw] items-center gap-2 overflow-x-auto overscroll-x-contain rounded-[16px] px-2 pt-[18px] pb-1.5 -mt-3 sm:gap-3.5 sm:px-3 sm:pt-[20px] sm:pb-2"
              style={{
                minHeight: `${effectiveIconSize + (isNarrowViewport ? 24 : 28)}px`,
                minWidth: dock.length === 0 ? `${effectiveIconSize + 48}px` : undefined,
              }}
            >
              {dock.length === 0 ? (
                <span
                  className="px-3 text-xs font-medium"
                  style={{
                    color:
                      'color-mix(in srgb, var(--desktop-text-color, #ffffff) 85%, transparent)',
                  }}
                >
                  拖入此处固定到 Dock
                </span>
              ) : (
                dock.map((item, idx) => (
                  <React.Fragment key={item.id}>
                    {idx === dividerIndex && (
                      <div
                        className="mx-0.5 w-px shrink-0 self-stretch rounded-full bg-white/35"
                        style={{ marginBlock: '6px' }}
                      />
                    )}
                    <SortableDockItem
                      item={item}
                      index={idx}
                      iconSize={effectiveIconSize}
                      iconRadius={dockIconRadius}
                      showLabels={dockSettings.showLabels}
                      openInNewTab={openInNewTab}
                      onContextMenu={handleDockContextMenu}
                      onTooltipChange={setTooltip}
                    />
                  </React.Fragment>
                ))
              )}
            </div>
          </div>
        </SortableContext>
      </div>

      {/* Floating Dock Tooltip rendered via Portal to escape overflow-x-auto clipping */}
      {tooltip &&
        !dockSettings.showLabels &&
        !activeDrag &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-[10px] border border-white/40 bg-[#eee5e6]/90 px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-[#222] shadow-md backdrop-blur-xl dark:border-white/15 dark:bg-zinc-900/90 dark:text-zinc-100"
            style={{
              left: `${tooltip.x}px`,
              top: `${tooltip.y}px`,
            }}
          >
            {tooltip.label}
          </div>,
          document.body,
        )}
    </>
  );
};
