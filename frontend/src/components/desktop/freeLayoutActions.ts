import { useDesktopStore } from '@/store/useDesktopStore';
import type { FreePosition, PageLayoutMode } from '@/types';
import {
  FREE_NARROW_BREAKPOINT_PX,
  captureCurrentGridDomFreePositions,
  computeSimulatedGridPositions,
  measureSystemKeepoutObstacles,
} from '@/utils/freeLayout';

function getCurrentViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return { width: 1440, height: 900 };
  }
  return {
    width: Math.max(320, window.innerWidth),
    height: Math.max(320, window.innerHeight),
  };
}

/**
 * Switch a desktop page between 'grid' and 'free' layout modes.
 * When switching the currently active page from grid -> free on desktop viewports,
 * captures exact rendered DOM tile rects so existing cards stay visually frozen (zero jump).
 */
export function switchPageLayoutMode(pageIndex: number, mode: PageLayoutMode): boolean {
  const state = useDesktopStore.getState();
  const page = state.pages[pageIndex];
  if (!page) return false;

  const currentMode: PageLayoutMode = page.layoutMode === 'free' ? 'free' : 'grid';
  if (currentMode === mode) return false;

  if (mode === 'grid') {
    state.setPageLayoutMode(pageIndex, 'grid');
    return true;
  }

  const viewport = getCurrentViewport();
  const systemObstacles = measureSystemKeepoutObstacles();
  const isCurrentActiveDesktopPage =
    pageIndex === state.currentPage &&
    state.settings.layout.mode !== 'minimal' &&
    viewport.width >= FREE_NARROW_BREAKPOINT_PX;

  const hasAnyMissingPos = page.items.some((it) => !it.freePos);
  let initialPositions: Record<string, FreePosition> | undefined;

  if (hasAnyMissingPos) {
    initialPositions = isCurrentActiveDesktopPage
      ? captureCurrentGridDomFreePositions({
          items: page.items,
          viewport,
          iconSettings: state.settings.icon,
          textScale: state.settings.color?.textScale,
          systemObstacles,
        })
      : computeSimulatedGridPositions({
          items: page.items,
          viewport,
          iconSettings: state.settings.icon,
          textScale: state.settings.color?.textScale,
          systemObstacles,
        });
  }

  state.setPageLayoutMode(pageIndex, 'free', initialPositions);
  return true;
}

/**
 * Recompute clean centered grid positions (respecting visible system keep-out controls)
 * for all items on a free-layout page and commit as an undoable reset action.
 */
export function resetPageFreeLayoutToGrid(pageIndex: number): boolean {
  const state = useDesktopStore.getState();
  const page = state.pages[pageIndex];
  if (!page) return false;

  const viewport = getCurrentViewport();
  const systemObstacles = measureSystemKeepoutObstacles();
  const nextPositions = computeSimulatedGridPositions({
    items: page.items,
    viewport,
    iconSettings: state.settings.icon,
    textScale: state.settings.color?.textScale,
    systemObstacles,
  });

  state.resetPageFreeLayout(pageIndex, nextPositions);
  return true;
}
