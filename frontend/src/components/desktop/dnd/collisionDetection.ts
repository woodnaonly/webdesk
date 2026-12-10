import {
  closestCenter,
  pointerWithin,
  type Collision,
  type CollisionDetection,
  type DroppableContainer,
} from '@dnd-kit/core';
import { isDragZone, type DragZone, type RectBounds } from './types.ts';

export const FOLDER_PANEL_OUTSIDE_MARGIN_PX = 22;

export function isPointOutsideBounds(
  point: { x: number; y: number } | null,
  rect: RectBounds | null,
  margin = FOLDER_PANEL_OUTSIDE_MARGIN_PX,
): boolean {
  if (!point || !rect) return false;
  return (
    point.x < rect.left - margin ||
    point.x > rect.right + margin ||
    point.y < rect.top - margin ||
    point.y > rect.bottom + margin
  );
}

export function isDockContainerId(id: string): boolean {
  return id.startsWith('dock:') || id === 'zone:dock-bar';
}

export function isFloatingOverlayContainerId(id: string): boolean {
  return id.startsWith('pagedot:') || isDockContainerId(id);
}

export function isGridContainerId(id: string): boolean {
  return id.startsWith('grid:') || id === 'zone:grid-stage';
}

export function isFreeContainerId(id: string): boolean {
  return id.startsWith('free:') || id === 'zone:free-canvas';
}

export function preferSpecificHits(
  hits: Collision[],
  predicate: (id: string) => boolean,
): Collision[] {
  if (hits.length === 0) return hits;
  const specific = hits.filter((hit) => predicate(String(hit.id)));
  return specific.length > 0 ? specific : hits;
}

export function filterContainersById<T extends Pick<DroppableContainer, 'id'>>(
  containers: readonly T[],
  predicate: (id: string) => boolean,
): T[] {
  return containers.filter((container) => predicate(String(container.id)));
}

export interface CollisionDetectionDeps {
  pointerWithinFn?: CollisionDetection;
  closestCenterFn?: CollisionDetection;
}

/**
 * Zone-aware collision detection preventing backdrop z-index bleed across
 * FolderModal / DockBar / PageDots / DesktopGrid.
 */
export function createDesktopCollisionDetection(
  getFolderPanelRect: () => RectBounds | null,
  deps: CollisionDetectionDeps = {},
): CollisionDetection {
  const pointerWithinFn = deps.pointerWithinFn ?? pointerWithin;
  const closestCenterFn = deps.closestCenterFn ?? closestCenter;

  return (args) => {
    const rawZone = args.active.data.current?.zone;
    const zone: DragZone = isDragZone(rawZone) ? rawZone : 'grid';
    const containers = args.droppableContainers;

    if (zone === 'folder-item') {
      const panelRect = getFolderPanelRect();
      const pointer = args.pointerCoordinates;

      if (isPointOutsideBounds(pointer, panelRect, FOLDER_PANEL_OUTSIDE_MARGIN_PX)) {
        // Outside folder panel: allow dropping onto PageDots or DockBar, otherwise drop to desktop
        const externalTargets = filterContainersById(containers, isFloatingOverlayContainerId);
        return pointerWithinFn({ ...args, droppableContainers: externalTargets });
      }

      const folderTargets = filterContainersById(containers, (id) => id.startsWith('folder-item:'));
      const hits = pointerWithinFn({ ...args, droppableContainers: folderTargets });
      if (hits.length > 0) return hits;
      return closestCenterFn({ ...args, droppableContainers: folderTargets });
    }

    if (zone === 'dock') {
      const dockTargets = filterContainersById(containers, isDockContainerId);
      const dockHits = pointerWithinFn({ ...args, droppableContainers: dockTargets });
      if (dockHits.length > 0) {
        return preferSpecificHits(dockHits, (id) => id.startsWith('dock:'));
      }

      const desktopTargets = filterContainersById(
        containers,
        (id) => isGridContainerId(id) || isFreeContainerId(id),
      );
      const desktopHits = pointerWithinFn({ ...args, droppableContainers: desktopTargets });
      if (desktopHits.length > 0) {
        return preferSpecificHits(
          desktopHits,
          (id) => id.startsWith('grid:') || id.startsWith('free:'),
        );
      }
      return [];
    }

    if (zone === 'free') {
      // 1. Floating overlays (PageDots & DockBar) take pointer priority over free cards
      const floatingTargets = filterContainersById(containers, isFloatingOverlayContainerId);
      const floatingHits = pointerWithinFn({ ...args, droppableContainers: floatingTargets });
      if (floatingHits.length > 0) {
        return preferSpecificHits(floatingHits, (id) => id !== 'zone:dock-bar');
      }

      // 2. Direct pointer hit on another free card (enables folder/link center merge)
      const activeIdStr = String(args.active.id);
      const freeTileTargets = filterContainersById(
        containers,
        (id) => id.startsWith('free:') && id !== activeIdStr,
      );
      const freeTileHits = pointerWithinFn({ ...args, droppableContainers: freeTileTargets });
      if (freeTileHits.length > 0) {
        return freeTileHits;
      }

      // 3. Fallback to full-viewport free canvas container
      const freeCanvasTargets = filterContainersById(containers, (id) => id === 'zone:free-canvas');
      if (freeCanvasTargets.length > 0) {
        return [{ id: freeCanvasTargets[0].id }];
      }
      return [];
    }

    // zone === 'grid'
    // 1. Floating overlays (PageDots & DockBar) take pointer priority over grid tiles behind them
    const floatingTargets = filterContainersById(containers, isFloatingOverlayContainerId);
    const floatingHits = pointerWithinFn({ ...args, droppableContainers: floatingTargets });
    if (floatingHits.length > 0) {
      return preferSpecificHits(floatingHits, (id) => id !== 'zone:dock-bar');
    }

    // 2. Main Desktop Grid tiles
    const gridTileTargets = filterContainersById(containers, (id) => id.startsWith('grid:'));
    const gridHits = pointerWithinFn({ ...args, droppableContainers: gridTileTargets });
    if (gridHits.length > 0) return gridHits;
    return closestCenterFn({ ...args, droppableContainers: gridTileTargets });
  };
}
