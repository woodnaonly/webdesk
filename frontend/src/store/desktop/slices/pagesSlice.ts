import type { DesktopPage } from '../../../types/index.ts';
import { sanitizeFreePosition } from '../../../utils/freeLayout.ts';
import { normalizePinnedPages } from '../../../utils/tileStyleSafety.ts';
import { createId } from '../../../utils/layout.ts';
import { persistAndScheduleSync } from '../cloudSyncEngine.ts';
import type { BootContext } from '../configSanitizer.ts';
import { cloneItemTreeWithFreshIds } from '../itemTreeHelpers.ts';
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
  | 'setPageLayoutMode'
  | 'setPageLayoutLocked'
  | 'updatePageItemsFreePositions'
  | 'resetPageFreeLayout'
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
            pages: state.pages.map((p) => (p.id === pageId ? { ...p, pinned: undefined } : p)),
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
        layoutMode: sourcePage.layoutMode === 'free' ? 'free' : undefined,
        layoutLocked: sourcePage.layoutLocked === true ? true : undefined,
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

      const actionLabel =
        strategy === 'merge'
          ? `合并并删除分页「${targetPage.name}」`
          : `删除分页「${targetPage.name}」`;
      get().pushUndoSnapshot(actionLabel);

      set((state) => {
        if (state.pages.length <= 1) return state;
        const pageToDelete = state.pages[pageIndex];
        if (!pageToDelete || pageToDelete.pinned) return state;

        const remaining = state.pages.filter((_, idx) => idx !== pageIndex);
        if (strategy === 'merge' && pageToDelete.items.length > 0 && remaining.length > 0) {
          const mergeTargetIdx = Math.max(0, Math.min(pageIndex - 1, remaining.length - 1));
          remaining[mergeTargetIdx] = {
            ...remaining[mergeTargetIdx],
            items: [
              ...remaining[mergeTargetIdx].items,
              ...pageToDelete.items.map((it) => ({ ...it, freePos: undefined })),
            ],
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
      get().notifyUndoableAction(
        strategy === 'merge'
          ? `已将「${targetPage.name}」图标合并至上一页`
          : `已删除分页「${targetPage.name}」`,
      );
    },

    setPageLayoutMode: (pageIndex, mode, initialPositions) => {
      const state = get();
      const targetPage = state.pages[pageIndex];
      if (!targetPage) return;

      const currentMode = targetPage.layoutMode === 'free' ? 'free' : 'grid';
      if (currentMode === mode) return;

      const pageLabel = targetPage.name || `第 ${pageIndex + 1} 页`;
      get().pushUndoSnapshot(
        mode === 'free' ? `切换「${pageLabel}」为自由布局` : `切换「${pageLabel}」为网格布局`,
      );

      set((prev) => {
        const pages = prev.pages.map((page, idx) => {
          if (idx !== pageIndex) return page;
          if (mode === 'grid') {
            return {
              ...page,
              layoutMode: undefined,
            };
          }
          const nextItems = page.items.map((item) => {
            if (item.freePos) return item;
            const candidate = initialPositions
              ? sanitizeFreePosition(initialPositions[item.id])
              : undefined;
            return candidate ? { ...item, freePos: candidate } : item;
          });
          return {
            ...page,
            layoutMode: 'free' as const,
            items: nextItems,
          };
        });
        return { pages };
      });
      persistAndScheduleSync();
    },

    setPageLayoutLocked: (pageIndex, locked) => {
      set((prev) => {
        const targetPage = prev.pages[pageIndex];
        if (!targetPage) return prev;
        if (Boolean(targetPage.layoutLocked) === locked) return prev;
        const pages = prev.pages.map((page, idx) =>
          idx === pageIndex ? { ...page, layoutLocked: locked ? true : undefined } : page,
        );
        return { pages };
      });
      persistAndScheduleSync();
    },

    updatePageItemsFreePositions: (pageIndex, updates, options) => {
      const entries = Object.entries(updates);
      if (entries.length === 0) return;

      const sanitizedMap = new Map<string, ReturnType<typeof sanitizeFreePosition>>();
      for (const [id, rawPos] of entries) {
        const safePos = sanitizeFreePosition(rawPos);
        if (safePos) {
          sanitizedMap.set(id, safePos);
        }
      }
      if (sanitizedMap.size === 0) return;

      const state = get();
      const page = state.pages[pageIndex];
      if (!page) return;

      const hasRealChange = page.items.some((item) => {
        const nextPos = sanitizedMap.get(item.id);
        if (!nextPos) return false;
        return (
          !item.freePos ||
          item.freePos.anchor !== nextPos.anchor ||
          item.freePos.x !== nextPos.x ||
          item.freePos.y !== nextPos.y
        );
      });
      if (!hasRealChange) return;

      if (options?.pushUndo !== false) {
        get().pushUndoSnapshot(options?.undoLabel ?? '调整自由布局位置');
      }

      set((prev) => {
        const pages = prev.pages.map((p, idx) => {
          if (idx !== pageIndex) return p;
          return {
            ...p,
            items: p.items.map((item) => {
              const nextPos = sanitizedMap.get(item.id);
              return nextPos ? { ...item, freePos: nextPos } : item;
            }),
          };
        });
        return { pages };
      });
      persistAndScheduleSync();
    },

    resetPageFreeLayout: (pageIndex, nextPositions) => {
      const state = get();
      const page = state.pages[pageIndex];
      if (!page) return;
      const pageLabel = page.name || `第 ${pageIndex + 1} 页`;

      get().pushUndoSnapshot(`按网格重置「${pageLabel}」自由排布`);
      set((prev) => {
        const pages = prev.pages.map((p, idx) => {
          if (idx !== pageIndex) return p;
          return {
            ...p,
            items: p.items.map((item) => {
              const nextPos = sanitizeFreePosition(nextPositions[item.id]);
              return { ...item, freePos: nextPos };
            }),
          };
        });
        return { pages };
      });
      persistAndScheduleSync();
      get().notifyUndoableAction(`已按网格重新整理「${pageLabel}」`);
    },
  });
}
