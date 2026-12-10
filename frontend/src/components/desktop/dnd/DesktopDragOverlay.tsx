import type React from 'react';
import { Check, CornerUpLeft, Plus, Sparkles } from 'lucide-react';
import { useI18n } from '@/i18n';
import { DesktopTile } from '../DesktopTile';
import { TileIconVisual } from '../TileVisual';
import { WidgetDragPreview } from '../WidgetDragPreview';
import type { ActiveDragMeta } from './types';

export interface DesktopDragOverlayContentProps {
  activeDrag: ActiveDragMeta | null;
  safePageIndex: number;
  isDraggingOutOfFolder: boolean;
  isMergingIntoTarget?: boolean;
  iconRadius: number;
  dockIconSize: number;
  folderTileSize: number;
}

export const DesktopDragOverlayContent: React.FC<DesktopDragOverlayContentProps> = ({
  activeDrag,
  safePageIndex,
  isDraggingOutOfFolder,
  isMergingIntoTarget = false,
  iconRadius,
  dockIconSize,
  folderTileSize,
}) => {
  if (!activeDrag) return null;

  const dockIconRadius = Math.max(8, Math.round((iconRadius / 64) * dockIconSize));

  if ((activeDrag.zone === 'grid' || activeDrag.zone === 'free') && activeDrag.item) {
    const groupExtraCount =
      activeDrag.selectedIds && activeDrag.selectedIds.length > 1
        ? activeDrag.selectedIds.length - 1
        : 0;
    const groupBadge =
      groupExtraCount > 0 ? (
        <span className="pointer-events-none absolute -top-2.5 -right-2.5 z-40 rounded-full border border-white/60 bg-[var(--p-c)] px-2 py-0.5 text-[11px] font-bold text-white shadow-lg">
          +{groupExtraCount}
        </span>
      ) : null;

    if (activeDrag.item.type === 'widget') {
      return (
        <div className="pointer-events-none relative scale-105 opacity-95 drop-shadow-2xl">
          <WidgetDragPreview item={activeDrag.item} />
          {groupBadge}
        </div>
      );
    }
    return (
      <div
        className={`pointer-events-none relative transition-transform duration-150 drop-shadow-2xl ${
          isMergingIntoTarget ? 'scale-90 opacity-85' : 'scale-105 opacity-95'
        }`}
      >
        <DesktopTile item={activeDrag.item} pageIndex={safePageIndex} isOverlay />
        {groupBadge}
      </div>
    );
  }

  if (activeDrag.zone === 'folder-item' && activeDrag.item) {
    const child = activeDrag.item;
    const toolId = typeof child.config?.toolId === 'string' ? child.config.toolId : undefined;
    return (
      <div className="pointer-events-none relative flex scale-105 flex-col items-center opacity-95 drop-shadow-2xl">
        {isDraggingOutOfFolder && (
          <div className="mb-1.5 flex items-center gap-1 rounded-full bg-[var(--p-c)] px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-white shadow-lg">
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
      <div
        className={`pointer-events-none flex flex-col items-center transition-transform duration-150 drop-shadow-2xl ${
          isMergingIntoTarget ? 'scale-90 opacity-85' : 'scale-110 opacity-95'
        }`}
      >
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

export interface EditModeFloatingBarProps {
  onAddIcon: () => void;
  onFinishEditMode: () => void;
}

export const EditModeFloatingBar: React.FC<EditModeFloatingBarProps> = ({
  onAddIcon,
  onFinishEditMode,
}) => {
  const { t } = useI18n();
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Pointer-only propagation guard; interactive controls inside are semantic buttons
    <div
      role="toolbar"
      aria-label={t('topBar.editModeBarAria')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{ bottom: 'calc(var(--dots-bottom) + 36px)' }}
      className="animate-modal-in fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/30 bg-zinc-900/84 px-3.5 py-1.5 text-xs text-white shadow-[0_12px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl select-none"
    >
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
      <span className="hidden text-white/90 sm:inline">{t('topBar.editModeHint')}</span>
      <span className="text-white/90 sm:hidden">{t('topBar.editModeHintShort')}</span>
      <button
        type="button"
        onClick={onAddIcon}
        className="flex cursor-pointer items-center gap-1 rounded-full bg-white/14 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-white/24"
      >
        <Plus className="h-3 w-3" />
        <span>{t('common.add')}</span>
      </button>
      <button
        type="button"
        onClick={onFinishEditMode}
        className="flex cursor-pointer items-center gap-1 rounded-full bg-[var(--p-c)] px-3 py-1 text-[11px] font-semibold text-white shadow transition-all hover:brightness-95"
      >
        <Check className="h-3 w-3" />
        <span>{t('topBar.editModeDone')} (Esc)</span>
      </button>
    </div>
  );
};
