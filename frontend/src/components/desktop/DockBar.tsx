import React, { useMemo, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DockItem } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { openUrl } from '@/utils/layout';
import { TileIconVisual, triggerSystemAction } from './TileVisual';

interface SortableDockItemProps {
  item: DockItem;
  iconSize: number;
  iconRadius: number;
  showLabels: boolean;
  openInNewTab: boolean;
  onContextMenu: (e: React.MouseEvent, item: DockItem) => void;
}

const SortableDockItem: React.FC<SortableDockItemProps> = ({
  item,
  iconSize,
  iconRadius,
  showLabels,
  openInNewTab,
  onContextMenu,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? 'transform 150ms cubic-bezier(0.4, 0, 0.2, 1)',
    zIndex: isDragging ? 50 : undefined,
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (item.type === 'system' || item.type === 'tool') {
      triggerSystemAction(item.action);
      return;
    }
    if (item.url) {
      openUrl(item.url, openInNewTab);
    }
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={`group relative flex flex-col items-center outline-none select-none ${
        isDragging ? 'opacity-60' : ''
      }`}
    >
      {/* Hover Tooltip (macOS style frosted bubble) */}
      {!showLabels && !isDragging && (
        <div
          className="pointer-events-none absolute -top-9 left-1/2 z-40 -translate-x-1/2 scale-90 whitespace-nowrap rounded-[10px] border border-white/40 bg-[#eee5e6]/85 px-2.5 py-1 text-[11px] font-medium text-[#222] opacity-0 shadow-md backdrop-blur-xl transition-all duration-150 group-hover:-translate-y-1 group-hover:scale-100 group-hover:opacity-100 dark:border-white/15 dark:bg-zinc-900/85 dark:text-zinc-100"
        >
          {item.name}
        </div>
      )}

      <button
        type="button"
        onClick={handleClick}
        onContextMenu={(e) => onContextMenu(e, item)}
        className="flex cursor-pointer flex-col items-center outline-none transition-transform duration-150 ease-out hover:-translate-y-1.5 hover:scale-110 active:scale-95"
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
          <span className="tile-label-shadow mt-1 max-w-[56px] truncate text-[10px] leading-tight text-white">
            {item.name}
          </span>
        )}
      </button>
    </div>
  );
};

export const DockBar: React.FC = () => {
  const dock = useDesktopStore((s) => s.dock);
  const dockSettings = useDesktopStore((s) => s.settings.dock);
  const iconRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
  const theme = useDesktopStore((s) => s.settings.layout.theme);
  const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
  const reorderDockItems = useDesktopStore((s) => s.reorderDockItems);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
  );

  // Place vertical divider before the first system/tool item when preceded by links
  const dividerIndex = useMemo(() => {
    if (!dockSettings.showDivider) return -1;
    const firstSystemIdx = dock.findIndex((d) => d.type === 'system' || d.type === 'tool');
    if (firstSystemIdx <= 0) return -1;
    const hasLinkBefore = dock.slice(0, firstSystemIdx).some((d) => d.type === 'link');
    return hasLinkBefore ? firstSystemIdx : -1;
  }, [dock, dockSettings.showDivider]);

  if (!dockSettings.visible || dock.length === 0) return null;

  const isDark =
    theme === 'dark' ||
    (theme === 'auto' &&
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('dark'));

  const dockBg = isDark
    ? `rgba(24, 24, 27, ${Math.max(0.2, dockSettings.opacity)})`
    : `rgba(255, 255, 255, ${dockSettings.opacity})`;

  const dockIconRadius = Math.max(8, Math.round((iconRadius / 64) * dockSettings.iconSize));

  const handleDragEnd = (event: DragEndEvent) => {
    setDragging(false);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const fromIndex = dock.findIndex((d) => d.id === String(active.id));
    const toIndex = dock.findIndex((d) => d.id === String(over.id));
    if (fromIndex !== -1 && toIndex !== -1) {
      reorderDockItems(fromIndex, toIndex);
    }
  };

  const handleDockContextMenu = (e: React.MouseEvent, item: DockItem) => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, {
      type: 'dock',
      item,
    });
  };

  const isRevealed = !dockSettings.autoHide || hovered || dragging;

  return (
    <>
      {/* Bottom invisible trigger strip when autoHide is active */}
      {dockSettings.autoHide && (
        <div
          onMouseEnter={() => setHovered(true)}
          className="fixed right-0 bottom-0 left-0 z-30 h-3"
        />
      )}

      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="fixed bottom-2 left-1/2 z-30 transition-transform duration-200 ease-out"
        style={{
          transform: `translate(-50%, ${isRevealed ? '0' : 'calc(100% + 16px)'})`,
        }}
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={() => setDragging(true)}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setDragging(false)}
        >
          <SortableContext items={dock.map((d) => d.id)} strategy={horizontalListSortingStrategy}>
            <div
              className="glass-dock flex max-w-[95vw] items-center gap-3.5 rounded-[16px] px-3 py-2"
              style={{
                backgroundColor: dockBg,
                minHeight: `${dockSettings.iconSize + 16}px`,
              }}
            >
              {dock.map((item, idx) => (
                <React.Fragment key={item.id}>
                  {idx === dividerIndex && (
                    <div
                      className="mx-0.5 w-px self-stretch rounded-full bg-white/35"
                      style={{ marginBlock: '6px' }}
                    />
                  )}
                  <SortableDockItem
                    item={item}
                    iconSize={dockSettings.iconSize}
                    iconRadius={dockIconRadius}
                    showLabels={dockSettings.showLabels}
                    openInNewTab={openInNewTab}
                    onContextMenu={handleDockContextMenu}
                  />
                </React.Fragment>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>
    </>
  );
};
