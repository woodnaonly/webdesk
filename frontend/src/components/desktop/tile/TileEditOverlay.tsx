import type React from 'react';
import { memo } from 'react';
import { Check, MoveDiagonal2, Pencil, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { DesktopItem, ItemSize } from '@/types';

export interface TileEditOverlayProps {
  item: DesktopItem;
  effectiveSize: ItemSize;
  isResizing: boolean;
  isSelected?: boolean;
  onToggleSelect?: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onResizePointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onResizeKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
}

export const TileEditOverlay: React.FC<TileEditOverlayProps> = memo(
  ({
    item,
    effectiveSize,
    isResizing,
    isSelected = false,
    onToggleSelect,
    onEdit,
    onDelete,
    onResizePointerDown,
    onResizeKeyDown,
  }) => {
    const { t } = useI18n();
    const editLabel = item.type === 'widget' ? t('editItem.titleWidget') : t('common.edit');

    return (
      <>
        {/* Top-Left Quick Edit / Configure Badge (touch-friendly entry in edit mode) */}
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          title={`${editLabel}「${item.name}」`}
          aria-label={`${editLabel} ${item.name}`}
          className="animate-modal-in absolute -top-2 -left-2 z-30 flex h-5 w-5 items-center justify-center rounded-full border border-white/60 bg-[var(--p-c)] text-white shadow-md transition-transform hover:scale-110 hover:brightness-95 active:scale-95"
        >
          <Pencil className="h-2.5 w-2.5 stroke-[2.5]" />
        </button>

        {/* Top-Right Quick Delete Badge */}
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title={`${t('common.delete')}「${item.name}」`}
          aria-label={`${t('common.delete')} ${item.name}`}
          className="animate-modal-in absolute -top-2 -right-2 z-30 flex h-5 w-5 items-center justify-center rounded-full border border-white/60 bg-rose-500 text-white shadow-md transition-transform hover:scale-110 hover:bg-rose-600 active:scale-95"
        >
          <X className="h-3 w-3 stroke-[2.6]" />
        </button>

        {/* Bottom-Left Multi-Select Checkbox */}
        {onToggleSelect && (
          <button
            type="button"
            role="checkbox"
            aria-checked={isSelected}
            data-testid={`tile-select-${item.id}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect();
            }}
            title={isSelected ? `取消选中「${item.name}」` : `多选「${item.name}」`}
            aria-label={`选择 ${item.name}`}
            className={`animate-modal-in absolute -bottom-2 -left-2 z-30 flex h-5 w-5 items-center justify-center rounded-full border shadow-md transition-transform hover:scale-110 active:scale-95 ${
              isSelected
                ? 'border-white bg-[var(--p-c)] text-white'
                : 'border-white/75 bg-zinc-900/75 text-transparent hover:bg-zinc-800/90'
            }`}
          >
            <Check className="h-3 w-3 stroke-[3]" />
          </button>
        )}

        {/* Bottom-Right Drag / Click-Cycle Resize Handle */}
        <button
          type="button"
          onPointerDown={onResizePointerDown}
          onKeyDown={onResizeKeyDown}
          onClick={(e) => e.stopPropagation()}
          title={`当前尺寸 ${effectiveSize}（拖拽自由缩放，或单击 / 按回车循环切换尺寸）`}
          aria-label={`调整 ${item.name} 尺寸，当前 ${effectiveSize}，按回车或空格切换尺寸`}
          aria-roledescription="尺寸调整手柄"
          className={`animate-modal-in absolute -right-2 -bottom-2 z-30 flex h-5 items-center gap-0.5 rounded-full border border-white/60 px-1.5 text-[10px] font-bold text-white shadow-md transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
            isResizing
              ? 'scale-110 cursor-nwse-resize bg-[var(--p-c)] brightness-95'
              : 'cursor-nwse-resize bg-zinc-900/88 hover:bg-[var(--p-c)]'
          }`}
        >
          <span>{effectiveSize}</span>
          <MoveDiagonal2 className="h-2.5 w-2.5 rotate-90" />
        </button>
      </>
    );
  },
);

TileEditOverlay.displayName = 'TileEditOverlay';
