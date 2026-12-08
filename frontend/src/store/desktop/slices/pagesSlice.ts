import type { DesktopPage } from '../../../types/index.ts';
import { normalizePinnedPages } from '../../../utils/tileStyleSafety.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import type { BootContext } from '../configSanitizer.ts';
import {
  cloneDockSnapshot,
  cloneItemTreeWithFreshIds,
  clonePagesSnapshot,
} from '../itemTreeHelpers.ts';
import type { DesktopRuntimeRefs, DesktopSliceCreator, DesktopStoreState } from './types.ts';

export type PagesSlice = Pick<
  DesktopStoreState,
  | 'pages'
  | 'currentPage'
  | 'setCurrentPage'
  | 'addPage'
  | 'renamePage'
  | 'removeEmptyPages'
  | 'togglePinPage'
  | 'reorderPages'
  | 'clonePage'
  | 'deletePage'
>;

export function createPagesSlice(
  boot: BootContext,
  refs: DesktopRuntimeRefs,
): DesktopSliceCreator<PagesSlice> {
  return (set, get) => ({
    pages: boot.config.pages,
    currentPage: 0,

    setCurrentPage: (index) => {
      const total = get().pages.length;
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(index, total - 1));
      set({ currentPage: clamped });
    },

    addPage: (name) => {
      const nextIndex = get().pages.length;
      const newPage: DesktopPage = {
        id: createId('page'),
        name: name?.trim() || `第 ${nextIndex + 1} 页`,
        items: [],
      };
      set((state) => ({
        pages: [...state.pages, newPage],
        currentPage: nextIndex,
      }));
      persistAndScheduleSync();
      return nextIndex;
    },

    renamePage: (pageIndex, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set((state) => ({
        pages: state.pages.map((p, i) => (i === pageIndex ? { ...p, name: trimmed } : p)),
      }));
      persistAndScheduleSync();
    },

    removeEmptyPages: () => {
      set((state) => {
        if (state.pages.length <= 1) return state;
        const filtered = state.pages.filter(
          (p, idx) => idx === 0 || p.pinned === true || p.items.length > 0,
        );
        const safePages = filtered.length > 0 ? filtered : [state.pages[0]];
        return {
          pages: safePages,
          currentPage: Math.min(state.currentPage, safePages.length - 1),
        };
      });
      persistAndScheduleSync();
    },

    togglePinPage: (pageId) => {
      set((state) => {
        const targetIdx = state.pages.findIndex((p) => p.id === pageId);
        if (targetIdx === -1) return state;

        const targetPage = state.pages[targetIdx];
        if (targetPage.pinned) {
          return {
            pages: state.pages.map((p) =>
              p.id === pageId ? { ...p, pinned: undefined } : p,
            ),
          };
        }

        const pinnedPage: DesktopPage = {
          ...targetPage,
          pinned: true,
        };
        const others = state.pages
          .filter((p) => p.id !== pageId)
          .map((p) => (p.pinned ? { ...p, pinned: undefined } : p));

        return {
          pages: [pinnedPage, ...others],
          currentPage: 0,
        };
      });
      persistAndScheduleSync();
    },

    reorderPages: (fromIndex, toIndex) => {
      if (fromIndex === toIndex) return;
      set((state) => {
        const total = state.pages.length;
        if (fromIndex < 0 || fromIndex >= total || toIndex < 0 || toIndex >= total) {
          return state;
        }

        const hasPinnedHome = state.pages[0]?.pinned === true;
        if (hasPinnedHome && fromIndex === 0) {
          return state;
        }
        const effectiveTo = hasPinnedHome ? Math.max(1, toIndex) : toIndex;
        if (fromIndex === effectiveTo) return state;

        const activePageId = state.pages[state.currentPage]?.id;
        const nextPages = [...state.pages];
        const [moved] = nextPages.splice(fromIndex, 1);
        nextPages.splice(effectiveTo, 0, moved);

        const normalized = normalizePinnedPages(nextPages);
        const nextCurrent = activePageId
          ? Math.max(
              0,
              normalized.findIndex((p) => p.id === activePageId),
            )
          : Math.min(state.currentPage, normalized.length - 1);

        return {
          pages: normalized,
          currentPage: nextCurrent,
        };
      });
      persistAndScheduleSync();
    },

    clonePage: (pageIndex) => {
      const state = get();
      const sourcePage = state.pages[pageIndex];
      if (!sourcePage) return state.currentPage;

      const clonedPage: DesktopPage = {
        id: createId('page'),
        name: `${sourcePage.name} 副本`,
        pinned: undefined,
        items: sourcePage.items.map(cloneItemTreeWithFreshIds),
      };

      const insertAt = pageIndex + 1;
      set((prev) => {
        const nextPages = [...prev.pages];
        nextPages.splice(insertAt, 0, clonedPage);
        return {
          pages: normalizePinnedPages(nextPages),
          currentPage: insertAt,
        };
      });
      persistAndScheduleSync();
      return insertAt;
    },

    deletePage: (pageIndex, strategy = 'delete') => {
      const prevState = get();
      if (prevState.pages.length <= 1) {
        refs.notifyInfo('至少需要保留一个桌面分页');
        return;
      }
      const targetPage = prevState.pages[pageIndex];
      if (!targetPage) return;
      if (targetPage.pinned) {
        refs.notifyInfo('首屏锁定主页不可直接删除，请先取消锁定');
        return;
      }

      refs.lastDeletedSnapshot = {
        itemName: targetPage.name,
        isFolder: false,
        pages: clonePagesSnapshot(prevState.pages),
        dock: cloneDockSnapshot(prevState.dock),
        currentPage: prevState.currentPage,
        createdAt: Date.now(),
      };

      set((state) => {
        if (state.pages.length <= 1) return state;
        const pageToDelete = state.pages[pageIndex];
        if (!pageToDelete || pageToDelete.pinned) return state;

        const remaining = state.pages.filter((_, idx) => idx !== pageIndex);
        if (strategy === 'merge' && pageToDelete.items.length > 0 && remaining.length > 0) {
          const mergeTargetIdx = Math.max(0, Math.min(pageIndex - 1, remaining.length - 1));
          remaining[mergeTargetIdx] = {
            ...remaining[mergeTargetIdx],
            items: [...remaining[mergeTargetIdx].items, ...pageToDelete.items],
          };
        }

        const normalized = normalizePinnedPages(remaining);
        const nextCurrent = Math.max(
          0,
          Math.min(
            state.currentPage > pageIndex ? state.currentPage - 1 : state.currentPage,
            normalized.length - 1,
          ),
        );

        return {
          pages: normalized,
          currentPage: nextCurrent,
        };
      });
      persistAndScheduleSync();
    },
  });
}
