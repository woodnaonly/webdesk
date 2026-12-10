import type React from 'react';
import { useMemo, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Pin, Plus } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { useActiveDrag, useDesktopOverlayDnd } from './dnd/dndContexts';
import { toast } from './ToastContainer';

interface PageDotMeta {
  id: string;
  name: string;
  pinned: boolean;
}

interface DroppablePageDotProps {
  page: PageDotMeta;
  index: number;
  isActive: boolean;
  isDropArmed: boolean;
  isDraggingTile: boolean;
  canDragReorder: boolean;
  isReorderTarget: boolean;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDragStartPage: (index: number, e: React.DragEvent) => void;
  onDragOverPage: (index: number, e: React.DragEvent) => void;
  onDropPage: (index: number, e: React.DragEvent) => void;
  onDragEndPage: () => void;
}

const DroppablePageDot: React.FC<DroppablePageDotProps> = ({
  page,
  index,
  isActive,
  isDropArmed,
  isDraggingTile,
  canDragReorder,
  isReorderTarget,
  onSelect,
  onContextMenu,
  onDragStartPage,
  onDragOverPage,
  onDropPage,
  onDragEndPage,
}) => {
  const [hovered, setHovered] = useState(false);

  const { setNodeRef } = useDroppable({
    id: `pagedot:${index}`,
    data: {
      zone: 'pagedot',
      pageIndex: index,
      pageId: page.id,
    },
  });

  const label = page.name || `第 ${index + 1} 页`;
  const isPinned = page.pinned === true;
  const showBubble = hovered || isDropArmed || isReorderTarget;

  return (
    <div className="relative flex items-center justify-center">
      {showBubble && (
        <div
          className={`animate-modal-in pointer-events-none absolute -top-8 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap shadow-md backdrop-blur-md ${
            isDropArmed || isReorderTarget
              ? 'border-sky-300/70 bg-[var(--p-c)] text-white'
              : 'border-white/25 bg-zinc-900/85 text-white'
          }`}
        >
          {isPinned && <span>📌</span>}
          <span>
            {isDropArmed
              ? `投递到「${label}」...`
              : isReorderTarget
                ? `移动到第 ${index + 1} 位`
                : label}
          </span>
        </div>
      )}

      <button
        ref={setNodeRef}
        type="button"
        draggable={canDragReorder}
        onDragStart={(e) => onDragStartPage(index, e)}
        onDragOver={(e) => onDragOverPage(index, e)}
        onDrop={(e) => onDropPage(index, e)}
        onDragEnd={onDragEndPage}
        onClick={onSelect}
        onContextMenu={onContextMenu}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        aria-label={`切换到 ${label}`}
        aria-current={isActive ? 'page' : undefined}
        className={`group flex items-center justify-center rounded-full transition-all duration-150 ${
          isDraggingTile ? 'h-6 px-1.5' : 'h-5 px-1'
        } ${canDragReorder ? 'cursor-grab active:cursor-grabbing' : ''} ${
          isDropArmed || isReorderTarget ? 'scale-125 bg-sky-400/35 ring-2 ring-sky-300' : ''
        }`}
      >
        {isPinned ? (
          <span
            className={`flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] leading-none transition-all duration-200 ${
              isActive
                ? 'bg-white text-zinc-900 shadow-[0_0_8px_rgba(255,255,255,0.65)]'
                : 'bg-white/25 text-white/85 group-hover:bg-white/45 group-hover:text-white'
            }`}
          >
            <Pin className="h-2.5 w-2.5 rotate-45 fill-current" />
          </span>
        ) : (
          <span
            className={`block rounded-full transition-all duration-200 ${
              isActive
                ? 'h-2 w-5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]'
                : 'h-2 w-2 bg-white/45 group-hover:scale-125 group-hover:bg-white/80'
            }`}
          />
        )}
      </button>
    </div>
  );
};

export const PageDots: React.FC = () => {
  const pageTokens = useDesktopStore(
    useShallow((s) =>
      s.pages.map((p) => `${p.id}\u0000${p.name}\u0000${p.pinned === true ? '1' : '0'}`),
    ),
  );
  const pages = useMemo<PageDotMeta[]>(
    () =>
      pageTokens.map((token) => {
        const [id, name, pinnedFlag] = token.split('\u0000');
        return { id, name, pinned: pinnedFlag === '1' };
      }),
    [pageTokens],
  );
  const currentPage = useDesktopStore((s) => s.currentPage);
  const layoutMode = useDesktopStore((s) => s.settings.layout.mode);
  const showPageIndicator = useDesktopStore((s) => s.settings.layout.showPageIndicator);
  const setCurrentPage = useDesktopStore((s) => s.setCurrentPage);
  const addPage = useDesktopStore((s) => s.addPage);
  const reorderPages = useDesktopStore((s) => s.reorderPages);
  const openContextMenu = useModalStore((s) => s.openContextMenu);

  const [draggingPageIdx, setDraggingPageIdx] = useState<number | null>(null);
  const [dragOverPageIdx, setDragOverPageIdx] = useState<number | null>(null);

  const activeDrag = useActiveDrag();
  const { hoveredPageDotIndex } = useDesktopOverlayDnd();

  if (layoutMode === 'minimal' || !showPageIndicator) {
    return null;
  }

  const isDraggingTile = activeDrag?.zone === 'grid' || activeDrag?.zone === 'folder-item';
  const hasPinnedHome = pages[0]?.pinned === true;

  const handleDragStartPage = (index: number, e: React.DragEvent) => {
    if (isDraggingTile || pages[index]?.pinned) {
      e.preventDefault();
      return;
    }
    setDraggingPageIdx(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOverPage = (index: number, e: React.DragEvent) => {
    if (draggingPageIdx === null && !e.dataTransfer.types.includes('text/plain')) return;
    if (hasPinnedHome && index === 0) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverPageIdx !== index) {
      setDragOverPageIdx(index);
    }
  };

  const handleDropPage = (targetIndex: number, e: React.DragEvent) => {
    e.preventDefault();
    const fromIdx = draggingPageIdx ?? Number.parseInt(e.dataTransfer.getData('text/plain'), 10);
    setDraggingPageIdx(null);
    setDragOverPageIdx(null);
    if (!Number.isInteger(fromIdx) || fromIdx < 0 || fromIdx >= pages.length) return;
    if (hasPinnedHome && (fromIdx === 0 || targetIndex === 0)) return;
    if (fromIdx !== targetIndex) {
      reorderPages(fromIdx, targetIndex);
    }
  };

  const handleDragEndPage = () => {
    setDraggingPageIdx(null);
    setDragOverPageIdx(null);
  };

  const handleAddPage = () => {
    const idx = addPage();
    toast.success(`已新建「第 ${idx + 1} 页」`);
  };

  const handleDotContextMenu = (e: React.MouseEvent, index: number, pageId: string) => {
    if (e.altKey || e.ctrlKey) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, {
      type: 'pageDot',
      pageIndex: index,
      pageId,
    });
  };

  return (
    <nav
      data-system-keepout="pagedots"
      aria-label="桌面分页切换"
      className={`fixed left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-black/22 px-3 py-1.5 backdrop-blur-md transition-all duration-200 select-none ${
        isDraggingTile
          ? 'scale-105 border-sky-300/45 shadow-[0_0_20px_rgba(56,189,248,0.25)]'
          : 'border-white/15'
      }`}
      style={{ bottom: 'var(--dots-bottom)' }}
    >
      {pages.map((page, index) => (
        <DroppablePageDot
          key={page.id}
          page={page}
          index={index}
          isActive={index === currentPage}
          isDropArmed={hoveredPageDotIndex === index}
          isDraggingTile={isDraggingTile}
          canDragReorder={!page.pinned && !isDraggingTile && pages.length > 1}
          isReorderTarget={dragOverPageIdx === index && draggingPageIdx !== index}
          onSelect={() => setCurrentPage(index)}
          onContextMenu={(e) => handleDotContextMenu(e, index, page.id)}
          onDragStartPage={handleDragStartPage}
          onDragOverPage={handleDragOverPage}
          onDropPage={handleDropPage}
          onDragEndPage={handleDragEndPage}
        />
      ))}

      <span className="mx-0.5 h-3 w-px bg-white/20" />

      <button
        type="button"
        onClick={handleAddPage}
        title="新建桌面分页（按 Home 键可秒回首屏）"
        aria-label="新建桌面分页"
        className="flex h-4 w-4 items-center justify-center rounded-full text-white/75 transition-all duration-150 hover:scale-110 hover:bg-white/20 hover:text-white"
      >
        <Plus className="h-3 w-3" />
      </button>
    </nav>
  );
};
