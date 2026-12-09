import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getWidgetRegistryEntry } from '@/registry/widgetRegistry';
import type { DesktopItem, ItemSize } from '@/types';
import { ITEM_SIZES } from '@/utils/layout';

export function snapColsRowsToValidSize(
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

export interface UseTileResizeOptions {
  item: DesktopItem;
  pageIndex: number;
  dims: { width: number; height: number };
  iconSize: number;
  iconGapX: number;
  effectiveGapY: number;
  resizeItem: (itemId: string, size: ItemSize, pageIndex?: number) => void;
}

export interface UseTileResizeResult {
  isResizing: boolean;
  previewSize: ItemSize | null;
  handleResizeHandlePointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  handleResizeHandleKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
}

export function useTileResize({
  item,
  pageIndex,
  dims,
  iconSize,
  iconGapX,
  effectiveGapY,
  resizeItem,
}: UseTileResizeOptions): UseTileResizeResult {
  const [isResizing, setIsResizing] = useState(false);
  const [previewSize, setPreviewSize] = useState<ItemSize | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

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

  const handleResizeHandleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        cycleItemSize();
      }
    },
    [cycleItemSize],
  );

  const handleResizeHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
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
      const stepX = Math.max(36, iconSize + iconGapX);
      const stepY = Math.max(36, iconSize + effectiveGapY);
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

        const targetW = Math.max(iconSize * 0.6, baseW + dx);
        const targetH = Math.max(iconSize * 0.6, baseH + dy);
        const estCols = Math.max(1, Math.min(4, Math.round((targetW + iconGapX) / stepX)));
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
    },
    [
      dims.height,
      dims.width,
      effectiveGapY,
      getAllowedSizes,
      iconGapX,
      iconSize,
      item.id,
      item.size,
      pageIndex,
      resizeItem,
    ],
  );

  return {
    isResizing,
    previewSize,
    handleResizeHandlePointerDown,
    handleResizeHandleKeyDown,
  };
}
