import type React from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { MoveDiagonal2, Pencil, X } from 'lucide-react';
import { WidgetTile } from '@/components/widgets';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, ItemSize } from '@/types';
import { isSafeColorOrGradient } from '@/utils/tileStyleSafety';
import { sanitizeHttpUrl } from '@/utils/urlSafety';
import {
  ITEM_SIZES,
  extractDomain,
  getEffectiveRowGap,
  getFolderPreviewLayout,
  getTileDimensions,
  openUrl,
  parseItemSize,
} from '@/utils/layout';
import { openFolderUrlsInBackground } from './desktopHelpers';
import { TileIconVisual, triggerSystemAction } from './TileVisual';

export interface DesktopTileProps {
  item: DesktopItem;
  pageIndex: number;
  isDragging?: boolean;
  isMergeTarget?: boolean;
  isOverlay?: boolean;
  shortcutBadge?: number;
  maxCols?: number;
}

const LONG_PRESS_EDIT_MS = 550;

function snapColsRowsToValidSize(
  cols: number,
  rows: number,
  allowedSizes: readonly ItemSize[],
): ItemSize {
  let candidate: ItemSize = '1x1';
  if (cols >= 3) {
    candidate = '4x2';
  } else if (cols >= 2 && rows >= 2) {
    candidate = '2x2';
  } else if (cols >= 2) {
    candidate = '2x1';
  } else if (rows >= 2) {
    candidate = '1x2';
  } else {
    candidate = '1x1';
  }
  if (allowedSizes.includes(candidate)) {
    return candidate;
  }
  return allowedSizes[0] ?? '1x1';
}

function isInteractiveInnerTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], a[href]'),
  );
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
    isOverlay = false,
    shortcutBadge,
    maxCols,
  }) => {
    const iconSettings = useDesktopStore((s) => s.settings.icon);
    const openInNewTab = useDesktopStore((s) => s.settings.openMode.iconOpenInNewTab);
    const isEditMode = useDesktopStore((s) => s.isEditMode);
    const setEditMode = useDesktopStore((s) => s.setEditMode);
    const removeItem = useDesktopStore((s) => s.removeItem);
    const resizeItem = useDesktopStore((s) => s.resizeItem);

    const openFolder = useModalStore((s) => s.openFolder);
    const openEditItem = useModalStore((s) => s.openEditItem);
    const openContextMenu = useModalStore((s) => s.openContextMenu);
    const isHighlighted = useModalStore(
      (s) => !isOverlay && s.highlightedItemId === item.id,
    );

    const [isHovered, setIsHovered] = useState(false);
    const [isResizing, setIsResizing] = useState(false);
    const [previewSize, setPreviewSize] = useState<ItemSize | null>(null);

    const tileRootRef = useRef<HTMLDivElement>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
    const suppressNextClickRef = useRef(false);
    const resizeCleanupRef = useRef<(() => void) | null>(null);

    const clearLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      pressOriginRef.current = null;
    }, []);

    useEffect(() => {
      if (isDragging) {
        clearLongPress();
      }
    }, [clearLongPress, isDragging]);

    useEffect(() => {
      return () => {
        clearLongPress();
        resizeCleanupRef.current?.();
        resizeCleanupRef.current = null;
      };
    }, [clearLongPress]);

    useEffect(() => {
      if (isHighlighted && tileRootRef.current) {
        tileRootRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, [isHighlighted]);

    const effectiveGapY = getEffectiveRowGap(
      iconSettings.gapY,
      iconSettings.showName,
      iconSettings.nameFontSize,
    );

    const effectiveSize: ItemSize = previewSize ?? item.size;

    const rawDims = getTileDimensions(
      effectiveSize,
      iconSettings.size,
      iconSettings.gapX,
      effectiveGapY,
    );
    const parsedSize = parseItemSize(effectiveSize);
    const clampedCols =
      typeof maxCols === 'number' && maxCols > 0
        ? Math.min(parsedSize.cols, maxCols)
        : parsedSize.cols;
    const dims =
      clampedCols < parsedSize.cols
        ? {
            width:
              clampedCols * iconSettings.size +
              Math.max(0, clampedCols - 1) * iconSettings.gapX,
            height: rawDims.height,
          }
        : rawDims;

    const isMultiSize = effectiveSize !== '1x1';
    const shouldShowExternalLabel =
      item.type === 'folder' || (item.type !== 'widget' && !isMultiSize);
    const tileRadius = Math.min(
      iconSettings.borderRadius,
      Math.round(Math.min(dims.width, dims.height) / 2),
    );

    const toolId = typeof item.config?.toolId === 'string' ? item.config.toolId : undefined;
    const shell = item.shell;
    const isFrameless = shell?.frameless === true;
    const widgetRadius = isFrameless
      ? 0
      : typeof shell?.borderRadius === 'number' && Number.isFinite(shell.borderRadius)
        ? Math.max(0, Math.min(80, shell.borderRadius))
        : Math.min(iconSettings.borderRadius, 24);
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
      if (isOverlay || isEditMode || e.button !== 0) return;
      if (isInteractiveInnerTarget(e.target)) return;

      clearLongPress();
      pressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        pressOriginRef.current = null;
        suppressNextClickRef.current = true;
        setEditMode(true);
      }, LONG_PRESS_EDIT_MS);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!pressOriginRef.current) return;
      const dist = Math.hypot(
        e.clientX - pressOriginRef.current.x,
        e.clientY - pressOriginRef.current.y,
      );
      if (dist > 5) {
        clearLongPress();
      }
    };

    const activateTile = useCallback(
      (ctrlOrMeta = false) => {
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

    const getAllowedSizes = useCallback((): readonly ItemSize[] => {
      return item.type === 'widget'
        ? (getWidgetRegistryEntry(item.widgetType)?.supportedSizes ?? ITEM_SIZES)
        : ITEM_SIZES;
    }, [item.type, item.widgetType]);

    const cycleItemSize = useCallback(() => {
      const allowedSizes = getAllowedSizes();
      const currIdx = allowedSizes.indexOf(item.size);
      const nextSize = allowedSizes[(currIdx + 1) % allowedSizes.length] ?? '1x1';
      resizeItem(item.id, nextSize, pageIndex);
    }, [getAllowedSizes, item.id, item.size, pageIndex, resizeItem]);

    const handleResizeHandleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        cycleItemSize();
      }
    };

    const handleResizeHandlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      e.preventDefault();

      // Clean up any stale listener from an interrupted gesture
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;

      const allowedSizes = getAllowedSizes();

      const startX = e.clientX;
      const startY = e.clientY;
      const baseW = dims.width;
      const baseH = dims.height;
      const stepX = Math.max(36, iconSettings.size + iconSettings.gapX);
      const stepY = Math.max(36, iconSettings.size + effectiveGapY);
      let moved = false;
      let latestSize: ItemSize = item.size;

      setIsResizing(true);

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        if (resizeCleanupRef.current === cleanupListeners) {
          resizeCleanupRef.current = null;
        }
      };

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 8) {
          return;
        }
        moved = true;

        const targetW = Math.max(iconSettings.size * 0.6, baseW + dx);
        const targetH = Math.max(iconSettings.size * 0.6, baseH + dy);
        const estCols = Math.max(1, Math.min(4, Math.round((targetW + iconSettings.gapX) / stepX)));
        const estRows = Math.max(1, Math.min(2, Math.round((targetH + effectiveGapY) / stepY)));

        const snapped = snapColsRowsToValidSize(estCols, estRows, allowedSizes);
        if (snapped !== latestSize) {
          latestSize = snapped;
          setPreviewSize(snapped);
        }
      };

      const onUp = () => {
        cleanupListeners();
        setIsResizing(false);
        setPreviewSize(null);

        if (!moved) {
          // Simple click on resize handle cycles through allowed sizes
          const currIdx = allowedSizes.indexOf(item.size);
          const nextSize = allowedSizes[(currIdx + 1) % allowedSizes.length] ?? '1x1';
          resizeItem(item.id, nextSize, pageIndex);
        } else if (latestSize !== item.size) {
          resizeItem(item.id, latestSize, pageIndex);
        }
      };

      const onCancel = () => {
        cleanupListeners();
        setIsResizing(false);
        setPreviewSize(null);
      };

      resizeCleanupRef.current = cleanupListeners;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    };

    const labelWidth = dims.width + Math.min(iconSettings.gapX, 24);

    const renderTileBody = () => {
      // 1. Live Desktop Widget (opacity & shell are applied inside WidgetTile to avoid double-multiplication)
      if (item.type === 'widget') {
        const previewWidgetItem =
          effectiveSize !== item.size ? { ...item, size: effectiveSize } : item;
        return (
          <div
            className="relative overflow-hidden transition-transform duration-150"
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: widgetRadius,
            }}
          >
            <WidgetTile item={previewWidgetItem} width={dims.width} height={dims.height} />
          </div>
        );
      }

      // 2. Folder Tile with Adaptive Miniature Thumbnail Grid & item.shell overrides
      if (item.type === 'folder') {
        const layout = getFolderPreviewLayout(effectiveSize);
        const children = (item.children ?? []).slice(0, layout.maxCount);
        const miniRadius = Math.max(4, Math.round(iconSettings.borderRadius / 2));

        const padPx = effectiveSize === '1x1' ? 12 : effectiveSize === '4x2' ? 32 : 20;
        const gapPx = effectiveSize === '1x1' ? 4 : effectiveSize === '4x2' ? 12 : 8;
        const availW = dims.width - padPx - gapPx * (layout.cols - 1);
        const availH = dims.height - padPx - gapPx * (layout.rows - 1);
        const miniSize = Math.max(
          12,
          Math.floor(Math.min(availW / layout.cols, availH / layout.rows)),
        );

        const folderOpacity =
          typeof shell?.opacity === 'number' && Number.isFinite(shell.opacity)
            ? Math.max(0.05, Math.min(1, shell.opacity))
            : iconSettings.opacity;
        const folderUseGlass = shell?.glass !== false;
        const folderSafeBgTint =
          !isFrameless &&
          typeof shell?.bgTint === 'string' &&
          shell.bgTint.trim() &&
          isSafeColorOrGradient(shell.bgTint)
            ? shell.bgTint.trim()
            : '';

        const folderSurfaceClass = isFrameless
          ? 'bg-transparent border-none shadow-none'
          : folderUseGlass
            ? 'glass-folder-tile'
            : 'bg-slate-900/72 border border-white/15 shadow-[0_6px_18px_rgba(0,0,0,0.22)] transition-shadow duration-150 hover:shadow-[0_0_15px_rgba(0,0,0,0.3)]';

        return (
          <div
            className={`${folderSurfaceClass} grid place-items-center overflow-hidden ${layout.gridClass} ${layout.paddingClass} ${layout.gapClass}`}
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: folderRadius,
              opacity: folderOpacity,
              ...(folderSafeBgTint ? { background: folderSafeBgTint } : {}),
            }}
          >
            {children.length === 0 ? (
              <div className="col-span-full row-span-full flex items-center justify-center text-[11px] text-white/65">
                空
              </div>
            ) : (
              children.map((child) => (
                <TileIconVisual
                  key={child.id}
                  id={child.id}
                  type={child.type}
                  name={child.name}
                  url={child.url}
                  icon={child.icon}
                  iconText={child.iconText}
                  bgColor={child.bgColor}
                  action={child.action}
                  toolId={typeof child.config?.toolId === 'string' ? child.config.toolId : undefined}
                  size={miniSize}
                  borderRadius={miniRadius}
                  mini
                />
              ))
            )}
          </div>
        );
      }

      // 3. Multi-size Link / System / Tool Card (2x1, 1x2, 2x2, 4x2)
      if (isMultiSize) {
        const innerIconSize =
          effectiveSize === '1x2'
            ? Math.min(48, Math.round(iconSettings.size * 0.72))
            : effectiveSize === '2x1'
              ? Math.min(44, Math.round(dims.height * 0.68))
              : Math.min(56, Math.round(iconSettings.size * 0.85));

        return (
          <div
            className={`glass-widget flex overflow-hidden p-3 text-white transition-all duration-150 hover:bg-white/30 ${
              effectiveSize === '1x2'
                ? 'flex-col items-center justify-center gap-2.5 text-center'
                : effectiveSize === '2x1'
                  ? 'flex-row items-center gap-3 text-left'
                  : 'flex-col justify-between p-4 text-left'
            }`}
            style={{
              width: dims.width,
              height: dims.height,
              borderRadius: Math.min(iconSettings.borderRadius, 24),
              opacity: iconSettings.opacity,
            }}
          >
            <TileIconVisual
              id={item.id}
              type={item.type}
              name={item.name}
              url={item.url}
              icon={item.icon}
              iconText={item.iconText}
              bgColor={item.bgColor}
              action={item.action}
              toolId={toolId}
              size={innerIconSize}
              borderRadius={Math.max(10, Math.round(iconSettings.borderRadius * 0.75))}
            />
            <div className="min-w-0 flex-1">
              <div className="tile-label-shadow truncate text-[13px] font-semibold text-white">
                {item.name}
              </div>
              {(item.description || item.url) && effectiveSize !== '1x2' && (
                <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-white/75">
                  {item.description || (item.url ? extractDomain(item.url) : '')}
                </div>
              )}
            </div>
          </div>
        );
      }

      // 4. Standard 1x1 Link / System / Tool Squircle Icon
      return (
        <div
          className="transition-transform duration-150 group-hover:scale-[1.06] group-active:scale-95"
          style={{ opacity: iconSettings.opacity }}
        >
          <TileIconVisual
            id={item.id}
            type={item.type}
            name={item.name}
            url={item.url}
            icon={item.icon}
            iconText={item.iconText}
            bgColor={item.bgColor}
            action={item.action}
            toolId={toolId}
            size={iconSettings.size}
            borderRadius={iconSettings.borderRadius}
          />
        </div>
      );
    };

    const showHoverTooltip =
      !iconSettings.showName &&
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
          if (!iconSettings.showName && !isOverlay) setIsHovered(true);
        }}
        onMouseLeave={() => {
          clearLongPress();
          if (isHovered) setIsHovered(false);
        }}
        title={
          item.type === 'folder'
            ? `${item.name}（中键或 Ctrl+单击后台打开全部网址）`
            : iconSettings.showName || !shouldShowExternalLabel
              ? item.description
                ? `${item.name} — ${item.description}`
                : item.name
              : item.description || undefined
        }
        className={`group relative flex flex-col items-center select-none ${
          isEditMode ? 'cursor-grab active:cursor-grabbing' : item.type === 'widget' ? 'cursor-default' : 'cursor-pointer'
        } ${isDragging ? 'opacity-30' : 'opacity-100'}`}
        style={{
          width: dims.width,
          height: dims.height,
        }}
      >
        {/* Merge / Highlight / Edit-Mode Visual Ring Container */}
        <div
          className={`relative rounded-[inherit] transition-all duration-150 ${
            isMergeTarget
              ? 'scale-[1.07] ring-[3px] ring-white/95 shadow-[0_0_24px_rgba(255,255,255,0.55)]'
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
          {renderTileBody()}

          {isMergeTarget && (
            <div className="pointer-events-none absolute -top-6 left-1/2 z-20 -translate-x-1/2 rounded-full bg-zinc-900/90 px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-white shadow">
              {item.type === 'folder' ? '移入 / 合并文件夹' : '合并文件夹'}
            </div>
          )}

          {/* Alt + 1~9 Numeric Shortcut Badge */}
          {shortcutBadge !== undefined && !isOverlay && !isEditMode && (
            <span
              aria-hidden="true"
              className="animate-modal-in pointer-events-none absolute -top-2 -right-2 z-30 flex h-5 min-w-5 items-center justify-center rounded-full border border-white/65 bg-[#1890ff] px-1 text-[11px] font-bold text-white shadow-[0_3px_10px_rgba(0,0,0,0.35)]"
            >
              {shortcutBadge}
            </span>
          )}

          {/* Edit Mode Controls (ONLY rendered when isEditMode === true) */}
          {isEditMode && !isOverlay && (
            <>
              {/* Top-Left Quick Edit / Configure Badge (touch-friendly entry in edit mode) */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  openEditItem({ item, pageIndex });
                }}
                title={item.type === 'widget' ? `配置「${item.name}」` : `编辑「${item.name}」`}
                aria-label={item.type === 'widget' ? `配置 ${item.name}` : `编辑 ${item.name}`}
                className="animate-modal-in absolute -top-2 -left-2 z-30 flex h-5 w-5 items-center justify-center rounded-full border border-white/60 bg-[#1890ff] text-white shadow-md transition-transform hover:scale-110 hover:bg-[#1677ff] active:scale-95"
              >
                <Pencil className="h-2.5 w-2.5 stroke-[2.5]" />
              </button>

              {/* Top-Right Quick Delete Badge */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  removeItem(item.id, pageIndex);
                }}
                title={`删除「${item.name}」`}
                aria-label={`删除 ${item.name}`}
                className="animate-modal-in absolute -top-2 -right-2 z-30 flex h-5 w-5 items-center justify-center rounded-full border border-white/60 bg-rose-500 text-white shadow-md transition-transform hover:scale-110 hover:bg-rose-600 active:scale-95"
              >
                <X className="h-3 w-3 stroke-[2.6]" />
              </button>

              {/* Bottom-Right Drag / Click-Cycle Resize Handle */}
              <button
                type="button"
                onPointerDown={handleResizeHandlePointerDown}
                onKeyDown={handleResizeHandleKeyDown}
                onClick={(e) => e.stopPropagation()}
                title={`当前尺寸 ${effectiveSize}（拖拽自由缩放，或单击 / 按回车循环切换尺寸）`}
                aria-label={`调整 ${item.name} 尺寸，当前 ${effectiveSize}，按回车或空格切换尺寸`}
                aria-roledescription="尺寸调整手柄"
                className={`animate-modal-in absolute -right-2 -bottom-2 z-30 flex h-5 items-center gap-0.5 rounded-full border border-white/60 px-1.5 text-[10px] font-bold text-white shadow-md transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                  isResizing
                    ? 'scale-110 cursor-nwse-resize bg-[#1677ff]'
                    : 'cursor-nwse-resize bg-zinc-900/88 hover:bg-[#1890ff]'
                }`}
              >
                <span>{effectiveSize}</span>
                <MoveDiagonal2 className="h-2.5 w-2.5 rotate-90" />
              </button>
            </>
          )}
        </div>

        {/* Tile Label (1x1 icons & folders when showName is ON) */}
        {iconSettings.showName && shouldShowExternalLabel && (
          <div
            className="tile-label-shadow pointer-events-none absolute top-full left-1/2 z-10 mt-1.5 -translate-x-1/2 truncate text-center leading-tight font-normal"
            style={{
              width: labelWidth,
              fontSize: `${iconSettings.nameFontSize}px`,
              color: iconSettings.nameColor || '#ffffff',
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
