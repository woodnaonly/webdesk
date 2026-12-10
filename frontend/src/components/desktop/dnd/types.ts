import type { DesktopItem, DockItem } from '../../../types/index.ts';

export type DragZone = 'grid' | 'dock' | 'folder-item';

export interface ActiveDragMeta {
  dndId: string;
  zone: DragZone;
  itemId: string;
  item?: DesktopItem;
  dockItem?: DockItem;
  folderId?: string;
  pageIndex?: number;
  canMoveToDock: boolean;
}

export interface GridInsertionIndicator {
  targetId: string;
  placement: 'before' | 'after';
}

export interface DesktopDndGridFeedbackValue {
  mergeTargetId: string | null;
  mergeTargetLabel: string | null;
  insertionIndicator: GridInsertionIndicator | null;
  altBadgesVisible: boolean;
}

export interface DesktopDndOverlayTargetsValue {
  hoveredPageDotIndex: number | null;
  isDockDropActive: boolean;
  isDraggingOutOfFolder: boolean;
}

export interface ActiveDragDataPayload {
  zone?: DragZone;
  itemId?: string;
  item?: DesktopItem;
  dockItem?: DockItem;
  folderId?: string;
  pageIndex?: number;
}

export interface RectBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SizeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function isDragZone(value: unknown): value is DragZone {
  return value === 'grid' || value === 'dock' || value === 'folder-item';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDesktopItemLike(value: unknown): value is DesktopItem {
  return (
    isPlainRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.type === 'string' &&
    typeof value.name === 'string'
  );
}

function isDockItemLike(value: unknown): value is DockItem {
  return (
    isPlainRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.type === 'string' &&
    typeof value.name === 'string'
  );
}

export function parseActiveDragData(data: unknown): ActiveDragDataPayload {
  if (!isPlainRecord(data)) return {};
  return {
    zone: isDragZone(data.zone) ? data.zone : undefined,
    itemId: typeof data.itemId === 'string' ? data.itemId : undefined,
    item: isDesktopItemLike(data.item) ? data.item : undefined,
    dockItem: isDockItemLike(data.dockItem) ? data.dockItem : undefined,
    folderId: typeof data.folderId === 'string' ? data.folderId : undefined,
    pageIndex: typeof data.pageIndex === 'number' ? data.pageIndex : undefined,
  };
}
