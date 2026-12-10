import type React from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, ItemSize } from '@/types';
import { getEffectiveRowGap, getTileDimensions, openUrl, parseItemSize } from '@/utils/layout';
import { isDarkCssColor, resolveTextScaleFactor } from '@/utils/themeTokens';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import { openFolderUrlsInBackground } from './desktopHelpers';
import { triggerSystemAction } from './TileVisual';
import { TileCardBody } from './tile/TileCardBody';
import { TileEditOverlay } from './tile/TileEditOverlay';
import { useTileResize } from './tile/useTileResize';

export interface DesktopTileProps {
  item: DesktopItem;
  pageIndex: number;
  isDragging?: boolean;
  isMergeTarget?: boolean;
  mergeTargetLabel?: string | null;
  isOverlay?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (itemId: string) => void;
  shortcutBadge?: number;
  maxCols?: number;
}

const LONG_PRESS_EDIT_MS = 400;
const LONG_PRESS_MOVE_TOLERANCE_PX = 8;

function isInteractiveInnerTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], a[href]'));
}

export function isInteractiveKeyboardTarget(
  target: EventTarget | null,
  tileContainer?: HTMLElement | null,
): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (tileContainer && target === tileContainer) return false;
  const interactive = target.closest(
    'input, textarea, select, button, [contenteditable="true"], a[href]',
  );
  if (!interactive) return false;
  return interactive !== tileContainer;
}

export const DesktopTile: React.FC<DesktopTileProps> = memo(
  ({
    item,
    pageIndex,
    isDragging = false,
    isMergeTarget = false,
    mergeTargetLabel = null,
    isOverlay = false,
    isSelected = false,
    onToggleSelect,
    shortcutBadge,
    maxCols,
  }) => {
    const iconSize = useDesktopStore((s) => s.settings.icon.size);
    const iconBorderRadius = useDesktopStore((s) => s.settings.icon.borderRadius);
    const iconOpacity = useDesktopStore((s) => s.settings.icon.opacity);
    const iconGapX = useDesktopStore((s) => s.settings.icon.gapX);
    const iconGapY = useDesktopStore((s) => s.settings.icon.gapY);
    const iconShowName = useDesktopStore((s) => s.settings.icon.showName);
    const iconNameFontSize = useDesktopStore((s) => s.settings.icon.nameFontSize);
    const iconNameColor = useDesktopStore((s) => s.settings.icon.nameColor);
    const textScale = useDesktopStore((s) => s.settings.color?.textScale);
    const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
    const isEditMode = useDesktopStore((s) => s.isEditMode);
    const setEditMode = useDesktopStore((s) => s.setEditMode);
    const removeItem = useDesktopStore((s) => s.removeItem);
    const resizeItem = useDesktopStore((s) => s.resizeItem);

    const openFolder = useModalStore((s) => s.openFolder);
    const openEditItem = useModalStore((s) => s.openEditItem);
    const openContextMenu = useModalStore((s) => s.openContextMenu);
    const isHighlighted = useModalStore((s) => !isOverlay && s.highlightedItemId === item.id);

    const [isHovered, setIsHovered] = useState(false);

    const tileRootRef = useRef<HTMLDivElement>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
    const activePointerIdRef = useRef<number | null>(null);
    const suppressNextClickRef = useRef(false);

    const clearLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      pressOriginRef.current = null;
      activePointerIdRef.current = null;
    }, []);

    useEffect(() => {
      if (isDragging) {
        clearLongPress();
      }
    }, [clearLongPress, isDragging]);

    useEffect(() => {
      return () => {
        clearLongPress();
      };
    }, [clearLongPress]);

    useEffect(() => {
      if (isHighlighted && tileRootRef.current) {
        tileRootRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, [isHighlighted]);

    const scaledNameFontSize = Math.max(
      9,
      Math.min(36, Math.round(iconNameFontSize * resolveTextScaleFactor(textScale))),
    );
    const effectiveGapY = getEffectiveRowGap(iconGapY, iconShowName, scaledNameFontSize);

    const computeDimsForSize = (size: ItemSize) => {
      const rawDims = getTileDimensions(size, iconSize, iconGapX, effectiveGapY);
      const parsedSize = parseItemSize(size);
      const clampedCols =
        typeof maxCols === 'number' && maxCols > 0
          ? Math.min(parsedSize.cols, maxCols)
          : parsedSize.cols;
      return clampedCols < parsedSize.cols
        ? {
            width: clampedCols * iconSize + Math.max(0, clampedCols - 1) * iconGapX,
            height: rawDims.height,
          }
        : rawDims;
    };

    const baseDims = computeDimsForSize(item.size);
    const { isResizing, previewSize, handleResizeHandlePointerDown, handleResizeHandleKeyDown } =
      useTileResize({
        item,
        pageIndex,
        dims: baseDims,
        iconSize,
        iconGapX,
        effectiveGapY,
        resizeItem,
      });

    const effectiveSize: ItemSize = previewSize ?? item.size;
    const dims = previewSize ? computeDimsForSize(previewSize) : baseDims;

    const isMultiSize = effectiveSize !== '1x1';
    const shouldShowExternalLabel =
      item.type === 'folder' || (item.type !== 'widget' && !isMultiSize);
    const tileRadius = Math.min(
      iconBorderRadius,
      Math.round(Math.min(dims.width, dims.height) / 2),
    );

    const toolId = typeof item.config?.toolId === 'string' ? item.config.toolId : undefined;
    const shell = item.shell;
    const isFrameless = shell?.frameless === true;
    const widgetRadius = isFrameless
      ? 0
      : typeof shell?.borderRadius === 'number' && Number.isFinite(shell.borderRadius)
        ? Math.max(0, Math.min(80, shell.borderRadius))
        : Math.min(iconBorderRadius, 24);
    const folderRadius = isFrameless
      ? 0
      : typeof shell?.borderRadius === 'number' && Number.isFinite(shell.borderRadius)
        ? Math.max(
            0,
            Math.min(Math.round(Math.min(dims.width, dims.height) / 2), shell.borderRadius),
          )
        : tileRadius;

    const handleOpenAllFolderUrls = useCallback(() => {
      if (item.type !== 'folder') return;
      openFolderUrlsInBackground(item.name, item.children);
    }, [item]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (isOverlay || isEditMode) return;
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        clearLongPress();
        return;
      }
      if (isInteractiveInnerTarget(e.target)) return;

      clearLongPress();
      activePointerIdRef.current = e.pointerId;
      pressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        pressOriginRef.current = null;
        activePointerIdRef.current = null;
        suppressNextClickRef.current = true;
        if (typeof navigator !== 'undefined') {
          navigator.vibrate?.(15);
        }
        setEditMode(true);
      }, LONG_PRESS_EDIT_MS);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!pressOriginRef.current) return;
      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        return;
      }
      const dist = Math.hypot(
        e.clientX - pressOriginRef.current.x,
        e.clientY - pressOriginRef.current.y,
      );
      if (dist > LONG_PRESS_MOVE_TOLERANCE_PX) {
        clearLongPress();
      }
    };

    const activateTile = useCallback(
      (ctrlOrMeta = false) => {
        if (isEditMode && onToggleSelect && item.type !== 'widget') {
          onToggleSelect(item.id);
          return;
        }

        if (item.type === 'folder') {
          if (ctrlOrMeta) {
            handleOpenAllFolderUrls();
            return;
          }
          openFolder(item.id);
          return;
        }

        if (isEditMode && item.type !== 'widget') {
          return;
        }

        if (item.type === 'system' || item.type === 'tool') {
          triggerSystemAction(item.action, toolId);
          return;
        }

        if (item.type === 'link' && item.url) {
          openUrl(item.url, openInNewTab);
        }
      },
      [
        isEditMode,
        item.action,
        item.id,
        item.type,
        item.url,
        handleOpenAllFolderUrls,
        onToggleSelect,
        openFolder,
        openInNewTab,
        toolId,
      ],
    );

    const handleClick = (e: React.MouseEvent) => {
      if (isOverlay) return;
      e.stopPropagation();

      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }

      if (item.type === 'folder' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
      }
      activateTile(e.ctrlKey || e.metaKey);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isOverlay) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (
        isInteractiveKeyboardTarget(e.target, tileRootRef.current) ||
        isInteractiveKeyboardTarget(document.activeElement, tileRootRef.current)
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      activateTile(e.ctrlKey || e.metaKey);
    };

    const handleMouseDown = (e: React.MouseEvent) => {
      if (isOverlay || e.button !== 1) return;
      if (item.type === 'folder' || (!isEditMode && item.type === 'link' && item.url)) {
        // Prevent browser middle-click autoscroll cursor
        e.preventDefault();
      }
    };

    const handleAuxClick = (e: React.MouseEvent) => {
      if (isOverlay || e.button !== 1) return;
      if (item.type === 'folder') {
        e.preventDefault();
        e.stopPropagation();
        handleOpenAllFolderUrls();
        return;
      }
      if (!isEditMode && item.type === 'link' && item.url) {
        const safeUrl = sanitizeHttpUrl(item.url, false);
        if (safeUrl) {
          e.preventDefault();
          e.stopPropagation();
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
      }
    };

    const handleContextMenu = (e: React.MouseEvent) => {
      if (isOverlay) return;
      if (e.altKey || e.ctrlKey) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      clearLongPress();
      openContextMenu(e.clientX, e.clientY, {
        type: 'item',
        item,
        pageIndex,
      });
    };

    const handleQuickEdit = useCallback(() => {
      openEditItem({ item, pageIndex });
    }, [item, openEditItem, pageIndex]);

    const handleQuickDelete = useCallback(() => {
      removeItem(item.id, pageIndex);
    }, [item.id, pageIndex, removeItem]);

    const handleToggleSelect = useCallback(() => {
      onToggleSelect?.(item.id);
    }, [item.id, onToggleSelect]);

    const labelWidth = dims.width + Math.min(iconGapX, 24);
    const showHoverTooltip =
      !iconShowName &&
      shouldShowExternalLabel &&
      isHovered &&
      !isDragging &&
      !isOverlay &&
      !isEditMode;

    const cardRadius = isFrameless
      ? 0
      : item.type === 'folder'
        ? folderRadius
        : item.type === 'widget' || isMultiSize
          ? widgetRadius
          : tileRadius;

    return (
      <div
        ref={tileRootRef}
        data-desktop-tile-root="1"
        data-desktop-tile-id={isOverlay ? undefined : item.id}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onMouseDown={handleMouseDown}
        onAuxClick={handleAuxClick}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => {
          if (!iconShowName && !isOverlay) setIsHovered(true);
        }}
        onMouseLeave={() => {
          clearLongPress();
          if (isHovered) setIsHovered(false);
        }}
        title={
          item.type === 'folder'
            ? `${item.name}（中键或 Ctrl+单击后台打开全部网址）`
            : iconShowName || !shouldShowExternalLabel
              ? item.description
                ? `${item.name} — ${item.description}`
                : item.name
              : item.description || undefined
        }
        className={`group relative flex flex-col items-center select-none ${
          isEditMode
            ? 'touch-none cursor-grab active:cursor-grabbing'
            : item.type === 'widget'
              ? 'cursor-default'
              : 'cursor-pointer'
        } ${isDragging ? 'opacity-30' : 'opacity-100'}`}
        style={{
          width: dims.width,
          height: dims.height,
        }}
      >
        {/* Merge / Highlight / Edit-Mode Visual Ring Container */}
        <div
          className={`relative rounded-[inherit] transition-[transform,box-shadow] duration-150 ${
            isMergeTarget
              ? 'scale-[1.08] ring-[3px] ring-white/95 shadow-[0_0_26px_rgba(var(--p-c-rgb),0.65),0_0_16px_rgba(255,255,255,0.45)]'
              : isSelected && isEditMode && !isOverlay
                ? 'ring-[3px] ring-[var(--p-c)] shadow-[0_0_18px_rgba(56,189,248,0.5)]'
                : isHighlighted
                  ? 'tile-highlight-pulse'
                  : isEditMode && !isOverlay
                    ? 'tile-edit-ring'
                    : ''
          }`}
          style={{
            borderRadius: cardRadius,
          }}
        >
          <TileCardBody
            item={item}
            effectiveSize={effectiveSize}
            width={dims.width}
            height={dims.height}
            iconSize={iconSize}
            iconBorderRadius={iconBorderRadius}
            iconOpacity={iconOpacity}
            toolId={toolId}
            isFrameless={isFrameless}
            widgetRadius={widgetRadius}
            folderRadius={folderRadius}
          />

          {isMergeTarget && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[inherit] bg-[var(--p-c)]/18"
              />
              <div
                data-testid="tile-merge-badge"
                className="pointer-events-none absolute -top-7 left-1/2 z-30 max-w-[164px] -translate-x-1/2 truncate rounded-full border border-white/25 bg-zinc-900/92 px-2.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-white shadow-lg"
              >
                {mergeTargetLabel ?? (item.type === 'folder' ? '松手移入文件夹' : '松手新建文件夹')}
              </div>
            </>
          )}

          {/* Alt + 1~9 Numeric Shortcut Badge */}
          {shortcutBadge !== undefined && !isOverlay && !isEditMode && (
            <span
              aria-hidden="true"
              className="animate-modal-in pointer-events-none absolute -top-2 -right-2 z-30 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/65 bg-[var(--p-c)] px-1 text-[11px] font-bold text-white shadow-[0_3px_10px_rgba(0,0,0,0.35)]"
            >
              {shortcutBadge}
            </span>
          )}

          {/* Edit Mode Controls (ONLY rendered when isEditMode === true) */}
          {isEditMode && !isOverlay && (
            <TileEditOverlay
              item={item}
              effectiveSize={effectiveSize}
              isResizing={isResizing}
              isSelected={isSelected}
              onToggleSelect={onToggleSelect ? handleToggleSelect : undefined}
              onEdit={handleQuickEdit}
              onDelete={handleQuickDelete}
              onResizePointerDown={handleResizeHandlePointerDown}
              onResizeKeyDown={handleResizeHandleKeyDown}
            />
          )}
        </div>

        {/* Tile Label (1x1 icons & folders when showName is ON) */}
        {iconShowName && shouldShowExternalLabel && (
          <div
            className="tile-label-shadow pointer-events-none absolute top-full left-1/2 z-10 mt-1.5 -translate-x-1/2 truncate text-center leading-tight font-normal"
            style={{
              width: labelWidth,
              fontSize: `${scaledNameFontSize}px`,
              color: iconNameColor || 'var(--desktop-text-color, #ffffff)',
              ...(isDarkCssColor(iconNameColor)
                ? { textShadow: '0 1px 2px rgba(255, 255, 255, 0.45)' }
                : {}),
            }}
          >
            {item.name}
          </div>
        )}

        {/* Lightweight Hover Tooltip */}
        {showHoverTooltip && (
          <div className="animate-modal-in pointer-events-none absolute top-full left-1/2 z-40 mt-2 -translate-x-1/2 rounded-[10px] border border-black/10 bg-[#f5f5f7]/95 px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-[#1f2937] shadow-lg dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100">
            {item.name}
          </div>
        )}
      </div>
    );
  },
);

DesktopTile.displayName = 'DesktopTile';
